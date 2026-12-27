import type { AttackContext } from "../../battle/presentation";

// Skin0 SpellObject.mHitEffectKey variants, in the order of content/attack_nodes.json.
// The host's release segment survives changes of target, form or buff in flight.
type Variants = string | readonly string[];
const attacks: Record<string, Variants> = {
  anivia: "anivia/hit",
  blitzcrank: "blitzcrank/hit",
  corki: "corki/hit",
  darius: ["darius/hit", "darius/hit_2"],
  ekko: ["ekko/hit_1", "ekko/hit_2", "ekko/hit_3"],
  garen: "garen/hit",
  imp: "yorick/ghoul_hit",
  jax: "jax/hit",
  kassadin: "kassadin/hit",
  kayle: ["kayle/hit", "kayle/hit_2"],
  kayle_ranged: "kayle/ranged_hit",
  kayn: ["kayn/hit_1", "kayn/hit_2", "kayn/hit_3"],
  lulu: "lulu/hit",
  malzahar: "malzahar/hit",
  masteryi: ["masteryi/hit_1", "masteryi/hit_2", "masteryi/hit_1"],
  nocturne: ["nocturne/hit_1", "nocturne/hit_2"],
  olaf: "olaf/hit",
  ornn: "ornn/hit",
  samira: "samira/ranged_hit",
  sett: ["sett/hit_1", "sett/hit_2"],
  sion: "sion/tower_hit",
  sona: "sona/hit",
  teemo: "teemo/hit",
  tryndamere: ["tryndamere/hit", "tryndamere/hit", "tryndamere/crit_hit"],
  twisted_fate: [
    "twistedfate/hit",
    "twistedfate/hit",
    "twistedfate/hit",
    "twistedfate/hit",
    "twistedfate/crit_hit",
  ],
  twitch: "twitch/hit",
  voidling: "malzahar/voidling_hit",
  xin: "xinzhao/hit",
  yorick: "yorick/hit",
  ziggs: "ziggs/basic_hit",
  sun_disc: "sun_disc/hit",
  pix: "pix/hit",
  voidmite: "voidmite/hit",
};
const sharedKinds: Record<string, string> = {
  olaf_single: "olaf",
  pix_single: "pix",
  voidfish_ranged_single: "voidfish_ranged",
  kayn_assassin: "kayn",
  kayn_slayer: "kayn",
};
const teamHits: Record<string, readonly [string, string]> = {
  princess_tower: ["turret/blue_hit", "turret/red_hit"],
};
export const rangedFishHit = "voidfish_ranged/hit";
export const tibbersHit = "tibbers/hit";
const specialHits: Record<string, { skill: string; system: string; buffOnly?: boolean }> = {
  apex_turret: { skill: "apex_turret.hextech-piercing-laser", system: "apex_turret/beam_hit" },
  blitzcrank: { skill: "blitzcrank.power-fist", system: "blitzcrank/etar" },
  darius: { skill: "darius.noxian-guillotine", system: "darius/execute_hit" },
  soul_tentacle: { skill: "soul_tentacle.faith-beyond-bounds", system: "soul_tentacle/hit", buffOnly: true },
  teemo: { skill: "teemo.blinding-dart", system: "teemo/blind_hit" },
  tibbers: { skill: "airdrop_bear.furious-arrival", system: tibbersHit, buffOnly: true },
  thorn_spitter: { skill: "thorn_spitter.deadly-spines", system: "thorn_spitter/hit", buffOnly: true },
  twisted_fate: {
    skill: "twisted_fate.wild-cards",
    system: "twistedfate/wild_cards_hit",
  },
  twitch: { skill: "twitch.spray-and-pray", system: "twitch/pierce_hit" },
  vine_lasher: { skill: "vine_lasher.grasping-roots", system: "vine_lasher/hit", buffOnly: true },
  voidfish_ranged: { skill: "voidfish_ranged.void-regeneration", system: rangedFishHit, buffOnly: true },
  voidfish_ranged_army: { skill: "voidfish_ranged_army.void-regeneration", system: rangedFishHit, buffOnly: true },
};
export const baronSiegeHit = "baron/siege_hit";
export const baronRangedHit = "baron/ranged_hit";
// The ordinary BA3c flash declares its own enemy texture. Super attacks
// reference doesnotexist.troy, so their empowered hits borrow this pair.
export const baronMeleeHits: readonly string[] = ["baron/blue_melee_hit", "baron/red_melee_hit"];
export function baronImpact(kind: string, team: number) {
  if (kind === "siege_minion") return baronSiegeHit;
  if (kind === "ranged_minion") return baronRangedHit;
  if (kind === "melee_minion" || kind === "super_minion") return baronMeleeHits[team];
}
const jayceFirstHits = { hammer: "jayce/first_hit_m", cannon: "jayce/first_hit_r" };
const queenHits = { main: "reksai/q_main_tar", area: "reksai/q_aoe_tar" };
export const attackHitSystems = [
  ...Object.values(queenHits),
  ...Object.values(jayceFirstHits),
  ...baronMeleeHits,
  baronRangedHit,
  baronSiegeHit,
  ...Object.values(attacks).flat(), ...Object.values(teamHits).flat(),
  ...Object.values(specialHits).map(hit => hit.system),
];

export function attackImpactSystems(kind: string, skills: readonly string[]) {
  const owner = sharedKinds[kind] ?? kind;
  const base = teamHits[owner] ?? attacks[owner];
  const systems = typeof base === "string" ? [base] : [...(base ?? [])];
  const special = specialHits[owner];
  if (special && skills.includes(special.skill)) systems.push(special.system);
  if (owner === "enraged_reksai" ||
      (owner === "reksai" || owner === "queen_nest") && skills.includes(owner + ".queen-s-wrath"))
    systems.push(...Object.values(queenHits));
  return systems;
}
export const corkiRockets = [
  { flight: "corki/rocket", blast: "corki/blast" },
  { flight: "corki/big_rocket", blast: "corki/big_blast" },
] as const;
export function corkiRocket(action?: string) {
  return corkiRockets[action === "active_big" ? 1 : 0];
}
export function attackImpact(
  kind: string,
  hit: AttackContext & { volley?: boolean },
  team: number,
  targetStructure = false,
  secondary = false,
) {
  const owner = sharedKinds[kind] ?? kind;
  if (owner === "enraged_reksai" || (owner === "reksai" && hit.empowered))
    return secondary ? queenHits.area : queenHits.main;
  if (owner === "aatrox" && hit.passive) return "aatrox/passive_hit";
  if (owner === "hecarim") return "hecarim/qtar";
  // Use the attack's recorded buff even if the caster has changed size or died in flight.
  const special = specialHits[owner];
  if (special?.buffOnly) return hit.buff ? special.system : undefined;
  if (owner === "daisy" && hit.cycle && hit.cycle % 3 === 0) return "ivern/slam";
  if (owner === "jayce" && hit.first) return hit.form ? jayceFirstHits.hammer : jayceFirstHits.cannon;
  if (hit.baron) return baronImpact(owner, team);
  const segment = hit.segment ?? 0;
  if (hit.volley)
    return owner === "twisted_fate" ? specialHits[owner].system : undefined;
  // An area or buff visual does not replace an ordinary weapon impact.
  if (hit.empowered && special) return special.system;
  if (owner === "twitch" && hit.buff) return specialHits.twitch.system;
  if (owner === "samira" && segment % 4 >= 2) return;
  if (owner === "sion" && (hit.form || !targetStructure)) return;
  const variants = attacks[owner];
  return (
    teamHits[owner]?.[team] ??
    (typeof variants === "string"
      ? variants
      : variants?.[segment % variants.length])
  );
}

// Ground slams and directional bursts retain their event position.
const world = new Set(["ivern/slam", "darius/execute_hit", "twistedfate/wild_cards_hit"]);
export function impactAnchor(system: string) {
  if (world.has(system)) return "world";
  return system === "teemo/blind_hit" ? "head" : "center";
}

// Native Y of the contact flash, measured before motion. Subtract one value
// from the whole burst after applying the individual birth-offset channels.
// Leave ground contacts, skin overlays and hits already centred at zero alone.
export const impactCenters: Readonly<Partial<Record<string, { y: number; offsetLayer?: number }>>> = {
  // Both plant contacts put flash at emitOffset.y = 30 and the two flares at EmitterPosition.y = 30.
  "thorn_spitter/hit": { y: 30 },
  "vine_lasher/hit": { y: 30 },
  "apex_turret/beam_hit": { y: 100 }, // Flash_Anim and bubble both add 50 + 50.
  "pantheon/tap_hit": { y: 120 },
  "pantheon/tap_hit_empowered": { y: 120 }, // sword6 stays 170 below the flash.
  "final_spark/hit": { y: 100 }, // motes start at 30 + 80.
  "severing_bolt/hit": { y: 75 },
  "severing_bolt/passive_hit": { y: 75 }, // Keep the delayed Birth pair above the ink.
  // Midpoint of flash_Add and flashAdd. Both use the same offset channel.
  "explosive_cask/hit": { y: (25 + 60) / 2, offsetLayer: 0 },
  "powder_keg/hit": { y: 40, offsetLayer: 0 }, // Detonate flash, below the rising sparks
  [queenHits.main]: { y: 50, offsetLayer: 0 }, // ring + flashes, keeping Basic sparks independent
  [queenHits.area]: { y: 50, offsetLayer: 0 },
  "solar_flare/consume": { y: 50, offsetLayer: 0 }, // newrays, flarestreak and ring
  [jayceFirstHits.hammer]: { y: 100 }, // Flicker and Glow
  [jayceFirstHits.cannon]: { y: 50 }, // Energy at 0 and Glow at 100, excluding the falling bolt
  // Receiver previews only. Neither spell creates these contacts in battle.
  "convergent_pulse/hit": { y: 50 },
  "tidal_wave/hit": { y: 90 },
};
