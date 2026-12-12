import type { Unit } from "./battle-field";
import { jinxBaseAttachments, jinxMinigunSystems } from "./jinx-effects.ts";

interface UnitPresentation {
  baseEffects?: readonly string[];
  skillEffects?: Record<string, readonly string[]>;
  weaponForms?: {
    keepModel: boolean;
    mergeStanceClips?: boolean;
    swapDuringGait?: boolean;
    attackRole?: (role: string, attack: NonNullable<Unit["attack"]>) => string;
  };
  revealedSkill?: (unit: Unit) => string | undefined;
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

// Order/Chaos is the firing model's faction in Map11, independent of camera seat.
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
    skillEffects: { "airdrop_bear.furious-arrival": ["airdrop_bear/aura"] },
  },
  queen_nest: { skillEffects: { "queen_nest.queen-s-wrath": enragedClaws } },
  jayce: {
    baseEffects: ["ready_m", "ready_r", "stance_m", "stance_r", "stance_hammer",
      "first_hit_m", "first_hit_r", "swap_m", "swap_r"].map(name => "jayce/" + name),
    skillEffects: { "jayce.hyper-charge-lightning-field": ["jayce/field", "jayce/field_hit", "jayce/w_ready2"] },
    weaponForms: {
      keepModel: true,
      mergeStanceClips: true,
      attackRole(role, attack) {
        if (attack.first) return "first_strike_attack";
        if (role === "active_buff_attack" && attack.hyperCharge === false) return "attack";
        return role;
      },
    },
  },
  jinx: {
    baseEffects: jinxBaseAttachments,
    skillEffects: { "jinx.switcheroo": jinxMinigunSystems },
    weaponForms: { keepModel: true, swapDuringGait: true },
    revealedSkill: u => u.alternateForm || u.visual?.weaponSwapStart !== undefined || u.visual?.formStart !== undefined
      ? "jinx.switcheroo" : undefined,
  },
  gnar: {
    baseEffects: ["gnar/grow", "gnar/revert", "gnar/transform"],
    skillEffects: { "gnar.rage-burst": ["gnar/wallop_cracks", "gnar/slam"] },
    revealedSkill: u => u.alternateForm && u.visual?.activeForm ? "gnar.rage-burst" : undefined,
  },
  aatrox: {
    baseEffects: aatroxBaseEffects,
    skillEffects: { "aatrox.world-ender": worldEnderEffects },
    revealedSkill: u => u.alternateForm || u.visual?.formStart !== undefined || u.visual?.swordLanding !== undefined
      ? "aatrox.world-ender" : undefined,
  },
  sona: { baseEffects: ["sona/heal_self"] },
};
export function weaponFormsForAsset(asset: string) {
  return unitPresentation[asset.replace(/-alt$/, "")]?.weaponForms;
}
