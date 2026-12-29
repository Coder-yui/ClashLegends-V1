import type { Point } from "../battle/presentation";
import type { Unit } from "../battle/frame";
import rules from "../../../content/battle_rules.json" with { type: "json" };
import deployment from "../../../content/deployment_frames.json" with { type: "json" };
import type { Quaternion, Vector3 } from "three";
import type { FlightPath } from "../effects/particles/index";

// Skin0 TurretAttack1 raises the explosion on the channel joint at frame 23.
// Frame 24 hides the source mesh below the field.
export const voidImpact = { socket: "Buffbone_Glb_Channel_Loc", seconds: 23 / 30 };
export const voidEmpowerment = { system: "void_spawn/empowerment", socket: "Horn" };

const burstGrowth = rules.void_spawn_single.active_skills.find(s => s.kind === "sacrifice_empower")!.body_scale_multiplier;
// Rebuild a birth even after the unit has grown again or cast its own skill.
export function voidBirthGrowth(u: Unit) {
  return u.visual?.voidGateOrigin && u.visual.voidEmpowerStart === u.deployStart ? burstGrowth : 1;
}

// SpawnSplat is a detached event on the overhead socket. The ground emitters
// already subtract 130 particle units from this origin.
export const voidBirth = {
  clip: "VoidSpawn_Spawn_anm", socket: "C_Buffbone_Glb_Overhead_Loc",
  ground: "Buffbone_Glb_Ground_Loc", seconds: 18 / deployment.fps,
  duration: deployment.endFrame.void_spawn / deployment.fps,
};

// The authored splash has two ground rings with the same displacement, even
// though the creature bounces forward. Sample each footprint on the same path
// as the chest trail, including the gate correction. Keep one detached system.
export function voidSplatOffsets(ground: FlightPath, origin: Vector3, rotation: Quaternion, scale: number, growth = 1) {
  const inverse = rotation.clone().invert();
  const scratch = rotation.clone();
  function footprint(frame: number) {
    const point = origin.clone();
    ground.pose(frame / 30, point, scratch);
    // The overhead socket rises with a larger body, but particle sizes stay
    // fixed. Extend the authored drop to keep the rings on the ground.
    return point.sub(origin).setY(0).applyQuaternion(inverse).divideScalar(scale).setY(-130 * (growth - 1));
  }
  // First ankle contact and the low pose after the bounce, in Spawn.anm.
  const first = footprint(21), second = footprint(29);
  // Rebase only the planar emitter centres (X already mirrored on import).
  // DustCloud stays 15 units behind Basic1. Clumps keeps its lateral scatter.
  const puff = first.clone().sub({ x: 0, y: 0, z: 75 });
  const ring = { x: 15, y: 0, z: -55 };
  return {
    DustCloud: puff, Basic1: puff, Clumps: first,
    GroundDust1: first.clone().sub(ring), GroundDust2: second.sub(ring),
  };
}

// Align the first Thorax sample with the gate in the field plane only.
// Smoothly remove this offset by the end of the authored jump, keeping its Y curve.
export function gateExit(gate: Point, landing: Point, first: Vector3, scale: number, progress: number) {
  const dx = landing.x - gate.x, dy = landing.y - gate.y;
  const length = Math.hypot(dx, dy);
  if (!length) return;
  const facing = { x: dx / length, y: dy / length };
  const p = Math.min(1, Math.max(0, progress));
  const remaining = 1 - p * p * (3 - 2 * p);
  return {
    facing,
    x: landing.x - remaining * (dx + scale * (first.x * facing.y + first.z * facing.x)),
    y: landing.y - remaining * (dy + scale * (first.z * facing.y - first.x * facing.x)),
  };
}
