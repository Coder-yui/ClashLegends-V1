import type { Object3D, AnimationClip } from "three";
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
  socket: (name: string) => Object3D | undefined) {
  const rule = animationClipEffects(asset, clip.name);
  if (!rule) return;
  root.updateWorldMatrix(true, false);
  const origin = root.matrixWorld.clone();
  return rule.events.flatMap((mark, index) => {
    const node = mark.bone ? socket(mark.bone) : root;
    if (!node) return [];
    const curve = entrancePath(clip, root, node, (_, matrix) => {
      matrix.copy(origin);
      // The unbound ground projection uses the world origin. The airborne
      // model's negative correction belongs to the skinned body and sockets.
      if (!mark.bone && mark.system === "aurelionsol/death") matrix.elements[13] = 0;
    });
    const first = (mark.frame ?? 0) / rule.fps;
    const last = mark.endFrame !== undefined ? mark.endFrame / rule.fps :
      mark.finish ? first + systems[mark.system].duration : clip.duration;
    const flight: FlightPath = {
      seconds: Math.max(0, Math.min(clip.duration, last) - first),
      pose(age, position, orientation) { curve.pose(age + first, position, orientation); },
    };
    return [{ index, mark, first, last, flight }];
  });
}

export function deathBinding(unit: Unit, asset: string, start: number, ticks: number,
  clip: AnimationClip, root: Object3D, body: EffectBody, socket: (name: string) => Object3D | undefined) {
  const tracks = deathTracks(asset, clip, root, socket);
  if (!tracks) return;
  const secondsPerTick = clip.duration / ticks;
  let until = start + ticks;
  const events = tracks.map(track => {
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
    for (const { key, mark, first, last, flight } of events) {
      if (time < first || time >= last) continue;
      const entry = scene.place(key, mark.system, start, worldPerParticleUnit,
        unit, unit.facing, input.frame, 0, true, true);
      if (!entry) continue;
      entry.sampleAge = time - first;
      entry.flight = flight;
      entry.sizeBody = body;
      entry.owner = unit.id;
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
