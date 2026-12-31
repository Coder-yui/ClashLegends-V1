import { tapRange } from "../effects/bindings/pantheon";
import data from "../../../content/battle_rules.json" with { type: "json" };
import artScales from "../model-art-scales.json" with { type: "json" };
import {
  castBindings,
  missile,
  phaseEffects,
} from "../effects/bindings/units";
import {
  apexBeamScale, fixedEffectScale, ownerScale, ruleEffectScale, haymakerWidthScale,
  gnarMegaScale,
  haymakerNearEdge,
  haymakerScale,
  nativeAreaRadius,
  phaseScales,
} from "../effects/size/calibration";
import { sizePolicy } from "../effects/size/policy";
import { rigProfile, rigScales } from "./effect-rig";
import type { PreviewFlight } from "../effects/particles/index";
import type { EffectRange } from "./effect-range";

type Skill = {
  id?: string;
  kind?: string;
  radius?: number;
  radius_from_attack_range?: boolean;
  shape?: string;
  length?: number;
  width?: number;
  from_center?: boolean;
  near_width?: number;
  far_width?: number;
  center_width?: number;
  arc_degrees?: number;
  projectile_count?: number;
  projectile_collision_radius?: number;
  projectile_spawn_offset?: number;
  projectile_flight_duration?: number;
  charge_impact_radius?: number;
};
type Card = { type: string; radius?: number; range?: number; active_skills?: Skill[] };
const cards: Record<string, Card> = data;

type XZ = [number, number];
export type Contour = { points: XZ[]; center?: boolean };

// Both semicircles are part of the swept collision body (unobstructed path).
function capsule(length: number, radius: number): XZ[] {
  const points: XZ[] = [];
  for (const end of [true, false]) {
    for (let i = 0; i <= 32; i++) {
      const angle = Math.PI * (i / 32 + (end ? 0 : 1));
      points.push([
        Math.cos(angle) * radius,
        (end ? length : 0) + Math.sin(angle) * radius,
      ]);
    }
  }
  return points;
}

function strip(near: number, far: number, length: number): XZ[] {
  return [
    [-near / 2, 0],
    [near / 2, 0],
    [far / 2, length],
    [-far / 2, length],
  ];
}

function fan(length: number, halfAngle: number, clip?: number): XZ[] {
  // Intersect the fan with the constant-width center strip for Gwen's bonus hits.
  const arc = Math.min(
    halfAngle,
    clip === undefined ? halfAngle : Math.asin(Math.min(1, clip / length)),
  );
  const points: XZ[] = [[0, 0]];
  const corner =
    clip !== undefined && arc < halfAngle
      ? clip / Math.tan(halfAngle)
      : undefined;
  if (corner !== undefined) points.push([-clip!, corner]);
  for (let i = 0; i <= 96; i++) {
    const angle = arc * ((2 * i) / 96 - 1);
    points.push([length * Math.sin(angle), length * Math.cos(angle)]);
  }
  if (corner !== undefined) points.push([clip!, corner]);
  return points;
}

// Phase-bound particles that do not come from the cast table. Match by skill ID
// so the other ability on a multi-skill card cannot supply its radius.
export const skillRangePhases: Record<string, readonly string[]> = {
  "gnar.rage-burst": ["gnar/wallop_cracks"],
  "sett.haymaker": ["sett/warning", "sett/min", "sett/max", "sett/cast_body"],
  "gwen.hallowed-mist": ["gwen_tristana/mist"],
  "jack_in_the_box.fright": ["jack_in_the_box/aoe"],
  "jayce.hyper-charge-lightning-field": ["jayce/field"],
  "jax.counter-strike": ["jax/cas"],
  "ornn.searing-charge": ["ornn/impact"],
  "malphite.ground-slam": ["malphite/aoe"],
  "kassadin.riftwalk": ["kassadin/appear"],
  "sion.soul-furnace": ["sion_w/Nova"],
  "xin.audacious-charge": ["xin_dash/hit"],
  "pantheon.comet-spear": Object.keys(tapRange),
};

export function unitSkillRange(
  kind: string,
  system: string,
): EffectRange | undefined {
  const card = cards[kind];
  if (!card?.active_skills) return;
  if (kind === "apex_turret" && system === "heimerdinger/charged") {
    const { length, width, projectile_speed } = data.apex_turret.active_skills[0];
    const scale = apexBeamScale, span = width / scale;
    return {
      label: `穿透激光 · 矩形 ${length} × ${width}`, scale,
      contours: [{ points: strip(span, span, length / scale) }],
      flight: { x: 0, z: 0, angle: 0, distance: length / scale, seconds: length / projectile_speed },
    };
  }
  if (system === "sona/heal_self") {
    const r = data.sona.heal_aura_radius;
    return { label: `治疗半径 ${r}`, scale: ruleEffectScale[system], radius: r / ruleEffectScale[system] };
  }
  if (system === "powder_keg/explosion" || system.startsWith("powder_keg/warning_")) {
    const r = data.powder_keg.death_burst_radius;
    return { label: `爆炸半径 ${r}`, scale: ruleEffectScale[system], radius: r / ruleEffectScale[system] };
  }
  for (const skill of card.active_skills) {
    if (!skill.id) continue;
    const cast = castBindings(skill.id, kind).find((b) => b.system === system);
    let shot;
    const selected = new Set<number>();
    if (skill.kind === "frontal" && skill.projectile_flight_duration) {
      for (let i = 0; i < (skill.projectile_count ?? 1); i++) {
        const binding = missile({
          sourceKind: kind,
          volley: true,
          action: system === "corki/big_rocket" ? "active_big" : undefined,
          id: i,
          group: 0,
        });
        if (binding?.system === system) {
          shot = binding;
          selected.add(i);
        }
      }
    }
    const phase =
      skillRangePhases[skill.id]?.includes(system) ||
      (skill.id === "kayn.reaping-slash" &&
        phaseEffects[kind]?.["active:spin"] === system);
    if (!cast && !shot && !phase) continue;

    const profile = sizePolicy(system) === "rig" ? rigProfile(system, kind, [], 0) : undefined;
    let scale =
      ruleEffectScale[system] ?? ownerScale[system] ?? fixedEffectScale[system] ??
      (profile ? rigScales[profile.asset] * profile.scale : undefined) ??
      cast?.scale ??
      shot?.scale ??
      phaseScales[system] ??
      0.4;
    const tap = tapRange[system];
    if (tap) scale = tap.scale;
    if (kind === "gnar") scale = gnarMegaScale;
    const forward = system === "gnar/wallop_cracks" ? -1 : 1;
    let z = skill.from_center ? 0 : (card.radius ?? 0) / scale;
    if (kind === "sett") {
      const body = system === "sett/cast_body";
      scale = body ? artScales.sett * 40 : haymakerScale;
      z = body ? data.sett.radius / scale : haymakerNearEdge;
    }
    const length = skill.length ?? 0;
    const width = skill.near_width ?? skill.width ?? 0;
    const contours: Contour[] = [];
    let label: string;
    const rays: PreviewFlight[] = [];
    if (length && skill.projectile_flight_duration) {
      // impact.rs creates independent swept discs; the space between arrows is safe.
      const count = skill.projectile_count ?? 1;
      const radius = skill.projectile_collision_radius!;
      const start = skill.projectile_spawn_offset ?? card.radius ?? 0;
      z = 0;
      for (let i = 0; i < count; i++) {
        const angle =
          count === 1
            ? 0
            : ((0.5 - i / (count - 1)) *
                (skill.arc_degrees ?? 0) *
                Math.PI) /
              180;
        const sin = Math.sin(angle),
          cos = Math.cos(angle);
        const sx =
          skill.projectile_spawn_offset === undefined ? start * sin : 0;
        const sz =
          skill.projectile_spawn_offset === undefined ? start * cos : start;
        contours.push({
          points: capsule(length, radius).map(([px, pz]) => [
            sx + px * cos + pz * sin,
            sz - px * sin + pz * cos,
          ]),
        });
        if (selected.has(i))
          rays.push({
            x: sx / scale,
            z: sz / scale,
            angle,
            distance: length / scale,
            seconds: skill.projectile_flight_duration,
          });
      }
      label = `${count} 道弹道 · 宽 ${2 * radius} · 射程 ${length}`;
    } else if (
      length &&
      (skill.kind === "frontal" || skill.kind === "dual_form")
    ) {
      const center = skill.center_width;
      if (skill.shape === "fan") {
        const degrees = skill.arc_degrees!;
        const half = (degrees * Math.PI) / 360;
        contours.push({ points: fan(length, half) });
        if (center)
          contours.push({
            points: fan(length, half, center / 2),
            center: true,
          });
        label = `扇形 ${degrees}° · 半径 ${length}`;
      } else {
        const far = skill.far_width ?? width;
        contours.push({ points: strip(width, far, length) });
        if (center)
          contours.push({
            points: strip(center, center, length),
            center: true,
          });
        label =
          (width === far ? `宽 ${width}` : `近宽 ${width} · 远宽 ${far}`) +
          ` · 长 ${length}`;
      }
      if (center) label += ` · 中心宽 ${center}`;
    } else if (
      cast &&
      width &&
      (skill.kind === "dash_strike" || skill.kind === "terrain_charge")
    ) {
      z = 0;
      contours.push({ points: capsule(length, width / 2) });
      label = `冲刺宽 ${width} · 最远 ${length}`;
    } else {
      let r = skill.radius;
      if (skill.kind === "area_shield" && r) r += card.radius ?? 0;
      if (skill.radius_from_attack_range)
        r = (card.range ?? 0) + (card.radius ?? 0);
      if (system === "xin_dash/hit") r = skill.charge_impact_radius;
      if (system === "gwen_tristana/mist" && r)
        scale = r / nativeAreaRadius.gwenMist;
      if (
        !r ||
        (!phase &&
          ![
            "continuous_area",
            "nova",
            "area_shield",
            "counter_strike",
          ].includes(skill.kind ?? ""))
      )
        continue;
      return { label: `半径 ${r}`, scale, radius: r / scale };
    }
    const scaleX = kind === "sett" && system !== "sett/cast_body" ? .25 * haymakerWidthScale : scale;
    const scaleZ = scale;
    for (const contour of contours) {
      contour.points = contour.points.map(([px, pz]) => [
        px / scaleX,
        forward * (z + pz / scaleZ),
      ]);
    }
    return { label, scale, scaleX, scaleY: tap?.scaleY, contours, flight: rays[0], rays };
  }
}
