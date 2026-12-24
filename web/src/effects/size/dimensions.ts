import { jinxParticleScale } from "../bindings/jinx-effects";
import artScales from "../../model-art-scales.json" with { type: "json" };
import battleRules from "../../../../content/battle_rules.json" with { type: "json" };
import type { Unit } from "../../battle/frame";
import { shieldSourceRadius, sizePolicy, type SizePolicy } from "./policy";
import scales from "../../model-effect-scales.json" with { type: "json" };
import boxes from "../../native-unit-boxes.json" with { type: "json" };
import heights from "../../effect-reference-heights.json" with { type: "json" };

export type EffectBody = {
  baseHeight: number;
  designScale: number;
  height: number;
  bodyRadius: number;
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
  localRadius = localHeight / 2,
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
    bodyRadius: localRadius * sceneScale * growth,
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
  "pantheon/spear_impact", // Unowned world point, so the offset factor defaults to one.
  "mega_inferno_bomb/hit",
  "voidfish_ranged/spawn", "voidfish_ranged/regeneration", "explosive_cask/hit", "convergent_pulse/hit", "tidal_wave/haste", "tidal_wave/hit", "severing_bolt/passive_hit",
  "medium_lightning/disabled", "medium_lightning/tower_hit",
  "solar_flare/mark", "solar_flare/consume", "stellar_convergence/execute", "stellar_convergence/suction",
]);
export function usesNativeBoundSize(name: string) {
  // The disc's accepted three-layer hit uses a separate receiver-height calibration.
  if (name === "sun_disc/hit") return false;
  const policy = sizePolicy(name);
  return policy === "rig" || policy === "sourceLayers" || policy === "targetLayers" ||
    isAatroxFlex(name) || name.startsWith("jayce/") || spellBoundSystems.has(name);
}

export function isStaffCrystalGlow(name: string) {
  return name === "baron/blue_ranged_glow" || name === "baron/exalted_buf";
}
export const worldPerParticleUnit = 0.4;
export function layerSizeFactor(height: number, coefficient = 0) {
  return (1 + coefficient * height) / (1 + coefficient * referenceHeight);
}

export function nativeBoundSizeFactor(size: number, coefficient = 0) {
  const factor = size * coefficient;
  return factor > 0 ? factor : 1;
}

export function attachmentHeight(
  socket: {nativeY?: number},
  dimensions: ReturnType<typeof particleDimensions>,
) {
  return (socket.nativeY ?? 0) * dimensions.scale;
}

// Adjust a stage relative to its declared basis. Offsets are in that system's
// native axes, before world rotation. Multiple stages may share the same tuning.
type EffectTuning = { scale?: number; offset?: [number, number, number] };
export const effectTuning: Readonly<Record<string, EffectTuning>> = {
  // XinZhao_Base_E_AOE_Swirl_Tar has a ground crack at Y = -18.
  "xin_dash/hit": { offset: [0, 18, 0] },
  // The homing path already runs from Rocket to body height. Local Z is
  // missile up. Cancel the head's -52 once, keeping the trail 3 units lower.
  "evolution_turret/missile": { offset: [0, 0, 52] },
  "apex_turret/beam_cast": { scale: .5 }, // Ring3 rig conversion is 0.60.
  "olaf/cas": { scale: .6 },
  "olaf/buf_glow": { scale: .5 },
};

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
  if (policy === "targetLayers") scale = worldPerParticleUnit;
  let boundHeight = nativeBound ? 0 : referenceHeight;
  if (!body) {
    return { scale: scale * (effectTuning[name]?.scale ?? 1), boundHeight };
  }
  switch (policy) {
    case "bodyShield":
      if (body.bodyRadius > 0) scale = body.bodyRadius / shieldSourceRadius[name];
      break;
    case "rig":
    case "baseRig":
      // The rig conversion already includes A and the live radius multiplier.
      // Keep the socket transform intact but do not scale the whole system with it.
      if (body.nativeScale) scale = body.nativeScale / body.growth;
      break;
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
    case "targetLayers":
    case "sourceLayers":
      boundHeight = body.height / worldPerParticleUnit;
      break;
  }
  // Only declared emitter channels consume this value, including Avatar on the skin.
  if (nativeBound || (body.nativeBoxDiagonal !== undefined && (name === "baron/body" ||
      (policy === "rigLayers" && name.startsWith("baron/"))))) {
    const d = body.nativeBoxDiagonal ?? 0;
    boundHeight = d <= 200 ? d : Math.min(250, 200 + (d - 200) / 6);
  }
  return { scale: scale * (effectTuning[name]?.scale ?? 1), boundHeight };
}
