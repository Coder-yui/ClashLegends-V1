import { tapHits, tapRange } from "./pantheon.ts";
import { nestTeamGlow } from "../../bindings/reksai.ts";
import { tibbersHit } from "./attack-impact.ts";
import { jinxBaseAttachments, jinxMinigunSystems } from "./jinx-effects.ts";

interface UnitPresentation {
  baseEffects?: readonly string[];
  skillEffects?: Record<string, readonly string[]>;
}

// Skin0 animation ParticleEventData on C_Buffbone_GLB_Layout_Loc.
export const aatroxSwingEvents: Record<string, { system: string; time: number }> = {
  Attack1: { system: "aatrox/aa_trail_01", time: 7 / 30 },
  Attack2: { system: "aatrox/aa_trail_02", time: 7 / 30 },
  Attack3: { system: "aatrox/aa_trail_03", time: 7 / 30 },
  Attack1_Ult: { system: "aatrox/r_attack_01", time: 13 / 33 },
  Attack2_Ult: { system: "aatrox/r_attack_02", time: 0 },
  Passive_Attack: { system: "aatrox/passive_trail", time: 8 / 30 },
  Passive_Attack_Ult: { system: "aatrox/passive_trail", time: 8 / 30 },
};
const aatroxBaseEffects = ["aatrox/passive_sheathe", "aatrox/passive_ready", "aatrox/passive_hit",
  ...["Attack1", "Attack2", "Attack3", "Passive_Attack"].map(clip => aatroxSwingEvents[clip].system)];
const worldEnderEffects = ["aatrox/r_fear", "aatrox/empowered",
  aatroxSwingEvents.Attack1_Ult.system, aatroxSwingEvents.Attack2_Ult.system];

// Match the firing model as seen by this viewer, Order for allies and Chaos for enemies.
export const factionMissiles: Record<string, readonly [string, string]> = {
  ranged_minion: ["sru_orderminionranged/bolt", "sru_chaosminionranged/bolt"],
  siege_minion: ["sru_orderminionsiege/bolt", "sru_chaosminionsiege/bolt"],
  princess_tower: ["turret/blue_bolt", "turret/red_bolt"],
};
const enragedClaws = ["reksai/buff", "reksai/swipe", "reksai/swipe_second"];

export const unitPresentation: Record<string, UnitPresentation | undefined> = {
  ...Object.fromEntries(Object.entries(factionMissiles).map(([kind, baseEffects]) => [kind, { baseEffects }])),
  enraged_reksai: { baseEffects: enragedClaws },
  tibbers: {
    baseEffects: ["body", "arm", "hand", "leg", "foot"].map(part => "airdrop_bear/" + part),
    skillEffects: { "airdrop_bear.furious-arrival": ["airdrop_bear/aura", tibbersHit] },
  },
  queen_nest: { baseEffects: nestTeamGlow, skillEffects: { "queen_nest.queen-s-wrath": enragedClaws } },
  jayce: {
    baseEffects: ["ready_m", "ready_r", "stance_m", "stance_r", "stance_hammer",
      "first_hit_m", "first_hit_r", "swap_m", "swap_r"].map(name => "jayce/" + name),
    skillEffects: { "jayce.hyper-charge-lightning-field": ["jayce/field", "jayce/field_hit", "jayce/w_ready2"] },
  },
  jinx: {
    baseEffects: jinxBaseAttachments,
    skillEffects: { "jinx.switcheroo": jinxMinigunSystems },
  },
  pantheon: {
    skillEffects: { "pantheon.comet-spear": ["pantheon/enraged", ...Object.keys(tapRange), ...Object.values(tapHits)] },
  },
  gnar: {
    baseEffects: ["gnar/grow", "gnar/revert", "gnar/transform"],
    skillEffects: { "gnar.rage-burst": ["gnar/wallop_cracks", "gnar/slam"] },
  },
  aatrox: {
    baseEffects: aatroxBaseEffects,
    skillEffects: { "aatrox.world-ender": worldEnderEffects },
  },
  sona: { baseEffects: ["sona/heal_self"] },
};
