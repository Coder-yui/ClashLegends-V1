// Browser entry point bundled against the pinned LTK Manager sources by the importer.
import { localMissilePose, missileMotion } from "./missile-motion";
import { readNativeModel } from "./native-model";
import { createDriver } from "@vfx/engine/simulation/driver";
import {
  appearance,
  age01,
  drawnPlace,
  drawnPlaceInto,
  erosionDrive,
  frameOf,
  particleBasisInto,
  spinOf,
  stretchOf,
  travelBasisInto,
} from "@vfx/engine/simulation/particleRead";
import { mirrorInto } from "@vfx/engine/utils/basis";
import { facesTheCamera } from "@vfx/rendering/utils/drawKind";
import { capacityOf } from "@vfx/engine/simulation/childPool";
import { drawnEmitters } from "@vfx/rendering/utils/definitions";
import { footprintInto, modulateInto } from "@vfx/rendering/utils/projection";
import { sourcesScrollInto } from "@vfx/rendering/utils/palette";
import type { Source } from "@vfx/engine/simulation/particleRead";
import { colorLookupInto } from "@vfx/rendering/utils/colorLookup";
import { uvDraw, uvTransformInto } from "@vfx/rendering/utils/uvTransform";

const width = 40;
const unchangedUV = [0, 1, 1, 0, 0, 0, 0];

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
    motion?: string;
    liveHz: number;
  },
  sizeRules?: Record<number, { offset?: number }>,
) {
  const model = readNativeModel(definition, randomBirth);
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
  const distanceAt =
    missileSpeed !== undefined
      ? (t: number) => missileSpeed * t
      : wave
        ? (t: number) => 1280 * Math.min(0.5, t)
        : undefined;
  const rig = {
    motion: distanceAt ? missileMotion(distanceAt) : { kind: "still" as const },
    height: 0,
    life: "continuous" as const,
    stopAt: wave ? 0.5 : null,
  };
  const withOffsets = emitters.flatMap((d, i) =>
    sizeRules?.[i]?.offset ? [{ ...d, layer: layers[i] }] : [],
  );
  return (seed: number) => {
    let capacity = capacityOf(model);
    function start() {
      const driver = createDriver(seed, { capacity, seekable: false });
      driver.swap(model);
      driver.steer(rig);
      return driver;
    }
    let driver = start();
    let roots = [driver];
    const offsets = new Uint32Array(emitters.length + 1);
    const paletteShifts = layers.map((l) =>
      l.palette?.animated ? [...l.palette.shift] : undefined,
    );
    let rows = new Float32Array(32 * width);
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
      for (const { path, emitter, layer } of withOffsets) {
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
                distanceAt(pool.birthTime[i]) * (1 - bind) +
                  distanceAt(source.time) * bind,
                worldAligned,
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
      paletteShifts,
      get rows() {
        return rows;
      },
      get birthPositions() {
        return birthPositions;
      },
      advanceTo(age: number) {
        const step = Math.floor(Math.max(0, age) * hz + 1e-8);
        if (step === writtenStep) return;
        if (step < currentStep) {
          driver.restart();
          currentStep = 0;
          births = new WeakMap();
          rememberBirths();
        }
        while (currentStep < step) {
          driver.advance(1 / hz);
          currentStep++;
          if (driver.pool.count >= capacity && capacity < 32768) {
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
          const shift = paletteShifts[layer];
          if (shift) {
            [shift[0], shift[1]] = layers[layer].palette!.shift;
            sourcesScrollInto(emitter, sources, shift);
          }
          const billboard = facesTheCamera(emitter);
          for (const source of sources) {
            const pool = source.pool,
              ctx = frameOf(source, emitter);
            for (let i = 0; i < pool.count; i++) {
              if (pool.emitter[i] !== emitter.index) continue;
              if (count * width === rows.length) {
                const next = new Float32Array(rows.length * 2);
                next.set(rows);
                rows = next;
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
              const now = source.time,
                birth = pool.birthTime[i],
                life = age01(pool, i, now);
              appearance(pool, i, emitter, now, app);
              drawnPlaceInto(pool, i, ctx, pose);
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
                const travelled =
                  distanceAt(birth) * (1 - bind) + distanceAt(now) * bind;
                localMissilePose(xyz, mirror, travelled, worldAligned);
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
          }
          offsets[layer + 1] = count;
        }
        writtenStep = step;
      },
    };
  };
}
