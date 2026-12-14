import { tidalEndAge } from "./tidal-wave";
import artScales from "./model-art-scales.json";
import { sourceSize } from "./spell-size-references";
import { structureSystems } from "./structure-effects";
import { freezeTicks, spellRadii } from "./deployment-preview";
import { demacian_standard as standardRule, stellar_convergence as stellarRule, olaf, pix, shurima_guard, void_spawn, voidfish_ranged } from "../../content/battle_rules.json";
import { ruleEffectScale, wallopGroundScale, freezeRimLayers, oriannaFieldHeight, oriannaOrbHeight, voidfishBirth } from "./effect-calibration";
import { factionMissiles, unitPresentation } from "./unit-presentation";
import { attackHitSystems, attackImpactSystems, baronRangedHit, baronSiegeHit } from "./attack-impact";
import { animationEffectSystems } from "./animation-effects";
import { profileFor, alternateProfile } from "./battle-motion";
import modelScales from "./model-effect-scales.json";
import skinIdleData from "../../content/skin_idle_effects.json";
import type { BodyAnchor } from "./battle-anchors";
import type { Frame } from "./battle-field";
import { jinxParticleScale, jinxRocket, jinxWeapon } from "./jinx-effects";

export const unitEffectSockets: Record<string, string> = {
  "sun_disc/cast": "joint2",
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

export function baronSystems(kind: string) {
  const names = new Set<string>();
  for (const team of [0, 1]) {
    const aura = baronAura(kind, team);
    if (aura) names.add(aura);
  }
  if (kind === "siege_minion") {
    names.add(baronSiegeHit);
    names.add(siegeCharge.cast);
  }
  const flight = baronFlights[kind];
  if (flight) names.add(flight);
  if (kind === "ranged_minion") names.add(baronRangedHit);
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
  medium_lightning: { "medium_lightning/shield": { anchor: "shieldBone", nativeY: 0 } },
  sun_disc: {
    "sun_disc/shield": { anchor: "shieldBone", nativeY: 100 },
    "sun_disc/block": { anchor: "shieldBone", nativeY: 100 },
    "sun_disc/pop": { anchor: "shieldBone", nativeY: 100 },
  },
  pool_of_reflection: {
    "pool_of_reflection/shield": { anchor: "shieldBone", nativeY: 118 },
    "pool_of_reflection/break": { anchor: "shieldBone", nativeY: 118 },
  },
  sivir: {
    "sivir/shield": { anchor: "shieldRest", nativeY: 85 },
    "sivir/shield_impact": { anchor: "shieldRest", nativeY: 85 },
  },
  solar_flare: {
    "solar_flare/mark": { anchor: "center", nativeY: 0 },
    "solar_flare/consume": { anchor: "center", nativeY: 0 },
  },
};

export type Spell = Frame["spells"][number];
type Binding = { system: string; scale: number };
type SkinIdle = { system: string; bone: string; targetBone?: string };
const skinIdles: Record<string, SkinIdle[]> = skinIdleData;
export function skinIdleEffects(kind: string) {
  if (kind === "voidfish_ranged_single" || kind === "voidfish_ranged_army") return skinIdles.voidfish_ranged;
  return skinIdles[kind === "fiddlesticks" ? "scarecrow" : kind];
}
export function skinIdleHost(system: string) {
  return Object.keys(skinIdles).find(kind => skinIdles[kind].some(binding => binding.system === system));
}
// Recover each form’s particle conversion from its baked rig and current scene scale.
export const gnarMiniScale = modelScales.gnar * profileFor({ kind: "gnar", team: 0 })!.scale;
export const gnarMegaScale = modelScales["gnar-alt"] * alternateProfile("gnar")!.scale;
// Skin0's complete downward arc extends along local -Z, opposite the rig's +Z.
// Keep the mesh at the cast origin. Its vertices already describe the hand travel.
export const wallopSwing = { system: "gnar/swoosh", yaw: Math.PI, scale: gnarMegaScale };
type SpellLayer = {
  reference: keyof typeof sourceSize;
  system: string;
  scale: number;
  start: number;
  stop?: number;
  height?: number;
  innerFraction?: number;
  enemyTint?: boolean;
  releaseLayers?: ReadonlySet<string>;
  lingerAtRest?: boolean;
  mutedLayers?: ReadonlySet<string>;
  sampleOffset?: number;
  sampleRate?: number;
  // Native particle age at the impact tick. The remaining tail runs at 1x.
  sampleAtImpact?: number;
  motion?: "arc" | "tidal";
};
const rangedFishMissile = { system: "voidfish_ranged/missile", scale: artScales.voidfish_ranged * 40 };
export const missiles: Record<string, Binding> = {
  gnar: { system: "gnar/boomerang", scale: gnarMiniScale },
  ashe: { system: "ashe/arrow", scale: 0.4 },
  anivia: { system: "anivia/missile", scale: 0.44 },
  sona: { system: "sona/basic", scale: 0.4 },
  jayce: { system: "jayce/bullet", scale: artScales.jayce * 40 },
  graves: { system: "graves/missile", scale: 0.6 },
  ivern: { system: "ivern/basic", scale: 0.4 },
  samira: { system: "samira/bullet", scale: 0.408 },
  thorn_spitter: { system: "thorn_spitter/missile", scale: 0.5333 },
  tristana: { system: "gwen_tristana/missile", scale: 0.4 },
  voidfish_ranged_army: rangedFishMissile,
  voidfish_ranged: rangedFishMissile,
  voidfish_ranged_single: rangedFishMissile,
  jack_in_the_box: { system: "jack_in_the_box/missile", scale: 0.28 },
  kayle_ranged: { system: "kayle/native/sword", scale: 0.12 },
  ziggs: { system: "ziggs/basic", scale: 0.56 },
  lulu: { system: "lulu/bolt", scale: 0.4 },
  pix: { system: "lulu/pix", scale: 0.4 },
  pix_single: { system: "lulu/pix", scale: 0.4 },
  corki: { system: "corki/bullet", scale: 0.4 },
  jinx: { system: jinxRocket.flight, scale: jinxParticleScale },
  teemo: { system: "teemo/bolt", scale: 0.4 },
  sivir: { system: "sivir/blade", scale: 0.4 },
  twitch: { system: "twitch/bolt", scale: 0.4 },
  twisted_fate: { system: "twistedfate/card", scale: 0.4 },
  malzahar: { system: "malzahar/basic", scale: 0.4 },
  missfortune: { system: "missfortune/bullet", scale: 0.4 },
  apex_turret: { system: "heimerdinger/apex", scale: 0.4 },
  sun_disc: { system: "sun_disc/bolt", scale: artScales.sun_disc * 40 },
  pantheon: { system: "pantheon/spear", scale: 0.4 },
  kayle: { system: "kayle/native/sword", scale: 0.4 },
  blitzcrank: { system: "blitzcrank/qmis", scale: 0.4 },
};
export function missile(
  shot: Pick<
    Frame["shots"][number],
    "sourceKind" | "baron" | "volley" | "form" | "empowered" | "bounce" | "direction" | "releaseRadius"
  > & { id?: number; group?: number | null; team?: number },
) {
  const faction = factionMissiles[shot.sourceKind];
  if (faction) {
    const team = shot.team === 1 ? 1 : 0;
    const profile = profileFor({ kind: shot.sourceKind, team })!;
    const scale = (modelScales as Record<string, number>)[profile.asset] * profile.scale;
    const empowered = shot.baron ? baronFlights[shot.sourceKind] : undefined;
    return { system: empowered ?? faction[team], scale };
  }
  if (shot.sourceKind === "apex_turret" && shot.volley)
    return { system: "heimerdinger/charged", scale: 0.4 };
  if (shot.sourceKind === "teemo" && shot.empowered)
    return { system: "teemo/blind", scale: 0.4 };
  if (shot.sourceKind === "twitch" && shot.direction)
    return { system: "twitch/pierce", scale: 0.4 };
  if (shot.sourceKind === "jinx")
    return { system: jinxWeapon(shot.form).flight, scale: jinxParticleScale };
  if (shot.sourceKind === "twisted_fate") {
    const cards = ["twistedfate/fan", "twistedfate/red", "twistedfate/blue"];
    return {
      system: shot.volley
        ? cards[((shot.id ?? 0) - (shot.group ?? 0)) % 3]
        : "twistedfate/card",
      scale: 0.48,
    };
  }
  if (shot.sourceKind === "corki" && shot.volley)
    return { system: "corki/rocket", scale: 0.4 };
  if (shot.sourceKind === "ashe" && shot.volley)
    return { system: "ashe/volley", scale: 0.4 };
  if (shot.sourceKind === "sona" && shot.volley)
    return { system: "sona/wave", scale: 0.5 };
  if (shot.sourceKind === "ziggs" && shot.empowered)
    return {
      system:
        ["ziggs/missile", "ziggs/missile2", "ziggs/missile3"][
          shot.bounce ?? 0
        ] ?? "ziggs/missile",
      scale: 0.56,
    };
  return missiles[shot.sourceKind];
}

const oriannaSharedTrails = new Set(["Start_Trail", "Start_Trail_Glow"]);
// The five pillars leave debris at the end of the cage.
const cageRelease = new Set(["Groundhole1", "Pebbles1"]);

// Project adaptations use source-space radii. Timings are relative to authoritative release/impact.
export function spellLayers(s: Spell, seat: number): SpellLayer[] {
  const enemy = s.team !== seat,
    red = enemy ? "_red" : "",
    { outer: r, inner } = spellRadii(s);
  const layer = (
    name: string,
    reference: keyof typeof sourceSize,
    dimension: number,
    start = s.born,
    stop?: number,
  ): SpellLayer => ({ system: s.key + "/" + name, reference, scale: dimension / sourceSize[reference].value, start, stop });
  switch (s.key) {
    case "heal": {
      return [
        layer("warning" + red, "redemption", r, s.born, s.impact),
        layer("impact" + red, "redemption", r, s.impact),
      ];
    }
    case "final_spark":
      return ["cast", "beam"].map((n) => ({
        ...layer(n, "luxLength", s.range ?? 800),
        height: (160 * (s.range ?? 800)) / sourceSize.luxLength.value,
      }));
    case "solar_flare":
      return [
        { ...layer("warning" + red, "solarFlare", r, s.born + 5, s.impact), innerFraction: inner / r },
        layer("impact", "solarFlare", r, s.impact),
      ];
    case "medium_lightning":
      return [
        layer(
          enemy ? "warning_enemy" : "warning",
          "skySplitter", r,
          enemy ? Math.max(s.born, s.impact - 20) : s.born,
          s.impact,
        ),
        layer("strike", "skySplitter", r, s.impact),
      ];
    case "event_horizon":
      return [
        // The native one-shot ground ring and Orbit live for 1 s. They overlap
        // the first 0.25 s of the cage as its ring fades in and the pillars rise.
        layer("warning" + red, "eventHorizon", r),
        { ...layer("cage" + red, "eventHorizon", r, s.impact, s.end), releaseLayers: cageRelease },
      ];
    case "stellar_convergence":
      return [
        { ...layer("zone" + red, "stellarField", r, s.born, s.end), lingerAtRest: true },
        {
          ...layer("core" + red, "stellarCore", s.innerRadius ?? stellarRule.inner_radius, s.born, s.end),
          lingerAtRest: true,
        },
      ];
    case "pool_of_reflection":
      return [
        { ...layer("area", "reflection", r, s.born, s.end), lingerAtRest: true },
        ...(enemy ? [{ ...layer("area_red", "reflection", r, s.born, s.end), sampleRate: 52 / Math.max(1, s.end - s.born) }] : []),
      ];
    case "convergent_pulse": {
      const scale = r / sourceSize.pulse.value;
      // The floor sits at -30. The same swirl is at +100 in the field system
      // and -50 in the ball system, giving a ball anchor 150 units above it.
      return [
        { ...layer("pulse", "pulse", r), height: oriannaFieldHeight * scale, enemyTint: enemy },
        { ...layer("ball", "pulse", r), height: oriannaOrbHeight * scale, mutedLayers: oriannaSharedTrails, enemyTint: enemy },
      ];
    }
    case "severing_bolt":
      return [
        layer("warning", "severingBolt", r, s.born + 10),
        ...(enemy ? [layer("warning_red", "severingBolt", r, s.born + 10)] : []),
        layer("impact", "severingBolt", r, s.impact),
      ];
    case "mega_inferno_bomb": {
      return [
        {
          ...layer(
            enemy ? "warning_enemy" : "warning_ally",
            "megaInferno", r,
            s.born,
            s.impact,
          ),
          innerFraction: inner / r,
          sampleRate: 30 / Math.max(1, s.impact - s.born),
        },
        { ...layer("missile", "megaInferno", r, s.born, s.impact), motion: "arc" },
        layer("impact", "megaInferno", r, s.impact),
      ];
    }
    case "stasis": {
      const flightTicks = Math.max(1, s.impact - s.born);
      // The decal's creation sound is ~0.59 s before the first gold frame.
      // Short flights compress the build-up, then continue at native speed.
      const leadTicks = Math.min(12, Math.max(1, Math.round(flightTicks * 0.6)));
      return [
        {
          ...layer("native/warning" + red, "stasisRing", r, s.born, s.impact),
          sampleRate: Math.max(1, 20 / flightTicks),
        },
        {
          ...layer("native/flight", "stasisFlight", r, s.born, s.impact),
          motion: "arc",
        },
        { ...layer("native/landing" + red, "stasisRing", r, s.impact - leadTicks), sampleAtImpact: 0.6 },
        layer("native/impact", "stasisImpact", r, s.impact),
      ];
    }
    case "freeze":
      return [
        {
          ...layer("iceborn", "iceborn", s.radius ?? r, s.impact, s.impact + freezeTicks),
          sampleRate: 2 / 3,
          mutedLayers: freezeRimLayers,
        },
        ...(s.enhanced ? [layer("trundle", "frozenDomain", r, s.impact, s.end)] : []),
      ];
    case "tidal_wave": {
      const width = s.waveWidth ?? 160;
      // Both child tracks evaluate their own parent rotation and offset once.
      return [
        { ...layer("splash", "tidalWidth", width, s.impact), motion: "tidal" },
        { ...layer("wave", "tidalWidth", width, s.impact, s.end), motion: "tidal" },
        { ...layer("splash_end", "tidalWidth", width, s.impact + tidalEndAge(s) * 20), motion: "tidal" },
      ];
    }
    case "airdrop_bear":
      return [layer("impact", "bearImpact", r, s.impact)];
    case "corrosion":
      // W_Cas leads into the same authoritative field window for both variants.
      return [
        ...(s.enhanced ? [layer("cast", "corrosion", r, s.born)] : []),
        { ...layer("area" + red, "corrosion", r, s.impact, s.end), lingerAtRest: true },
      ];
    case "explosive_cask":
      return [
        { ...layer("flight", "cask", r, s.born, s.impact), height: 2.4, motion: "arc" },
        { ...layer("native_end", "cask", r, s.impact), height: 2.4 },
      ];
    case "void_summoning":
      return [
        {
          system: "void_summoning",
          enemyTint: enemy,
          reference: "voidSummoning",
          scale: r / sourceSize.voidSummoning.value,
          start: s.impact,
          stop: s.end,
        },
      ];
    default:
      return [];
  }
}
export const castEffects: Record<string, Binding[]> = {
  "sona.crescendo": [{ system: "sona/cast", scale: 0.4 }],
  "hecarim.spirit-of-dread": [{ system: "hecarim/cas", scale: 0.4 }],
  "samira.inferno-trigger": [{ system: "samira/cas", scale: 0.3 }],
  "sion.soul-furnace": [{ system: "sion_w/Cas", scale: 0.4 }],
  "graves.quickdraw": [{ system: "graves/dash", scale: 0.6 }],
  "ekko.chronobreak": [{ system: "ekko/r-ChargeUp", scale: 0.4 }],
  "demacian_standard.golden-aegis": [
    { system: "demacian_standard/nova", scale: (standardRule.radius + standardRule.active_skills[0].radius) / (153.06227423519815 * 3) },
  ],
  "reksai.queen-s-wrath": [{ system: "reksai/buff", scale: 0.4 }],
  "xin.audacious-charge": [{ system: "xin_dash/buff", scale: 0.4 }],
  "jax.counter-strike": [{ system: "jax/buf", scale: 0.4 }],
  "belveth.void-surge": [{ system: "belveth/dash", scale: 0.4 }],
  "blitzcrank.power-fist": [{ system: "blitzcrank/ebuf", scale: 0.4 }],
  "darius.noxian-guillotine": [{ system: "darius/execute", scale: 0.4 }],
  "garen.decisive-strike": [{ system: "garen/strike", scale: 0.4 }],
  "garen.judgment": [{ system: "garen/spin", scale: 0.4 }],
  "gwen.snip-snip": [{ system: "gwen/snip", scale: 0.4 }],
  "jack_in_the_box.fright": [{ system: "jack_in_the_box/aoe", scale: 0.4 }],
  "lulu.wild-growth": [{ system: "lulu/growth", scale: 0.4 }],
  "masteryi.highlander": [{ system: "masteryi/rush", scale: 0.4 }],
  "malzahar.void-swarm": [{ system: "malzahar/cast", scale: 0.4 }],
  "nocturne.shroud-of-darkness": [{ system: "nocturne/shield", scale: 0.4 }],
  "nocturne.umbra-blades": [{ system: "nocturne/cleave", scale: 0.4 }],
  "pillar_of_ice.frozen-domain": [{ system: "trundle/domain", scale: 0.4 }],
  "scuttle_crab.humility": [{ system: "scuttle_crab/randuin", scale: 0.4 }],
  "sivir.spell-shield": [{ system: "sivir/shield", scale: 0.4 }],
  "target_dummy.aftershock": [{ system: "aftershock/native/Buff", scale: 0.4 }],
  "thorn_spitter.deadly-spines": [{ system: "thorn_spitter/buff", scale: 0.4 }],
  "tristana.rapid-fire": [{ system: "gwen_tristana/rapid", scale: 0.4 }],
  "tryndamere.undying-rage": [{ system: "tryndamere/rage", scale: 0.4 }],
  "vine_lasher.grasping-roots": [{ system: "thorn_spitter/buff", scale: 0.4 }],
  "yorick.last-rites": [{ system: "yorick/rites", scale: 0.4 }],
  "soul_tentacle.faith-beyond-bounds": [{ system: "soul_tentacle/activation", scale: 0.4 }],
  "kayle.celestial-blessing": [{ system: "kayle/blessing", scale: 0.4 }],
  "gnar.rage-burst": [
    { system: "gnar/wallop_area", scale: wallopGroundScale },
    wallopSwing,
  ],
  "sun_disc.solar-aegis": [{ system: "locket", scale: ruleEffectScale.locket }],
  "xin.crescent-guard": [{ system: "xinzhao/crescent", scale: 0.4 }],
  "ornn.searing-charge": [{ system: "ornn/charge", scale: 0.4 }],
  "kayn.reaping-slash": [{ system: "kayn/dash", scale: 0.4 }],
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
  xin: "xinzhao/guard",
  tryndamere: "tryndamere/rage",
  reksai: "reksai/buff",
  soul_tentacle: "soul_tentacle/activation",
};
export const spawnEffects: Record<string, string> = {
  void_gate: "void_gate/spawn",
  daisy: "ivern/spawn",
  voidling: "malzahar/spawn",
  sand_soldier: "azir/spawn",
  shurima_guard: "azir/spawn",
};
// These births follow the unit's deployment clock and can be restored from a snapshot.
export const deploymentEffects: Record<string, string> = {
  voidfish: voidfishBirth.system,
  voidfish_ranged: voidfishBirth.system,
  voidfish_ranged_army: voidfishBirth.system,
  voidfish_ranged_single: voidfishBirth.system,
};
export const deathEffects: Record<string, string> = {
  void_gate: "void_gate/death",
  void_spawn: "void_spawn/death",
  void_spawn_single: "void_spawn/death",
  powder_keg: "powder_keg/explosion",
};
export const ambientEffects: Record<string, string[]> = {
  soul_tentacle: ["soul_tentacle/base_active", "soul_tentacle/avatar"],
  void_gate: ["void_gate/idle"],
  pillar_of_ice: ["pillar_of_ice/pillar"],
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
const assassinDash = [{ system: "kayn/assassin_dash", scale: 0.4 }];
export function castBindings(skill: string, kind?: string) {
  if (kind === "kayn_assassin" && skill === "kayn.reaping-slash") return assassinDash;
  return castEffects[skill] ?? [];
}
export const phaseEffects: Record<string, Record<string, string>> = {
  lightning: { "spell:strike": "lightning_spells/electrocute" },
  zap: { "spell:strike": "lightning_spells/stormsurge" },
  jax: { "counter_strike:explode": "jax/cas", "counter_strike:hit": "jax/tar" },
  target_dummy: { "aftershock:explode": "aftershock/native/AOE" },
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
  medium_lightning: { "spell:tower_disable": "medium_lightning/disabled" },
  solar_flare: { "spell:sunlight": "solar_flare/consume" },
  stellar_convergence: { "spell:execute": "stellar_convergence/execute" },
  ornn: { "charge:impact": "ornn/impact" },
  sion: {
    "explosive_shield:break": "sion_w/Nova",
    "shield:explode": "sion_w/Nova",
  },
  malphite: {
    "deployment_shield:break": "malphite/break",
    "active:impact": "malphite/aoe",
  },
  ziggs: { "bomb:impact": "ziggs/hit" },
};
// Phases that play at a particular victim. Area casts can also carry an owner or a position.
export const receiverPhases = new Set([
  phaseEffects.lightning["spell:strike"], phaseEffects.jax["counter_strike:hit"], phaseEffects.xin["charge:hit"],
  phaseEffects.solar_flare["spell:sunlight"], phaseEffects.stellar_convergence["spell:execute"],
  phaseEffects.reksai["deploy:hit"],
]);

// The standalone effect preview has no combat event from which to read the target.
export const receiverHitSystems = new Set([
  "stellar_convergence/suction",
  ...attackHitSystems, ...Object.values(impacts), ...Object.values(volleyImpacts), ...receiverPhases,
  "aatrox/passive_hit", "gnar/slam", "jayce/field_hit", "ekko/r-Tar_Impact",
  "explosive_cask/hit", "mega_inferno_bomb/hit", "severing_bolt/hit", "severing_bolt/passive_hit", "sivir/shield_impact",
  "final_spark/hit",
  // Reserved contacts are selectable on a target in the inspector only.
  "convergent_pulse/hit", "tidal_wave/hit",
  "aurelionsol_q/end", "hecarim/qtar", "ivern/slam", jinxRocket.ground, "void_spawn/burst",
  "medium_lightning/tower_hit", "medium_lightning/tower_crack",
]);

export const channelSystems: Record<string, string> = {
  aurelionsol: "aurelionsol_q",
  malzahar: "malzahar/grasp",
  fiddlesticks: "fiddlesticks/tether",
  scarecrow: "fiddlesticks/tether",
};
// Effects chosen by a combat phase, area, target state or model socket in BattleEffects.
const rangedFishRegeneration = ["voidfish_ranged/regeneration"];
export const skillEffects: Record<string, readonly string[]> = {
  "explosive_cask.volatile-powder": ["explosive_cask/hit"],
  "final_spark.dazzling-radiance": ["final_spark/hit"],
  "mega_inferno_bomb.inferno-cannon": ["mega_inferno_bomb/hit"],
  "severing_bolt.severing-thunder": ["severing_bolt/passive_hit"],
  "apex_turret.hextech-piercing-laser": ["heimerdinger/charged"],
  "evolution_turret.hextech-repair": ["evolution_turret/spawn"],
  ...Object.fromEntries(Object.values(unitPresentation).flatMap(p => Object.entries(p?.skillEffects ?? {}))),
  "medium_lightning.sky-splitter": ["medium_lightning/shield"],
  "sun_disc.solar-aegis": [
    "sun_disc/beam_ally", "sun_disc/beam_enemy", "sun_disc/shield", "sun_disc/block", "sun_disc/pop",
  ],
  "tidal_wave.surging-tides": ["tidal_wave/haste"],
  "pix.faerie-siphon": ["pix/siphon"],
  "shurima_guard.sand-aegis": ["azir/shield"],
  "olaf.vicious-strikes": ["olaf/cas", "olaf/shield", "olaf/buf_glow", "olaf/buf_blood"],
  "olaf.ragnarok": ["olaf/r_cas", "olaf/r_buf", "olaf/r_buff_weap"],
  "malzahar.nether-grasp": ["malzahar/grasp", "malzahar/grasp_zone", "malzahar/grasp_zone_red"],
  "voidfish_ranged.void-regeneration": rangedFishRegeneration,
  "voidfish_ranged_army.void-regeneration": rangedFishRegeneration,
  "ashe.volley": ["ashe/volley", volleyImpacts.ashe],
  "anivia.glacial-storm": ["anivia/storm", "anivia/storm_red"],
  "aurelionsol.falling-star-the-skies-descend": [
    "tell", "tell_enemy", "missile", "impact", "strong_tell", "strong_missile", "strong_impact", "wave",
  ].map(stage => "aurelionsol_r/" + stage),
  "sona.crescendo": ["sona/wave"],
};
const sacrificeEffects = ["energy", "glow", "trail", "burst"].map(part => "void_spawn/" + part);
export const stagedSystems: Record<string, string[]> = {
  stellar_convergence: ["stellar_convergence/suction"],
  void_gate: ["void_gate/spit"],
  gold_ward: ["stasis/native/body"],
  stasis: ["stasis/native/body"],
  aurelionsol: ["aurelionsol_q/end"],
  azir: ["azir/beam", "azir/cast1", "azir/cast2"],
  blitzcrank: ["qcas", "qmis", "qreturn"].map((k) => "blitzcrank/" + k),
  apex_turret: ["apex_turret/death"],
  pantheon: ["comet", "slide", "landing", "damage", "aftershock", "spear"].map(
    (k) => "pantheon/" + k,
  ),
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
  fiddlesticks: ["fiddlesticks/channel"],
  void_spawn: sacrificeEffects,
  void_spawn_single: ["void_spawn/spawn", ...sacrificeEffects],
  daisy: ["ivern/slam"],
  demacian_standard: [
    "demacian_standard/fall",
    "demacian_standard/fall_red",
    "demacian_standard/landing",
    "demacian_standard/flag",
    "demacian_standard/shield",
  ],
  event_horizon: ["event_horizon/meteor_red", "event_horizon/impact_red"],
  gwen: ["gwen_tristana/mist"],
  hecarim: ["hecarim/qcas", "hecarim/qbuf", "hecarim/qtar"],
  kassadin: ["kassadin/idle_blade"],
  kayle: ["kayle/native/wave"],
  kayle_ranged: ["kayle/native/wave"],
  malphite: ["malphite/shield"],
  medium_lightning: [
    "medium_lightning/tower_hit",
    "medium_lightning/tower_crack",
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
  soul_tentacle: ["slam", "indicator_blue", "indicator_red"].map(
    (k) => "soul_tentacle/" + k,
  ),
  tibbers: ["airdrop_bear/aura"],
  void_scuttle_crab: [
    "scuttle_crab/void_ward_antenna_wake",
    "scuttle_crab/void_z_visionring_green",
    "scuttle_crab/void_z_visionring_red",
  ],
  ziggs: ["ziggs/missile2", "ziggs/missile3", "ziggs/passive"],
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
      missiles[id]?.system,
      spawnEffects[id],
      deploymentEffects[id],
      deathEffects[id],
      buffEffects[id],
      impacts[id],
      ...(ambientEffects[id] ?? []),
      ...structureSystems(id),
      ...(skinIdleEffects(id) ?? []).map(binding => binding.system),
      ...(stagedSystems[id] ?? []),
      ...(unitPresentation[id]?.baseEffects ?? []),
      ...attackImpactSystems(id, selected),
      ...animationEffectSystems(id, selected),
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
        for (const layer of spellLayers(
          {
            id: 0,
            key: id,
            team,
            born: 0,
            impact: 20,
            end: 60,
            radius: 100,
            enhanced,
            origin: { x: 0, y: 0 },
            position: { x: 0, y: 0 },
          },
          0,
        ))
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
