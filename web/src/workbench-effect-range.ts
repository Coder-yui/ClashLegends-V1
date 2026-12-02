import { unitSkillRange, type Contour } from "./workbench-skill-range";
import type { ArcSpell, PreviewFlight } from "./native-particles";
import data from "../../content/battle_rules.json";
import { rules, spellRadii } from "./deployment-preview";
import { spellLayers, type Spell } from "./effect-bindings";
import {
  fixedEffectScale,
  nativeAreaRadius,
  nativeLuxBeamWidth,
  phaseScales,
} from "./effect-calibration";

// The inspector renders in particle units. Keep the combat measurement alongside
// its inverse presentation scale so the label and the floor guide stay in sync.
export type EffectRange = {
  label: string;
  contours?: Contour[];
  flight?: PreviewFlight;
  arc?: { kind: ArcSpell; seconds: number; scale: number; distance: number };
  radius?: number;
  inner?: number;
  width?: number;
  length?: number;
  height?: number;
  innerFraction?: number;
  fieldRadius?: number;
  tidal?: boolean;
};

function circle(radius: number, nativeRadius: number, inner = 0): EffectRange {
  return {
    label: inner ? `外圈 ${radius} · 内圈 ${inner}` : `半径 ${radius}`,
    radius: nativeRadius,
    inner: (inner * nativeRadius) / radius,
  };
}

export function workbenchEffectRange(
  kind: string,
  system: string,
  enhanced: boolean,
): EffectRange | undefined {
  const rule = rules[kind];
  if (!rule) return;
  if (rule.type !== "spell") {
    const skill = unitSkillRange(kind, system);
    if (skill) return skill;
  }
  if (system === "pillar_of_ice/pillar") {
    const r = enhanced
      ? data.pillar_of_ice.debuff_aura_active_radius
      : data.pillar_of_ice.debuff_aura_radius;
    return { ...circle(r, r / fixedEffectScale[system]), fieldRadius: r };
  }
  if (system === "ziggs/hit") {
    const radius = enhanced
      ? data.ziggs.active_skills[0].radius
      : data.ziggs.splash_radius;
    return circle(radius, radius / phaseScales[system]);
  }
  if (system === "jinx/rocket_hit" || system === "jinx/rocket_ground") {
    const r = data.jinx.splash_radius;
    return circle(r, nativeAreaRadius.jinxRocket);
  }
  if (/^scuttle_crab\/(shrine|void_z_visionring)_(red|green)$/.test(system)) {
    const r = system.includes("void_z_")
      ? data.void_scuttle_crab.death_heal_radius
      : data.scuttle_crab.death_heal_radius;
    return circle(r, nativeAreaRadius.crabShrine);
  }
  const r = rule.active_skills?.[0]?.radius;
  if (r) {
    if (system === "hecarim/aoe")
      return circle(r, r / fixedEffectScale[system]);
    if (system === "anivia/storm")
      return circle(r, nativeAreaRadius.aniviaStorm);
    if (system.startsWith("malzahar/grasp_zone"))
      return circle(r, nativeAreaRadius.malzaharZone);
    if (system === "aftershock/native/AOE" || system === "ekko/r-Tar")
      return circle(r, r / phaseScales[system]);
    if (/^aurelionsol_r\/(strong_)?tell$/.test(system))
      return circle(r, nativeAreaRadius.fallingStarTell);
    if (/^aurelionsol_r\/(strong_)?impact$/.test(system))
      return circle(r, r / phaseScales["aurelionsol_r/impact"]);
    if (
      kind === "event_horizon" &&
      /^event_horizon\/(meteor|impact)(_red)?$/.test(system)
    )
      return circle(r, nativeAreaRadius.darkMatter);
  }
  if (rule.type !== "spell" || !rule.radius) return;
  if (system === "lightning_spells/stormsurge")
    return circle(rule.radius, nativeAreaRadius.zap);
  const origin = { x: 0, y: 0 };
  const spell: Spell = {
    key: kind,
    id: 0,
    team: 0,
    origin,
    position: origin,
    born: 0,
    impact: 20,
    end: 60,
    radius: rule.radius,
    range: rule.range,
    waveWidth: rule.wave_width,
    enhanced,
  };
  const layer = [...spellLayers(spell, 0), ...spellLayers(spell, 1)].find(
    (l) => l.system === system,
  );
  if (!layer) return;
  if (
    system === "mega_inferno_bomb/missile" ||
    system === "stasis/native/flight"
  ) {
    const kind =
      system === "stasis/native/flight" ? "stasis" : "mega_inferno_bomb";
    const { flight_min_duration: seconds, flight_speed } = data[kind];
    const { outer, inner } = spellRadii(spell);
    return {
      ...circle(outer, outer / layer.scale, inner),
      arc: {
        kind,
        seconds,
        scale: layer.scale,
        distance: (seconds * flight_speed) / layer.scale,
      },
    };
  }
  if (layer.motion === "arc") return;
  const height = (layer.height ?? 0) / layer.scale;
  if (rule.range && rule.wave_width) {
    return {
      label: `宽 ${rule.wave_width} · 长 ${rule.range}`,
      width:
        system === "final_spark/beam"
          ? nativeLuxBeamWidth
          : rule.wave_width / layer.scale,
      length: rule.range / layer.scale,
      height,
      tidal: spell.key === "tidal_wave",
    };
  }
  const { outer, inner } = spellRadii(spell);
  return {
    ...circle(outer, outer / layer.scale, inner),
    innerFraction: layer.innerFraction,
    height,
  };
}
