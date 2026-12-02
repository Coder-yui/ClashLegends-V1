// A binding names the visible part. Each model resolves it in its current pose.
import type { Object3D, Vector3 } from "three";
import type { Frame, Unit } from "./battle-field";
import { gnar, jayce } from "../../content/battle_rules.json";
import { airborneBaseHeight, airborneHeight } from "./battle-geometry";
import { estimatedBodyHeight } from "./effect-size";

const chest = ["C_Buffbone_Glb_Chest_Loc", "Buffbone_Glb_Chest_Loc", "Spine2", "Chest", "Spine1", "Spine"];
const bodySockets = {
  chest,
  center: ["C_Buffbone_Glb_Center_Loc", ...chest],
  restCenter: ["shieldRestCenter", "C_Buffbone_Glb_Center_Loc", ...chest],
  head: ["C_Buffbone_Glb_Head_Loc", "Buffbone_Glb_Head_Loc", "Head"],
  root: ["Root"],
};
export type BodyAnchor = keyof typeof bodySockets | "modelBase";
const airPlaneHeights = { ground: 0, targetBase: airborneBaseHeight, targetPlane: airborneHeight };
type PlaneAnchor = keyof typeof airPlaneHeights;
export type TargetAnchor = BodyAnchor | PlaneAnchor;
export type ModelPoint = (id: number, slot: BodyAnchor, out: Vector3) => Vector3 | undefined;
export type TargetPoint = (target: Unit, slot: TargetAnchor, out: Vector3) => Vector3;

export function anchorBone(slot: keyof typeof bodySockets, lookup: (name: string) => Object3D | undefined) {
  for (const name of bodySockets[slot]) {
    const node = lookup(name);
    if (node) return node;
  }
}

export function targetPlaneHeight(air?: boolean, plane: PlaneAnchor = "targetPlane") {
  return air ? airPlaneHeights[plane] : 0;
}

// The plane belongs to the combat event. Its XZ never inherits animated bone offsets.
export function resolveTargetPoint(target: Unit, slot: TargetAnchor, map: Frame["map"], seat: number,
  modelPoint: ModelPoint | undefined, out: Vector3) {
  const plane = slot === "ground" || slot === "targetPlane" || slot === "targetBase";
  if (!plane && modelPoint?.(target.id, slot, out)) return out;
  const sign = seat ? -1 : 1;
  let y = targetPlaneHeight(target.air, plane ? slot : "targetPlane");
  if (slot === "modelBase") y = Math.max(0, y - estimatedBodyHeight(target.radius) / 2);
  else if (!plane && slot !== "root") {
    if (!target.air) y += target.radius;
    if (slot === "head") y += target.radius * 0.7;
  }
  return out.set(sign * (target.x - map.width / 2), y, sign * (target.y - map.height / 2));
}

// Particle origins with a native vertical offset need the opposite translation
// before playback. Their visible centre still coincides with the selected part.
export const targetEffects: Record<string, { slot: BodyAnchor; nativeY?: number }> = {
  "solar_flare/mark": { slot: "chest" },
  "solar_flare/consume": { slot: "chest" },
  "medium_lightning/shield": { slot: "center" },
  "sivir/shield": { slot: "restCenter", nativeY: 85 },
  "sivir/shield_impact": { slot: "restCenter", nativeY: 85 },
  "pool_of_reflection/shield": { slot: "center", nativeY: 118 },
  "pool_of_reflection/break": { slot: "center", nativeY: 118 },
};

// These one-shot systems use the event's XZ even if the victim moves or disappears.
const eventPlanes: Partial<Record<string, PlaneAnchor>> = {
  "stellar_convergence/execute": "ground",
  "lightning_spells/electrocute": "targetPlane",
  "severing_bolt/hit": "targetPlane",
  "jinx/rocket_hit": "targetBase",
  "jinx/rocket_ground": "targetBase",
};
export function eventHeight(system: string, air?: boolean) {
  return targetPlaneHeight(air, eventPlanes[system] ?? "ground");
}

export function projectBattlePoint(p: Vector3, map: Frame["map"]) {
  return {
    x: p.x + map.width / 2,
    y: p.z + map.height / 2 - p.y * Math.sqrt(1 - map.projection ** 2) / map.projection,
  };
}

// Blend socket offsets onto the host path so a tracking shot can curve as its target moves.
export function homingPosition(s: Frame["shots"][number], target: Unit, aim: Vector3,
  muzzle: Vector3 | undefined, height: number, tick: number, map: Frame["map"], seat: number, out: Vector3) {
  const dx = s.position.x - s.origin.x, dz = s.position.y - s.origin.y;
  const distance = Math.hypot(dx, dz), remaining = Math.hypot(target.x - s.position.x, target.y - s.position.y);
  if (remaining < 0.001) return out.copy(aim);
  const speed = s.sourceKind === "gnar" ? gnar.projectile_speed : s.sourceKind === "jayce" ? jayce.projectile_speed : undefined;
  const travel = speed === undefined ? distance : Math.min(distance, Math.max(0, tick - s.born) * speed / 20);
  const fraction = travel / Math.max(1, travel + remaining), hand = 1 - fraction;
  const offset = distance > 0 ? (1 - travel / distance) * hand : 0;
  const sign = seat ? -1 : 1;
  const x = sign * (s.origin.x - map.width / 2), z = sign * (s.origin.y - map.height / 2);
  out.set(
    x + sign * dx * (1 - offset) + ((muzzle?.x ?? x) - x) * hand + (aim.x - sign * (target.x - map.width / 2)) * fraction,
    (muzzle?.y ?? height) * hand + aim.y * fraction,
    z + sign * dz * (1 - offset) + ((muzzle?.z ?? z) - z) * hand + (aim.z - sign * (target.y - map.height / 2)) * fraction,
  );
  if (muzzle && (s.sourceKind === "ashe" || s.sourceKind === "jinx"))
    out.lerp(muzzle, Math.max(0, 1 - (tick - s.born) / 2));
  if (s.contactApproach) out.lerp(aim, s.contactApproach);
  return out;
}
