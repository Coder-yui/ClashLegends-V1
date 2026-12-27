import type { Point } from "../battle/presentation";
import type { Vector3 } from "three";

// Skin0 TurretAttack1 raises the explosion on the channel joint at frame 23.
// Frame 24 hides the source mesh below the field.
export const voidImpact = { socket: "Buffbone_Glb_Channel_Loc", seconds: 23 / 30 };

// SpawnSplat is a detached event on the overhead socket. The ground emitters
// already subtract 130 particle units from this origin.
export const voidBirth = {
  clip: "VoidSpawn_Spawn_anm", socket: "C_Buffbone_Glb_Overhead_Loc", seconds: 18 / 30, duration: 34 / 30,
};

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
