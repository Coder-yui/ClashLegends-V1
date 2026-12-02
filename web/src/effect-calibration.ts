import { explosive_cask as cask } from "../../content/battle_rules.json";

// Source particle units to battlefield units. The Godot game used 40 battlefield
// units per metre. Only effects with a fixed project scale belong in this table.
// Radius-dependent spells retain the scale calculated at the impact or cast.
// Iceborn's soft edge combines a low-alpha shadow with an additive highlight.
export const freezeRimLayers = new Set(["OutterRingPersist_Alpha5", "OutterRingStart_Add1"]);

export const fixedEffectScale: Readonly<Record<string, number>> = {
  "evolution_turret/spawn": 0.022 * 40,
  "gwen_tristana/rapid": 0.4,
  "hecarim/aoe": 120 / 517.7974672797,
  "hecarim/cas": 120 / 517.7974672797,
  "jack_in_the_box/aoe": 160 / 373,
  "jayce/swap_m": 0.38,
  "jayce/swap_r": 0.38,
  "kassadin/idle_blade": 0.0085 * 40,
  "malphite/shield": (0.0085 * 2.5 * 40) / 1.75,
  "malphite/break": (0.0085 * 2.5 * 40) / 1.75,
  "pillar_of_ice/pillar": 0.009 * 40,
  "reksai/buff": 0.32,
  "reksai/swipe": 0.32,
  "reksai/swipe_second": 0.32,
  "sivir/shield": 0.3,
  "sivir/shield_impact": 0.3,
  "thorn_spitter/buff": (0.016 * 40) / 1.2,
  "tryndamere/rage": 0.013175 * 40,
  "void_gate/death": 0.0240833333333333 * 40,
  "void_gate/idle": 0.0240833333333333 * 40,
  "void_gate/spawn": 0.0240833333333333 * 40,
  "void_gate/spit": 0.0240833333333333 * 40,
  "void_spawn/burst": 0.48,
  "void_spawn/death": 0.48,
  "void_spawn/energy": 0.24,
  "void_spawn/glow": 0.24,
  "void_spawn/spawn": 0.6,
  "void_spawn/trail": 0.6,
};

export const voidfishBirth = {
  system: "voidfish_ranged/spawn",
  modelNode: "Model", // Both voidling GLBs keep the native rig under this node.
  selectionDiameter: 140, // BelvethVoidling.selectionRadius = 70.
  revealSeconds: 0.72, // Egg_Voidling starts at 0.2 s and lives for 0.5 s.
};

// Source-space coordinates of the near edge relative to the particle origin.
export const wallopNearEdge = { x: 13.515625, z: 57.734375 };
export const haymakerNearEdge = 47;
export const haymakerScale = 0.25;

// Authored reference dimensions used by combat placement and the effect inspector.
export const nativeAreaRadius = {
  jinxRocket: 497.8384 * 0.4545,
  aniviaStorm: 395.5019,
  malzaharZone: 250,
  gwenMist: 425.593,
  crabShrine: 250.15558,
  fallingStarTell: 350,
  eventHorizon: 348, // GroundRing bright ridge in both the warning and the formed cage.
  skySplitter: 304, // Bright ridge shared by E warnings and the GLowWipeIn impact ring.
  darkMatter: 199, // Bright ridge of meteor Range / Range2 immediately before impact.
  stellarField: 377.428, // Centreline of the native annular decal mesh.
  stellarCore: 255.28, // Gold ridge of Ring_Alpha1.
  megaInferno: 476.0616, // Visible ridge of the warning mesh at its authored scale of 16.8.
  solarFlare: 310, // Outer warning ridge and the expanded impact energy ring.
  solarFlareInner: 109, // Bright ridge of the two central warning emitters.
  stasisWarning: 201, // Bright ridge of Reticle_01.
  stasisImpact: 310, // Cylinder that emits spark_circle_ground.
  zap: 1050, // Expanding cylinder edge and CloudDetail at the strike.
  voidSummoning: 402, // Stable ridge of both Voidglow floor layers (item 223069 has effectRadius 400).
};
// Top-down outer edge of the combined R_End liquid layers at full expansion.
export const explosiveCaskScale = cask.radius / 350;
export const nativeLuxBeamWidth = 165;

export const phaseScales: Record<string, number> = {
  "lightning_spells/electrocute": 90 / 550,
  "aftershock/native/AOE": 110 / 311.40326,
  "ziggs/hit": 0.2,
  "aurelionsol_r/impact": 92 / 560,
  "ekko/r-Tar": 140 / 375,
};

// Local Y in source units: floor -30, shared start trail +100 (field) / -50 (orb).
export const oriannaFieldHeight = 30;
export const oriannaOrbHeight = oriannaFieldHeight + 100 + 50;

// [end of opening, start of repeating segment, length of repeating segment].
// Some old actors start with a prewarmed sample; a zero opening models that.
const loops: Record<string, readonly [number, number, number]> = {
  aurelionsol_q: [4, 1, 3],
  "anivia/missile": [0, 0.05, 1.8],
  "gwen_tristana/missile": [0, 0.025, 2.9],
  "demacian_standard/flag": [0, 1, 8],
  "kassadin/idle_blade": [0, 2, 10],
  "pillar_of_ice/pillar": [24, 27, 20],
  "reksai/buff": [5, 1, 4],
  "samira/ready": [8, 4, 4],
  "sona/heal_self": [4, 2, 2],
  "ziggs/passive": [5, 1, 4],
};
const holds: Record<string, number> = {
  "soul_tentacle/avatar": 1,
  "gwen_tristana/rapid": 5,
  "missfortune_w/left": 3,
  "missfortune_w/right": 3,
  "thorn_spitter/buff": 6,
};
export function effectPhase(name: string, age: number, duration: number) {
  // Quiet Temp_Avatar scrolls V at 0.4/s. One tile fits inside its full-alpha plateau.
  if (name === "stasis/native/body") return 0.2 + age % 2.5;
  const loop = loops[name];
  if (loop) return age < loop[0] ? age : loop[1] + ((age - loop[0]) % loop[2]);
  if (holds[name] !== undefined) return Math.min(age, holds[name]);
  return age <= duration || duration <= 0
    ? age
    : duration / 2 + (age % (duration / 2));
}

const pillarRadii: Record<string, number> = {
  ice_cracks: 330,
  smoke_fall: 400,
  black_circle: 425,
};
const pillarBody = new Set(["ice_pillar", "Splash_Out", "rays", "base_glow"]);
export function pillarLayerScale(layer: string, radius: number) {
  return pillarBody.has(layer)
    ? 1
    : radius /
        ((pillarRadii[layer] ?? 450) *
          fixedEffectScale["pillar_of_ice/pillar"]);
}
export function pillarLayerAge(layer: string, age: number, deathAge?: number) {
  if (layer === "ice_pillar")
    return deathAge === undefined ? Math.min(age, 0.36) : 5.625 + deathAge;
  if (
    layer === "ice_cracks" ||
    layer === "base_glow" ||
    layer === "black_circle"
  )
    return Math.min(age, 4);
  return age;
}

const retireOnHit = new Set([
  "jinx/bullet",
  "anivia/missile",
  "graves/missile",
  "gwen_tristana/missile",
  "ivern/basic",
  "jack_in_the_box/missile",
  "jayce/bullet",
  "samira/bullet",
  "sona/basic",
  "thorn_spitter/missile",
  "twistedfate/card",
  "twistedfate/fan",
  "twistedfate/red",
  "twistedfate/blue",
]);
export function emissionTail(name: string) {
  if (/^stellar_convergence\/(zone|core)(_red)?$/.test(name)) return 2;
  if (name === "corrosion/area" || name === "corrosion/area_red") return 1.25; // Embers2
  if (name === "pool_of_reflection/area") return 5; // Finish particles born during the three-second field.
  // Longest unbound native layers after the carrier reaches its destination.
  if (name === "event_horizon/cage" || name === "event_horizon/cage_red") return 0.65;
  if (name === "explosive_cask/flight") return 0.4;
  if (name === "stasis/native/flight") return 1.2;
  if (name === "voidmite/death") return 2; // The groundfroth emitted at 0.05 s outlives the death pose.
  if (name === "mega_inferno_bomb/missile") return 2;
  if (name === "tidal_wave/wave") return 2.025;
  if (name === "jinx/passive_buff") return 1;
  if (name === "gnar/boomerang") return 0.2; // Unbound mesh afterimages outlive the missile.
  if (retireOnHit.has(name)) return 0;
  if (name.startsWith("jayce/stance_")) return 1.5;
  if (name.startsWith("ziggs/") || name === "void_gate/spawn") return Infinity;
  if (name === "sona/wave") return 1.5;
  if (name === "reksai/travel") return 1.8;
  return 0.45;
}
