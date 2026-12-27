import { secondsAt } from "../battle/time.ts";
// Hits use a stable body centre. Shield shells can follow the posed rig or its resting socket.
import type { Object3D, Vector3 } from "three";
import type { Frame, Unit } from "../battle/frame";
import battleRules from "../../../content/battle_rules.json" with { type: "json" };
import { estimatedBodyHeight, flightElevation } from "./model-height";
import { profileFor } from "../motion/index";
import { airborneCenterHeight, airborneGroundHeight } from "../battle/projection";

const { gnar, jayce, ranged_minion, siege_minion } = battleRules;

const bodySockets = {
  head: ["C_Buffbone_Glb_Head_Loc", "Buffbone_Glb_Head_Loc", "Head"],
};
export type BodyAnchor = "center" | "dynamicCenter" | "shieldRest" | "head" | "modelBase" | "baseOrigin";
type TargetAnchor = BodyAnchor | "ground";
export type ModelPoint = (id: number, slot: BodyAnchor, out: Vector3) => Vector3 | undefined;
export type TargetPoint = (target: Unit, slot: TargetAnchor, out: Vector3) => Vector3;

export function anchorBone(slot: keyof typeof bodySockets, lookup: (name: string) => Object3D | undefined) {
  for (const name of bodySockets[slot]) {
    const node = lookup(name);
    if (node) return node;
  }
}

// The plane belongs to the combat event. Its XZ never inherits animated bone offsets.
export function resolveTargetPoint(target: Unit, slot: TargetAnchor, map: Frame["map"], seat: number,
  modelPoint: ModelPoint | undefined, out: Vector3) {
  const plane = slot === "ground";
  if (!plane && modelPoint?.(target.id, slot, out)) return out;
  const sign = seat ? -1 : 1;
  let y = target.air && !plane ? airborneCenterHeight : 0;
  if (target.air && !plane && slot !== "baseOrigin") {
    const halfHeight = estimatedBodyHeight(target.radius) / 2;
    const base = flightElevation(halfHeight, 0, 1, profileFor(target)?.asset);
    y = slot === "modelBase" ? base : base + halfHeight + (slot === "head" ? target.radius * .7 : 0);
  } else if (slot === "modelBase") y = 0;
  else if (!plane && slot !== "baseOrigin") {
    y += target.radius;
    if (slot === "head") y += target.radius * 0.7;
  }
  return out.set(sign * (target.x - map.width / 2), y, sign * (target.y - map.height / 2));
}

// These one-shot systems use the event's XZ even if the victim moves or disappears.
const airborneGroundEffects = new Set([
  "mega_inferno_bomb/hit",
  "stellar_convergence/execute",
  "lightning_spells/electrocute",
  "baron/siege_hit",
  "jinx/rocket_hit",
  "jinx/rocket_ground",
]);
export function eventHeight(system: string, air?: boolean) {
  return air && airborneGroundEffects.has(system) ? airborneGroundHeight : 0;
}

export function projectBattlePoint(p: Vector3, map: Frame["map"]) {
  return {
    x: p.x + map.width / 2,
    y: p.z + map.height / 2 - p.y * Math.sqrt(1 - map.projection ** 2) / map.projection,
  };
}

// Blend socket offsets onto the host path so a tracking shot can curve as its target moves.
const releaseSpeeds: Partial<Record<string, number>> = {
  evolution_turret: battleRules.evolution_turret.projectile_speed,
  apex_turret: battleRules.apex_turret.projectile_speed,
  gnar: gnar.projectile_speed, jayce: jayce.projectile_speed,
  ranged_minion: ranged_minion.projectile_speed, siege_minion: siege_minion.projectile_speed,
};
export function homingPosition(s: Frame["shots"][number], target: Pick<Unit, "x" | "y">, aim: Vector3,
  muzzle: Vector3 | undefined, height: number, tick: number, map: Frame["map"], seat: number, out: Vector3) {
  // In the hit interval, interpolate once from the previous rendered position to the body centre.
  const pos = s.contact?.from ?? s.position;
  const sampleTick = s.contact?.tick ?? tick;
  const dx = pos.x - s.origin.x, dz = pos.y - s.origin.y;
  const distance = Math.hypot(dx, dz), remaining = Math.hypot(target.x - pos.x, target.y - pos.y);
  const speed = releaseSpeeds[s.sourceKind];
  if (remaining < 0.001) return out.copy(aim);
  const travel = speed === undefined ? distance : Math.min(distance, secondsAt(Math.max(0, sampleTick - s.born)) * speed);
  const fraction = travel / Math.max(1, travel + remaining), hand = 1 - fraction;
  const offset = distance > 0 ? (1 - travel / distance) * hand : 0;
  const sign = seat ? -1 : 1;
  const x = sign * (s.origin.x - map.width / 2), z = sign * (s.origin.y - map.height / 2);
  out.set(
    x + sign * dx * (1 - offset) + ((muzzle?.x ?? x) - x) * hand + (aim.x - sign * (target.x - map.width / 2)) * fraction,
    (muzzle?.y ?? height) * hand + aim.y * fraction,
    z + sign * dz * (1 - offset) + ((muzzle?.z ?? z) - z) * hand + (aim.z - sign * (target.y - map.height / 2)) * fraction,
  );
  // The first host sample has already moved. Shots without a speed correction
  // start at the release socket too, then join the published path.
  if (muzzle && speed === undefined && (!s.volley || s.sourceKind === "ashe" || s.sourceKind === "jinx"))
    out.lerp(muzzle, Math.max(0, 1 - (sampleTick - s.born) / 2));
  if (s.contact) {
    const { offset, fraction } = s.contact;
    out.lerp(aim, fraction);
    if (offset) {
      out.x += sign * offset.x * fraction;
      out.z += sign * offset.y * fraction;
    }
  }
  return out;
}
