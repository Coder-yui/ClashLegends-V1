import battleRules from "../../content/battle_rules.json";
import type { Unit } from "./battle-field";
import type { SizePolicy } from "./effect-size-policy";
import scales from "./model-effect-scales.json";
import heights from "./effect-reference-heights.json";

export type EffectBody = {
  baseHeight: number;
  designScale: number;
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
// Rest heights at the time of art calibration. Keep these fixed when the GLB or
// scene scale is edited so that either change updates the attached artwork.
const calibratedHeights: Readonly<Record<string, number>> = heights;
export function effectBody(
  asset: string,
  localHeight: number,
  sceneScale: number,
  growth = 1,
): EffectBody {
  const native = nativeScales[asset];
  const baseHeight = localHeight * sceneScale;
  const reference = calibratedHeights[asset];
  return {
    growth,
    designScale: reference && baseHeight > 0 ? baseHeight / reference : 1,
    baseHeight,
    height: baseHeight * growth,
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

// Adjust a stage relative to its declared basis. Offsets are in that system's
// native axes, before world rotation. Multiple stages may share the same tuning.
export type EffectTuning = { scale?: number; offset?: [number, number, number] };
export const effectTuning: Readonly<Record<string, EffectTuning>> = {
  "olaf/cas": { scale: .6 },
  "olaf/buf_glow": { scale: .5 },
  // Skin0 emits at Y 100..200, Z 80. Place the band just behind the torso.
  "jinx/passive_buff": { offset: [0, -150, -90] },
};

// FlexShape's native size and offset curves use their own reference dimensions.
// For a whole-body effect the root has already applied design scale and growth.
export function particleDimensions(policy: SizePolicy, name: string, scale: number,
  body?: EffectBody, radius = 0) {
  let boundHeight = referenceHeight;
  if (!body) {
    if (policy === "fitted") scale = radius * 1.15 / 156.478;
    return { scale: scale * (effectTuning[name]?.scale ?? 1), boundHeight };
  }
  switch (policy) {
    case "rig": {
      const conversion = body.nativeScale ?? scale * body.designScale * body.growth;
      scale = conversion;
      boundHeight = body.height / conversion;
      break;
    }
    case "body":
      scale *= body.designScale * body.growth;
      boundHeight = body.baseHeight / (worldPerParticleUnit * body.designScale);
      break;
    case "baseRig":
      scale *= body.designScale;
      break;
    case "targetLayers":
    case "sourceLayers":
      boundHeight = body.height / worldPerParticleUnit;
      break;
    case "fitted":
      scale = Math.max(body.height * .57, radius * 1.15) / 156.478;
      break;
  }
  return { scale: scale * (effectTuning[name]?.scale ?? 1), boundHeight };
}
