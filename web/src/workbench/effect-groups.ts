import { tombstoneBirth, tombstoneReserves } from "../bindings/tombstone";
import { walkerPreviews } from "./walker-previews";
import { standardAuraSystem } from "../bindings/demacian-standard";
import { voidEmpowerment } from "../bindings/void-spawn";
import rules from "../../../content/battle_rules.json" with { type: "json" };
import {
  associatedSystems,
  castBindings,
  effectSkill,
  skillEffects,
  skinIdleHost,
  stagedSystems,
  missiles,
  impacts,
  receiverHitSystems,
  reservedHitSystems,
  spawnEffects,
} from "../effects/bindings/units";
import { skillRangePhases } from "./skill-range";
import type { Skill } from "../platform/api";

export const wallLabels: Readonly<Record<string, string>> = {
  [tombstoneBirth[0]]: "墓碑破土与阵营光 · 己方",
  [tombstoneBirth[1]]: "墓碑破土与阵营光 · 敌方",
  "tombstone/death": "墓碑崩解",
  "tombstone/pass": "穿墙雾气",
  "tombstone/damage": "墙体受击",
};

export const customEffectLabels: Readonly<Record<string, string>> = {
  [standardAuraSystem]: "自制 · 攻速光环",
  [voidEmpowerment.system]: "自制 · 虚空强化",
  "queen_nest/sleep": "自制 · 睡眠 Zzz",
  "queen_nest/anger": "自制 · 愤怒",
  "apex_turret/shell": "自制 · 火焰炮弹",
  "apex_turret/blast": "自制 · 范围爆炸",
};

export type EffectGroup = { name: string; systems: string[] };

export function workbenchSystemNames(kind: string, skills: string[], members: string[], published: string[]) {
  return new Set([
    ...associatedSystems(kind, skills, members),
    ...(kind === "imp" ? Object.keys(walkerPreviews) : []),
    ...(kind === "yorick" ? [spawnEffects.imp] : []),
    // The reserved hit uses a yorick/ asset key but belongs only to the walker.
    // The effigy's entrance is published under the shared mobile rig's name.
    ...published.filter(n => !walkerPreviews[n] && n !== "fiddlesticks/respawn_soul" &&
      (n === kind || n.startsWith(kind + "/"))),
  ]);
}

// These stages are also exposed by the base rig, a related form or a public
// combat event, so selecting just this skill does not add them to the catalog.
const skillStages: Record<string, readonly string[]> = {
  "azir.arise": ["azir/spawn"],
  "event_horizon.dark-matter": ["event_horizon/meteor", "event_horizon/meteor_red", "event_horizon/impact", "event_horizon/impact_red"],
  "gold_ward.perfect-timing": ["stasis/native/body"],
  "inhibitor.super-reinforcements": ["inhibitor/blue_activation", "inhibitor/activation"],
  "ivern.daisy": ["daisy/spawn", "daisy/ready_flash", "ivern/spawn"],
  "jack_in_the_box.fright": ["jack_in_the_box/hit"],
  "kayn.reaping-slash": ["kayn/sweep", "kayn/assassin_sweep"],
  "queen_nest.queen-s-wrath": ["queen_nest/anger"],
  "solar_flare.sunlight": ["solar_flare/mark", "solar_flare/consume"],
  "stellar_convergence.black-hole-devour": ["stellar_convergence/execute"],
  "void_gate.void-burst": [voidEmpowerment.system],
  "void_spawn.void-empowerment": [voidEmpowerment.system],
};

// Resolve shared systems in the context of the inspected card. For example
// Pix's projectile is an attack on Pix and a summoned unit's effect on Lulu.
const cardGroups: Record<string, Record<string, RegExp>> = {
  anivia: { "被动 · 寒霜涅槃": /\/(egg_timer|rebirth)$/ },
  anivia_egg: { "复生": /\/(egg_timer|rebirth)$/ },
  airdrop_bear: { "召唤物 · 提伯斯": /\/(body|arm|hand|leg|foot)$/, "普攻 · 提伯斯": /\/swipe/ },
  evolution_turret: { "普攻": /^evolution_turret\/(cast|missile)$/ },
  apex_turret: { "普攻": /^apex_turret\/(shell|blast)$/ },
  aurelionsol: { "常驻": /\/stars$/, "普攻": /^aurelionsol_q/, "死亡": /\/(death_star|crumble)$/ },
  azir: { "普攻": /\/beam$/, "召唤物 · 黄沙士兵": /^(sand_soldier\/|azir\/shield)/ },
  belveth: { "召唤物 · 虚空鱼": /^voidfish/ },
  blitzcrank: { "机械飞爪": /\/q/ },
  daisy: { "部署": /\/ready_flash$/, "普攻": /^ivern\/slam$/ },
  demacian_standard: { "部署": /\/(fall|landing)/, "常驻": /\/(flag|haste_aura|buf_green|buf_red)$/ },
  ekko: { "被动": /\/anim_p_/ },
  enraged_reksai: { "普攻": /\/buff$/ },
  fiddlesticks: { "移动": /\/hand_sparks$/, "普攻": /\/(channel|tether|tendrils|healing_sparks)$/,
    "换形 · 巫骇草人": /\/(awaken|eye_flash)$/ },
  garen: { "公共控制 · 沉默": /^garen\/silence$/ },
  gnar: { "变形": /\/(grow|revert|transform)$/ },
  hecarim: { "普攻": /\/q/, "移动": /\/anim_hoof$/, "动作 · 口焰": /\/anim_mouth$/ },
  inhibitor: { "召唤物 · 小兵": /^(minion|sru_)/ },
  ivern: { "召唤物 · 小菊": /^(daisy\/|ivern\/slam)/ },
  jayce: { "形态切换": /\/swap_/, "常驻": /\/stance_/, "被动 · 首击": /\/(ready|first_hit)_/ },
  jinx: { "普攻 · 火箭炮": /\/rocket/ },
  lulu: { "召唤物 · 皮克斯": /^(lulu\/pix|pix\/)/ },
  malphite: { "被动 · 花岗岩护盾": /\/(shield|break)$/ },
  malzahar: { "召唤物 · 虚灵": /^(voidling\/|malzahar\/(spawn|portal_|voidling_))/ },
  medium_lightning: { "建筑命中": /\/(tower_|disabled)/ },
  nexus: { "召唤物 · 小兵": /^minion\// },
  ornn: { "被动 · 锻造": /\/forge_/ },
  pillar_of_ice: { "部署 · 光环与冰封领域": /\/pillar$/ },
  powder_keg: { "常驻 · 爆炸范围": /\/warning_/, "死亡 · 爆炸": /\/explosion$/ },
  pool_of_reflection: { "护盾": /\/(shield|break)$/ },
  princess_tower: { "受损": /\/break_[12]$/, "死亡": /\/break_3$/ },
  queen_nest: { "常驻": /\/(sleep|team_green|team_red)$/, "死亡 · 普通雷克塞": /^reksai\/anim_/ },
  reksai: { "部署": /\/(knockup|emerge|travel)/ },
  rift_herald: { "召唤物 · 虚空蠕虫": /^voidmite\// },
  samira: { "被动": /\/ready$/ },
  sett: { "部署": /\/gleam$/ },
  scarecrow: { "部署": /\/respawn_soul$/, "移动 · 远古恐惧": /\/hand_sparks$/, "普攻": /\/(channel|tether|tendrils|healing_sparks)$/ },
  scuttle_crab: { "死亡": /\/(normal_ward|shrine)/, "虚空迅捷蟹": /\/void_/ },
  sion: { "被动 · 重生": /\/anim_passive_ax$/ },
  sivir: { "普攻": /\/(blade|return)$/ },
  sona: { "被动 · 治疗": /\/heal_self$/ },
  soul_tentacle: { "常驻": /\/(base_active|avatar|enemy)$/, "普攻": /\/(indicator_|slam)/ },
  stasis: { "凝滞": /\/body$/ },
  tibbers: { "常驻": /\/(aura|body|arm|hand|leg|foot)$/, "技能 · 焚怒降临": /^tibbers\/hit$/ },
  tryndamere: { "移动": /\/anim_run$/ },
  twitch: { "被动 · 隐身": /\/stealth_/ },
  void_gate: { "召唤物 · 虚空兽": /^void_spawn\//, "召唤": /\/spit$/ },
  void_scuttle_crab: { "死亡": /\/void_/ },
  void_spawn: { "部署": /\/(spawn|trail)$/, "自爆": /\/(energy|glow|burst)$/ },
  void_spawn_single: { "部署": /\/(spawn|trail)$/, "自爆": /\/(energy|glow|burst)$/ },
  void_summoning: { "召唤物 · 虚空鱼": /^voidfish/ },
};

function baseGroup(kind: string, system: string) {
  if (tombstoneBirth.includes(system)) return "部署 · 常驻";
  if (tombstoneReserves.includes(system)) return "预留素材";
  if (system === spawnEffects.imp) return kind === "imp" ? "部署" : "召唤物 · 雾行者";
  if (reservedHitSystems.has(system) || walkerPreviews[system]) return "预留素材";
  if (kind === "pantheon" && stagedSystems.pantheon.includes(system)) return "部署";
  for (const [name, match] of Object.entries(cardGroups[kind] ?? {}))
    if (match.test(system)) return name;
  if ((rules as Record<string, {type?: string}>)[kind]?.type === "spell") return "法术";
  if (/\/(spawn|spawn_override|hatch|blue_birth|red_birth)$/.test(system)) return "部署";
  if (system === "kayle/dissolve" || /\/(death(?:_.*)?|(?:blue_|red_)?explosion)$/.test(system)) return "死亡";
  if (system === "ivern/idle_ground" || system === "yorick/idle_fog") return "待机";
  if (skinIdleHost(system) || /\/(?:blue_|red_)?idle|\/foot$/.test(system)) return "常驻";
  if (/\/passive/.test(system)) return "被动";
  if (system === "kayle/native/wave") return "普攻";
  if (missiles[kind]?.system === system || impacts[kind] === system || receiverHitSystems.has(system) ||
      /\/(?:anim_|aa_|swipe|(?:blue_|red_)?bolt|cast|hit)/.test(system)) return "普攻";
  return "其他";
}

// Keep the source order within a phase (attack variants, allied/enemy pairs).
function phase(system: string) {
  if (walkerPreviews[system]) return 0;
  if (system === "ziggs/missile") return -1;
  if (/[\/_](?:warning|tell|indicator|fall|travel|spawn|passive_ready)/.test(system)) return -2;
  if (/(?:^|[\/_-])(?:cast|cas|chargeup|qcas)(?:\d|_|$)|\/anim_.*(?:trail|swipe)|^locket$/i.test(system)) return -1;
  if (/(?:^|[\/_-])(?:hit|impact|landing|block|qtar|tar)(?:\d|_|$)/i.test(system)) return 1;
  if (/\/(?:pop|break|consume|burst|death|aftershock)$/.test(system)) return 2;
  return 0;
}

export function workbenchEffectGroups(
  kind: string,
  skills: readonly Pick<Skill, "id" | "name">[],
  members: readonly string[],
  names: readonly string[],
): EffectGroup[] {
  const base = new Set(associatedSystems(kind, [], members));
  const owners = new Map<string, string>();
  const order = ["部署", "常驻", "普攻", "法术", "被动"];
  for (const skill of skills) {
    const id = effectSkill(kind, skill.id || skill.name);
    const label = "技能 · " + skill.name;
    order.push(label);
    for (const system of [
      ...associatedSystems(kind, [id], members).filter(n => !base.has(n)),
      ...castBindings(id, kind).map(b => b.system),
      ...skillEffects[id] ?? [],
      ...skillRangePhases[id] ?? [],
      ...skillStages[id] ?? [],
    ]) owners.set(system, label);
  }
  const grouped = new Map<string, string[]>();
  // Procedural stages don't have a .vfx asset or a native loading entry.
  const custom = Object.keys(customEffectLabels).filter(id => id.startsWith(kind + "/") || owners.has(id));
  const stages = [...custom, ...names];
  for (const system of stages) {
    const name = owners.get(system) ?? baseGroup(kind, system);
    if (!grouped.has(name)) grouped.set(name, []);
    grouped.get(name)!.push(system);
  }
  const groups = [...grouped].map(([name, systems]) => ({name, systems: systems.sort((a,b) => phase(a) - phase(b))}));
  const rank = (name: string) => {
    const index = order.indexOf(name.startsWith("技能 · ") ? name : name.split(" · ")[0]);
    if (index >= 0) return index;
    return name === "死亡" ? order.length + 1 : order.length;
  };
  return groups.sort((a,b) => rank(a.name) - rank(b.name));
}
