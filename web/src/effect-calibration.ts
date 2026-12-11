import { sourceSize } from "./spell-size-references";
import rules from "../../content/battle_rules.json";

export const electrocute = "lightning_spells/electrocute";
export const stormsurge = "lightning_spells/stormsurge";
export const electrocuteHeight = 400;
export const stormsurgeBoltHeight = 500;
export const stormsurgeRayScale = stormsurgeBoltHeight / 1500; // Native length of Lightning_ in Large.
// Source particle units to battlefield units. The Godot game used 40 battlefield
// units per metre. Only effects with a fixed project scale belong in this table.
// Radius-dependent spells retain the scale calculated at the impact or cast.
// Iceborn's soft edge combines a low-alpha shadow with an additive highlight.
export const freezeRimLayers = new Set(["OutterRingPersist_Alpha5", "OutterRingStart_Add1"]);

export const fixedEffectScale: Readonly<Record<string, number>> = {
  "evolution_turret/spawn": 0.022 * 40,
  "gwen_tristana/rapid": 0.4,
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
export const haymakerScale = rules.sett.active_skills[0].length / (183 / .25);
// GnarW's MegaLength and MegaWidth describe the same strip for all three ground stages.
export const wallopGroundScale = rules.gnar.active_skills[0].length / 550;
export const wallopWidthScale = rules.gnar.active_skills[0].width / (200 * wallopGroundScale);
export const haymakerWidthScale = rules.sett.active_skills[0].far_width / 194;

// Authored reference dimensions used by combat placement and the effect inspector.
export const nativeAreaRadius = {
  jinxRocket: sourceSize.jinxRocket.value,
  aniviaStorm: 395.5019,
  malzaharZone: 250,
  gwenMist: 425.593,
  crabShrine: 250.15558,
  fallingStarTell: 350,
  darkMatter: sourceSize.darkMatter.value,
  zap: sourceSize.zap.value,
};
// All cask stages use the spell radius.
export const explosiveCaskScale = rules.explosive_cask.radius / sourceSize.cask.value;
export const nativeLuxBeamWidth = sourceSize.luxWidth.value;

export const contactScales: Record<string, number> = {
  "hecarim/qtar": 0.2,
  "ivern/slam": 0.48,
  "azir/hit": 0.44,
  "blitzcrank/etar": 0.425,
};

export const phaseScales: Record<string, number> = {
  [electrocute]: electrocuteHeight / 1500, // Native bolt top above the impact, shared scale for all eight layers.
  [stormsurge]: rules.zap.radius / nativeAreaRadius.zap,
  "aftershock/native/AOE": rules.target_dummy.active_skills[0].radius / 311.40326,
  "ziggs/hit": rules.ziggs.active_skills[0].radius / 200,
  "aurelionsol_r/impact": rules.aurelionsol.active_skills[0].radius / 560,
  "ekko/r-Tar": rules.ekko.active_skills[0].radius / 375,
};

// Preserve the existing artistic margins when an authored gameplay dimension changes.
// Spell instances which publish their own geometry supply it directly at the call site.
const hecarimAura = [rules.hecarim.active_skills[0].radius, 517.7974672797] as const;
const hecarimCleave = [rules.hecarim.attack_self_radius, (199.7413454464 * 1.6)] as const;
export const ruleEffectDimensions: Readonly<Record<string, readonly [number, number]>> = {
  "hecarim/aoe": hecarimAura,
  "hecarim/cas": hecarimAura,
  "hecarim/qcas": hecarimCleave,
  "hecarim/qbuf": hecarimCleave,
  "jack_in_the_box/aoe": [(rules.jack_in_the_box.range + rules.jack_in_the_box.radius), (373 * 181 / 160)],
  "airdrop_bear/aura": [rules.airdrop_bear.active_skills[0].radius, 280],
  "garen/spin": [rules.garen.active_skills[1].radius!, 225],
  "gwen/snip": [rules.gwen.active_skills[0].length!, 337.5],
  "jax/cas": [rules.jax.active_skills[0].radius, 375],
  "jayce/field": [rules.jayce.active_skills[0].radius, sourceSize.jayceField.value],
  "kassadin/appear": [rules.kassadin.active_skills[0].radius, 175],
  "kayn/sweep": [rules.kayn.active_skills[0].radius, 162.5],
  "kayn/assassin_sweep": [rules.kayn_assassin.active_skills[0].radius, 162.5],
  "locket": [(rules.sun_disc.active_skills[0].radius + rules.sun_disc.radius), 800],
  "malphite/aoe": [rules.malphite.active_skills[0].radius, 400],
  "nocturne/cleave": [rules.nocturne.active_skills[1].cleave_radius!, 175],
  "ornn/impact": [rules.ornn.active_skills[0].radius, 205],
  "powder_keg/explosion": [rules.powder_keg.death_burst_radius, 280],
  "reksai/emerge": [rules.reksai.deploy_sweep_radius, 200],
  "samira/cas": [rules.samira.active_skills[0].radius, 600],
  "scuttle_crab/randuin": [rules.scuttle_crab.active_skills[0].radius, 325],
  "sion_w/Nova": [rules.sion.active_skills[0].radius, 500],
  "sona/heal_self": [rules.sona.heal_aura_radius, 400],
  "sona/wave": [rules.sona.active_skills[0].near_width, 280],
  "trundle/domain": [rules.pillar_of_ice.debuff_aura_active_radius, 500],
  "xin_dash/hit": [rules.xin.active_skills[1].charge_impact_radius!, 175],
  "xinzhao/crescent": [rules.xin.active_skills[0].radius!, 225],
};

export const ruleEffectScale: Readonly<Record<string, number>> = Object.fromEntries(
  Object.entries(ruleEffectDimensions).map(([name, [project, source]]) => [name, project / source]),
);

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
// These attachments emit throughout their owning state, beyond the preview window.
export function continuousEmission(name: string) {
  return name === "jayce/stance_m" || name === "jayce/stance_r" || name === "jayce/stance_hammer" ||
    name === "baron/body" || name === "baron/siege_glow" ||
    name === "baron/blue_ranged_glow" || name === "baron/exalted_buf" ||
    name === "turret/blue_idle" || name === "turret/red_idle" ||
    name === "inhibitor/idle" || name === "inhibitor/blue_idle" ||
    name === "nexus/idle" || name === "nexus/red_idle";
}

export function effectPhase(name: string, age: number, duration: number) {
  if (continuousEmission(name)) return age;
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
