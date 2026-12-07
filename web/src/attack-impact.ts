import type { TargetAnchor } from "./battle-anchors";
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
  tibbers: "tibbers/hit",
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
  apex_turret: "apex_turret/hit",
  jack_in_the_box: "jack_in_the_box/hit",
  thorn_spitter: "thorn_spitter/hit",
  pix: "pix/hit",
  voidfish_ranged: "voidfish_ranged/hit",
  voidfish: "voidfish/melee_hit",
  voidmite: "voidmite/hit",
};
const sharedKinds: Record<string, string> = {
  olaf_single: "olaf",
  pix_single: "pix",
  kayn_assassin: "kayn",
  kayn_slayer: "kayn",
  voidfish_ranged_single: "voidfish_ranged",
  voidfish_ranged_army: "voidfish_ranged",
};
const teamHits: Record<string, readonly [string, string]> = {
  princess_tower: ["turret/blue_hit", "turret/red_hit"],
};
const specialHits: Record<string, { skill: string; system: string }> = {
  blitzcrank: { skill: "blitzcrank.power-fist", system: "blitzcrank/etar" },
  darius: { skill: "darius.noxian-guillotine", system: "darius/execute_hit" },
  teemo: { skill: "teemo.blinding-dart", system: "teemo/blind_hit" },
  twisted_fate: {
    skill: "twisted_fate.wild-cards",
    system: "twistedfate/wild_cards_hit",
  },
  twitch: { skill: "twitch.spray-and-pray", system: "twitch/pierce_hit" },
};
export const baronSiegeHit = "baron/siege_hit";
export const baronRangedHit = "baron/ranged_hit";
export const attackHitSystems = [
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
  return systems;
}
export type HitVariant = {
  baron?: boolean;
  segment?: number;
  empowered?: boolean;
  buff?: boolean;
  volley?: boolean;
  form?: boolean;
};
export function attackImpact(
  kind: string,
  hit: HitVariant,
  team: number,
  targetStructure = false,
) {
  const owner = sharedKinds[kind] ?? kind;
  if (hit.baron && owner === "siege_minion") return baronSiegeHit;
  if (hit.baron && owner === "ranged_minion") return baronRangedHit;
  const segment = hit.segment ?? 0;
  if (hit.volley)
    return owner === "twisted_fate" ? specialHits[owner].system : undefined;
  if (hit.empowered) return specialHits[owner]?.system;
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

export function projectileAnchor(kind: string, hit: HitVariant, team: number): TargetAnchor {
  if ((kind === "jinx" && !hit.form) || (kind === "siege_minion" && hit.baron)) return "targetBase";
  const slot = impactAnchor(attackImpact(kind, hit, team) ?? "");
  return slot === "world" ? "center" : slot;
}
