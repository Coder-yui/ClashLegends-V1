import type { Object3D, AnimationClip } from "three";
import { tombstoneBirth, wallGround, wallGroundAge } from "../../bindings/tombstone";
import { secondsAt, ticksPerSecond } from "../../battle/time.ts";
import type { Unit } from "../../battle/frame";
import { animationClipEffects } from "../bindings/animation-effects";
import type { EffectFrame } from "../frame";
import { systems, type FlightPath } from "../particles/index";
import type { EffectScene } from "../scene";
import { worldPerParticleUnit, type EffectBody } from "../size/dimensions";
import { entrancePath } from "./entrance-path";

// Shared by battle and the mounted viewer. Death has no live Unit. Keep just
// the initial placement and joint curves so detached smoke can finish.
export function deathTracks(asset: string, clip: AnimationClip, root: Object3D,
  socket: (name: string) => Object3D | undefined, ticks: number, clipEnd?: number) {
  const rule = animationClipEffects(asset, clip.name);
  if (!rule) return;
  const duration = Math.min(clip.duration, clipEnd ?? Infinity);
  const rate = asset === "tombstone" ? 1 : duration / secondsAt(ticks);
  root.updateWorldMatrix(true, false);
  const origin = root.matrixWorld.clone();
  const tracks = rule.events.flatMap((mark, index) => {
    const first = (mark.frame ?? 0) / rule.fps;
    if (first >= duration) return [];
    const node = mark.bone ? socket(mark.bone) : root;
    if (!node) return [];
    const curve = entrancePath(clip, root, node, (_, matrix) => {
      matrix.copy(origin);
      // The unbound ground projection uses the world origin. The airborne
      // model's negative correction belongs to the skinned body and sockets.
      if (!mark.bone && mark.system === "aurelionsol/death") matrix.elements[13] = 0;
    });
    // Markers and sockets use clip seconds. Only an explicit scaleTime
    // also speeds up particle simulation when the death clip is shortened.
    const clipPerParticle = mark.scaleTime ? 1 : rate;
    const last = mark.endFrame !== undefined ? mark.endFrame / rule.fps :
      mark.finish ? first + systems[mark.system].duration * clipPerParticle : duration;
    const flight: FlightPath = {
      seconds: Math.max(0, Math.min(duration, last) - first) / clipPerParticle,
      pose(age, position, orientation) {
        curve.pose(Math.min(duration, age * clipPerParticle + first), position, orientation);
      },
    };
    return [{ index, mark, first, last, flight, clipPerParticle }];
  });
  return { tracks, rate };
}

export function deathBinding(unit: Unit, asset: string, start: number, ticks: number,
  clip: AnimationClip, root: Object3D, body: EffectBody, socket: (name: string) => Object3D | undefined,
  clipEnd?: number) {
  const binding = deathTracks(asset, clip, root, socket, ticks, clipEnd);
  if (!binding) return;
  const secondsPerTick = binding.rate / ticksPerSecond;
  let until = start + ticks;
  const events = binding.tracks.map(track => {
    until = Math.max(until, start + track.last / secondsPerTick);
    const key = "death/" + unit.id + "/" + track.mark.system + "/" + track.index;
    return { ...track, key };
  });
  return { unit, start, ticks, secondsPerTick, events, until, body };
}
export type DeathBinding = NonNullable<ReturnType<typeof deathBinding>>;

export function drawDeaths(scene: EffectScene, input: EffectFrame) {
  if (!input.deaths || input.controlsOnly) return;
  for (const { unit, start, ticks, secondsPerTick, events, body } of input.deaths.values()) {
    const time = (input.tick - start) * secondsPerTick;
    const born = unit.deployStart ?? 0;
    if (unit.kind === "tombstone" && time >= 0 && time < wallGround.fade &&
        wallGroundAge(secondsAt(start - born), secondsAt((unit.readyTick ?? born) - born) || 1) >= wallGround.start) {
      const name = tombstoneBirth[Number(unit.team !== scene.seat)];
      const ground = scene.place("wall/" + unit.id, name, unit.deployStart ?? 0,
        worldPerParticleUnit, unit, unit.facing, input.frame, 0, true);
      if (ground) {
        ground.owner = unit.id;
        ground.sampleAge = wallGround.exit + time;
      }
    }
    for (const { key, mark, first, last, flight, clipPerParticle } of events) {
      if (time < first || time >= last) continue;
      const entry = scene.place(key, mark.system, start, worldPerParticleUnit,
        unit, unit.facing, input.frame, 0, true, true);
      if (!entry) continue;
      entry.sampleAge = (time - first) / clipPerParticle;
      entry.sizeBody = body;
      entry.owner = unit.id;
      if (unit.kind === "tombstone") {
        // World-anchored smoke and sparks, with two layers on the posed skin.
        entry.enemyTint = unit.team !== scene.seat;
        continue;
      }
      entry.flight = flight;
      // Placed geometry uses the final sampled bone. Earlier particle births
      // follow the same clip trajectory, also on the first paint after a seek.
      const live = input.tick < start + ticks && mark.bone && input.socket?.(unit.id, mark.bone);
      if (live) {
        live.getWorldPosition(entry.position);
        live.getWorldQuaternion(entry.rotation);
      } else flight.pose(entry.sampleAge, entry.position, entry.rotation);
    }
  }
}
