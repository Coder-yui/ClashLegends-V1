// Browser entry point bundled against the pinned LTK Manager sources by the importer.
import { localMissilePose, missileMotion } from "./missile-motion";
import { readNativeModel } from "./native-model";
import { createDriver } from "@vfx/engine/simulation/driver";
import type { EmissionSampler, EmitterSurfaces } from "@vfx/engine/simulation/emissionSurface";
import {
  appearance,
  age01,
  drawnPlace,
  drawnPlaceInto,
  erosionDrive,
  frameOf,
  particleBasisInto,
  sampleScalar,
  spinOf,
  stretchOf,
  travelBasisInto,
} from "@vfx/engine/simulation/particleRead";
import { mirrorInto } from "@vfx/engine/utils/basis";
import { integratedInto } from "@vfx/engine/utils/sampleCurve";
import { facesTheCamera } from "@vfx/rendering/utils/drawKind";
import { capacityOf } from "@vfx/engine/simulation/childPool";
import { drawnEmitters } from "@vfx/rendering/utils/definitions";
import { footprintInto, modulateInto } from "@vfx/rendering/utils/projection";
import { sourcesScrollInto } from "@vfx/rendering/utils/palette";
import type { Source } from "@vfx/engine/simulation/particleRead";
import { colorLookupInto } from "@vfx/rendering/utils/colorLookup";
import { uvDraw, uvTransformInto } from "@vfx/rendering/utils/uvTransform";
import { ADDRESS_MODE } from "@vfx/engine/model/enums";

const width = 40;
const unchangedUV = [0, 1, 1, 0, 0, 0, 0];

// Adjacent knots must interpolate through the same texture repeat. Keep
// the authored phase at each knot, leaving the final wrap to sampleCell.
function continuousOffset(value: number, previous: number, period: number) {
  const delta = previous - value;
  return Math.abs(delta) > period / 2 ? value + Math.round(delta / period) * period : value;
}

export function prepareLive(
  definition: Parameters<typeof readNativeModel>[0],
  layers: {
    name: string;
    emitterKey?: string;
    bind: number;
    worldAligned?: boolean;
    palette?: { animated?: boolean; shift: number[] };
  }[],
  {
    randomBirth,
    missileSpeed,
    motion,
    liveHz: hz,
  }: {
    randomBirth?: string[];
    missileSpeed?: number;
    hostDrivenWake?: boolean;
    motion?: string;
    liveHz: number;
  },
  sizeRules?: Record<number, { offset?: number }>,
  emissionMeshes?: ReadonlyMap<number, EmissionSampler>,
  hostDistance?: (seconds: number) => number,
) {
  let model = readNativeModel(definition, randomBirth);
  // The carried pillar children emit Groundhole1 and Pebbles1 at age 3.
  // The pinned driver retires a 3 s parent before advancing its children on
  // that boundary. Keep the anchor for two integration steps to deliver it.
  if (/Veigar_Base_E_cage_(green|red)$/i.test(definition.name ?? "")) {
    model = { ...model, emitters: model.emitters.map(e =>
      e.name.startsWith("runes_BadSantaVeigar")
        ? { ...e, particleLifetime: { ...e.particleLifetime, constant: [3 + 2 / hz] } }
        : e
    ) };
  }
  // This isolated child is started on the host's shortened missile timeline.
  // Keep its complete carrier, but don't apply the original 3.15 s delay twice.
  if (definition.name?.endsWith("/Nami_Base_R_mis") && layers[0]?.emitterKey?.startsWith("21.0:")) {
    model = { ...model, emitters: model.emitters.map(e => e.name === "Parent_EndSplash1"
      ? { ...e, timeBeforeFirstEmission: 0 } : e) };
  }
  const definitions = drawnEmitters(model, true);
  const emitters = layers.map((layer) => {
    const found = definitions.filter(
      (d) =>
        d.emitter.name === layer.name &&
        (layer.emitterKey === undefined || d.key === layer.emitterKey),
    );
    if (found.length !== 1)
      throw Error("Unresolved particle layer: " + layer.name);
    return found[0];
  });
  const wave = motion === "sona-wave";
  // Retain the actual per-particle lifetime (including the random draw).
  // The battle renderer supplies the host's non-linear trajectory.
  const weights = emitters.map(({ emitter: { bindWeight } }, i) =>
    bindWeight.keys.some(key => key.values[0] !== layers[i].bind)
      ? (age: number) => Math.max(0, sampleScalar(bindWeight, age)) : undefined);
  const hasWeights = weights.some(Boolean);
  const surfaces = new Map<string, Map<number, EmitterSurfaces>>();
  for (const [layer, mesh] of emissionMeshes ?? []) {
    const { path, emitter } = emitters[layer];
    const list = surfaces.get(path) ?? new Map<number, EmitterSurfaces>();
    list.set(emitter.index, { mesh, surface: null });
    surfaces.set(path, list);
  }
  // A host-driven trail already has a local basis. Translate the simulation
  // to drive rateByVelocity, then remove only the translation from its rows.
  const distanceAt = hostDistance ?? (
    missileSpeed !== undefined
      ? (t: number) => missileSpeed * t
      : wave
        ? (t: number) => 1280 * Math.min(0.5, t)
        : undefined);
  const rig = {
    motion: distanceAt ? missileMotion(distanceAt, !!hostDistance) : { kind: "still" as const },
    height: 0,
    life: "continuous" as const,
    stopAt: wave ? 0.5 : null,
  };
  const withOffsets = emitters.flatMap((d, i) =>
    sizeRules?.[i]?.offset ? [{ ...d, layer: layers[i], weight: weights[i] }] : [],
  );
  return (seed: number) => {
    let stopAt = rig.stopAt;
    let capacity = capacityOf(model);
    function start() {
      const driver = createDriver(seed, { capacity, seekable: false });
      driver.swap(model);
      if (surfaces.size) driver.setSurfaces(surfaces);
      driver.steer({ ...rig, stopAt });
      return driver;
    }
    let driver = start();
    let roots = [driver];
    const offsets = new Uint32Array(emitters.length + 1);
    // Only child emitters can contribute multiple independent strips per layer.
    const trailEnds = emitters.map(({ emitter, path }) =>
      emitter.trail && path ? [] as number[] : undefined);
    const trailSlots: number[] = [];
    const paletteShifts = layers.map((l) =>
      l.palette?.animated ? [...l.palette.shift] : undefined,
    );
    let rows = new Float32Array(32 * width);
    const binding = hasWeights ? { weights, lifetimes: new Float32Array(32) } : undefined;
    // This socket turns through nearly 180 degrees. Preserve the world-space
    // part of drawnPlaceInto separately until the birth pose is known.
    const socketMotion = definition.name?.endsWith("_I_Ground_Scrape_Sparks") ? {
      worldAxes: emitters.map(({ emitter }) => !emitter.localOrientation),
      displacement: new Float32Array(32 * 3),
    } : undefined;
    let birthPositions = new Float32Array(withOffsets.length ? 32 * 3 : 0);
    let births = new WeakMap<Source, Map<number, number[]>>();
    const footprint = { halfWidth: 0, halfHeight: 0, turn: 0 };
    const pose = drawnPlace();
    const xyz = [0, 0, 0];
    const app = { scale: new Float32Array(3), color: new Float32Array(4) };
    const basis = new Float32Array(9),
      mirror = new Float32Array(9);
    const uv = uvDraw(),
      lookup = new Float32Array(2);
    let currentStep = 0;
    let writtenStep = -1;
    // Capture each offset before another simulation step moves its particle.
    function rememberBirths() {
      for (const { path, emitter, layer, weight } of withOffsets) {
        for (const source of path ? driver.sources(path) : roots) {
          const pool = source.pool,
            ctx = frameOf(source, emitter);
          let seen = births.get(source);
          if (!seen) births.set(source, (seen = new Map()));
          for (let i = 0; i < pool.count; i++) {
            if (pool.emitter[i] !== emitter.index || seen.has(pool.serial[i]))
              continue;
            drawnPlaceInto(pool, i, ctx, pose);
            const position = [-pose.place[0], pose.place[1], pose.place[2]];
            if (distanceAt) {
              const { bind, worldAligned } = layer;
              localMissilePose(
                position,
                mirror,
                weight ? distanceAt(pool.birthTime[i]) + pool.bound[i * 3 + 2] :
                  distanceAt(pool.birthTime[i]) * (1 - bind) + distanceAt(source.time) * bind,
                hostDistance !== undefined || worldAligned,
              );
            }
            seen.set(pool.serial[i], position);
          }
        }
      }
    }
    rememberBirths();
    return {
      offsets,
      binding,
      socketMotion,
      trailEnds,
      paletteShifts,
      get rows() {
        return rows;
      },
      get birthPositions() {
        return birthPositions;
      },
      advanceTo(age: number, stopAfter?: number) {
        // The last active host step still emits. Stop on the following
        // simulation step so the source's native Linger curves take over.
        const stop = stopAfter === undefined ? rig.stopAt : (Math.floor(stopAfter * hz + 1e-8) + .5) / hz;
        const replay = stop !== stopAt && currentStep / hz >= Math.min(stop ?? Infinity, stopAt ?? Infinity);
        if (stop !== stopAt) {
          stopAt = stop;
          driver.steer({ ...rig, stopAt });
        }
        const step = Math.floor(Math.max(0, age) * hz + 1e-8);
        if (step === writtenStep && !replay) return;
        if (step < currentStep || replay) {
          driver.restart();
          currentStep = 0;
          births = new WeakMap();
          rememberBirths();
        }
        while (currentStep < step) {
          // Emitters allocate before integration retires old particles.
          // A full pool can therefore look one slot short after the step,
          // losing births on a seek into a burst that grew the live pool.
          const { count: active, born } = driver.pool;
          driver.advance(1 / hz);
          currentStep++;
          if (active + (driver.pool.born - born) >= capacity && capacity < 32768) {
            capacity *= 2;
            driver = start();
            roots = [driver];
            currentStep = 0;
            births = new WeakMap();
          }
          rememberBirths();
        }
        let count = 0;
        for (const [layer, { emitter, path }] of emitters.entries()) {
          const sources = path ? driver.sources(path) : roots;
          const ends = trailEnds[layer];
          if (ends) ends.length = 0;
          const shift = paletteShifts[layer];
          if (shift) {
            [shift[0], shift[1]] = layers[layer].palette!.shift;
            sourcesScrollInto(emitter, sources, shift);
          }
          const billboard = facesTheCamera(emitter);
          for (const source of sources) {
            const first = count;
            const pool = source.pool,
              ctx = frameOf(source, emitter);
            // Pool compaction moves the last live particle into an expired slot.
            // These paths join successive births, independent of pool slot order.
            const ordered = !!emitter.trail;
            if (ordered) {
              trailSlots.length = 0;
              for (let i = 0; i < pool.count; i++)
                if (pool.emitter[i] === emitter.index) trailSlots.push(i);
              trailSlots.sort((a, b) => pool.birthTime[a] - pool.birthTime[b] || pool.serial[a] - pool.serial[b]);
            }
            const slots = ordered ? trailSlots.length : pool.count;
            for (let slot = 0; slot < slots; slot++) {
              const i = ordered ? trailSlots[slot] : slot;
              if (pool.emitter[i] !== emitter.index) continue;
              if (count * width === rows.length) {
                const next = new Float32Array(rows.length * 2);
                next.set(rows);
                rows = next;
                if (binding) {
                  const previous = binding.lifetimes;
                  binding.lifetimes = new Float32Array(previous.length * 2);
                  binding.lifetimes.set(previous);
                }
                if (socketMotion) {
                  const previous = socketMotion.displacement;
                  socketMotion.displacement = new Float32Array(previous.length * 2);
                  socketMotion.displacement.set(previous);
                }
                if (withOffsets.length) {
                  const nextBirths = new Float32Array(
                    birthPositions.length * 2,
                  );
                  nextBirths.set(birthPositions);
                  birthPositions = nextBirths;
                }
              }
              if (sizeRules?.[layer]?.offset)
                birthPositions.set(
                  births.get(source)!.get(pool.serial[i])!,
                  count * 3,
                );
              const at = count++ * width;
              if (binding && weights[layer]) binding.lifetimes[count - 1] = pool.lifetime[i];
              const now = source.time,
                birth = pool.birthTime[i],
                life = age01(pool, i, now);
              appearance(pool, i, emitter, now, app);
              drawnPlaceInto(pool, i, ctx, pose);
              if (socketMotion && emitter.localOrientation && layers[layer].bind === 0) {
                const delta = socketMotion.displacement, at3 = (count - 1) * 3;
                const lifetime = pool.lifetime[i];
                delta.fill(0, at3, at3 + 3);
                if (Number.isFinite(lifetime)) {
                  integratedInto(emitter.worldAcceleration, life, 2, delta, at3);
                  delta[at3] *= -lifetime * lifetime;
                  delta[at3 + 1] *= lifetime * lifetime;
                  delta[at3 + 2] *= lifetime * lifetime;
                }
              }
              if (emitter.directionOriented && billboard)
                travelBasisInto(pool, i, basis);
              else particleBasisInto(pool, i, emitter, ctx, basis);
              mirrorInto(basis, 0, mirror, 0);
              rows[at] = pool.serial[i];
              xyz[0] = -pose.place[0];
              xyz[1] = pose.place[1];
              xyz[2] = pose.place[2];
              if (distanceAt) {
                const { bind, worldAligned } = layers[layer];
                // Remove the displacement already integrated on the straight
                // simulation rig before carrying the particle along the host.
                const travelled = weights[layer] ? distanceAt(birth) + pool.bound[i * 3 + 2] :
                  distanceAt(birth) * (1 - bind) + distanceAt(now) * bind;
                localMissilePose(xyz, mirror, travelled, hostDistance !== undefined || worldAligned);
              }
              rows.set(xyz, at + 1);
              const stretch = stretchOf(pool, i, emitter);
              let rotation = (-spinOf(pool, i, emitter) * Math.PI) / 180;
              if (emitter.projection) {
                footprintInto(emitter, pool, i, app.scale, basis, footprint);
                app.scale.set([footprint.halfWidth, 1, footprint.halfHeight]);
                modulateInto(emitter, app.color, app.color);
                rotation = footprint.turn;
              }
              rows[at + 4] = app.scale[0] * (billboard ? 1 : stretch);
              rows[at + 5] = app.scale[1] * (billboard ? stretch : 1);
              rows[at + 6] = app.scale[2];
              rows.set(app.color, at + 7);
              rows[at + 11] = rotation;
              rows.set(mirror, at + 12);
              for (let channel = 0; channel < 2; channel++) {
                const map = channel ? emitter.multUv : emitter.uv;
                const dest = at + 21 + channel * 7;
                if (!map) {
                  rows.set(unchangedUV, dest);
                  continue;
                }
                uvTransformInto(
                  pool,
                  i,
                  map,
                  channel,
                  now - birth,
                  life,
                  now,
                  uv,
                );
                rows[dest] = uv.turn;
                rows[dest + 1] = uv.scaleU;
                rows[dest + 2] = uv.scaleV;
                const period = map.addressMode === ADDRESS_MODE.wrap ? 1 :
                  map.addressMode === ADDRESS_MODE.mirror ? 2 : 0;
                if (ordered && slot > 0 && period) {
                  uv.offsetU = continuousOffset(uv.offsetU, rows[dest + 3 - width], period);
                  uv.offsetV = continuousOffset(uv.offsetV, rows[dest + 4 - width], period);
                }
                rows[dest + 3] = uv.offsetU;
                rows[dest + 4] = uv.offsetV;
                rows[dest + 5] = uv.cellU;
                rows[dest + 6] = uv.cellV;
              }
              colorLookupInto(emitter, pool, i, life, lookup, 0);
              rows.set(lookup, at + 35);
              rows[at + 37] = erosionDrive(pool, i, emitter, now);
              rows[at + 38] = birth;
              rows[at + 39] = pool.odometer[i];
            }
            if (ends && count > first) ends.push(count);
          }
          offsets[layer + 1] = count;
        }
        writtenStep = step;
      },
    };
  };
}
