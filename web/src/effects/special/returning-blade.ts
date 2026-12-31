import { Quaternion, Vector3 } from "three";
import rules from "../../../../content/battle_rules.json" with { type: "json" };
import type { Point } from "../../battle/presentation";
import { ticksPerSecond } from "../../battle/time";
import type { EffectFrame } from "../frame";
import type { EffectScene } from "../scene";
import type { FlightPath } from "../particles/index";
import { alignStraightShot, missiles } from "../bindings/units";
import { emissionTail } from "../size/calibration";
import { aimMissile } from "./weapon-flights";

const { returning_attack_distance: distance, projectile_speed: speed } = rules.sivir;
const step = speed / ticksPerSecond;
const strides = Math.ceil(distance / step);
// The host advances on release. On the turn step the new emitter is
// already at the far end, but does not take its first stride until T+1.
export const bladeTurnTicks = strides - 1;

// Both Q systems offset the blade, spark and shadow along local Y.
// Place the emitter so the blade's centre follows the collision path.
function bladePivot(rotation: Quaternion, returning: boolean) {
  return new Vector3(0, (returning ? -75 : 75) * missiles.sivir.scale, 0).applyQuaternion(rotation);
}

export function bladeFlight(origin: Vector3, grip: Vector3, axis: Vector3, returning: boolean): FlightPath {
  const orientation = aimMissile(returning ? axis.clone().negate() : axis, new Quaternion(), true);
  const offset = bladePivot(orientation, returning);
  return {
    seconds: (returning ? strides : bladeTurnTicks) / ticksPerSecond,
    pose(age, p, q) {
      const t = Math.min(this.seconds, Math.max(age, 0)) * ticksPerSecond;
      const travel = returning ? Math.max(0, distance - step * t) : Math.min(distance, step * (1 + t));
      p.copy(origin).addScaledVector(axis, travel).setY(grip.y);
      if (!returning) alignStraightShot(p, grip, "sivir", false, t, origin);
      p.add(offset);
      q.copy(orientation);
    },
  };
}

export function renderBlade(scene: EffectScene, { frame, tick, launches }: EffectFrame,
  shot: EffectFrame["frame"]["shots"][number], stopped?: number) {
  const key = "shot/" + shot.id;
  const turn = shot.born + bladeTurnTicks;
  const grip = launches.get(shot.id)?.world;
  if (!grip || !shot.direction) return;
  const sign = scene.seat ? -1 : 1;
  const world = (p: Point) => new Vector3(sign * (p.x - frame.map.width / 2), grip.y,
    sign * (p.y - frame.map.height / 2));
  const origin = world(shot.origin);
  const path = frame.presentation.shotPaths?.[shot.id];
  const first = path?.[0];
  const forward = first && first[0] === shot.born ? world(first[1]).sub(origin).normalize() :
    tick < turn + 1 || !shot.releaseFacing ?
      new Vector3(sign * shot.direction.x, 0, sign * shot.direction.y) :
      new Vector3(sign * shot.releaseFacing.x, 0, sign * shot.releaseFacing.y);
  const { system, scale } = missiles.sivir;
  if (tick < turn + ticksPerSecond * emissionTail(system)) {
    const out = scene.place(key, system, shot.born, scale, shot.origin, shot.direction,
      frame, grip.y, true, true, true);
    if (out) {
      out.shot = true;
      out.flight ??= bladeFlight(origin, grip, forward, false);
      out.flight.pose((tick - shot.born) / ticksPerSecond, out.position, out.rotation);
      if (tick >= turn) out.cutoff = out.flight.seconds;
      else if (scene.tracks.has(system)) scene.shots.add(shot.id);
    }
  }
  if (tick < turn) return;
  const name = "sivir/return";
  if (stopped !== undefined && (tick >= stopped + ticksPerSecond * emissionTail(name) ||
      scene.instances.has(key + "/return"))) return;
  const back = scene.place(key + "/return", name, turn, scale, shot.position, shot.direction,
    frame, grip.y, true, true, true);
  if (!back) return;
  back.shot = true;
  // A knockback can move the owner mid-flight. Use the public samples
  // for the return, including the heading of each historical segment.
  if (!back.actor && path) {
    let last: Vector3 | undefined;
    back.trailStart = [];
    for (const [at, point] of path) {
      if (at < turn || at >= tick) continue;
      const position = world(point);
      const aim = last ? position.clone().sub(last) : forward.clone().negate();
      const orientation = aimMissile(aim, new Quaternion(), true);
      back.trailStart.push({ age: (at - turn) / ticksPerSecond,
        position: position.clone().add(bladePivot(orientation, true)), orientation });
      last = position;
    }
    if (stopped !== undefined && back.trailStart.length)
      back.rotation.copy(back.trailStart.at(-1)!.orientation);
  }
  if (frame.tick === turn) aimMissile(forward.clone().negate(), back.rotation, true);
  const offset = bladePivot(back.rotation, true);
  back.position.add(offset);
  if (shot.stepOrigin && !stopped && (back.actor || path?.at(-1)?.[0] !== frame.tick)) {
    // A fractional sample is provisional. Keep the whole-step origin
    // even if the last stride is held just before the catch.
    (back.trailStart ??= []).push({ age: (frame.tick - turn) / ticksPerSecond,
      position: world(shot.stepOrigin[1]).add(offset), orientation: back.rotation.clone() });
  }
  if (stopped !== undefined) {
    back.cutoff = (stopped - turn) / ticksPerSecond;
    back.seen = false;
  } else if (scene.tracks.has(name)) scene.shots.add(shot.id);
}
