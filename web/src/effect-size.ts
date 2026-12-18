import { jinxParticleScale } from "./jinx-effects";
import artScales from "./model-art-scales.json";
import battleRules from "../../content/battle_rules.json";
import type { Unit } from "./battle-frame";
import type { SizePolicy } from "./effect-size-policy";
import scales from "./model-effect-scales.json";
import boxes from "./native-unit-boxes.json";
import heights from "./effect-reference-heights.json";

export type EffectBody = {
  baseHeight: number;
  designScale: number;
  height: number;
  growth: number;
  nativeScale?: number;
  nativeBoxDiagonal?: number;
};
type BodyRule = {
  type?: string;
  radius?: number;
  transformed_stats?: { type?: string; radius?: number };
  active_skills?: { kind?: string; body_scale_multiplier?: number }[];
};
const rules: Record<string, BodyRule> = battleRules;

// Old recordings also carry the authoritative radius. Compare with the same
// form's base radius, so a naturally large champion or alternate rig is not enlarged twice.
export function bodyGrowth(u: Pick<Unit, "kind" | "radius" | "alternateForm">) {
  const rule = rules[u.kind];
  if (
    rule?.type !== "unit" && rule?.transformed_stats?.type !== "unit" &&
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
// Taiwan 16.24 SkinMeshDataProperties and simpleSkin. Each row contains
// dx, dy, dz (overrideBoundingBox when present) and the unmodified skinScale.
const nativeBoxes: Readonly<Record<string, readonly number[]>> = boxes;
function nativeBoxDiagonal(asset: string, growth: number) {
  const box = nativeBoxes[asset];
  if (!box) return;
  const [dx, dy, dz, skinScale] = box;
  const width = (dx + dz) / 2;
  return Math.hypot(width, dy, width) * skinScale * growth;
}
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
    nativeBoxDiagonal: nativeBoxDiagonal(asset, growth),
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
export const aatroxParticleScale = artScales.aatrox * 40;
export function isAatroxFlex(name: string) {
  return name === "aatrox/passive_trail" || name === "aatrox/passive_hit";
}

// Only attached systems have a native owner. A world-area emitter with
// the same coefficient has no target box to sample.
const spellBoundSystems = new Set([
  "mega_inferno_bomb/hit",
  "voidfish_ranged/spawn", "voidfish_ranged/regeneration", "explosive_cask/hit", "convergent_pulse/hit", "tidal_wave/haste", "tidal_wave/hit", "severing_bolt/passive_hit",
  "medium_lightning/disabled", "medium_lightning/tower_hit", "medium_lightning/shield",
  "pool_of_reflection/shield", "pool_of_reflection/break",
  "sun_disc/shield", "sun_disc/pop",
  "solar_flare/mark", "solar_flare/consume", "stellar_convergence/execute", "stellar_convergence/suction",
]);
export function usesNativeBoundSize(name: string) {
  return isAatroxFlex(name) || name.startsWith("jayce/") || name === "gnar/slam" || spellBoundSystems.has(name);
}

export function isStaffCrystalGlow(name: string) {
  return name === "baron/blue_ranged_glow" || name === "baron/exalted_buf";
}
export const worldPerParticleUnit = 0.4;
// Used until the visible rig provides its measured height.
export function estimatedBodyHeight(radius: number) {
  return radius * 2.5;
}
export function layerSizeFactor(height: number, coefficient = 0) {
  return (1 + coefficient * height) / (1 + coefficient * referenceHeight);
}

// Birth positions and the anchor correction must use the same bound-size factor.
export function nativeBoundSizeFactor(size: number, coefficient = 0) {
  const factor = size * coefficient;
  return factor > 0 ? factor : 1;
}

export function attachmentHeight(
  socket: {nativeY?: number; boundOffset?: number},
  dimensions: ReturnType<typeof particleDimensions>,
) {
  return (socket.nativeY ?? 0) * nativeBoundSizeFactor(dimensions.boundHeight, socket.boundOffset) * dimensions.scale;
}

// Adjust a stage relative to its declared basis. Offsets are in that system's
// native axes, before world rotation. Multiple stages may share the same tuning.
type EffectTuning = { scale?: number; offset?: [number, number, number] };
export const effectTuning: Readonly<Record<string, EffectTuning>> = {
  "olaf/cas": { scale: .6 },
  "olaf/buf_glow": { scale: .5 },
};

// Project override for Volibear E on allied recipients. The original is a self shield.
export const lightningShieldBirthSize = 0.004;
export function lightningShieldRadius(body: EffectBody) {
  const { scale, boundHeight } = particleDimensions("targetLayers", "medium_lightning/shield", worldPerParticleUnit, body);
  return 156.478 * scale * nativeBoundSizeFactor(boundHeight, lightningShieldBirthSize);
}

export function boundSizeCap(name: string) {
  // Only the persistent 3190 shield overrides the default, not its pop.
  return name === "sun_disc/shield" ? 300 : 250;
}

// FlexShape's native size and offset curves use their own reference dimensions.
// For a whole-body effect the root has already applied design scale and growth.
export function particleDimensions(policy: SizePolicy, name: string, scale: number,
  body?: EffectBody) {
  const nativeBound = usesNativeBoundSize(name);
  if (policy === "rigLayers" && name.startsWith("jinx/")) scale = jinxParticleScale;
  if (name === "voidfish/idle_teeth") scale = artScales.voidfish * 40;
  if (policy === "rigLayers" && name.startsWith("voidfish_ranged/")) scale = artScales.voidfish_ranged * 40;
  if (policy === "rigLayers" && name.startsWith("jayce/")) scale = artScales.jayce * 40;
  if (policy === "rigLayers" && name.startsWith("aatrox/")) scale = aatroxParticleScale;
  let boundHeight = nativeBound ? 0 : referenceHeight;
  if (!body) {
    return { scale: scale * (effectTuning[name]?.scale ?? 1), boundHeight };
  }
  switch (policy) {
    case "rig": {
      const conversion = body.nativeScale ?? scale * body.designScale * body.growth;
      scale = conversion;
      boundHeight = body.height / conversion;
      break;
    }
    case "surface":
      if (name === "baron/body" && body.nativeScale)
        boundHeight = body.height / (body.nativeScale / body.growth);
      break;
    case "rigLayers":
      if (name.startsWith("airdrop_bear/") && body.nativeScale) scale = body.nativeScale / body.growth;
      boundHeight = body.height / scale;
      break;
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
  }
  // Only declared emitter channels consume this value, including Avatar on the skin.
  if (nativeBound || (body.nativeBoxDiagonal !== undefined && (name === "baron/body" ||
      (policy === "rigLayers" && name.startsWith("baron/"))))) {
    const d = body.nativeBoxDiagonal ?? 0;
    const cap = boundSizeCap(name);
    boundHeight = d <= 200 ? d : d >= 500 ? cap : 200 + (d - 200) * (cap - 200) / 300;
  }
  return { scale: scale * (effectTuning[name]?.scale ?? 1), boundHeight };
}
