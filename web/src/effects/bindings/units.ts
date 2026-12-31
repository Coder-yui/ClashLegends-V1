import { tombstoneGather, tombstoneSystems } from "../../bindings/tombstone";
import { arrivalSystems } from "../../bindings/pantheon-arrival";
import { standardTeamGlow } from "../../bindings/demacian-standard";
import { nestGlowMount, nestTeamGlow } from "../../bindings/reksai";
import { tapHits } from "./pantheon";
import { tentacleAreaSystems, tentacleAmbient } from "./tentacle";
import { voidlingBirth } from "./voidling";
import { towerDisableSystem, towerHitSystems } from "./medium-lightning";
import { previewSpell, spellLayers, type Spell } from "./spells";
import artScales from "../../model-art-scales.json" with { type: "json" };
import { structureSystems } from "./structure-effects";
import battleRules from "../../../../content/battle_rules.json" with { type: "json" };
import { apexBeamScale, gnarMiniScale, gnarMegaScale, ruleEffectScale, voidfishBirth } from "../size/calibration";
import { factionMissiles, unitPresentation } from "./unit-presentation";
import { attackHitSystems, attackImpactSystems, baronImpact, baronSiegeHit, corkiRocket, corkiRockets, impactAnchor } from "./attack-impact";
import { animationEffectSystems } from "./animation-effects";
import { profileFor } from "../../motion/index";
import modelScales from "../../model-effect-scales.json" with { type: "json" };
import skinIdleData from "../../../../content/skin_idle_effects.json" with { type: "json" };
import type { BodyAnchor } from "../../geometry/anchors";
import type { Frame } from "../../battle/frame";
import { viewTeam } from "../../battle/projection";
import { jinxMinigun, jinxParticleScale, jinxRocket, jinxWeapon } from "./jinx-effects";
import type { Vector3 } from "three";

const {
  demacian_standard: standardRule,
  olaf,
  pix,
  shurima_guard,
  void_spawn,
  voidfish_ranged,
} = battleRules;

// Cleave follows the rider's facing and horizontal position. Only the
// vertical component comes from the animated root joint.
export const cleaveHeightBone = "root";
export const unitEffectSockets: Record<string, string> = {
  "blitzcrank/qcas": "R_hand",
  "ekko/r-TimeDevice_Active": "Weapon_Back_Base",
  [nestTeamGlow[0]]: nestGlowMount.bone,
  [nestTeamGlow[1]]: nestGlowMount.bone,
  "fiddlesticks/awaken": "Chest",
  "fiddlesticks/eye_flash": "Head",
  "fiddlesticks/channel": "Buffbone_Glb_Ground_Loc",
  "sun_disc/cast": "joint2",
  "xin_dash/buff": "Weapon_Main",
  "blitzcrank/ebuf": "R_hand",
  "yorick/rites": "Weapon",
  "aatrox/empowered": "C_Buffbone_Glb_Center_Loc",
  "aatrox/passive_ready": "Weapon_Heart",
  "gwen_tristana/rapid": "Buffbone_Glb_Weapon_1",
  "thorn_spitter/buff": "C_Buffbone_Glb_Center_Loc",
  "voidfish_ranged/regeneration": "Root",
};
export const jayceEffectSockets = {
  "jayce/stance_m": ["BUFFBONE_CSTM_SHOULDER"],
  "jayce/stance_r": ["BUFFBONE_CSTM_SHOULDER"],
  "jayce/stance_hammer": ["BUFFBONE_CSTM_WEAPON_1"],
  "jayce/ready_m": ["BUFFBONE_CSTM_WEAPON_1"],
  // JayceHyperChargeRangedAttack declares all three attachments for PassiveReadyRange.
  "jayce/ready_r": ["BUFFBONE_CSTM_WEAPON_1", "BUFFBONE_CSTM_WEAPON_GAP_1", "BUFFBONE_CSTM_WEAPON_GAP_2"],
  // JayceHyperCharge declares GAP_1 for Hex_Buff_Ready2. The project adds the opposite vent.
  "jayce/w_ready2": ["BUFFBONE_CSTM_WEAPON_GAP_1", "BUFFBONE_CSTM_WEAPON_GAP_2"],
};
// The mounted buff draws HitBubble. SiegeMin_Cas has its own attack instance.
const siegeAuraLayers = new Set(["HitBubble"]);
export const siegeCharge = {
  cast: "baron/siege_cast",
  collapseSeconds: .7, // VoidBall and VoidOrbglow reach zero size at this native age.
};
const baronFlights: Readonly<Partial<Record<string, string>>> = {
  ranged_minion: "baron/ranged_flight",
  siege_minion: "baron/siege_flight",
};

// Both teams use the same world size for the staff crystal glow.
export const staffCrystalScale = artScales.ranged_minion * 40 * .45;

function baronAura(kind: string, team: number) {
  if (kind === "melee_minion" || kind === "super_minion") return "baron/body";
  if (kind === "siege_minion") return "baron/siege_glow";
  if (kind === "ranged_minion") return team ? "baron/exalted_buf" : "baron/blue_ranged_glow";
}

function baronSystems(kind: string) {
  const names = new Set<string>();
  for (const team of [0, 1]) {
    const aura = baronAura(kind, team);
    if (aura) names.add(aura);
  }
  if (kind === "siege_minion") names.add(siegeCharge.cast);
  const flight = baronFlights[kind];
  if (flight) names.add(flight);
  for (const team of [0, 1]) {
    const impact = baronImpact(kind, team);
    if (impact) names.add(impact);
  }
  return [...names];
}

export function baronMount(kind: string, team: number) {
  const system = baronAura(kind, team);
  if (!system) return;
  if (system === "baron/body") return { system, scale: 1 };
  const bone = profileFor({ kind, team })?.hand;
  const scale = kind === "ranged_minion" ? staffCrystalScale : artScales.siege_minion * 40;
  return { system, bone, scale,
    onlyLayers: kind === "siege_minion" ? siegeAuraLayers : undefined };
}

export type TargetAttachment = { anchor: BodyAnchor; nativeY: number };
type CardAttachments = Readonly<Partial<Record<string, TargetAttachment>>>;

// Key by the card that triggered the stage, even when another unit wears it.
// nativeY is the emitted centre's offset in source units, before particle scaling.
export const cardAttachments: Readonly<Partial<Record<string, CardAttachments>>> = {
  // Nami_P_buf has no AutoBuffActivateAttachBoneName. Bind to the recipient's
  // origin and leave the water meshes' native +60 Y offsets intact.
  tidal_wave: { "tidal_wave/haste": { anchor: "baseOrigin", nativeY: 0 } },
  demacian_standard: { "demacian_standard/shield": { anchor: "dynamicCenter", nativeY: 80 } },
  medium_lightning: { "medium_lightning/shield": { anchor: "dynamicCenter", nativeY: 0 } },
  sun_disc: {
    "sun_disc/shield": { anchor: "dynamicCenter", nativeY: 100 },
    "sun_disc/pop": { anchor: "dynamicCenter", nativeY: 100 },
  },
  pool_of_reflection: {
    "pool_of_reflection/shield": { anchor: "dynamicCenter", nativeY: 118 },
    "pool_of_reflection/break": { anchor: "dynamicCenter", nativeY: 118 },
  },
  sivir: {
    "sivir/shield": { anchor: "shieldRest", nativeY: 85 },
    "sivir/shield_impact": { anchor: "shieldRest", nativeY: 85 },
  },
  nocturne: { "sivir/shield_impact": { anchor: "shieldRest", nativeY: 85 } },
  solar_flare: {
    "solar_flare/mark": { anchor: "center", nativeY: 0 },
    "solar_flare/consume": { anchor: "center", nativeY: 0 },
  },
};

type Binding = { system: string; scale: number; trigger?: "swing" | "area" | "buff" | "casting" };
// A missing bone follows the unit's position and facing. "Root" is a
// separate animated joint and may lift well above the feet.
type SkinIdle = { system: string; bone?: string; targetBone?: string };
const skinIdles: Record<string, SkinIdle[]> = skinIdleData;
export function skinIdleEffects(kind: string) {
  if (kind === "voidfish_ranged_single" || kind === "voidfish_ranged_army") return skinIdles.voidfish_ranged;
  return skinIdles[kind === "fiddlesticks" ? "scarecrow" : kind];
}
export function skinIdleHost(system: string) {
  return Object.keys(skinIdles).find(kind => skinIdles[kind].some(binding => binding.system === system));
}
// Skin0's complete downward arc extends along local -Z, opposite the rig's +Z.
// Keep the mesh at the cast origin. Its vertices already describe the hand travel.
export const wallopSwing = { system: "gnar/swoosh", yaw: Math.PI, scale: gnarMegaScale };
const rangedFishMissile = { system: "voidfish_ranged/missile", scale: artScales.voidfish_ranged * 40 };
export const missiles: Record<string, Binding> = {
  evolution_turret: { system: "evolution_turret/missile", scale: artScales.evolution_turret * 40 },
  gnar: { system: "gnar/boomerang", scale: gnarMiniScale },
  ashe: { system: "ashe/arrow", scale: artScales.ashe * 40 },
  anivia: { system: "anivia/missile", scale: artScales.anivia * 40 },
  sona: { system: "sona/basic", scale: artScales.sona * 40 },
  jayce: { system: "jayce/bullet", scale: artScales.jayce * 40 },
  graves: { system: "graves/missile", scale: artScales.graves * 40 },
  ivern: { system: "ivern/basic", scale: artScales.ivern * 40 },
  samira: { system: "samira/bullet", scale: artScales.samira * 40 },
  thorn_spitter: { system: "thorn_spitter/missile", scale: artScales.thorn_spitter * 40 },
  tristana: { system: "gwen_tristana/missile", scale: artScales.tristana * 40 },
  voidfish_ranged_army: rangedFishMissile,
  voidfish_ranged: rangedFishMissile,
  voidfish_ranged_single: rangedFishMissile,
  jack_in_the_box: { system: "jack_in_the_box/missile", scale: artScales.jack_in_the_box * 40 },
  kayle_ranged: { system: "kayle/native/sword", scale: artScales.kayle * 40 },
  ziggs: { system: "ziggs/basic", scale: artScales.ziggs * 40 },
  lulu: { system: "lulu/bolt", scale: artScales.lulu * 40 },
  pix: { system: "lulu/pix", scale: artScales.pix * 40 },
  pix_single: { system: "lulu/pix", scale: artScales.pix * 40 },
  corki: { system: "corki/bullet", scale: artScales.corki * 40 },
  jinx: { system: jinxRocket.flight, scale: jinxParticleScale },
  teemo: { system: "teemo/bolt", scale: artScales.teemo * 40 },
  sivir: { system: "sivir/blade", scale: artScales.sivir * 40 },
  twitch: { system: "twitch/bolt", scale: artScales.twitch * 40 },
  twisted_fate: { system: "twistedfate/card", scale: artScales.twisted_fate * 40 },
  malzahar: { system: "malzahar/basic", scale: artScales.malzahar * 40 },
  missfortune: { system: "missfortune/bullet", scale: artScales.missfortune * 40 },
  sun_disc: { system: "sun_disc/bolt", scale: artScales.sun_disc * 40 },
  kayle: { system: "kayle/native/sword", scale: artScales.kayle * 40 },
  blitzcrank: { system: "blitzcrank/qmis", scale: artScales.blitzcrank * 40 },
};
const alternateShots = {
  apex_turret: ["heimerdinger/charged"],
  teemo: ["teemo/blind"],
  sivir: ["sivir/return"],
  twitch: ["twitch/pierce"],
  twisted_fate: ["twistedfate/fan", "twistedfate/red", "twistedfate/blue"],
  corki: corkiRockets.map(r => r.flight),
  ashe: ["ashe/volley"],
  ziggs: ["ziggs/missile", "ziggs/missile2", "ziggs/missile3"],
};
export const projectileScales: Readonly<Record<string, number>> = Object.fromEntries(
  Object.entries(missiles).flatMap(([kind, shot]) => [
    shot.system, ...(alternateShots[kind as keyof typeof alternateShots] ?? []),
  ].map(name => [name, shot.scale])),
);

export const zForwardShots = new Set([
  "gnar", "ziggs", "voidfish_ranged", "voidfish_ranged_army", "voidfish_ranged_single", "kayle", "kayle_ranged",
]);

// A close shot may only have one snapshot in flight. Advance the emitter
// to its first visible update without advancing the projectile or its trail.
const firstUpdateAtRelease = new Set([
  "ashe/arrow", "ashe/volley", "ivern/basic", "lulu/bolt", "lulu/pix", "missfortune/bullet",
  "teemo/blind", "teemo/bolt", "twitch/bolt",
  "sivir/blade", "sivir/return",
  "ziggs/basic", "ziggs/missile", "ziggs/missile2", "ziggs/missile3",
  "twistedfate/card", "twistedfate/fan", "twistedfate/red", "twistedfate/blue",
]);
export function missileWarmup(name: string, liveHz: number, shot: boolean) {
  if (name === "jack_in_the_box/missile") return 1 / 60;
  if (name === "graves/missile") return 1 / liveHz;
  if (name === "blitzcrank/qmis" || name === "blitzcrank/qreturn") return 1 / liveHz;
  if (!shot) return 0;
  if (name === "sun_disc/bolt" || name === jinxRocket.flight || name === jinxMinigun.flight || name === "jayce/bullet")
    return 1 / 30;
  return firstUpdateAtRelease.has(name) ? 1 / liveHz : 0;
}

// The host already applied the launch offset and first movement. Fan rays
// leave one bow or hand. Crescendo keeps its offset from the instrument.
export function alignStraightShot(position: Vector3, muzzle: Vector3, kind: string,
  volley: boolean, ageTicks: number, origin?: Vector3) {
  const fan = kind === "ashe" || (kind === "twisted_fate" && volley);
  const blend = Math.max(0, 1 - ageTicks / 2);
  if (!fan) {
    const weight = kind === "sona" && volley ? 1 : blend;
    position.x += (muzzle.x - (origin?.x ?? 0)) * weight;
    position.z += (muzzle.z - (origin?.z ?? 0)) * weight;
  }
  if (!volley || fan || kind === "jinx") position.lerp(muzzle, blend);
  return position;
}

export function missile(
  shot: Pick<
    Frame["shots"][number],
    "sourceKind" | "baron" | "volley" | "form" | "empowered" | "bounce" | "direction" | "releaseRadius" | "action"
  > & { id?: number; group?: number | null; team?: number },
  viewer = 0,
) {
  const faction = factionMissiles[shot.sourceKind];
  if (faction) {
    const team = viewTeam(shot.team ?? 0, viewer);
    const profile = profileFor({ kind: shot.sourceKind, team })!;
    const scale = (modelScales as Record<string, number>)[profile.asset] * profile.scale;
    const empowered = shot.baron ? baronFlights[shot.sourceKind] : undefined;
    return { system: empowered ?? faction[team], scale };
  }
  const kind = shot.sourceKind;
  if (kind === "jinx") return { system: jinxWeapon(shot.form).flight, scale: jinxParticleScale };
  if (kind === "sona" && shot.volley) return { system: "sona/wave", scale: 0.5 };
  if (kind === "twisted_fate" && shot.volley) {
    const index = ((shot.id ?? 0) - (shot.group ?? 0)) % 3;
    return { system: alternateShots[kind][index], scale: missiles[kind].scale };
  }
  if (kind === "ziggs" && shot.empowered) {
    const shots = alternateShots[kind];
    return { system: shots[shot.bounce ?? 0] ?? shots[0], scale: missiles[kind].scale };
  }
  if (kind === "apex_turret" && shot.empowered)
    return { system: alternateShots[kind][0], scale: apexBeamScale };
  if (kind === "corki" && shot.volley)
    return { system: corkiRocket(shot.action).flight, scale: missiles.corki.scale };
  if ((kind === "ashe" && shot.volley) ||
      (kind === "teemo" && shot.empowered) || (kind === "twitch" && shot.direction))
    return { system: alternateShots[kind][0], scale: missiles[kind].scale };
  return missiles[shot.sourceKind];
}

export const castEffects: Record<string, Binding[]> = {
  "sona.crescendo": [{ system: "sona/cast", scale: 0.4 }],
  "hecarim.spirit-of-dread": [{ system: "hecarim/cas", scale: 0.4, trigger: "buff" }],
  "samira.inferno-trigger": [{ system: "samira/cas", scale: 0.3 }],
  "sion.soul-furnace": [{ system: "sion_w/Cas", scale: 0.4 }],
  "graves.quickdraw": [{ system: "graves/dash", trigger: "casting", scale: artScales.graves * 40 }],
  "ekko.chronobreak": [{ system: "ekko/r-ChargeUp", scale: 0.4 }],
  "demacian_standard.golden-aegis": [
    { system: "demacian_standard/nova", scale: (standardRule.radius + standardRule.active_skills[0].radius) / (153.06227423519815 * 3) },
  ],
  "jax.counter-strike": [{ system: "jax/buf", scale: 0.4 }],
  "belveth.void-surge": [{ system: "belveth/dash", scale: 0.4 }],
  "blitzcrank.power-fist": [{ system: "blitzcrank/ebuf", scale: artScales.blitzcrank * 40, trigger: "buff" }],
  "darius.noxian-guillotine": [{ system: "darius/execute", scale: 0.4, trigger: "swing" }],
  "garen.decisive-strike": [{ system: "garen/strike", scale: 0.4 }],
  "garen.judgment": [{ system: "garen/spin", scale: 0.4 }],
  "gwen.snip-snip": [{ system: "gwen/snip", scale: 0.4 }],
  "lulu.wild-growth": [{ system: "lulu/growth", scale: 0.4 }],
  "masteryi.highlander": [{ system: "masteryi/rush", scale: 0.4 }],
  "malzahar.void-swarm": [{ system: "malzahar/cast", scale: 0.4 }],
  // A shield broken on its cast step must not reappear as a one-shot cast.
  "nocturne.shroud-of-darkness": [{ system: "nocturne/shield", scale: 0.4, trigger: "buff" }],
  "nocturne.umbra-blades": [{ system: "nocturne/cleave", scale: ruleEffectScale["nocturne/cleave"], trigger: "area" }],
  "scuttle_crab.humility": [{ system: "scuttle_crab/randuin", scale: 0.4 }],
  "sivir.spell-shield": [{ system: "sivir/shield", scale: 0.4, trigger: "buff" }],
  "target_dummy.aftershock": [{ system: "aftershock/native/Buff", scale: 0.4 }],
  "thorn_spitter.deadly-spines": [{ system: "thorn_spitter/buff", scale: 0.4 }],
  "tristana.rapid-fire": [{ system: "gwen_tristana/rapid", scale: 0.4 }],
  "tryndamere.undying-rage": [{ system: "tryndamere/rage", scale: 0.4 }],
  "vine_lasher.grasping-roots": [{ system: "thorn_spitter/buff", scale: 0.4 }],
  "yorick.last-rites": [{ system: "yorick/rites", scale: artScales.yorick * 40, trigger: "buff" }],
  "soul_tentacle.faith-beyond-bounds": [{ system: "soul_tentacle/activation", scale: 0.4 }],
  "kayle.celestial-blessing": [{ system: "kayle/blessing", scale: 0.4 }],
  "gnar.rage-burst": [
    { system: "gnar/wallop_area", scale: gnarMegaScale },
    wallopSwing,
  ],
  "sun_disc.solar-aegis": [{ system: "locket", scale: ruleEffectScale.locket }],
  "xin.crescent-guard": [{ system: "xinzhao/crescent", scale: 0.4 }, { system: "xinzhao/guard", scale: artScales.xin * 40 }],
  "ornn.searing-charge": [{ system: "ornn/charge", trigger: "casting", scale: 0.4 }],
  "kayn.reaping-slash": [{ system: "kayn/dash", trigger: "casting", scale: artScales.kayn * 40 }],
  "twitch.spray-and-pray": [{ system: "twitch/spray", scale: 0.4 }],
};
export const buffEffects: Record<string, string> = {
  jax: "jax/buf",
  tristana: "gwen_tristana/rapid",
  hecarim: "hecarim/aoe",
  thorn_spitter: "thorn_spitter/buff",
  vine_lasher: "thorn_spitter/buff",
  target_dummy: "aftershock/native/Buff",
  nocturne: "nocturne/shield",
  sivir: "sivir/shield",
  xin: "xin_dash/buff",
  tryndamere: "tryndamere/rage",
  soul_tentacle: "soul_tentacle/activation",
};
export const spawnEffects: Record<string, string> = {
  imp: "imp/ghoul_activate",
  voidling: voidlingBirth.flash,
  sand_soldier: "azir/spawn",
  shurima_guard: "azir/spawn",
  xin: "xinzhao/crescent",
};
// These births follow the unit's deployment clock and can be restored from a snapshot.
export const deploymentEffects: Record<string, string> = {
  jack_in_the_box: "jack_in_the_box/spawn",
  void_gate: "void_gate/spawn",
  voidfish: voidfishBirth.system,
  voidfish_ranged: voidfishBirth.system,
  voidfish_ranged_army: voidfishBirth.system,
  voidfish_ranged_single: voidfishBirth.system,
};
export const deathEffects: Record<string, string> = {
  void_gate: "void_gate/death",
  void_spawn: "void_spawn/death",
  void_spawn_single: "void_spawn/death",
};
export const ambientEffects: Record<string, string[]> = {
  soul_tentacle: tentacleAmbient(1),
  void_gate: ["void_gate/idle"],
  pillar_of_ice: ["pillar_of_ice/pillar"],
  powder_keg: ["powder_keg/warning_ally", "powder_keg/warning_enemy"],
};

export const impacts: Record<string, string> = {
  jinx: jinxRocket.hit,
  ashe: "ashe/hit",
  azir: "azir/hit",
};
export const volleyImpacts: Record<string, string> = { ashe: "ashe/volley_hit" };
export const controlEffects: Record<string, string> = {
  Root: "morgana/rooted",
  Silence: "garen/silence",
  Stasis: "stasis/native/body",
};

// Additional independent effects use a public, position-bearing combat phase.
const assassinDash: Binding[] = [{ system: "kayn/assassin_dash", trigger: "casting", scale: artScales.kayn_assassin * 40 }];
const slayerDash: Binding[] = [{ system: "kayn/dash", trigger: "casting", scale: artScales.kayn_slayer * 40 }];
export function castBindings(skill: string, kind?: string): Binding[] {
  if (skill === "kayn.reaping-slash") {
    if (kind === "kayn_assassin") return assassinDash;
    if (kind === "kayn_slayer") return slayerDash;
  }
  return castEffects[skill] ?? [];
}
export const phaseEffects: Record<string, Record<string, string>> = {
  anivia: {
    "frost_storm:zone_hit": "anivia/storm_hit",
    "frost_storm:zone_full": "anivia/storm_full",
    "revival:hatch": "anivia/rebirth",
  },
  aurelionsol: { "active_strong:wave_hit": "aurelionsol_r/wave_hit" },
  kayle_ranged: { "attack_wave:hit": "kayle/wave_hit", "attack_wave:followup": "kayle/wave_hit" },
  jack_in_the_box: {
    "stealth:exit": "jack_in_the_box/aoe", "active:impact": "jack_in_the_box/aoe",
    "fright:hit": "jack_in_the_box/hit",
  },
  pantheon: tapHits,
  lightning: { "spell:strike": "lightning_spells/electrocute" },
  zap: { "spell:strike": "lightning_spells/stormsurge" },
  jax: { "counter_strike:explode": "jax/cas", "counter_strike:hit": "jax/tar" },
  target_dummy: { "aftershock:explode": "aftershock/native/AOE", "aftershock:hit": "aftershock/native/Tar" },
  xin: { "charge:hit": "xin_dash/hit" },
  kassadin: { "active:land": "kassadin/appear" },
  ekko: { "active:land": "ekko/r-Tar" },
  kayn: { "active:spin": "kayn/sweep" },
  kayn_assassin: { "active:spin": "kayn/assassin_sweep" },
  kayn_slayer: { "active:spin": "kayn/sweep" },
  reksai: { "deploy:hit": "reksai/emerge" },
  event_horizon: {
    "spell:meteor": "event_horizon/meteor",
    "spell:impact": "event_horizon/impact",
  },
  medium_lightning: { "spell:tower_disable": towerDisableSystem },
  solar_flare: { "spell:sunlight": "solar_flare/consume" },
  stellar_convergence: { "spell:execute": "stellar_convergence/execute" },
  ornn: { "charge:impact": "ornn/impact" },
  sion: {
    "shield:explode": "sion_w/Nova",
  },
  malphite: {
    "deployment_shield:break": "malphite/break",
    "active:impact": "malphite/aoe",
  },
  ziggs: { "bomb:impact": "ziggs/hit", "bomb:basic_impact": "ziggs/basic_hit" },
};
// Phases that play at a particular victim. Area casts can also carry an owner or a position.
export const receiverPhases = new Set([
  ...Object.values(tapHits),
  phaseEffects.lightning["spell:strike"], phaseEffects.jax["counter_strike:hit"], phaseEffects.xin["charge:hit"],
  phaseEffects.solar_flare["spell:sunlight"], phaseEffects.stellar_convergence["spell:execute"],
  phaseEffects.reksai["deploy:hit"],
  phaseEffects.target_dummy["aftershock:hit"],
  phaseEffects.jack_in_the_box["fright:hit"],
  phaseEffects.anivia["frost_storm:zone_hit"],
  phaseEffects.aurelionsol["active_strong:wave_hit"],
  phaseEffects.kayle_ranged["attack_wave:hit"],
]);

// These bursts use the receiver for sizing or occlusion, but stay on the map.
const groundContacts = new Set(["xin_dash/hit", "gnar/slam", jinxRocket.hit, jinxRocket.ground, baronSiegeHit,
  "medium_lightning/hit", "medium_lightning/hit_right", "heal/hit", "corrosion/hit",
  "void_spawn/burst", "mega_inferno_bomb/hit", "stellar_convergence/execute", "lightning_spells/electrocute"]);
export function contactAnchor(name: string) {
  if (name === "reksai/emerge") return "ground";
  return groundContacts.has(name) ? "world" : impactAnchor(name);
}

// Reserved contacts are selectable on a target in the inspector only.
export const reservedHitSystems = new Set([
  "anivia/hit",
  "convergent_pulse/hit", "tidal_wave/hit", "voidfish/melee_hit", "yorick/ghoul_hit",
  "heal/hit", "medium_lightning/hit", "medium_lightning/hit_right",
  "corrosion/hit", "solar_flare/hit",
]);

// The standalone effect preview has no combat event from which to read the target.
export const receiverHitSystems = new Set([
  "fiddlesticks/drain_target",
  "stellar_convergence/suction",
  ...attackHitSystems, ...Object.values(impacts), ...Object.values(volleyImpacts), ...receiverPhases,
  "aatrox/passive_hit", "gnar/slam", "jayce/field_hit", "ekko/r-Tar_Impact",
  "explosive_cask/hit", "mega_inferno_bomb/hit", "severing_bolt/hit", "severing_bolt/passive_hit", "sivir/shield_impact",
  "final_spark/hit", "powder_keg/hit",
  ...reservedHitSystems,
  "aurelionsol_q/end", "hecarim/qtar", jinxRocket.ground, "void_spawn/burst",
  ...towerHitSystems,
]);

export const channelSystems: Record<string, string> = {
  aurelionsol: "aurelionsol_q",
  malzahar: "malzahar/grasp",
  fiddlesticks: "fiddlesticks/tether",
  scarecrow: "fiddlesticks/tether",
};
export const channelSockets: Record<string, { bone: string; localOffset?: [number, number, number] }> = {
  aurelionsol_q: { bone: "Jaw" },
  "malzahar/grasp": { bone: "head", localOffset: [0, 5, 10] },
  "fiddlesticks/tether": { bone: "Chest" },
};
const voidSpawnEffects = ["spawn", "trail", "energy", "glow", "burst"].map(part => "void_spawn/" + part);
const revivalSystems = ["anivia/egg_timer", phaseEffects.anivia["revival:hatch"]];
export const stagedSystems: Record<string, string[]> = {
  anivia: revivalSystems,
  anivia_egg: revivalSystems,
  tombstone: tombstoneSystems,
  stellar_convergence: ["stellar_convergence/suction"],
  void_gate: ["void_gate/spit"],
  gold_ward: ["stasis/native/body"],
  stasis: ["stasis/native/body"],
  aurelionsol: ["aurelionsol_q/end"],
  azir: ["azir/beam"],
  blitzcrank: ["qcas", "qmis", "qreturn"].map((k) => "blitzcrank/" + k),
  apex_turret: ["apex_turret/death"],
  pantheon: arrivalSystems,
  ekko: [
    "end",
    "vanish",
    "r-TimeDevice_Active",
    "r-TrailEnd",
    "r-TrailEnd_Red",
    "r-RewindIndicator",
    "r-RewindIndicator_Red",
    "r-Tar_Impact",
    ...Array.from({ length: 6 }, (_, i) => "r-RewindPose" + (i + 1)),
  ].map((k) => "ekko/" + k),
  malzahar: ["malzahar/portal_start", "malzahar/portal_end", "malzahar/grasp_zone", "malzahar/grasp_zone_red"],
  voidling: [voidlingBirth.surface],
  fiddlesticks: ["fiddlesticks/channel", "fiddlesticks/drain_target"],
  void_spawn: voidSpawnEffects,
  void_spawn_single: voidSpawnEffects,
  demacian_standard: [
    "demacian_standard/fall",
    "demacian_standard/fall_red",
    "demacian_standard/landing",
    "demacian_standard/flag",
    ...standardTeamGlow,
    "demacian_standard/shield",
  ],
  event_horizon: ["event_horizon/meteor_red", "event_horizon/impact_red"],
  gwen: ["gwen_tristana/mist"],
  hecarim: ["hecarim/qcas", "hecarim/qbuf", "hecarim/qtar"],
  kassadin: ["kassadin/idle_blade"],
  kayle: ["kayle/native/wave"],
  kayle_ranged: ["kayle/native/wave", phaseEffects.kayle_ranged["attack_wave:hit"]],
  malphite: ["malphite/shield"],
  medium_lightning: [
    ...towerHitSystems,
  ],
  missfortune: ["trail", "left", "right", "end_left", "end_right"].map(
    (k) => "missfortune_w/" + k,
  ),
  pool_of_reflection: ["pool_of_reflection/shield", "pool_of_reflection/break"],
  samira: ["samira/ready"],
  twitch: ["twitch/pierce", "twitch/stealth_enter", "twitch/stealth_exit"],
  twisted_fate: ["twistedfate/red", "twistedfate/blue"],
  reksai: [
    "reksai/knockup",
    "reksai/emerge_cast",
    "reksai/travel",
    "reksai/swipe",
    "reksai/swipe_second",
  ],
  scuttle_crab: [
    "scuttle_crab/normal_ward_antenna_wake",
    "scuttle_crab/shrine_green",
    "scuttle_crab/shrine_red",
  ],
  sett: ["full_body", "cast_body", "warning", "min", "max"].map(
    (k) => "sett/" + k,
  ),
  severing_bolt: ["severing_bolt/hit"],
  sion: ["sion_w/Shield"],
  sivir: ["sivir/shield_impact"],
  solar_flare: ["solar_flare/mark"],
  sona: ["sona/heal_self"],
  soul_tentacle: tentacleAreaSystems,
  tibbers: ["airdrop_bear/aura"],
  void_scuttle_crab: [
    "scuttle_crab/void_ward_antenna_wake",
    "scuttle_crab/void_z_visionring_green",
    "scuttle_crab/void_z_visionring_red",
  ],
  ziggs: ["ziggs/missile2", "ziggs/missile3", "ziggs/passive"],
};
// Effects chosen by a combat phase, area, target state or model socket in BattleEffects.
const rangedFishRegeneration = ["voidfish_ranged/regeneration"];
export const skillEffects: Record<string, readonly string[]> = {
  [tombstoneGather.skill]: [tombstoneGather.system],
  "powder_keg.volatile-powder": ["powder_keg/hit"],
  "explosive_cask.volatile-powder": ["explosive_cask/hit"],
  "final_spark.dazzling-radiance": ["final_spark/hit"],
  "mega_inferno_bomb.inferno-cannon": ["mega_inferno_bomb/hit"],
  "severing_bolt.severing-thunder": ["severing_bolt/passive_hit"],
  "apex_turret.hextech-piercing-laser": alternateShots.apex_turret,
  "corki.missile-barrage": corkiRockets.flatMap(r => [r.flight, r.blast]),
  "teemo.blinding-dart": alternateShots.teemo,
  "twisted_fate.wild-cards": alternateShots.twisted_fate,
  "twitch.spray-and-pray": alternateShots.twitch,
  "ziggs.bouncing-bomb": [...alternateShots.ziggs, "ziggs/passive", phaseEffects.ziggs["bomb:impact"]],
  "demacian_standard.golden-aegis": ["demacian_standard/shield"],
  "ekko.chronobreak": [...stagedSystems.ekko, phaseEffects.ekko["active:land"]],
  "gwen.hallowed-mist": ["gwen_tristana/mist"],
  "hecarim.spirit-of-dread": [buffEffects.hecarim],
  "jax.counter-strike": Object.values(phaseEffects.jax),
  "kassadin.riftwalk": [phaseEffects.kassadin["active:land"]],
  "malphite.ground-slam": [phaseEffects.malphite["active:impact"]],
  "missfortune.strut": stagedSystems.missfortune,
  "ornn.searing-charge": [phaseEffects.ornn["charge:impact"]],
  "reksai.queen-s-wrath": ["reksai/buff", "reksai/swipe", "reksai/swipe_second"],
  "scarecrow.dread-effigy": ["fiddlesticks/awaken", "fiddlesticks/eye_flash"],
  "samira.inferno-trigger": stagedSystems.samira,
  "sett.haymaker": stagedSystems.sett,
  "sion.soul-furnace": ["sion_w/Shield", phaseEffects.sion["shield:explode"]],
  "sivir.spell-shield": stagedSystems.sivir,
  "nocturne.shroud-of-darkness": stagedSystems.sivir,
  "target_dummy.aftershock": Object.values(phaseEffects.target_dummy),
  "xin.audacious-charge": [buffEffects.xin, phaseEffects.xin["charge:hit"]],
  "evolution_turret.hextech-repair": ["evolution_turret/spawn"],
  ...Object.fromEntries(Object.values(unitPresentation).flatMap(p => Object.entries(p?.skillEffects ?? {}))),
  "medium_lightning.sky-splitter": ["medium_lightning/shield"],
  "sun_disc.solar-aegis": ["sun_disc/shield", "sun_disc/pop"],
  "tidal_wave.surging-tides": ["tidal_wave/haste"],
  "pix.faerie-siphon": ["pix/siphon"],
  "shurima_guard.sand-aegis": ["azir/shield"],
  "olaf.vicious-strikes": ["olaf/cas", "olaf/shield", "olaf/buf_glow", "olaf/buf_blood"],
  "olaf.ragnarok": ["olaf/r_cas", "olaf/r_buf", "olaf/r_buff_weap"],
  "malzahar.nether-grasp": ["malzahar/grasp", "malzahar/grasp_zone", "malzahar/grasp_zone_red"],
  "voidfish_ranged.void-regeneration": rangedFishRegeneration,
  "voidfish_ranged_army.void-regeneration": rangedFishRegeneration,
  "ashe.volley": [...alternateShots.ashe, volleyImpacts.ashe],
  "anivia.glacial-storm": ["anivia/storm", "anivia/storm_red",
    phaseEffects.anivia["frost_storm:zone_full"], phaseEffects.anivia["frost_storm:zone_hit"]],
  "aurelionsol.falling-star-the-skies-descend": [
    "tell", "tell_enemy", "missile", "impact", "strong_tell", "strong_missile", "strong_impact",
    "wave", "wave_enemy", "wave_hit",
  ].map(stage => "aurelionsol_r/" + stage),
  "sona.crescendo": ["sona/wave"],
};
// Passive stages are reachable even with an empty active slot. Keep the
// branch-specific systems above separate from these live dependencies.
const passiveStages: Record<string, readonly string[]> = {
  jack_in_the_box: [phaseEffects.jack_in_the_box["stealth:exit"], phaseEffects.jack_in_the_box["fright:hit"]],
  apex_turret: stagedSystems.apex_turret,
  aurelionsol: [channelSystems.aurelionsol, ...stagedSystems.aurelionsol],
  azir: stagedSystems.azir,
  blitzcrank: stagedSystems.blitzcrank,
  daisy: stagedSystems.daisy,
  demacian_standard: stagedSystems.demacian_standard.filter(name => name !== "demacian_standard/shield"),
  fiddlesticks: [channelSystems.fiddlesticks, ...stagedSystems.fiddlesticks],
  scarecrow: [channelSystems.scarecrow, ...stagedSystems.fiddlesticks],
  hecarim: stagedSystems.hecarim,
  kassadin: stagedSystems.kassadin,
  kayle_ranged: stagedSystems.kayle_ranged,
  malphite: ["malphite/shield", phaseEffects.malphite["deployment_shield:break"]],
  malzahar: ["malzahar/portal_start", "malzahar/portal_end"],
  voidling: stagedSystems.voidling,
  pantheon: stagedSystems.pantheon,
  reksai: ["reksai/travel", "reksai/knockup", "reksai/emerge_cast", phaseEffects.reksai["deploy:hit"]],
  scuttle_crab: stagedSystems.scuttle_crab,
  sivir: alternateShots.sivir,
  soul_tentacle: stagedSystems.soul_tentacle,
  anivia: revivalSystems,
  tombstone: stagedSystems.tombstone,
  twitch: ["twitch/stealth_enter", "twitch/stealth_exit"],
  void_gate: stagedSystems.void_gate,
  void_scuttle_crab: stagedSystems.void_scuttle_crab,
  void_spawn: stagedSystems.void_spawn,
  void_spawn_single: stagedSystems.void_spawn_single,
};
const relatedForms: Record<string, string[]> = {
  kayn: ["kayn_assassin", "kayn_slayer"],
  azir: ["sand_soldier"],
  belveth: ["voidfish"],
  lulu: ["pix"],
  voidfish_ranged_army: ["voidfish_ranged"],
  ivern: ["daisy"],
  malzahar: ["voidling"],
  scarecrow: ["fiddlesticks"],
  inhibitor: ["melee_minion", "ranged_minion", "siege_minion", "super_minion"],
  tombstone: ["imp"],
  queen_nest: ["nest_reksai"],
  rift_herald: ["voidmite"],
  void_gate: ["void_spawn_single"],
  void_summoning: ["voidfish"],
  kayle: ["kayle_ranged"],
};
// The standalone workbench objects expose some inherited skills by their original display name.
const inheritedSkills: Record<string, { id: string; name: string }[]> = {
  olaf_single: olaf.active_skills,
  pix_single: pix.active_skills,
  sand_soldier: shurima_guard.active_skills,
  void_spawn_single: void_spawn.active_skills,
  voidfish_ranged_single: voidfish_ranged.active_skills,
};
export function effectSkill(kind: string, skill: string) {
  return inheritedSkills[kind]?.find(choice => choice.name === skill)?.id ?? skill;
}
// Shared by the live loadout and workbench. Extra forms and unselected
// variants belong to the workbench catalog only.
function unitSystems(kind: string, skills: readonly string[], scope: "equipped" | "catalog") {
  const catalog = scope === "catalog";
  return [
    missiles[kind]?.system,
    spawnEffects[kind],
    deploymentEffects[kind],
    deathEffects[kind],
    catalog && buffEffects[kind],
    impacts[kind],
    ...(ambientEffects[kind] ?? []),
    ...structureSystems(kind),
    ...(skinIdleEffects(kind) ?? []).map(binding => binding.system),
    // The catalog also includes live passive stages. A returning projectile
    // can be independent of a skill shared by several units (Sivir / Nocturne).
    ...(catalog ? stagedSystems[kind] ?? [] : []),
    ...(passiveStages[kind] ?? []),
    ...(unitPresentation[kind]?.baseEffects ?? []),
    ...attackImpactSystems(kind, skills),
    ...animationEffectSystems(kind, skills),
  ].filter((name): name is string => !!name);
}

export function equippedSystems(kind: string, skill?: string | null) {
  const selected = skill && effectSkill(kind, skill);
  return [
    ...(selected === "kayn.reaping-slash" && phaseEffects[kind] ? [phaseEffects[kind]["active:spin"]] : []),
    ...(selected?.endsWith(".hand-of-baron") ? baronSystems(kind) : []),
    ...unitSystems(kind, selected ? [selected] : [], "equipped"),
    ...(selected ? skillEffects[selected] ?? [] : []),
    ...(selected ? castBindings(selected, kind).map(binding => binding.system) : []),
  ];
}

// The same variant filters apply to a spell in hand and a revealed enemy spell.
export function spellPhaseSystems({ key, team, enhanced }: Spell, seat: number) {
  if (!enhanced && (key === "event_horizon" || key === "solar_flare")) return [];
  const phases = key === "stellar_convergence" && !enhanced
    ? []
    : Object.values(phaseEffects[key] ?? {});
  return [
    ...phases.map(name => key === "event_horizon" && team !== seat ? name + "_red" : name),
    ...(stagedSystems[key] ?? []),
  ];
}

export function associatedSystems(
  kind: string,
  skills: readonly string[],
  members: readonly string[] = [],
) {
  const result = new Set<string>();
  const selected = skills.map(skill => effectSkill(kind, skill));
  for (const id of new Set([kind, ...members, ...(relatedForms[kind] ?? [])])) {
    if (selected.some(skill => skill.endsWith(".hand-of-baron")))
      for (const system of baronSystems(id)) result.add(system);
    for (const skill of selected)
      for (const binding of castBindings(skill, id)) result.add(binding.system);
    for (const name of [
      channelSystems[id],
      ...unitSystems(id, selected, "catalog"),
      ...Object.values(phaseEffects[id] ?? {}),
    ])
      if (name) result.add(name);
    for (const volley of [false, true])
      for (const form of [false, true])
        for (const empowered of [false, true]) {
          const flight = missile({ sourceKind: id, volley, form, empowered });
          if (flight) result.add(flight.system);
        }
    if (volleyImpacts[id]) result.add(volleyImpacts[id]);
    for (const team of [0, 1])
      for (const enhanced of [false, true]) {
        if (enhanced && id === "corrosion" && !selected.includes("corrosion.empowered-corrosion")) continue;
        for (const layer of spellLayers(previewSpell(id, team, enhanced), 0))
          result.add(layer.system);
      }
  }
  for (const skill of selected) {
    for (const name of skillEffects[skill] ?? []) result.add(name);
  }
  return [...result];
}

// Skin0 idleParticlesEffects and the reference character wrappers name these
// sockets explicitly. A missing socket must not move its emitter to the feet.
// AnnieTibbers_Idle_head resolves to an empty system.
export const bearFireBones = {
  "airdrop_bear/aura": ["Buffbone_Glb_Ground_Loc"],
  "airdrop_bear/body": ["spine1"],
  "airdrop_bear/arm": ["R_Elbow", "L_Elbow"],
  "airdrop_bear/hand": ["R_Buffbone_Glb_hand_Loc", "L_Buffbone_Glb_hand_Loc"],
  "airdrop_bear/leg": ["R_KneeLower", "L_KneeLower"],
  "airdrop_bear/foot": ["R_foot", "L_foot"],
};
export const strutBones = {
  left: "buffbone_cstm_weapon_2",
  right: "buffbone_glb_weapon_1",
};
