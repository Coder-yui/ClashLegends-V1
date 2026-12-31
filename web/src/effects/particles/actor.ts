import { soldierCastSound } from "../../bindings/sand-soldier";
import { tombstoneBirth, wallGlow, wallGlowScroll, wallGround } from "../../bindings/tombstone";
import { sweep as arrivalSweep } from "../../bindings/pantheon-arrival";
import { HitOcclusion, sharedUniformMaterial } from "./hit-occlusion";
import { socketRibbons } from "../bindings/animation-effects";
import { slowSystem, type WalkPath } from "../../battle/status-effects";
import { ticksPerSecond } from "../../battle/time";
import { sourceSize, warningCenterReference } from "../size/spell-references";
import type { LiveParticles } from "../../generated/ltk-particles";
import * as T from "three";
import {
  apexBeamHeadOffset,
  chargedWeapon,
  continuousEmission,
  isStorm,
  phaseScales,
  pillarLayerAge,
  pillarLayerScale,
  stormsurge,
  stormsurgeRayScale,
  undyingRageSeconds,
  wallopWarning,
} from "../size/calibration";
import {
  usesNativeBoundSize,
  layerSizeFactor,
  nativeBoundSizeFactor,
  referenceHeight,
  type LayerSizeRule,
} from "../size/dimensions";
import { tapAge, tapHits, tapRange } from "../bindings/pantheon";
import { impactCenters } from "../bindings/attack-impact";
import { voidlingBirth } from "../bindings/voidling";
import { towerDisableSeconds, towerDisableSystem } from "../bindings/medium-lightning";
import { type Layer, type Track, particleSizeRules, orderOf, inputMask } from "./format";
import { skinVertex } from "./shaders";
import type { BodyFade } from "../special/body-fade";

function writeTrailIndices(indices: { [i: number]: number }, offset: number, first: number, end: number) {
  for (let k = first + 2; k < end; k += 2) {
    indices[offset++] = k - 2;
    indices[offset++] = k - 1;
    indices[offset++] = k;
    indices[offset++] = k;
    indices[offset++] = k - 1;
    indices[offset++] = k + 1;
  }
  return offset;
}

interface Batch {
  mesh: T.Mesh;
  secondWarp?: T.ShaderMaterial;
  data: T.InterleavedBuffer;
  capacity: number;
}
type Pose = { age: number; distance: number; position: T.Vector3; orientation: T.Quaternion };
export type FlightPath = {
  seconds: number;
  /** Repeat the socket motion while a continuous attachment keeps emitting. */
  loop?: boolean;
  /** Join a flat WAKE to the missile tip between emissions and at impact. */
  closeWakeAtHost?: boolean;
  pose(age: number, position: T.Vector3, orientation: T.Quaternion): void;
};
export type ArcSpell = "stasis" | "mega_inferno_bomb" | "explosive_cask";
export function spellFlightPath(kind: ArcSpell, x: number, z: number, dx: number, dz: number, seconds: number, heightScale = 1): FlightPath {
  const cask = kind === "explosive_cask", sine = kind !== "mega_inferno_bomb";
  const launch = (cask ? 45 : sine ? 60 : 100) * heightScale;
  const peak = (cask ? 140 : sine ? 160 : 230) * heightScale;
  const aim = new T.Matrix4(), tangent = new T.Vector3(), zero = new T.Vector3(), up = new T.Vector3(0, 1, 0);
  return {
    seconds,
    pose(age, position, orientation) {
      const f = T.MathUtils.clamp(age / seconds, 0, 1);
      const arc = sine ? Math.sin(Math.PI * f) : 4 * f * (1 - f);
      const slope = sine ? Math.PI * Math.cos(Math.PI * f) : 4 * (1 - 2 * f);
      position.set(x + dx * f, launch * (1 - f) + peak * arc + (cask ? 2.4 : 0), z + dz * f);
      tangent.set(dx, peak * slope - launch, dz);
      orientation.setFromRotationMatrix(aim.lookAt(zero, tangent, up));
    },
  };
}
export const missileOrientation = new T.Quaternion(
  0,
  Math.SQRT1_2,
  Math.SQRT1_2,
  0,
);
const beamFilter = new Set(["Left_outline", "Left_outline1", "Right_outline1"]);
const hiddenSlot = new T.Material();
hiddenSlot.visible = false;
const nameEncoder = new TextEncoder();
// GLB material slots preserve the original LoL submesh names.
function surfaceHash(name: string) {
  let hash = 0x811c9dc5;
  for (const byte of nameEncoder.encode(name.toLowerCase())) hash = Math.imul(hash ^ byte, 16777619);
  return hash >>> 0;
}
function overlaySlots(layer: Layer, source: T.Mesh, material: T.ShaderMaterial) {
  const slots = Array.isArray(source.material) ? source.material : [source.material];
  const filtered = !!(layer.hostMeshes || layer.alwaysMeshes);
  const hashes = slots.map(slot => surfaceHash(slot.userData.nativeSubmesh ?? slot.name));
  const always = hashes.map(hash => !!layer.alwaysMeshes?.includes(hash));
  const allowed = hashes.map((hash, i) =>
    !filtered || always[i] || !!layer.hostMeshes?.includes(hash));
  if (!allowed.some(Boolean)) return;
  const selection = (mask: boolean[]) => Array.isArray(source.material) ?
    mask.map(draw => draw ? material : hiddenSlot) : material;
  return { source, visible: selection(allowed), hidden: selection(always), showHidden: always.some(Boolean) };
}
export type ParticleQuality = "high" | "low" | "off";
export type PreviewFlight = { x: number; y?: number; z: number; angle: number; distance: number; seconds: number };

export class ParticleActor {
  hitReceiver?: number;
  hitOcclusion?: HitOcclusion;
  private readonly live: LiveParticles;
  private readonly seed: number;
  private readonly timedRuns = new Map<string, LiveParticles>();
  private readonly paletteShifts: (number[] | undefined)[] = [];
  private rows: Float32Array;
  private birthPositions: Float32Array;
  private height = NaN;
  private readonly birthSizes: number[] = [];
  private readonly offsetDeltas: number[] = [];
  private impactY = 0;
  get boundHeight() { return this.height; }
  set boundHeight(value: number) {
    if (value === this.height) return;
    this.height = value;
    const factor = this.name.startsWith("baron/") || usesNativeBoundSize(this.name) ? nativeBoundSizeFactor : layerSizeFactor;
    for (const [index, rule] of Object.entries(this.sizeRules ?? {})) {
      this.birthSizes[+index] = factor(value, rule.size);
      this.offsetDeltas[+index] = factor(value, rule.offset) - 1;
    }
  }
  private readonly sizeRules?: Record<number, LayerSizeRule>;
  onlyLayers?: ReadonlySet<string>;
  // Fixed local translations for detached layers. Set before the first sample.
  layerOffsets?: Readonly<Record<string, T.Vector3>>;
  private closeWakeAtHost = false;
  enemyTint = false;
  innerFraction?: number;
  lingerAtRest = false;
  projectile = false;
  socketStopped = false;
  fieldRadius?: number;
  deathAge?: number;
  tentacleSkin?: { age: number; fade?: BodyFade };
  readonly root = new T.Group();
  private overlays = new Map<
    string,
    { material: T.ShaderMaterial; meshes: T.Mesh[]; sources: readonly T.Mesh[]; hosts: NonNullable<ReturnType<typeof overlaySlots>>[] }
  >();
  sources?: readonly T.Mesh[];
  private batches = new Map<number, Batch>();
  drawsLayer(name: string) {
    const index = this.track.layers.findIndex(layer => layer.name === name);
    return !!this.batches.get(index)?.mesh.visible;
  }
  drawnLayerNames() {
    return this.track.layers.flatMap((layer, i) =>
      this.batches.get(i)?.mesh.visible ? [layer.name] : []);
  }
  private path: Pose[] = [];
  private pathPeriod = 0;
  private knownPath = false;
  private readonly socketWake: boolean;
  private provisionalSpeed = false;
  private lastAge = -1;
  private birthPosition = new T.Vector3();
  private drift = new T.Vector3();
  private later = new T.Vector3();
  private birthRotation = new T.Quaternion();
  private rotationInverse = new T.Quaternion();
  private relativeRotation = new T.Quaternion();
  private blendedRotation = new T.Quaternion();
  private axis = new T.Vector3();
  readonly viewDirection = new T.Vector3(0, -0.809, -0.588);
  private cameraLocal = new T.Vector3();
  private oldest = 0;
  get hasBindingCurves() {
    return !!this.live.binding;
  }
  emissionFrom = -Infinity;
  inputs = 0;
  cableStart?: T.Vector3;
  cableEnd?: T.Vector3;
  beamLength = 0;
  drawn = 0;
  constructor(
    readonly name: string,
    readonly track: Track,
    eventKey?: string,
  ) {
    if (name === "final_spark/beam") this.beamLength = sourceSize.luxLength.value;
    let seed = 79;
    for (const char of eventKey ?? "") seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
    this.seed = seed >>> 0;
    this.socketWake = socketRibbons.has(name);
    const createLive = track.createSocketLive?.(time =>
      this.path.length ? this.birthPose(time) / this.root.scale.x : 0) ?? track.createLive;
    this.live = createLive(this.seed);
    this.rows = this.live.rows;
    this.birthPositions = this.live.birthPositions;
    this.sizeRules = particleSizeRules(name);
    this.boundHeight = this.name === "pantheon/spear_impact" ? 0 : referenceHeight;
    this.root.name = name;
  }
  // Ground-aligned WAKE particles need the walk direction at birth as well
  // as distance. A later turn must not rotate the already emitted strip.
  setWalkPath(points: WalkPath["points"], age: number, seat: number) {
    const head = points.at(-1)!;
    const sign = seat ? -1 : 1;
    const up = this.axis.set(0, 1, 0);
    for (let i = 0; i < points.length; i++) {
      const p = points[i], a = points[Math.max(0, i-2)], b = points[Math.min(points.length-1, i+2)];
      const dx = b.x - a.x, dz = b.y - a.y;
      const pose = this.path[i] ??= {age: 0, distance: 0, position: new T.Vector3(), orientation: new T.Quaternion()};
      pose.age = age + (p.tick - head.tick) / ticksPerSecond;
      pose.distance = p.distance;
      pose.position.copy(this.root.position);
      pose.position.x += sign * (p.x - head.x);
      pose.position.z += sign * (p.y - head.y);
      pose.orientation.setFromAxisAngle(up, Math.atan2(sign * dx, sign * dz));
    }
    this.path.length = points.length;
    this.knownPath = true;
    // Birth times are stored as float32. Include the oldest exact step
    // even when subtracting the live loop offset rounded it up slightly.
    this.oldest = this.path[0].age - 1e-6;
  }
  // A partial path supplies earlier births only. Keep following the live shot.
  seedTrail(points: Omit<Pose, "distance">[], warmup: number) {
    for (const p of points) {
      const last = this.path.at(-1);
      if (last && p.age + warmup <= last.age) continue;
      // A rateByVelocity burst can stop between host samples. While its
      // last socket was held, the live simulation advanced at zero speed.
      // Recompute those births once the missing endpoint is available.
      if (last && this.track.createSocketLive && this.lastAge > last.age + 1e-6)
        this.provisionalSpeed = true;
      const distance = last ? last.distance + last.position.distanceTo(p.position) : 0;
      this.path.push({ ...p, age: p.age + warmup, distance });
    }
    this.oldest = this.path[0].age;
  }
  setFlightPath(flight: FlightPath, warmup = 0) {
    this.closeWakeAtHost = !!flight.closeWakeAtHost;
    this.pathPeriod = flight.loop ? flight.seconds : 0;
    // Particle births can precede the first displayed frame (seek, late load).
    // Include half steps so cumulative distance also follows the turning arc.
    const steps = Math.max(1, Math.ceil(flight.seconds * this.track.liveHz * 2));
    this.path = [];
    for (let i = 0; i <= steps; i++) {
      const age = flight.seconds * i / steps, position = new T.Vector3(), orientation = new T.Quaternion();
      flight.pose(age, position, orientation);
      const last = this.path.at(-1);
      const distance = last ? last.distance + last.position.distanceTo(position) : 0;
      this.path.push({ age: age + warmup, position, orientation, distance });
    }
    this.knownPath = true;
    this.oldest = 0;
  }
  previewMotion(age: number, flight?: PreviewFlight, speed = this.track.missileSpeed) {
    if (flight) {
      const { x, z, angle, distance, seconds } = flight;
      const orientation = this.root.quaternion.setFromAxisAngle(this.axis.set(0, 1, 0), angle).multiply(missileOrientation);
      this.path = [0, Math.min(age, seconds), age].map(t => {
        const travel = distance * Math.min(t / seconds, 1);
        return { age: t, distance: travel, orientation,
          position: new T.Vector3(x + travel * Math.sin(angle), flight.y ?? (this.name === "sona/wave" ? 0 : referenceHeight), z + travel * Math.cos(angle)) };
      });
      this.root.position.copy(this.path[2].position);
      this.oldest = 0;
      this.lastAge = age;
      return;
    }
    // Keep the preview camera on the missile, with its travelled path behind it.
    // The wave instead crosses the preview and stops after half a second.
    const zAt = speed !== undefined
      ? (t: number) => (t - age) * speed
      : (t: number) => 1280 * Math.min(0.5, t) - 320;
    this.root.quaternion.copy(missileOrientation);
    const height = speed === undefined ? 0 : referenceHeight;
    this.root.position.set(0, height, zAt(age));
    this.oldest = 0;
    this.lastAge = age;
    this.path = [0, Math.min(age, 0.5), age].map((t) => ({
      age: t,
      distance: Math.abs(zAt(t) - zAt(0)),
      position: new T.Vector3(0, height, zAt(t)),
      orientation: missileOrientation,
    }));
  }
  private batch(i: number, size: number, trail: boolean) {
    const old = this.batches.get(i);
    if (old && old.capacity >= size) return old;
    if (old) {
      old.mesh.removeFromParent();
      old.mesh.geometry.dispose();
      old.secondWarp?.dispose();
    }
    const capacity = 2 ** Math.ceil(Math.log2(Math.max(size, 1)));
    const geo = trail
      ? new T.BufferGeometry()
      : new T.InstancedBufferGeometry();
    if (trail) {
      geo.setAttribute(
        "position",
        new T.Float32BufferAttribute(
          new Float32Array(capacity * 3),
          3,
        ).setUsage(T.DynamicDrawUsage),
      );
      geo.setAttribute(
        "uv",
        new T.Float32BufferAttribute(
          new Float32Array(capacity * 2),
          2,
        ).setUsage(T.DynamicDrawUsage),
      );
      geo.setAttribute(
        "color",
        new T.Uint8BufferAttribute(
          new Uint8Array(capacity * 4).fill(255),
          4,
          true,
        ),
      );
      const triangles: number[] = [];
      writeTrailIndices(triangles, 0, 0, capacity);
      geo.setIndex(triangles);
      if (this.live.trailEnds[i]) geo.index!.setUsage(T.DynamicDrawUsage);
    } else {
      const source = this.track.shapes[i];
      // Three releases the GPU buffers of a disposed geometry, including
      // its attributes. Each live batch needs its own handles when another
      // batch expires or grows. The immutable CPU arrays can stay shared.
      if (source.index) geo.setIndex(new T.BufferAttribute(source.index.array, 1));
      for (const attr of ["position", "color", "uv"]) {
        const { array, itemSize, normalized } = source.getAttribute(attr);
        const animated = attr === "position" && source.morphAttributes.position;
        geo.setAttribute(attr, new T.BufferAttribute(animated ? array.slice() : array, itemSize, normalized));
      }
      if (this.track.layers[i].meshFresnel) {
        geo.computeVertexNormals();
        // Positions have already been mirrored in X. Restore the native
        // outward normal without reversing the mesh's authored winding.
        const normals = geo.getAttribute("normal");
        for (let n = 0; n < normals.count; n++)
          normals.setXYZ(n, -normals.getX(n), -normals.getY(n), -normals.getZ(n));
      }
    }
    const data = trail
      ? new T.InterleavedBuffer(new Float32Array(capacity * 40), 40)
      : new T.InstancedInterleavedBuffer(new Float32Array(capacity * 40), 40);
    data.setUsage(T.DynamicDrawUsage);
    for (let j = 0; j < 10; j++)
      geo.setAttribute(
        "p" + j,
        new T.InterleavedBufferAttribute(data, 4, j * 4),
      );
    const layer = this.track.layers[i];
    const original = this.track.materials[i];
    const material = this.hitOcclusion?.material(original) ?? original;
    const mesh = new T.Mesh(geo, material);
    mesh.name = layer.name;
    const offset = this.layerOffsets?.[layer.name];
    if (offset) mesh.position.copy(offset);
    // Materials are shared across casts. Bind the viewing side per draw.
    if (material.uniforms.enemyPulse) mesh.onBeforeRender = () => {
      material.uniforms.enemyPulse.value = this.enemyTint;
      material.uniformsNeedUpdate = true;
    };
    // Veigar offsets the warning ring and orbit by +20. Anchor their shared
    // boundary at the formed cage's ground plane in both camera views.
    const warning = this.name === "event_horizon/warning" || this.name === "event_horizon/warning_red";
    if (warning && ["GroundRing", "Orbit", "SparklesTrail"].includes(layer.name)) mesh.position.y = -20;
    if (this.name === "heimerdinger/charged" && layer.name === "head")
      mesh.position.y = apexBeamHeadOffset;
    if (this.name === "gnar/wallop_area" && layer.name === "PowProjection")
      mesh.position.set(wallopWarning.x, 0, wallopWarning.z);
    mesh.frustumCulled = false;
    // The local affiliation disk (-100) would obscure most of a short wake.
    mesh.renderOrder = this.name === slowSystem ? -99 : orderOf(layer);
    // Keep the silhouette in front of its own additive core in Three's
    // transparent queue, without promoting the whole system over the wave.
    if (this.name === "pantheon/slide" && layer.name === "PantheonSllide")
      mesh.renderOrder = Math.max(...this.track.layers.map(l => orderOf(l))) + 1;
    // The gate draws both BirthSpit layers above the idle ball (native pass 999).
    if (this.name === "void_gate/spit") mesh.renderOrder += 1000 * 4096;
    let secondWarp: T.ShaderMaterial | undefined;
    if (layer.phases.warpsEarly && layer.phases.warpsLate) {
      secondWarp = sharedUniformMaterial(material);
      secondWarp.uniforms.backdrop = this.track.lateScreen;
      secondWarp.uniforms.backdropEncoded = this.track.lateScreenEncoded;
      secondWarp.transparent = true;
      secondWarp.userData.beforeLate = false;
      const late = new T.Mesh(geo, secondWarp);
      late.frustumCulled = false;
      late.renderOrder = orderOf(layer, false);
      mesh.add(late);
    }
    const boundMesh = this.name === "aurelionsol_q" && !!layer.meshFile;
    if (layer.quadType === 6 && layer.meshFile) {
      const shape = this.track.shapes[i];
      shape.computeBoundingBox();
      this.track.materials[i].uniforms.beamMeshZ.value.set(
        shape.boundingBox!.min.z,
        shape.boundingBox!.max.z,
      );
    }
    if (boundMesh || layer.quadType === 6)
      mesh.onBeforeRender = () => {
        const m = this.track.materials[i];
        m.uniforms.cable.value = this.cableStart ? 1 : 0;
        if (this.cableStart && this.cableEnd) {
          m.uniforms.cableStart.value.copy(this.cableStart);
          m.uniforms.cableEnd.value.copy(this.cableEnd);
        }
        m.uniforms.beamLength.value = this.beamLength;
        m.uniforms.channelMeshLength.value = boundMesh ? 350 : 0;
        m.uniformsNeedUpdate = true;
      };
    if (layer.palette?.animated) {
      this.animatePalette(mesh, i);
      for (const child of mesh.children) if (child instanceof T.Mesh) this.animatePalette(child, i);
    }
    this.bindHitMaterial(mesh);
    for (const child of mesh.children) if (child instanceof T.Mesh) this.bindHitMaterial(child);
    this.root.add(mesh);
    const batch = { mesh, data, capacity, secondWarp };
    this.batches.set(i, batch);
    return batch;
  }
  private bindHitMaterial(mesh: T.Mesh) {
    const occlusion = this.hitOcclusion;
    if (!occlusion) return;
    const previous = mesh.onBeforeRender;
    mesh.onBeforeRender = (...args) => {
      previous.apply(mesh, args);
      const material = args[4] as T.ShaderMaterial;
      material.uniforms.receiverSlot.value = occlusion.slots.get(this.hitReceiver!) ?? 0;
      material.uniformsNeedUpdate = true;
    };
  }
  private animatePalette(mesh: T.Mesh, layer: number) {
    const previous = mesh.onBeforeRender;
    mesh.onBeforeRender = (...args) => {
      previous.apply(mesh, args);
      const material = mesh.material as T.ShaderMaterial;
      const shift = this.paletteShifts[layer];
      if (shift) material.uniforms.paletteShift.value.fromArray(shift);
      material.uniformsNeedUpdate = true;
    };
  }
  private overlay(layer: number, particle: number, row: number, progress?: number) {
    const sources = this.sources;
    if (!sources?.length) return;
    const key = layer + "/" + particle;
    let group = this.overlays.get(key);
    if (group && group.sources !== sources) {
      group.meshes.forEach((m) => m.removeFromParent());
      group.material.dispose();
      this.overlays.delete(key);
      group = undefined;
    }
    if (!group) {
      const original = this.hitOcclusion?.material(this.track.materials[layer]) ?? this.track.materials[layer],
        material = sharedUniformMaterial(original);
      material.vertexColors = false;
      material.vertexShader = skinVertex;
      const transition = this.track.layers[layer].skinTransition;
      if (transition) {
        material.defines.SKIN_TRANSITION = 1;
        material.uniforms.transition = { value: new T.Vector2(0, transition.sample) };
      }
      if (material.uniforms.enemyPulse) material.uniforms.enemyPulse = { value: false };
      if (this.tentacleSkin?.fade) {
        // All three avatar layers use source alpha and the host's posed skin.
        material.defines.BODY_FADE = 1;
        Object.assign(material.uniforms, this.tentacleSkin.fade);
      }
      if (this.live.binding?.weights[layer]) {
        material.defines.SKIN_DRIFT = 1;
        material.uniforms.skinDrift = { value: new T.Vector3() };
      }
      if (this.name === "stasis/native/body") {
        material.defines.STASIS_SKIN = 1;
        material.uniforms.skinAnchor = { value: this.root.position };
      }
      const decodeUV = this.name === "pantheon/enraged" || this.name === "stasis/native/body" || this.track.layers[layer].fixedAlphaUV || this.track.layers[layer].attachedMaterial;
      if (decodeUV) {
        material.defines.DECODE_SKIN_UV = 1;
        material.uniforms.skinUvTransform = { value: new T.Matrix3() };
      }
      for (let j = 0; j < 10; j++)
        material.uniforms["p" + j] = { value: new T.Vector4() };
      const hosts = sources.flatMap(source => {
        const slots = overlaySlots(this.track.layers[layer], source, material);
        return slots ? [slots] : [];
      });
      const meshes = hosts.map(({ source }) => {
        // The unlit tower and Sun Disc GLBs omit normals. Build the missing
        // channel once in bind pose; the attached shader skins it per frame.
        if (this.track.layers[layer].attachedFresnel && !source.geometry.hasAttribute("normal"))
          source.geometry.computeVertexNormals();
        const mesh =
          source instanceof T.SkinnedMesh
            ? new T.SkinnedMesh(source.geometry, material)
            : new T.Mesh(source.geometry, material);
        if (mesh instanceof T.SkinnedMesh) {
          const skinned = source as T.SkinnedMesh;
          mesh.bind(skinned.skeleton, skinned.bindMatrix);
          // The renderer recomputes bindMatrixInverse from this mode on every draw.
          mesh.bindMode = skinned.bindMode;
        }
        if (decodeUV) {
          // gltfpack stores the UV decode in each primitive's base-color texture transform.
          // Restore the source UVs before sampling the particle texture and mask.
          mesh.onBeforeRender = (_renderer, _scene, _camera, _geometry, _material, group) => {
            const slot = (group as { materialIndex?: number } | null)?.materialIndex ?? 0;
            const host = Array.isArray(source.material) ? source.material[slot] : source.material;
            const map = (host as T.MeshBasicMaterial | undefined)?.map;
            const transform: T.Matrix3 = material.uniforms.skinUvTransform.value;
            if (map) {
              if (map.matrixAutoUpdate) map.updateMatrix();
              transform.copy(map.matrix);
            } else transform.identity();
            material.uniformsNeedUpdate = true;
          };
        }
        mesh.matrixAutoUpdate = false;
        mesh.matrixWorldAutoUpdate = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = orderOf(this.track.layers[layer]);
        if (this.track.layers[layer].palette?.animated) this.animatePalette(mesh, layer);
        this.bindHitMaterial(mesh);
        this.root.add(mesh);
        return mesh;
      });
      group = { material, meshes, sources, hosts };
      this.overlays.set(key, group);
    }
    if (group.material.uniforms.enemyPulse) group.material.uniforms.enemyPulse.value = this.enemyTint;
    if (progress !== undefined) group.material.uniforms.transition.value.x = progress;
    else for (let j = 0; j < 10; j++)
      group.material.uniforms["p" + j].value.fromArray(
        this.rows,
        row + j * 4,
      );
    if (this.tentacleSkin && this.track.layers[layer].name === "Additive_Tent_Lines")
      group.material.uniforms.p8.value.x +=
        0.1 * Math.max(0, this.tentacleSkin.age - 1);
    const drift = group.material.uniforms.skinDrift;
    // Attached meshes already follow the skinned host. Subtract the
    // missing share after skinning, outside the inverse bind transform.
    if (drift) this.bindDrift(drift.value, layer, row, this.rows[row + 38]);
    group.meshes.forEach((mesh, j) => {
      const host = group.hosts[j], source = host.source;
      source.updateWorldMatrix(true, false);
      mesh.matrixWorld.copy(source.matrixWorld);
      mesh.visible = source.visible || host.showHidden;
      mesh.material = source.visible ? host.visible : host.hidden;
      if (mesh instanceof T.SkinnedMesh)
        mesh.bindMatrixInverse.copy(
          (source as T.SkinnedMesh).bindMatrixInverse,
        );
    });
    if (group.meshes.some((mesh) => mesh.visible)) {
      this.inputs |= inputMask(this.track.layers[layer], !!this.hitOcclusion, this.name);
      this.drawn++;
    }
  }
  // bindWeight is sampled at the end of each movement, in particle time.
  // The current root already supplies the entire displacement. Remove the
  // unfollowed part on each segment, including a fractional last step.
  private bindDrift(out: T.Vector3, layer: number, row: number, birth: number) {
    out.set(0, 0, 0);
    if (this.path.length < 2) return;
    const binding = this.live.binding!;
    const weight = binding.weights[layer]!;
    const lifetime = binding.lifetimes[row / this.track.width];
    const hz = this.track.liveHz;
    const later = this.later.copy(this.root.position);
    const from = Math.max(birth, this.path[0].age);
    for (let end = this.lastAge; end > from + 1e-6;) {
      const start = Math.max(from, (Math.ceil(end * hz - 1e-6) - 1) / hz);
      this.birthPose(start);
      const progress = lifetime > 0 ? Math.min(1, (end - birth) / lifetime) : 1;
      out.addScaledVector(later.sub(this.birthPosition), weight(progress) - 1);
      later.copy(this.birthPosition);
      end = start;
    }
  }
  private birthPose(age: number) {
    // A late seek can span several idle cycles. Keep the distance monotone
    // across the loop so a ribbon does not restart its texture at frame zero.
    let distance = 0;
    if (this.pathPeriod && age >= this.pathPeriod) {
      distance = Math.floor(age / this.pathPeriod) * this.path[this.path.length - 1].distance;
      age %= this.pathPeriod;
    }
    let hi = this.path.length - 1,
      lo = 0;
    while (lo < hi) {
      const mid = (hi + lo) >> 1;
      if (this.path[mid].age < age) lo = mid + 1;
      else hi = mid;
    }
    const b = this.path[lo],
      a = this.path[Math.max(0, lo - 1)];
    const t =
      b.age > a.age
        ? T.MathUtils.clamp((age - a.age) / (b.age - a.age), 0, 1)
        : 1;
    this.birthPosition.lerpVectors(a.position, b.position, t);
    this.birthRotation.slerpQuaternions(a.orientation, b.orientation, t);
    return distance + T.MathUtils.lerp(a.distance, b.distance, t);
  }
  private localPoint(
    row: number,
    bind: number,
    moving: boolean,
    out: T.Vector3,
    offsetDelta: number,
    poseAge?: number,
    socketLayer = -1,
  ) {
    const a = this.rows;
    out.set(a[row + 1], a[row + 2], a[row + 3]);
    if (offsetDelta) {
      const start = row / this.track.width * 3;
      out.x += this.birthPositions[start] * offsetDelta;
      out.y += this.birthPositions[start + 1] * offsetDelta;
      out.z += this.birthPositions[start + 2] * offsetDelta;
    }
    // Keep the root (including its motion history) on the receiver. Rebase
    // only drawable points, never the simulation, velocities or skin matrices.
    out.y -= this.impactY;
    const birth = poseAge ?? a[row + 38];
    const curve = moving && this.live.binding?.weights[socketLayer] && this.name !== "sivir/shield";
    if (curve) {
      this.bindDrift(this.drift, socketLayer, row, birth);
      this.drift.applyQuaternion(this.rotationInverse).divideScalar(this.root.scale.x);
    }
    if (moving && bind < 1) {
      this.birthPose(birth);
      this.birthPosition
        .sub(this.root.position)
        .applyQuaternion(this.rotationInverse)
        .divideScalar(this.root.scale.x);
      const socket = bind === 0 && socketLayer >= 0 ? this.live.socketMotion : undefined;
      // A world-oriented emitter inherits the hand's origin only. For a
      // local launch rotate the initial velocity, leaving gravity vertical.
      if (socket?.worldAxes[socketLayer]) {
        this.blendedRotation.copy(this.rotationInverse);
      } else {
        this.relativeRotation.multiplyQuaternions(this.rotationInverse, this.birthRotation);
        this.blendedRotation.identity().slerp(this.relativeRotation, 1 - bind);
        if (socket) {
          this.axis.fromArray(socket.displacement, row / this.track.width * 3);
          this.relativeRotation.copy(this.birthRotation).invert();
          out.sub(this.axis).add(this.axis.applyQuaternion(this.relativeRotation));
        }
      }
      out.applyQuaternion(this.blendedRotation);
      if (!curve) out.addScaledVector(this.birthPosition, 1 - bind);
    }
    if (curve) out.add(this.drift);
    return out;
  }
  sample(
    age: number,
    quality: ParticleQuality,
    muted: ReadonlySet<string>,
    moving: boolean,
    cutoff = Infinity,
    preview = false,
    temporaryPose = false,
  ) {
    const t = this.track;
    // The unmounted asset viewer displays the original system origin.
    const center = preview ? undefined : impactCenters[this.name];
    this.impactY = center ? center.y * (center.offsetLayer === undefined
      ? 1 : 1 + (this.offsetDeltas[center.offsetLayer] ?? 0)) : 0;
    if (tapRange[this.name]) age = tapAge(age);
    // Hold the faction light's shape and opacity, but keep its UVs moving.
    const wallPan = this.onlyLayers === wallGlow ? Math.max(0, age - .75) : 0;
    if (wallPan) age = .75;
    // Ground_Child is emitted on the first simulation step after Ground_Mesh expires.
    if (tombstoneBirth.includes(this.name) && age >= wallGround.exit)
      age = Math.max(age, wallGround.exit + 1 / t.liveHz);
    // IndicatorExpand is born on the first native update. Align its particle
    // age zero with release and its 1.5 s handoff with the full-strength tick.
    const storm = isStorm(this.name);
    if (storm || this.name === "anivia/egg_timer" || this.name === "anivia/rebirth" ||
        this.name === "anivia/storm_hit") age += 1 / t.liveHz;
    // Voidling birth already includes the flash's initial wait. Both parts
    // must have advanced once when the child becomes visible.
    const flash = this.name === voidlingBirth.flash;
    if (flash || this.name === voidlingBirth.surface) age = Math.max(age, 1 / t.liveHz);
    const preRoll = flash ? voidlingBirth.flashDelay : 0;
    age += preRoll;
    cutoff += preRoll;
    // Avatar is the visible body. Its three single-particle overlays must
    // already exist on the first pose, including a seek to deployment.
    if (this.name === "soul_tentacle/avatar") age = Math.max(age, 1 / t.liveHz);
    // Sett's two hit clips start 0.2 s swipes at frame 0. Ziggs crosses
    // Death F83 only 0.012 s before its last sample. Show the first native
    // update on that step without stretching either effect beyond its clip.
    if (!preview && age >= 0 && (this.name === "ziggs/death" ||
        this.name === "sett/anim_ba_swipe_01" || this.name === "sett/anim_ba_swipe_02"))
      age = Math.max(age, 1 / t.liveHz);
    // Advance the first native update on the cast and on FlashOn's own
    // 0.2s marker, without displaying the eye before its delay.
    if (this.name === "fiddlesticks/awaken") age = Math.max(age, 1 / t.liveHz);
    if (this.name === "fiddlesticks/eye_flash" && age >= .2) age = Math.max(age, .2 + 1 / t.liveHz);
    // The two single-particle ring meshes appear on the second native update.
    if (this.name === "powder_keg/warning_ally" || this.name === "powder_keg/warning_enemy")
      age += 2 / 60;
    // The turret missile and these contacts emit on the first native update.
    // A one-tick flight must already have both quads when it leaves Rocket.
    if (this.name === "powder_keg/hit" || this.name === "powder_keg/explosion" ||
        this.name === "evolution_turret/missile" || this.name === "apex_turret/beam_hit" ||
        this.name === tapHits["spear_tap:hit"] || this.name === tapHits["spear_tap_empowered:hit"])
      age += 1 / 60;
    if (!this.knownPath && age < this.lastAge) {
      this.path = [];
      this.oldest = age;
    }
    const lastPose = this.path.at(-1);
    // Reconstruct the last flight segment up to contact, even if the
    // first displayed frame is already well into the fading wake.
    const poseAge = t.hostDrivenWake || this.projectile ? Math.min(age, cutoff) : age;
    // The recorded contact can already cover the first particle update.
    // Inserting the render at age zero after that sample breaks the binary
    // search and drags detached sparks along with a fast-moving receiver.
    // A stopped swing can leave unbound particles born between its last
    // two paints. Never interpolate them toward the next cast or death pose.
    const appendPose = moving && !this.knownPath && (!lastPose || (!this.socketStopped && poseAge > lastPose.age));
    if (appendPose) {
      this.path.push({
        age: poseAge,
        distance: lastPose ? lastPose.distance + lastPose.position.distanceTo(this.root.position) : 0,
        position: this.root.position.clone(),
        orientation: this.root.quaternion.clone(),
      });
      // Trail_Pulse1 lives 7.8 seconds, longer than the echoed body.
      const retain = this.name.startsWith("ekko/r-RewindIndicator") ? 8 : 4;
      while (this.path.length > 2 && this.path[1].age < age - retain)
        this.path.shift();
      if (!lastPose) this.oldest = age;
    }
    this.lastAge = age;
    this.rotationInverse.copy(this.root.quaternion).invert();
    this.cameraLocal
      .copy(this.viewDirection)
      .applyQuaternion(this.rotationInverse);
    this.drawn = 0;
    this.inputs = 0;
    const wake = this.name === slowSystem;
    const endTime = wake || continuousEmission(this.name) ? Infinity : t.duration + preRoll;
    // The trench emitters have zero native linger. Clip new vertices by
    // birth time below and let the old strips live for their full lifetime.
    const stopEmission = wake || chargedWeapon(this.name) || this.name === "soul_tentacle/base_active" || this.name === "pantheon/spear_flight" ||
      this.name === "pantheon/comet" || this.name === "pantheon/damage";
    // Closing the portal stops new births. Existing particles keep their native linger.
    const stopAt = this.name === "malzahar/portal_start" ? voidlingBirth.portalSeconds :
      (storm || stopEmission) && Number.isFinite(cutoff) ? cutoff : undefined;
    // A fractional joint pose is provisional. Reintegrate the short
    // velocity-driven burst when its next authoritative endpoint arrives.
    if (this.provisionalSpeed) this.live.advanceTo(0);
    this.live.advanceTo(Math.min(age, endTime), stopAt);
    this.provisionalSpeed = !!t.createSocketLive && temporaryPose && appendPose;
    const point = new T.Vector3(),
      prev = new T.Vector3(),
      side = new T.Vector3(),
      previousSide = new T.Vector3();
    for (const group of this.overlays.values())
      for (const mesh of group.meshes) mesh.visible = false;
    const towerDisable = !preview && this.name === towerDisableSystem;
    const recovered = towerDisable && age >= towerDisableSeconds;
    // Suction has its own +Z velocity. On a seek, birthPose can use the
    // first known receiver pose for older live points, even at rest.
    const trailFrom = this.oldest > 0.09 && this.name !== "stellar_convergence/suction" ? this.oldest : 0;
    for (let i = 0; i < t.layers.length; i++) {
      const layer = t.layers[i],
        trail = [4, 5].includes(layer.quadType);
      const pillar =
        this.fieldRadius !== undefined && this.name === "pillar_of_ice/pillar";
      let run = this.live;
      if (pillar) {
        const time = pillarLayerAge(layer.name, age, this.deathAge);
        if (time !== age) {
          const group = layer.name === "ice_pillar" ? "body" : "ground";
          if (!this.timedRuns.has(group)) this.timedRuns.set(group, t.createLive(this.seed));
          run = this.timedRuns.get(group)!;
          run.advanceTo(Math.min(time, t.duration));
        }
      }
      // Move only the closing flash. Volibear's EndFlash_A starts at 5.9
      // of six seconds, Tryndamere's End at 4.8 of five. Their sustained
      // layers stay on the original clock through the card's shorter buff.
      const stormEnd = towerDisable && layer.name === "EndFlash_A" && age >= towerDisableSeconds - 0.1;
      const rageEnd = !preview && this.name === "tryndamere/rage" &&
        layer.name === "End" && age >= undyingRageSeconds - 0.2;
      if (stormEnd || rageEnd) {
        let flash = this.timedRuns.get("endFlash");
        if (!flash) this.timedRuns.set("endFlash", flash = t.createLive(this.seed));
        flash.advanceTo(age + (stormEnd ? 6 - towerDisableSeconds : 5 - undyingRageSeconds));
        run = flash;
      }
      const { offsets, rows } = run;
      const start = offsets[i], end = offsets[i + 1];
      const hostTrail = t.hostDrivenWake && moving && trail;
      this.rows = rows;
      this.birthPositions = run.birthPositions;
      this.paletteShifts[i] = run.paletteShifts[i];
      // A stopped wake already has its final birth in the native pool.
      // Don't discard it on a float32 rounding difference at the cutoff.
      const stoppedSweep = hostTrail && (this.name === "pantheon/slide" || this.name === "pantheon/damage");
      const emissionEnd = stoppedSweep ? Math.min(arrivalSweep.duration, cutoff) :
        wake ? Infinity : recovered ? Math.min(cutoff, towerDisableSeconds) : cutoff;
      const hide =
        (recovered && (layer.name === "Temp_Avatar" || layer.name === "Darkening_B")) ||
        // An empty VfxPrimitiveMesh keeps its particle clock, but has no
        // geometry to submit. Never substitute the default textured quad.
        (layer.quadType === 3 && !layer.meshFile) ||
        (layer.name === "empty" && soldierCastSound(this.name)) ||
        // These replace the host wing materials, with no billboard of their own.
        (this.name === "kayle/dissolve" && layer.name.startsWith("Override")) ||
        quality === "off" ||
        age > endTime ||
        muted.has(layer.name) ||
        (!preview && this.name === "sona/wave" && beamFilter.has(layer.name)) ||
        (quality === "low" && !!layer.distortion);
      const old = this.batches.get(i);
      if (old) old.mesh.visible = false;
      if (hide || (this.onlyLayers && !this.onlyLayers.has(layer.name))) continue;
      if (layer.skinTransition) {
        // The override has its own lifetime and can have zero sprite births.
        if (age >= 0 && age < layer.skinTransition.seconds && age <= cutoff)
          this.overlay(i, 0, 0, age / layer.skinTransition.seconds);
        continue;
      }
      // Lulu and Pix both have a nominal weight of one on a trail layer
      // whose keyed weight falls to zero. Retire the attached head, but
      // let particles already released from it finish at their own ages.
      const attached = layer.bind >= 1 && (!run.binding?.weights[i] || this.name === "sivir/shield");
      if (end === start || (Number.isFinite(cutoff) && !this.lingerAtRest && attached &&
          !trail && !this.name.startsWith("jayce/stance_"))) continue;
      if (layer.quadType === 11) {
        for (let p = start; p < end; p++)
          if (rows[p * t.width + 38] <= cutoff)
            this.overlay(i, p - start, p * t.width);
        continue;
      }
      const closeWake = this.closeWakeAtHost && this.knownPath && hostTrail && layer.quadType === 5 &&
        !layer.trail?.smoothing && !run.trailEnds[i];
      const capacity = end - start + (closeWake ? 1 : 0);
      const batch = this.batch(i, capacity * (trail ? 2 : 1), trail),
        geo = batch.mesh.geometry;
      const shape = t.shapes[i];
      const poses = shape.morphAttributes.position;
      if (poses) {
        const times: number[] = shape.userData.poseTimes;
        const seconds = age - rows[start * t.width + 38];
        const next = times.findIndex(time => time >= seconds);
        const hi = next < 0 ? times.length - 1 : next, lo = Math.max(0, hi - 1);
        const blend = T.MathUtils.clamp((seconds - times[lo]) / (times[hi] - times[lo] || 1), 0, 1);
        const dst = geo.getAttribute("position");
        const a = poses[lo].array, b = poses[hi].array;
        for (let j = 0; j < a.length; j++) dst.array[j] = a[j] + (b[j] - a[j]) * blend;
        dst.needsUpdate = true;
      }
      if (layer.worldAligned) batch.mesh.quaternion.copy(this.rotationInverse);
      if (this.name === stormsurge && layer.ray) {
        // The root fits the ground ring. Give the four aerial rays their own uniform scale.
        const battlefieldScale = preview ? phaseScales[this.name] : this.root.scale.y;
        batch.mesh.scale.setScalar(stormsurgeRayScale / battlefieldScale);
      }
      if (pillar)
        batch.mesh.scale.setScalar(
          pillarLayerScale(layer.name, this.fieldRadius!),
        );
      // The mounted silence billboard is centered on its HUD anchor. Remove
      // the emitter's birth offset once, preserving its own scale animation.
      const offsetDelta = !preview && this.name === "garen/silence" ? -1 : this.offsetDeltas[i] ?? 0;
      let sizeMultiplier = this.name === "jax/cas" ? 2 : 1;
      if (this.innerFraction !== undefined) {
        const inner = warningCenterReference(this.name, layer.name);
        if (inner) {
          const outer = inner === "solarFlareInner" ? "solarFlare" : "megaInferno";
          sizeMultiplier = this.innerFraction * sourceSize[outer].value / sourceSize[inner].value;
        }
      }
      const redVoid = this.enemyTint && this.name === "void_summoning";
      const redZap = this.enemyTint && this.name === stormsurge;
      const particleSize = (this.birthSizes[i] ?? 1) * sizeMultiplier;
      let count = 0;
      if (trail) {
        // Child systems share a material, but not a path. Keep their smoothing,
        // distance cutoff, tangents and triangle indices inside each source.
        const ends = run.trailEnds[i];
        const reverse = layer.trail?.smoothing !== 2;
        const from = moving && trailFrom > 0 ? Math.max(this.emissionFrom, trailFrom) : this.emissionFrom;
        let indexCount = 0;
        for (let strip = 0; strip < (ends?.length ?? 1); strip++) {
          let start = ends && strip ? ends[strip - 1] : offsets[i];
          let end = ends?.[strip] ?? offsets[i + 1];
          while (start < end && rows[start * t.width + 38] < from) start++;
          while (end > start && rows[(end - 1) * t.width + 38] > emissionEnd) end--;
          if (end - start < 2) continue;
          const stride = quality === "low" && !hostTrail && end - start > 8 ? 2 : 1;
          const base = count;
          let distance = 0;
          // Use the emitter's pose and arc length for a transparent end pair.
          // Keep all real knots and their UV phases intact. A terminal hold
          // may already have emitted at this location, even at an earlier age.
          const tip = Math.min(age, emissionEnd);
          const extend = closeWake && this.birthPose(tip) - this.birthPose(rows[(end - 1) * t.width + 38]) > 1e-5;
          for (let j = extend ? -1 : 0; j < end - start; j += stride) {
            const row = (reverse ? end - 1 - Math.max(j, 0) : start + j) * t.width;
            const born = j < 0 ? tip : rows[row + 38];
            this.localPoint(row, 0, moving, point, offsetDelta, born, i);
            const smoothing = layer.trail?.smoothing ?? 0;
            if (smoothing && count > base && j + stride < end - start) {
              const center = reverse ? end - 1 - j : start + j;
              point.set(0, 0, 0);
              const first = Math.max(start, center - 3),
                last = Math.min(end - 1, center + 3);
              for (let k = first; k <= last; k++)
                point.add(this.localPoint(k * t.width, 0, moving, this.axis, offsetDelta, undefined, i));
              point.divideScalar(last - first + 1);
            }
            if (count > base) distance += prev.distanceTo(point);
            if (layer.trail && layer.trail.cutoff > 0 && distance >= layer.trail.cutoff) break;
            side.set(-rows[row + 12], -rows[row + 15], -rows[row + 18]);
            let odometer = rows[row + 39];
            if (moving) {
              const travelled = this.birthPose(born);
              // A stationary simulation cannot see the hand or weapon's
              // displacement. Keep each knot at its birth distance, even
              // while the emitter turns or the oldest knot fades away.
              if (hostTrail || this.socketWake) odometer = travelled / this.root.scale.x;
              side
                .applyQuaternion(this.birthRotation)
                .applyQuaternion(this.rotationInverse);
            }
            if (layer.quadType === 4) {
              const other =
                j + stride < end - start
                  ? reverse
                    ? end - 1 - j - stride
                    : start + j + stride
                  : Math.max(
                      start,
                      Math.min(
                        end - 1,
                        reverse ? end - 1 - j + stride : start + j - stride,
                      ),
                    );
              if (hostTrail && count > base) this.axis.subVectors(point, prev);
              else this.localPoint(other * t.width, 0, moving, this.axis, offsetDelta, undefined, i).sub(point);
              if (this.axis.lengthSq() > 0.000001) {
                side.crossVectors(this.axis, this.cameraLocal).normalize();
                if (count > base && side.dot(previousSide) < 0) side.negate();
                if (hostTrail && count > base && !side.lengthSq()) side.copy(previousSide);
              } else if (hostTrail && count > base) {
                side.copy(previousSide);
              }
            }
            this.axis.copy(side);
            if (smoothing && count > base) side.add(previousSide).normalize();
            previousSide.copy(this.axis);
            prev.copy(point);
            const tile = layer.trail?.tiling.constant ?? [1, 0],
              width = rows[row + 4] * particleSize;
            const u = t.hostDrivenWake && tile[0] <= 0 ? 0 :
              (layer.trail?.mode === 1 && odometer >= 0 ? odometer : distance) /
              (tile[0] || 1);
            const v = tile[1] > 0 ? width / tile[1] : Math.abs(tile[1]) || 1;
            for (let edge = 0; edge < 2; edge++) {
              const sign = edge ? -1 : 1;
              geo.attributes.position.setXYZ(
                count,
                point.x + side.x * width * sign,
                point.y + side.y * width * sign,
                point.z + side.z * width * sign,
              );
              geo.attributes.uv.setXY(count, u, 0.5 - (sign * v) / 2);
              const out = count++ * 40;
              batch.data.array.set(rows.subarray(row, row + 38), out);
              if (j < 0) batch.data.array[out + 10] = 0;
              // Global_Slow's square-mask fades the two ends of the strip.
              // Map it once, independently of the repeating ground texture.
              if (wake) batch.data.array[out + 31] += j / (end - start - 1) - u;
            }
          }
          if (count - base < 4) {
            count = base;
            continue;
          }
          if (ends) indexCount = writeTrailIndices(geo.index!.array, indexCount, base, count);
        }
        if (ends) {
          geo.index!.needsUpdate = true;
        } else indexCount = Math.max(0, (count / 2 - 1) * 6);
        geo.setDrawRange(0, indexCount);
        // Three also uses the sphere centre for transparent sorting with
        // culling off. A cached sphere includes unused capacity and old
        // knots after a seek, changing the order of overlapping tracers.
        if (count) {
          const bounds = (geo.boundingBox ??= new T.Box3()).makeEmpty();
          for (let k = 0; k < count; k++)
            bounds.expandByPoint(point.fromBufferAttribute(geo.attributes.position, k));
          bounds.getBoundingSphere(geo.boundingSphere ??= new T.Sphere());
        }
        geo.attributes.position.needsUpdate = true;
        geo.attributes.uv.needsUpdate = true;
      } else {
        // Single bursts share one emitter transform. Fractional within-step
        // spawn times must not smear the five flashes across a recoiling rig.
        const burstAge = this.name === "fiddlesticks/awaken" ||
          (this.name === "apex_turret/beam_hit" && layer.name === "flash") ? 0 : this.name !== "apex_turret/death" ? undefined :
          layer.name === "Sparks_01" ? .1 : layer.name === "Flash" || layer.name === "bubble" ? 0 : undefined;
        const stride = quality === "low" && end - start > 8 ? 2 : 1;
        for (let j = start; j < end; j += stride) {
          const row = j * t.width, born = rows[row + 38];
          if (born < this.emissionFrom || born > emissionEnd) continue;
          this.localPoint(row, this.name === "sivir/shield" ? 1 : layer.bind, moving, point, offsetDelta, burstAge, i);
          batch.data.array.set(rows.subarray(row, row + 38), count * 40);
          const offset = count++ * 40;
          // Only touch the submitted instance. Opposing spells share materials
          // and textures, and the simulation's RGBA must survive a replay seek.
          const draw = batch.data.array;
          if (wallPan) {
            const [u, v] = wallGlowScroll[layer.name];
            draw[offset + 31] += wallPan * u;
            draw[offset + 32] += wallPan * v;
          }
          if (this.name === "fiddlesticks/eye_flash") {
            // FlashOn is used without its five surrounding glow layers.
            // Keep a brief red glint readable against the straw hood.
            draw[offset + 8] *= .45;
            draw[offset + 9] *= .4;
            draw[offset + 10] = Math.min(1, draw[offset + 10] * 3);
          } else if (redVoid) {
            // Retain some of the native violet in the enemy field.
            const red = rows[row + 7], blue = rows[row + 9];
            draw[offset + 7] = red * .35 + blue * .65;
            draw[offset + 8] = rows[row + 8] * .72;
            draw[offset + 9] = blue * .35 + red * .18;
          } else if (redZap) {
            draw[offset + 7] = rows[row + 9];
            draw[offset + 8] = rows[row + 8] * .28;
            draw[offset + 9] = rows[row + 7] * .42;
          }
          batch.data.array[offset + 1] = point.x;
          batch.data.array[offset + 2] = point.y;
          batch.data.array[offset + 3] = point.z;
          // Unbound meshes keep their birth axes as the attachment turns.
          if (moving && layer.bind === 0 && layer.birthOrientation && !layer.cameraFacingMesh) {
            for (let c = 0; c < 3; c++) {
              const at = row + 12 + c;
              this.axis.set(rows[at], rows[at + 3], rows[at + 6]).applyQuaternion(this.blendedRotation);
              batch.data.array[offset + 12 + c] = this.axis.x;
              batch.data.array[offset + 15 + c] = this.axis.y;
              batch.data.array[offset + 18 + c] = this.axis.z;
            }
          }
          if (particleSize !== 1) {
            for (let axis = 4; axis < 7; axis++)
              batch.data.array[offset + axis] *= particleSize;
          }
          // The shared glow mesh has a 0.5 birth length on blue and 0.34 on red.
          // Match the red length in particle-local space before the animated socket rotates.
          if (this.name === "baron/blue_ranged_glow" && layer.name === "HitBubble")
            batch.data.array[offset + 6] *= .34 / .5;
          if (this.deathAge !== undefined)
            batch.data.array[offset + 10] *= Math.max(
              0,
              1 - this.deathAge / 0.8,
            );
        }
        (geo as T.InstancedBufferGeometry).instanceCount = count;
      }
      batch.mesh.visible = trail ? count >= 4 : count > 0;
      if (batch.mesh.visible) {
        this.inputs |= inputMask(layer, !!this.hitOcclusion, this.name);
        batch.data.clearUpdateRanges();
        batch.data.addUpdateRange(0, count * 40);
        batch.data.needsUpdate = true;
        this.drawn += trail ? count / 2 : count;
      }
    }
    // An interpolated endpoint belongs only to this paint. Retaining it
    // would make later births depend on the display's refresh rate.
    if (temporaryPose && appendPose) this.path.pop();
  }
  dispose() {
    this.root.removeFromParent();
    for (const group of this.overlays.values()) group.material.dispose();
    this.overlays.clear();
    for (const batch of this.batches.values()) {
      batch.mesh.geometry.dispose();
      batch.secondWarp?.dispose();
    }
    this.batches.clear();
    this.path = [];
  }
}
