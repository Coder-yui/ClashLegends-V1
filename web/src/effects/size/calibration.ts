import art from "../../model-art-scales.json" with { type: "json" };
import { slowLifetime, slowSystem } from "../../battle/status-effects";
import { secondsAt, ticksAt } from "../../battle/time";
import { sourceSize } from "./spell-references";
import { tentacleEnemy } from "../bindings/tentacle";
import { tombstoneAssets } from "../../bindings/tombstone";
import { nestTeamGlow } from "../../bindings/reksai";
import { standardTeamGlow } from "../../bindings/demacian-standard";
import rules from "../../../../content/battle_rules.json" with { type: "json" };
import idleBindings from "../../../../content/skin_idle_effects.json" with { type: "json" };

export const glacialStorm = rules.anivia.active_skills[0];
export const undyingRageSeconds = rules.tryndamere.active_skills[0].duration;
export const isStorm = (name: string) => name === "anivia/storm" || name === "anivia/storm_red";
// The two native indicators already animate from half to full size.
export function stormScale() {
  return glacialStorm.radius / nativeAreaRadius.aniviaStorm;
}

export const electrocute = "lightning_spells/electrocute";
export const stormsurge = "lightning_spells/stormsurge";
export const electrocuteHeight = 400;
export const stormsurgeBoltHeight = 500;
export const stormsurgeRayScale = stormsurgeBoltHeight / 1500; // Native length of Lightning_ in Large.
// Source particle units to battlefield units. The Godot game used 40 battlefield
// units per metre. Only effects with a fixed project scale belong in this table.
// Radius-dependent spells retain the scale calculated at the impact or cast.
// GroundMarks supplies the two gameplay radii in place of the native soft rim.
export const freezeRimLayers = new Set(["OutterRingPersist_Alpha5", "OutterRingStart_Add1"]);

// At 0.30 the missile's lit rings and arcs span about 80 world units.
// Each receiver uses the standard targetLayers scale independently.
export const apexBeamScale = .3 * (rules.apex_turret.active_skills[0].width / 80);
// Charged_Mis/head starts at Y = -220. After its 90° turn the lit tip
// extends ~380 local units from that origin. Move only this layer to contact.
export const apexBeamHeadOffset = 220 - 380;

export const fixedEffectScale: Readonly<Record<string, number>> = {
  "pillar_of_ice/pillar": art.pillar_of_ice * 40,
  "sivir/shield": 0.3,
  "sivir/shield_impact": 0.3,
};

// Detached effects and summons can be drawn before the model loads or after it leaves.
// Use the asset that supplied the stage, even if a parent card owns the action.
export const particleOwners = {
  "anivia/egg_timer": "anivia", "anivia/rebirth": "anivia",
  "azir/spawn": "sand_soldier", "azir/beam": "azir", "azir/shield": "sand_soldier",
  "azir/cast1": "azir", "azir/cast2": "azir",
  "evolution_turret/cast": "evolution_turret",
  "evolution_turret/missile": "evolution_turret",
  "evolution_turret/spawn": "evolution_turret",
  "imp/ghoul_activate": "imp",
  ...Object.fromEntries(tombstoneAssets.map(name => [name, "tombstone" as const])),
  "ivern/spawn": "daisy", "ivern/slam": "daisy", "malzahar/spawn": "voidling",
  "jack_in_the_box/spawn": "jack_in_the_box",
  "void_gate/death": "void_gate", "void_gate/idle": "void_gate",
  "void_gate/spawn": "void_gate", "void_gate/spit": "void_gate",
  "void_spawn/burst": "void_spawn", "void_spawn/death": "void_spawn",
  "void_spawn/energy": "void_spawn", "void_spawn/glow": "void_spawn",
  "void_spawn/spawn": "void_spawn", "void_spawn/trail": "void_spawn",
  "blitzcrank/qcas": "blitzcrank", "blitzcrank/qmis": "blitzcrank", "blitzcrank/qreturn": "blitzcrank",
  "reksai/travel": "reksai", "reksai/knockup": "reksai", "reksai/emerge_cast": "reksai",
  [nestTeamGlow[0]]: "queen_nest", [nestTeamGlow[1]]: "queen_nest",
  "malphite/break": "malphite", "malzahar/portal_start": "malzahar", "malzahar/portal_end": "malzahar",
  "aurelionsol_q": "aurelionsol", "malzahar/grasp": "malzahar", "fiddlesticks/tether": "scarecrow",
  "demacian_standard/landing": "demacian_standard", "demacian_standard/fall": "demacian_standard",
  "demacian_standard/fall_red": "demacian_standard",
  [standardTeamGlow[0]]: "demacian_standard", [standardTeamGlow[1]]: "demacian_standard",
  "ekko/r-TrailEnd": "ekko", "ekko/r-TrailEnd_Red": "ekko",
  "ekko/r-RewindIndicator": "ekko", "ekko/r-RewindIndicator_Red": "ekko",
  "missfortune/bullet": "missfortune", "sona/cast": "sona", "darius/execute": "darius",
  "ornn/charge": "ornn", "kayn/assassin_dash": "kayn_assassin",
  "soul_tentacle/activation": "soul_tentacle", "soul_tentacle/base_active": "soul_tentacle",
  [tentacleEnemy]: "soul_tentacle",
} satisfies Record<string, keyof typeof art>;
export const ownerScale: Readonly<Record<string, number>> = Object.fromEntries(
  Object.entries(particleOwners).map(([name, owner]) => [name, art[owner] * 40]),
);

export const voidfishBirth = {
  system: "voidfish_ranged/spawn",
  modelNode: "Model", // Both voidling GLBs keep the native rig under this node.
  revealSeconds: 0.72, // Egg_Voidling starts at 0.2 s and lives for 0.5 s.
};

// Source-space coordinates of the near edge relative to the particle origin.
export const haymakerNearEdge = 47;
export const haymakerScale = rules.sett.active_skills[0].length / (183 / .25);
export const haymakerWidthScale = rules.sett.active_skills[0].far_width / 194;

// Both forms use A × 40. Skin0's skinScale belongs to the model only.
export const gnarMiniScale = art.gnar * 40;
export const gnarMegaScale = art["gnar-alt"] * 40;

// PowProjection is a 360 × 680 quad at (+10, 0, 330) after the X reflection.
// Median stroke centres in the 256 × 512 texture, excluding the corner spikes.
// Translate the decal only. The original spacing between the strokes is intentional.
const wallop = rules.gnar.active_skills[0];
const sideMid = 10 + ((61.5 + 200.5) / 2 - 128) * 360 / 256;
const frontLine = 330 + (256 - 73) * 680 / 512;
export const wallopWarning = {
  x: -sideMid,
  z: wallop.length / gnarMegaScale - frontLine,
};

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
// RoundSteps spawns at local Y -60. Both crab wards use the same river
// mesh, whose lowest rim is -0.408268 before the 0.5–0.8 birth scale.
// Seat the wake just above the flat battlefield while preserving that offset.
export const crabWakeHeight = 60.40827;
export const nativeLuxBeamWidth = sourceSize.luxWidth.value;

// Both Calamity variants use teamring_circle3. The first 60 Hz particle
// step creates the ring, then its size grows from 8 to 100 over three seconds.
export function nativeShockwaveRadius(seconds: number) {
  const step = Math.floor(seconds * 60 + 1e-8);
  const life = Math.max(0, Math.min(1, (step - 1) / (60 * 3)));
  return 30.553667 * 2 * (8 + (100 - 8) * life);
}

// Zone::view reports the radius scheduled for next_tick. Reconstruct
// the current front on both continuous playback and a first paint mid-ring.
export function fallingStarWave(nextRadius: number, nextTick: number, tick: number) {
  const skill = rules.aurelionsol.active_skills[0];
  const steps = Math.ceil(ticksAt(skill.shockwave_duration));
  const speed = skill.shockwave_end_radius / steps;
  const start = nextTick - Math.round(nextRadius / speed);
  const elapsed = Math.max(0, Math.min(steps, tick - start));
  const radius = elapsed * speed;
  return { start, radius, scale: radius / nativeShockwaveRadius(secondsAt(elapsed)) };
}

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
// Peak of the rendered Aoe_Ring stroke, including birthScale 1.15.
const kegWarning = [rules.powder_keg.death_burst_radius, 565.5] as const;
export const ruleEffectDimensions: Readonly<Record<string, readonly [number, number]>> = {
  "corki/blast": [rules.corki.active_skills[0].projectile_explosion_radius, sourceSize.corkiRocket.value],
  "corki/big_blast": [rules.corki.active_skills[0].projectile_explosion_radius, sourceSize.corkiBigRocket.value],
  "hecarim/aoe": hecarimAura,
  "hecarim/cas": hecarimAura,
  "hecarim/qcas": hecarimCleave,
  "hecarim/qbuf": hecarimCleave,
  // Peak visible rim at 8/255 on the field background, excluding the faint outer haze.
  "jack_in_the_box/aoe": [rules.jack_in_the_box.range + rules.jack_in_the_box.radius, 389],
  "airdrop_bear/aura": [rules.airdrop_bear.active_skills[0].radius, 280],
  "garen/spin": [rules.garen.active_skills[1].radius!, 225],
  "gwen/snip": [rules.gwen.active_skills[0].length!, 337.5],
  "jax/cas": [rules.jax.active_skills[0].radius, 375],
  "jayce/field": [rules.jayce.active_skills[0].radius, sourceSize.jayceField.value],
  "kassadin/appear": [rules.kassadin.active_skills[0].radius, 175],
  "kayn/sweep": [rules.kayn.active_skills[0].radius, 162.5],
  "kayn/assassin_sweep": [rules.kayn_assassin.active_skills[0].radius, 162.5],
  // Align the visible 3190_Buff_Activate ring (scanRim radius 614) with the grant boundary.
  "locket": [rules.sun_disc.active_skills[0].radius + rules.sun_disc.radius, 614],
  "malphite/aoe": [rules.malphite.active_skills[0].radius, 400],
  "nocturne/cleave": [rules.nocturne.active_skills[1].cleave_radius!, 175],
  "ornn/impact": [rules.ornn.active_skills[0].radius, 205],
  "powder_keg/explosion": [rules.powder_keg.death_burst_radius, 280],
  "powder_keg/warning_ally": kegWarning,
  "powder_keg/warning_enemy": kegWarning,
  "samira/cas": [rules.samira.active_skills[0].radius, 600],
  "scuttle_crab/randuin": [rules.scuttle_crab.active_skills[0].radius, 325],
  "sion_w/Nova": [rules.sion.active_skills[0].radius, 500],
  "sona/heal_self": [rules.sona.heal_aura_radius, 400],
  "sona/wave": [2 * rules.sona.active_skills[0].projectile_collision_radius, 280],
  "xin_dash/hit": [rules.xin.active_skills[1].charge_impact_radius!, 250],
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
  // Wrap only once a full population exists. The emitter stops at 7 s.
  [slowSystem]: [slowLifetime + 1, slowLifetime, 1],
  aurelionsol_q: [4, 1, 3],
  "anivia/missile": [0, 0.05, 1.8],
  "gwen_tristana/missile": [0, 0.025, 2.9],
  "demacian_standard/flag": [0, 1, 8],
  "reksai/buff": [5, 1, 4],
  "sona/heal_self": [4, 2, 2],
};
const holds: Record<string, number> = {
  "soul_tentacle/avatar": 1,
  "gwen_tristana/rapid": 5,
  "missfortune_w/left": 3,
  "missfortune_w/right": 3,
  "thorn_spitter/buff": 6,
};
export function chargedWeapon(name: string) {
  return name === "blitzcrank/ebuf" || name === "yorick/rites";
}
// These Skin0 idles contain unlimited emitters or persistent single
// particles. Wrapping at the preview length would erase their socket path.
const sustained = new Set([
  ...(["azir", "blitzcrank", "ekko", "graves", "hecarim", "jax", "kassadin",
    "lulu", "ornn", "twitch", "yorick", "ziggs"] as const)
    .flatMap(kind => idleBindings[kind].map(binding => binding.system)),
  "ekko/r-TimeDevice_Active", "ekko/r-TrailEnd", "ekko/r-TrailEnd_Red",
  "ekko/r-RewindIndicator", "ekko/r-RewindIndicator_Red",
  "kassadin/idle_blade", "samira/ready", "sett/full_body", "ziggs/passive",
]);

// These attachments emit throughout their owning state, beyond the preview window.
export function continuousEmission(name: string) {
  return sustained.has(name) || chargedWeapon(name) || name === "tryndamere/rage" || name === "fiddlesticks/hand_sparks" ||
    name === "nocturne/idle_trail" || name === "nocturne/idle_trail_head_01" ||
    name === "nocturne/idle_trail_eye_01" || name === "aurelionsol_q/end" ||
    name === "soul_tentacle/base_active" || name === tentacleEnemy || nestTeamGlow.includes(name) ||
    standardTeamGlow.includes(name) || name === "powder_keg/warning_ally" || name === "powder_keg/warning_enemy" ||
    name === "pillar_of_ice/pillar" || name === "pantheon/enraged" || name === "jayce/stance_m" || name === "jayce/stance_r" || name === "jayce/stance_hammer" ||
    name === "voidfish/idle_teeth" || name === "voidfish_ranged/idle_teeth" ||
    name === "baron/body" || name === "baron/siege_glow" ||
    name === "baron/blue_ranged_glow" || name === "baron/exalted_buf" ||
    name === "turret/blue_idle" || name === "turret/red_idle" ||
    name === "inhibitor/idle" || name === "inhibitor/blue_idle" ||
    name === "nexus/idle" || name === "nexus/red_idle";
}

export function effectPhase(name: string, age: number, duration: number) {
  if (name === "kassadin/idle_blade") return age + 2;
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

// Stable ground coverage, measured over grass in the original particle space.
// The crack sprite is a square with bright tips past its 330-unit half width.
// Use the dark disk's visible rim, not its 630-unit transparent quad.
export const pillarRadii: Readonly<Record<string, number>> = {
  ice_cracks: 350,
  smoke_fall: 400,
  black_circle: 385,
};
export function pillarLayerScale(layer: string, radius: number) {
  // Only the ground field changes radius. Both sprays, the snow, rays,
  // base light and shards share the fixed mesh scale.
  const reference = pillarRadii[layer];
  return reference ? radius / (reference * fixedEffectScale["pillar_of_ice/pillar"]) : 1;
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
  if (isStorm(name)) return 1; // Unbound WindSwirl emitters.
  if (/^stellar_convergence\/(zone|core)(_red)?$/.test(name)) return 2;
  if (name === "corrosion/area" || name === "corrosion/area_red") return 1.25; // Embers2
  if (name === "pool_of_reflection/area") return 5; // Finish particles born during the three-second field.
  // Longest unbound native layers after the carrier reaches its destination.
  if (name === "event_horizon/cage" || name === "event_horizon/cage_red") return 0.65;
  if (name === "heimerdinger/charged") return 1; // streak
  if (name === "explosive_cask/flight") return 0.4;
  if (name === "stasis/native/flight") return 1.2;
  if (name === "pantheon/spear_flight") return 4; // Basic
  if (name === "pantheon/comet" || name === "pantheon/damage") return 2;
  if (name === "pantheon/slide") return 1.75; // MakerTrench1/4
  if (name === "voidmite/death") return 2; // The groundfroth emitted at 0.05 s outlives the death pose.
  if (name === "mega_inferno_bomb/missile") return 2;
  if (name === "tidal_wave/wave") return 2.025;
  if (name === "yorick/rites") return 1.04; // weaponDarkUpFlames, 0.8 s × 1.3, before linger cap.
  if (name === "jinx/passive_buff") return 0.6; // Streaks, 0.3 s × at most 2.
  if (name === "gnar/boomerang") return 0.2; // Unbound mesh afterimages outlive the missile.
  if (name === "sivir/blade" || name === "sivir/return") return .3; // Bladetrail2 outlasts bladespark.
  if (name === "graves/missile") return 0.2; // Allow the recorded scatter trails to fade at the endpoint.
  if (retireOnHit.has(name)) return 0;
  if (name.startsWith("jayce/stance_")) return 1.5;
  // Only loose sparks and trails survive landing. Bound grenades and glows
  // vanish immediately. Sparks1 and Sparks peak at 0.8 s and 1 s respectively.
  if (name === "ziggs/basic") return .8;
  if (name.startsWith("ziggs/missile")) return 1;
  if (name.startsWith("ziggs/") || name === "void_gate/spawn") return Infinity;
  if (name === "sona/wave") return 1.5;
  if (name === "reksai/travel") return 1.8;
  return 0.45;
}
