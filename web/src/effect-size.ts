import battleRules from "../../content/battle_rules.json";
import type { Unit } from "./battle-field";
import scales from "./model-effect-scales.json";

export type EffectBody = {
  height: number;
  growth: number;
  nativeScale?: number;
};
type BodyRule = {
  type?: string;
  radius?: number;
  transformed_stats?: { radius?: number };
  active_skills?: { kind?: string; body_scale_multiplier?: number }[];
};
const rules: Record<string, BodyRule> = battleRules;

// Old recordings also carry the authoritative radius. Compare with the same
// form's base radius, so a naturally large champion or alternate rig is not enlarged twice.
export function bodyGrowth(u: Pick<Unit, "kind" | "radius" | "alternateForm">) {
  const rule = rules[u.kind];
  if (
    rule?.type !== "unit" &&
    !rule?.active_skills?.some((s) => s.body_scale_multiplier)
  )
    return 1;
  const base =
    (u.alternateForm ? rule.transformed_stats?.radius : undefined) ??
    rule.radius;
  return base && u.radius > 0 ? u.radius / base : 1;
}
export type LayerSizeRule = { size?: number; offset?: number };
const nativeScales: Readonly<Record<string, number>> = scales;
export function effectBody(
  asset: string,
  localHeight: number,
  sceneScale: number,
  growth = 1,
): EffectBody {
  const native = nativeScales[asset];
  return {
    growth,
    height: localHeight * sceneScale * growth,
    nativeScale:
      native === undefined ? undefined : native * sceneScale * growth,
  };
}

// Project calibration: an 80-unit body at the normal 0.4 conversion keeps the
// existing sample. Normalize the response so even large authored coefficients
// stay proportional to the change in body size.
export const referenceHeight = 200;
export const worldPerParticleUnit = 0.4;
// Used until the visible rig provides its measured height.
export function estimatedBodyHeight(radius: number) {
  return radius * 2.5;
}
export function layerSizeFactor(height: number, coefficient = 0) {
  return (1 + coefficient * height) / (1 + coefficient * referenceHeight);
}

// Body- and weapon-local art authored on the same native rig. Explicit artistic
// reductions are relative to that rig. Gameplay footprints keep their own scale.
export const rigScaleFactor: Readonly<Record<string, number>> = {
  "aatrox/aa_trail_01": 1,
  "aatrox/aa_trail_02": 1,
  "aatrox/aa_trail_03": 1,
  "aatrox/empowered": 1,
  "aatrox/r_fear": 1,
  "aatrox/passive_trail": 1,
  "aatrox/passive_sheathe": 1,
  "aatrox/passive_ready": 1,
  "aatrox/r_attack_01": 1,
  "aatrox/r_attack_02": 1,
  "airdrop_bear/body": 1,
  "airdrop_bear/arm": 1,
  "airdrop_bear/hand": 1,
  "airdrop_bear/leg": 1,
  "airdrop_bear/foot": 1,
  "azir/cast1": 1,
  "azir/cast2": 1,
  "blitzcrank/ebuf": 1,
  "garen/strike": 1,
  "gnar/transform": 1,
  "gnar/grow": 1,
  "gnar/revert": 1,
  "gnar/boomerang": 1,
  "jayce/ready_m": 0.95,
  "jayce/ready_r": 0.95,
  "jayce/stance_m": 0.95,
  "jayce/stance_r": 0.95,
  "jayce/stance_hammer": 0.95,
  "jayce/w_ready2": 0.95,
  "kassadin/idle_blade": 1,
  "malphite/shield": 1,
  "malphite/break": 1,
  "lulu/growth": 1,
  "masteryi/rush": 1,
  "nocturne/shield": 1,
  "olaf/r_buff_weap": 1,
  "olaf/cas": 0.6,
  "olaf/buf_glow": 0.5,
  "samira/ready": 1,
  "sett/full_body": 1,
  "sett/cast_body": 1,
  "tryndamere/rage": 1,
  "twitch/spray": 1,
  "yorick/rites": 1,
  "ziggs/passive": 1,
};
