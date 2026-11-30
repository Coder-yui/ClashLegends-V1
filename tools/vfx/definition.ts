// Package a resolved native BIN tree with its drawable layers and asset references.
import { readFileSync, writeFileSync } from "node:fs";
import { nameHash } from "@vfx/../shared/utils/binHash";
import { field, number } from "@vfx/engine/parsing/readValue";
import { childSteps } from "@vfx/engine/simulation/children";
import { readNativeModel } from "./native-model";
import {
  facesTheCamera,
  isRay,
  isUnitQuad,
  drawPhases,
} from "@vfx/rendering/utils/drawKind";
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
  const flex = prop(emitterNode(node, emitter), "FlexShapeDefinition");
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
const layers = defs.map(({ emitter: e, rank, key }) => ({
  emitterKey: key,
  name: e.name,
  ...(!e.particleLocalOrientation && { birthOrientation: true }),
  ...(missileSpeed !== undefined &&
    !e.localOrientation &&
    !e.particleLocalOrientation &&
    e.bindWeight.constant[0] === 1 && { worldAligned: true }),
  quadType: e.quadType,
  rank,
  pass: e.pass,
  groundLayer: e.groundLayer,
  phases: drawPhases(e),
  depthBias: e.depthBias,
  depthPushPull: e.depthPushPull,
  soft: fadeOf(e),
  projection: e.projection,
  blendMode: e.blendMode,
  miscRenderFlags: e.miscRenderFlags,
  billboard: facesTheCamera(e),
  meshDraw: !!e.mesh,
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
  meshPath: e.mesh?.path,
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
    layers,
    definition: raw,
    randomBirth: options.randomBirth,
    motion: options.motion,
    missileSpeed,
  }),
);
