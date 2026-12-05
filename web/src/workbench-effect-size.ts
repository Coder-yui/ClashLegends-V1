import models from "./model-effect-scales.json";
import data from "../../content/battle_rules.json";
import { profileFor } from "./battle-motion";
import { castEffects, controlEffects, missile, missiles, skinIdleHost } from "./effect-bindings";
import { contactScales, electrocute, electrocuteHeight, fixedEffectScale, haymakerScale, haymakerWidthScale, phaseScales, ruleEffectDimensions, ruleEffectScale, stormsurge, stormsurgeBoltHeight, wallopGroundScale, wallopWidthScale } from "./effect-calibration";
import { effectTuning, worldPerParticleUnit, type LayerSizeRule } from "./effect-size";
import { sizePolicy } from "./effect-size-policy";
import { arrivalScale } from "./pantheon-arrival";
import { warningCenterReference } from "./spell-size-references";
import { formatScale, scaleRatio, type EffectRange } from "./workbench-effect-range";

const casts = Object.values(castEffects).flat();
const rigScales: Readonly<Record<string, number>> = models;

// Stage-specific bases used by BattleEffects outside the cast/projectile registries.
function stageScale(name: string, kind: string) {
  if (/^missfortune_w\//.test(name)) return .56;
  if (/^twistedfate\/(blue|card|fan|red)$/.test(name)) return .48;
  if (/^olaf\/(r_buf|r_cas|buf_blood)$/.test(name)) return .34;
  if (name === "olaf/shield") return .255;
  if (name === "azir/spawn" || name === "azir/beam") return .44;
  if (/^reksai\/(knockup|travel|emerge_cast)$/.test(name)) return .32;
  if (/^pantheon\/(aftershock|comet|damage|landing|slide)$/.test(name)) return arrivalScale;
  if (/^ekko\/(r-(Rewind|Tar_Impact|TimeDevice|TrailEnd))/.test(name)) return .538;
  if (name === "ekko/end" || name === "ekko/vanish") return 140 / 375;
  if (name === "aurelionsol_q" || name === "aurelionsol_q/end") return .24;
  if (/^pool_of_reflection\/(break|shield)$/.test(name)) return .5;
  if (name === "blitzcrank/qreturn" || name === "blitzcrank/qcas") return .425;
  if (Object.values(controlEffects).includes(name)) return .25;
  const shot = missile({ sourceKind: kind });
  if (shot?.system === name) return shot.scale;
  if (/^ziggs\/missile/.test(name)) return .56;
  return contactScales[name] ?? casts.find(c => c.system === name)?.scale ?? worldPerParticleUnit;
}

function rigBasis(name: string, kind: string, members: string[]) {
  const family = name.split("/")[0];
  const host = skinIdleHost(name) ?? (family === "airdrop_bear" ? "tibbers" :
    family === "turret" ? "princess_tower" : profileFor({ kind: family, team: 0 }) ? family : members[0] ?? kind);
  const mega = name === "gnar/grow" || name === "gnar/transform";
  const profiles = [0, 1].map(team => profileFor({ kind: host, team, alternateForm: mega }));
  const values = new Set(profiles.flatMap(p => p && rigScales[p.asset] ?
    [rigScales[p.asset] * p.scale] : []));
  const tuning = effectTuning[name]?.scale;
  return [...values].map(v => `A ${formatScale(v / 40)} × 40${tuning ? " × " + tuning : ""} = ${formatScale(v * (tuning ?? 1))}`);
}

export function layerSizeNote(system: string, emitter: string, rule?: LayerSizeRule) {
  if (warningCenterReference(system, emitter)) return "中心半径";
  if (!rule) return "";
  return [rule.size && "尺寸 " + formatScale(rule.size), rule.offset && "偏移 " + formatScale(rule.offset)].filter(Boolean).join(" · ");
}

export function workbenchSizeNotes(kind: string, members: string[], name: string, normal?: EffectRange, enhanced?: EffectRange) {
  const policy = sizePolicy(name);
  if (name === "severing_bolt/hit") return ["基础倍率 0.4，条件命中播放完整 QW 受击（5 层）"];
  if (name === "jayce/field") return [scaleRatio(data.jayce.active_skills[0].radius, "jayceField")];
  if (name === "kayle/native/sword") return [`基础形态弹体绑定 ${missiles.kayle.scale}，远程形态 ${missiles.kayle_ranged.scale}`];
  if (name === "kayle/native/wave") return ["本次剑浪宽度 ÷ 360"];
  if (name === "blitzcrank/qmis") return [`抓取弹道 0.425，通用弹体绑定 ${missiles.blitzcrank.scale}`];
  if (name === electrocute) return [`整组高度 ${electrocuteHeight} ÷ 1500 = ${formatScale(phaseScales[name])}`];
  if (name === stormsurge) return [...(normal?.notes ?? []), `四层空中雷光高度 ${stormsurgeBoltHeight} ÷ 1500 = ${formatScale(stormsurgeBoltHeight / 1500)}`];
  if (name === "medium_lightning/shield") return ["倍率取身高 × 0.57 与碰撞半径 × 1.15 的较大值，再除以 156.478"];
  if (name.startsWith("medium_lightning/") && policy === "structure") return ["受击建筑的碰撞半径 ÷ 325"];
  if (name === "airdrop_bear/aura") return [`强化灼烧半径 ${data.airdrop_bear.active_skills[0].radius} ÷ 280 = ${formatScale(ruleEffectScale[name])}（原皮火圈实测）`];
  if (/^gnar\/(swoosh|wallop_area|wallop_cracks)$/.test(name)) {
    const rule = data.gnar.active_skills[0];
    return [`长度 ${rule.length} ÷ 550 = ${formatScale(wallopGroundScale)}，宽度 ${rule.width} ÷ 200 = ${formatScale(wallopGroundScale * wallopWidthScale)}（GnarW · MegaLength / MegaWidth）`];
  }
  if (/^sett\/(min|max|warning)$/.test(name))
    return [`纵向 ${formatScale(haymakerScale)}，横向 ${formatScale(.25 * haymakerWidthScale)}`];
  const ordinary = normal?.notes ?? [], skill = enhanced?.notes ?? [];
  if (ordinary.length || skill.length) {
    if (ordinary.join() === skill.join()) return ordinary;
    return [...ordinary.map(s => "普通 · " + s), ...skill.map(s => "强化 · " + s)];
  }
  if (policy === "baseModel") return ["取 Model 节点的世界缩放，各轴分别除以局内增幅"];
  if (policy === "rig" || policy === "structure") {
    const values = rigBasis(name, kind, members);
    return values.length ? values : ["取当前骨架的素材换算系数 × 模型场景倍率"];
  }
  if (name === "freeze/body" || name === "annie/stunned") return ["素材已收录，当前控制表现未绑定此粒子"];
  if (name === "pillar_of_ice/pillar") return [`柱身 ${formatScale(fixedEffectScale[name])}，地表各层按光环半径分别除以 330、400、425 或 450`];
  if (/^soul_tentacle\/(slam|indicator_)/.test(name)) {
    const slam = name.endsWith("slam"), blue = name.endsWith("blue");
    return [`宽度 ${data.soul_tentacle.fixed_attack_width} ÷ ${slam ? 500 : blue ? 240 : 280}，长度 ${data.soul_tentacle.fixed_attack_length} ÷ ${slam ? 1035 : blue ? 1012 : 1081}，高度 0.4`];
  }
  if (name.startsWith("aurelionsol_r/")) {
    if (name.endsWith("wave")) return ["半径 r 随冲击波推进。取 t = 2.8r ÷ 1500，倍率为 r ÷ [30.553667 × (14.977777 + 61.333333t)]"];
    if (name.includes("missile")) return ["本次落星半径 ÷ 420"];
    if (name.includes("tell")) return ["本次落星半径 ÷ 350"];
    return [`技能半径 ${data.aurelionsol.active_skills[0].radius} ÷ 560`];
  }
  if (/^scuttle_crab\/.*(shrine|visionring|antenna)/.test(name)) return ["该次祭坛的治疗半径 ÷ 250.15558"];
  if (/^anivia\/storm/.test(name)) return ["该次冰川风暴半径 ÷ 395.5019"];
  if (name.startsWith("malzahar/grasp_zone")) return ["该次区域半径 ÷ 250"];
  const dimensions = ruleEffectDimensions[name];
  if (dimensions) {
    const [project, source] = dimensions;
    const notes = [`项目范围 ${formatScale(project)} ÷ 素材参考尺寸 ${formatScale(source)} = ${formatScale(ruleEffectScale[name])}`];
    if (name === "jax/cas") notes.push("各发射器的出生尺寸再乘 2");
    return notes;
  }
  const scale = fixedEffectScale[name] ?? phaseScales[name] ??
    (policy === "range" ? normal?.scale ?? enhanced?.scale : undefined) ?? stageScale(name, kind);
  return [`基础倍率 ${formatScale(scale)}`];
}
