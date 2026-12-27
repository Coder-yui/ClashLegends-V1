// Package a resolved native BIN tree with its drawable layers and asset references.
import { readFileSync, writeFileSync } from "node:fs";
import { nameHash } from "@vfx/../shared/utils/binHash";
import { field, hashes, number } from "@vfx/engine/parsing/readValue";
import { childSteps } from "@vfx/engine/simulation/children";
import { readNativeModel } from "./native-model";
import {
  facesTheCamera,
  isRay,
  isUnitQuad,
  drawPhases,
} from "@vfx/rendering/utils/drawKind";
import { fresnelLanes, reflectionLanes, reflectionTint } from "@vfx/rendering/utils/reflection";
import { fadeOf } from "@vfx/rendering/utils/softParticle";
import { drawnEmitters } from "@vfx/rendering/utils/definitions";
import { cellSize } from "@vfx/rendering/utils/uvTransform";
import {
  drawsPalette,
  paletteRow,
  paletteScrollInto,
} from "@vfx/rendering/utils/palette";
import { sampleCurve } from "@vfx/engine/utils/sampleCurve";

const [input, output, config] = process.argv.slice(2);
const options = JSON.parse(config),
  raw = JSON.parse(readFileSync(input, "utf8"), (_key, value) => {
    if (value?.type === "asset" && value.path)
      value.asset = { standaloneUrl: value.path };
    return value;
  });
const model = readNativeModel(raw, options.randomBirth);
const defs = drawnEmitters(model, true).filter(
  ({ emitter: e, path }) =>
    (!options.rootOnly || !path) &&
    (!options.childOf || (path && model.emitters[childSteps(path)[0].emitter].name === options.childOf)) &&
    !e.disabled &&
    !e.culled &&
    (!options.only || options.only.includes(e.name)),
);
// Walk the same resolved child path and emitter list used for sampling. Display
// names can repeat between a parent and its children, so key rules by layer index.
const prop = (node, name) => field(node, nameHash(name));
function emitterNode(node, emitter) {
  return prop(
    node,
    emitter.simple
      ? "simpleEmitterDefinitionData"
      : "complexEmitterDefinitionData",
  ).items[emitter.listIndex];
}
const sizeLayers: Record<number, { size?: number; offset?: number }> = {};
const hostSurfaces: Record<number, { hostMeshes?: number[]; alwaysMeshes?: number[] }> = {};
for (const [i, { path, emitter }] of defs.entries()) {
  let node = raw.root,
    system = model;
  for (const step of childSteps(path)) {
    const parent = system.emitters[step.emitter];
    const set = prop(emitterNode(node, parent), "childParticleSetDefinition");
    const child = prop(set, "childrenIdentifiers").items[step.slot];
    const effect = prop(child, "effect");
    node = effect?.type === "struct" ? effect : prop(child, "effectKey");
    system = parent.childSet.children[step.slot];
  }
  const definition = emitterNode(node, emitter);
  if (options.hostSubmeshes && emitter.quadType === 11) {
    const mesh = prop(prop(definition, "primitive"), "mMesh");
    const allowed = hashes(prop(mesh, "mSubmeshesToDraw")).map(Number);
    const always = hashes(prop(mesh, "mSubmeshesToDrawAlways")).map(Number);
    if (allowed.length || always.length) hostSurfaces[i] = {
      ...(allowed.length && { hostMeshes: allowed }),
      ...(always.length && { alwaysMeshes: always }),
    };
  }
  const flex = prop(definition, "FlexShapeDefinition");
  const size = number(prop(flex, "scaleBirthScaleByBoundObjectSize"));
  const offset = number(prop(flex, "scaleEmitOffsetByBoundObjectSize"));
  if (size || offset)
    sizeLayers[i] = { ...(size && { size }), ...(offset && { offset }) };
}
const missileSpeed = options.missileSpeed;
function paletteData(palette) {
  if (!drawsPalette(palette) || !palette.texture?.path) return;
  const shift = [0, 0];
  paletteScrollInto(palette, 0, shift);
  return {
    palettePath: palette.texture.path,
    palette: {
      mix: sampleCurve(palette.mix, 0),
      row: paletteRow(palette),
      address: palette.addressMode,
      shift,
      ...(palette.scrollU.keys.length || palette.scrollV.keys.length
        ? { animated: true }
        : {}),
    },
  };
}
// Mac 16.24.8451217, arm64 0x15bc030/98 and 0x15e1c04/6c.
// The CPU maps both authored exponents before uploading shader constants.
const reflectionPower = (x: number) => Math.fround(Math.fround(4.9) * x + Math.fround(0.1));
function reflection(e: (typeof defs)[number]["emitter"]) {
  const attached = options.nativeAttachedMaterial !== false && e.quadType === 11;
  const mesh = options.meshFresnel !== false && e.mesh;
  if (!e.reflection || !(attached || mesh)) return {};
  const rim = [...fresnelLanes(e.reflection)];
  const native = options.nativeReflection?.includes(e.name);
  if (native) rim[3] = reflectionPower(rim[3]);
  const lanes = attached ? { attachedFresnel: rim } : { meshFresnel: rim };
  if (!native || !e.reflection.map) return lanes;
  const path = e.reflection.map.path;
  const white = path.toLowerCase() === "assets/shared/particles/generic_white_cubemap.dds";
  const cube = ["assets/shared/particles/test_drago_cubemap.dds",
    "assets/shared/particles/generic_blue_cubemap.dds"].includes(path.toLowerCase());
  if (!attached || (!white && !cube))
    throw Error("Unverified reflection map on " + e.name);
  const [x, direct, glancing] = reflectionLanes(e.reflection);
  return { ...lanes, reflectionPath: path, [white ? "whiteReflection" : "cubeReflection"]: {
    params: [reflectionPower(x), direct, glancing], tint: reflectionTint(e.reflection),
  } };
}
for (const name of options.nativeReflection ?? []) {
  if (!defs.some(({ emitter: e }) => e.name === name && e.reflection && (e.mesh || e.quadType === 11)))
    throw Error("Missing mesh reflection on " + name);
}
const layers = defs.map(({ emitter: e, rank, key }, index) => ({
  emitterKey: key,
  name: e.name,
  ...(!e.particleLocalOrientation && { birthOrientation: true }),
  ...(options.orientFromHost && !e.localOrientation && { worldAligned: true }),
  ...(missileSpeed !== undefined &&
    !e.localOrientation &&
    !e.particleLocalOrientation &&
    e.bindWeight.constant[0] === 1 && { worldAligned: true }),
  quadType: e.quadType,
  ...hostSurfaces[index],
  rank,
  pass: e.pass,
  groundLayer: e.groundLayer,
  phases: drawPhases(e),
  depthBias: e.depthBias,
  depthPushPull: e.depthPushPull,
  soft: fadeOf(e),
  projection: e.projection,
  blendMode: e.blendMode,
  ...(options.nativeScreenUV !== false && e.uvMode === 1 && { screenUV: true }),
  ...(options.nativeAlphaUV !== false && e.uvMode === 2 && { fixedAlphaUV: true }),
  miscRenderFlags: e.miscRenderFlags,
  billboard: facesTheCamera(e),
  meshDraw: !!e.mesh,
  ...(options.cameraFacingMeshes && e.mesh?.alignYaw && e.mesh.alignPitch && { cameraFacingMesh: true }),
  ...(options.nativeMeshFaces !== false && e.mesh && e.backfaceCull && { meshFace: e.flipWinding ? "back" : "front" }),
  ...(options.nativeAttachedMaterial !== false && e.quadType === 11 && { attachedMaterial: true }),
  ...reflection(e),
  ...(options.sphereRims?.includes(e.name) && e.reflection && { sphereRim: fresnelLanes(e.reflection) }),
  ray: isRay(e),
  reach: isUnitQuad(e) ? 1 : 2,
  pivotUp: e.pivotUp,
  directionOriented: e.directionOriented,
  bind: e.bindWeight.constant[0] ?? 1,
  uv: e.uv,
  multUv: e.multUv ?? {},
  cell: cellSize(e.uv),
  cellMult: e.multUv ? cellSize(e.multUv) : [1, 1],
  beam: e.beam,
  trail: e.trail,
  erosion: e.erosion,
  distortion: e.distortion,
  alphaRef: e.alphaRef,
  texturePath: e.texture?.path,
  ...(options.nativeEmissionMesh !== false && e.emissionMesh && { emissionMeshPath: e.emissionMesh.mesh.path }),
  meshPath: e.mesh?.path,
  ...(e.mesh?.skinned && e.mesh.animation && {
    skeletonPath: e.mesh.skeleton.path,
    animationPath: e.mesh.animation.path,
  }),
  multPath: e.multTexture?.path,
  colorPath: e.colorTexture?.path,
  ...paletteData(e.palette),
  erosionPath: e.erosion?.map?.path,
  normalPath: e.distortion?.map?.path,
}));
const liveHz = options.liveHz ?? 60;
if (!Number.isSafeInteger(liveHz) || liveHz < 1)
  throw Error("Invalid simulation frequency");
writeFileSync(
  output + ".json",
  JSON.stringify({
    version: 2,
    width: 40,
    sizeLayers,
    duration: options.seconds ?? 3,
    liveHz,
    ...(options.hostDrivenWake && { hostDrivenWake: true }),
    layers,
    definition: raw,
    randomBirth: options.randomBirth,
    motion: options.motion,
    missileSpeed,
  }),
);
