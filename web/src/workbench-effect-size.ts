import { jinxParticleScale } from "./jinx-effects";
import artScales from "./model-art-scales.json";
import { isLaneMinion } from "./structure-effects";
import models from "./model-effect-scales.json";
import data from "../../content/battle_rules.json";
import { profileFor, type ModelProfile } from "./battle-motion";
import { gnarMiniScale, gnarMegaScale, wallopSwing, cardAttachments, castEffects, controlEffects, missile, missiles, skinIdleHost, staffCrystalScale } from "./effect-bindings";
import { contactScales, electrocute, electrocuteHeight, fixedEffectScale, haymakerScale, haymakerWidthScale, phaseScales, ruleEffectDimensions, ruleEffectScale, stormsurge, stormsurgeBoltHeight, wallopGroundScale, wallopWidthScale } from "./effect-calibration";
import { aatroxParticleScale, boundSizeCap, effectTuning, isStaffCrystalGlow, lightningShieldBirthSize, worldPerParticleUnit, type LayerSizeRule } from "./effect-size";
import { sizePolicy } from "./effect-size-policy";
import { arrivalScale } from "./pantheon-arrival";
import { sourceSize, warningCenterReference } from "./spell-size-references";
import { formatScale, scaleRatio, type EffectRange } from "./workbench-effect-range";

const casts = Object.values(castEffects).flat();
const rigScales: Readonly<Record<string, number>> = models;

export function fishBirthAsset(kind: string) {
  return kind.startsWith("voidfish_ranged") ? "voidfish_ranged" : "voidfish";
}

// Stage-specific bases used by BattleEffects outside the cast/projectile registries.
export function stageScale(name: string, kind: string) {
  if (name.startsWith("sun_disc/") && sizePolicy(name) === "structure") return artScales.sun_disc * 40;
  if (name === "voidfish_ranged/spawn") return artScales[fishBirthAsset(kind)] * 40;
  if (name === "voidfish/idle_teeth") return artScales.voidfish * 40;
  if (name.startsWith("voidfish_ranged/")) return artScales.voidfish_ranged * 40;
  if (name === wallopSwing.system) return wallopSwing.scale;
  if (name === "gnar/grow" || name === "gnar/transform") return gnarMegaScale;
  if (name === "gnar/revert" || name === "gnar/boomerang") return gnarMiniScale;
  if (name.startsWith("jinx/") && sizePolicy(name) !== "range") return jinxParticleScale;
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

function rigProfile(name: string, kind: string, members: string[], team: number) {
  const family = name.split("/")[0];
  const host = skinIdleHost(name) ?? (family === "airdrop_bear" ? "tibbers" :
    family === "turret" ? "princess_tower" : profileFor({ kind: family, team: 0 }) ? family : members[0] ?? kind);
  const mega = name === wallopSwing.system || name === "gnar/grow" || name === "gnar/transform";
  return profileFor({ kind: host, team, alternateForm: mega });
}

function birthPreviewKind(kind: string, members: string[]) {
  return isLaneMinion(kind) ? kind : members.find(isLaneMinion) ?? "melee_minion";
}

function minionEmitterKind(name: string) {
  return name.includes("ranged") || isStaffCrystalGlow(name) ? "ranged_minion" : "siege_minion";
}

// Battlefield distance represented by one source unit in the isolated viewer.
export function previewScale(name: string, kind: string, members: string[], team: number,
  host?: { profile: ModelProfile; scale: number }) {
  const policy = sizePolicy(name);
  if (name === "baron/siege_hit") return data.siege_minion.active_skills[0].projectile_explosion_radius / sourceSize.baronSiege.value;
  if (name === "minion/blue_birth" || name === "minion/red_birth") return artScales[birthPreviewKind(kind, members)] * 40;
  if (isStaffCrystalGlow(name)) return staffCrystalScale;
  if (name.startsWith("jinx/") && policy !== "range") return jinxParticleScale;
  if (name === "voidfish/idle_teeth" || name.startsWith("voidfish_ranged/")) return stageScale(name, kind);
  if (policy === "rigLayers" && name.startsWith("airdrop_bear/")) {
    const profile = profileFor({ kind: "tibbers", team })!;
    return rigScales[profile.asset] * profile.scale;
  }
  if (policy === "rigLayers" && name.startsWith("gnar/")) return stageScale(name, kind);
  if (policy === "rigLayers" && name.startsWith("jayce/")) return artScales.jayce * 40;
  if (policy === "rigLayers") return name.startsWith("aatrox/") ? aatroxParticleScale : artScales[minionEmitterKind(name)] * 40;
  if (policy === "targetLayers") return name.startsWith("pool_of_reflection/") ? stageScale(name, kind) : worldPerParticleUnit;
  const profile = host?.profile ?? rigProfile(name, kind, members, team);
  if ((policy === "rig" || policy === "structure") && profile && rigScales[profile.asset]) {
    return rigScales[profile.asset] * profile.scale * (effectTuning[name]?.scale ?? 1);
  }
  return ruleEffectScale[name] ?? fixedEffectScale[name] ?? phaseScales[name] ?? host?.scale ?? stageScale(name, kind);
}

function rigBasis(name: string, kind: string, members: string[]) {
  const profiles = [0, 1].map(team => rigProfile(name, kind, members, team));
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
  if (name === "convergent_pulse/hit") return [
    "仅供展台预览，普通和强化聚合脉冲均未启用。基础倍率 0.4。",
    "前四层尺寸随目标原生绑定尺寸变化，Electricity 的出生偏移也跟随目标尺寸。",
  ];
  if (name === "tidal_wave/haste") return [
    `踏浪而行 · 随获得加速的友军移动，持续 ${data.tidal_wave.active_skills[0].duration} 秒。基础倍率 0.4。`,
    "挂在友军原点，水流网格自带 60 的高度偏移。SpeedLines2 的尺寸与偏移分别乘以原生绑定尺寸 × 0.005。",
  ];
  if (name === "tidal_wave/hit") return ["仅供展台预览，普通浪潮和踏浪而行均未启用。基础倍率 0.4。Flash1 的出生偏移另乘目标绑定尺寸 × 0.005。"];
  if (name === "tidal_wave/splash") return ["浪宽 ÷ 500。起浪跟随父粒子 0.1 秒，保留父层旋转和局部偏移。"];
  if (name === "tidal_wave/splash_end") return ["浪宽 ÷ 500。按原行程比例提前收浪，偏移由父层计算一次。"];
  if (name.startsWith("jinx/") && policy !== "range")
    return [`A ${formatScale(artScales.jinx)} × 40 = ${formatScale(jinxParticleScale)}，局内体型只改变挂点，不改变粒子尺寸。`];
  if (name === wallopSwing.system) return [
    ...rigBasis(name, kind, members),
    "大纳尔挥拳轨迹。沿施法方向从上往下扫，使用原生弧形网格。地面矩形仅标示判定范围。",
  ];
  if (name === "gnar/slam") return [
    "每个命中目标脚下播放一次，受击初值 0.4。地裂留在命中位置，WhiteFlash 贴合目标蒙皮。",
    "Hit 和 Spike 的出生尺寸乘以目标原生绑定尺寸 × 0.005。",
  ];
  if (name.startsWith("gnar/") && policy === "rigLayers")
    return [...rigBasis(name, kind, members), "挂点随体型变化，粒子保持基础尺寸。"];
  if (name === "aatrox/passive_sheathe") return ["收剑红光只绘制在 Sword 子网格上，继承剑的蒙皮变换一次。"];
  if (name === "aatrox/passive_hit") return ["受击初值 0.4。两层闪光的出生尺寸与偏移各乘受击者的原生绑定尺寸 × 0.005。"];
  if (name.startsWith("aatrox/") && policy === "rigLayers") return [
    `A ${formatScale(artScales.aatrox)} × 40 = ${formatScale(aatroxParticleScale)}，独立粒子整组保持这个尺寸。`,
    ...(name === "aatrox/passive_trail" ? ["Temp_Mesh 的出生尺寸和偏移各乘剑魔的原生绑定尺寸 × 0.004。"] : []),
  ];
  if (name.startsWith("turret/")) {
    if (name.endsWith("_hit")) return [`逐目标受击初值 ${formatScale(worldPerParticleUnit)}，挂在受击者主体中心。六层均无体型尺寸或偏移绑定。`];
    return [...rigBasis(name, kind, members), "初值取防御塔的 A。各层保留素材尺寸和偏移，运动跟随权重按发射器分别读取。"];
  }
  if (name === "baron/body") return [
    `近战兵 A = ${formatScale(artScales.melee_minion)}，超级兵 A = ${formatScale(artScales.super_minion)}，模型按 A × skinScale × 40 换算`,
    "Avatar 的尺寸系数取持有者的原生包围盒。覆层跟随蒙皮一次。",
    `近战兵在强化时放大至 ${data.melee_minion.active_skills[0].body_scale_multiplier} 倍，超级兵为 ${data.super_minion.active_skills[0].body_scale_multiplier} 倍`,
  ];
  if (name === "minion/blue_birth" || name === "minion/red_birth") {
    const host = birthPreviewKind(kind, members);
    return [`当前预览取${data[host].name} A ${formatScale(artScales[host])} × 40 = ${formatScale(artScales[host] * 40)}。实战取本次出生兵种的 A。`];
  }
  if (name === "baron/siege_glow") return [
    `炮筒光 A × 40 = ${formatScale(artScales.siege_minion * 40)}，跟随本方 Cannon`,
    "炮筒持续播放 HitBubble。强化炮弹落点爆炸合入同组的 handglow 白光。",
    "HitBubble 的尺寸与偏移各乘 0.005 × 原生绑定尺寸",
    "体型 1.30 时，HitBubble 因子为蓝方 1.1039、红方 1.1207",
  ];
  if (name === "baron/siege_cast") return [`蓄力光 A × 40 = ${formatScale(artScales.siege_minion * 40)}，随本方 Cannon 移动和转向`,
    "球体和旋光按本次普攻前摇进度收束，离膛或中断时结束。"];
  if (name === "baron/siege_hit") return [scaleRatio(data.siege_minion.active_skills[0].projectile_explosion_radius, "baronSiege"),
    "每发在世界落点播放一组五层爆炸，handglow 白光与紫色中心光 Glow 同高。Praxis、OmniPraxis 的原版偏移绑定对象待核实，当前保留素材偏移"];
  if (isStaffCrystalGlow(name)) {
    const blue = name === "baron/blue_ranged_glow";
    return [`按${blue ? "蓝方右杖" : "红方左杖"}水晶大小校准杖头光，两队共用倍率 ${formatScale(staffCrystalScale)}。`,
      `两队 HitBubble 使用相同的网格尺寸。出生偏移跟随本方持杖者，体型 1 时偏移因子为 ${blue ? "0.90255" : "1.01246"}。`];
  }
  if (name === "baron/ranged_hit")
    return [`逐目标受击初值 ${formatScale(worldPerParticleUnit)}，跟随受击者主体中心。Motes 没有尺寸或偏移绑定。`];
  if (name === "mega_inferno_bomb/hit")
    return [`强化逐目标受击基础倍率 ${formatScale(worldPerParticleUnit)}，不随法术半径变化。`,
      "从命中时目标脚下起播。Implode 偏移和 cone_add 出生尺寸按目标原生体型计算。"];
  if (name === "explosive_cask/hit")
    return ["仅烈性火药触发。受击初值 0.4，命中时取目标主体中心高度。击退后留在命中点，尺寸和偏移分别按发射器声明计算。"];
  if (name === "final_spark/hit")
    return ["仅夺目光辉触发。七层受击跟随目标主体中心，基础倍率 0.4，不随光束长宽或目标体型变化。"];
  if (name === "sun_disc/hit")
    return [`普攻受击基础倍率 ${formatScale(worldPerParticleUnit)}，跟随受击者主体中心。三层仅出生尺寸随目标身高调整，偏移不变。`];
  const discShield = cardAttachments.sun_disc?.[name];
  if (discShield?.anchor === "shieldBone")
    return [`整组 ${formatScale(worldPerParticleUnit)}，原生高度 ${discShield.nativeY} 按绑定尺寸 × ${discShield.boundOffset} 换算后对齐受盾者护盾挂点。`,
      `绑定尺寸上限 ${boundSizeCap(name)}，仅声明尺寸绑定的层按 0.004 系数缩放。`];
  if (name.startsWith("pool_of_reflection/") && policy === "targetLayers")
    return ["整组 0.5，原生中心上移 118 后对齐护盾挂点。各层出生尺寸乘受盾者原生绑定尺寸 × 0.005。"];
  if (name.startsWith("airdrop_bear/") && policy === "rigLayers")
    return [`火焰与挥爪取提伯斯 A ${formatScale(artScales.tibbers)} × 40 = ${formatScale(artScales.tibbers * 40)}。挂点跟随骨骼。`];
  if (name === "voidfish/idle_teeth" || name.startsWith("voidfish_ranged/")) {
    const a = artScales[fishBirthAsset(policy === "baseModel" ? kind : name)];
    const binding = policy === "baseModel" ? "鱼卵跟随基础 Model 节点，忽略局内体型。" :
      name.endsWith("/idle_teeth") ? "形态常驻光跟随 Teeth，保留原生偏移和尺寸。" :
      name === "voidfish_ranged/regeneration" ? "再生冲击只跟随 Root 的位置，保持世界朝向。挂载到模型后，0.6 秒起显示随鱼身体型缩放的自制持续光。" :
      "弹体保留发射时的尺寸。";
    return [`A ${formatScale(a)} × 40 = ${formatScale(a * 40)}。${binding}`];
  }
  if (name === "severing_bolt/hit") return ["基础倍率 0.4，条件命中播放完整 QW 受击（5 层）"];
  if (name === "jayce/field") return [scaleRatio(data.jayce.active_skills[0].radius, "jayceField")];
  if (name === "kayle/native/sword") return [`基础形态弹体绑定 ${missiles.kayle.scale}，远程形态 ${missiles.kayle_ranged.scale}`];
  if (name === "kayle/native/wave") return ["本次剑浪宽度 ÷ 360"];
  if (name === "blitzcrank/qmis") return [`抓取弹道 0.425，通用弹体绑定 ${missiles.blitzcrank.scale}`];
  if (name === electrocute) return [`整组高度 ${electrocuteHeight} ÷ 1500 = ${formatScale(phaseScales[name])}`];
  if (name === stormsurge) return [...(normal?.notes ?? []), `四层空中雷光高度 ${stormsurgeBoltHeight} ÷ 1500 = ${formatScale(stormsurgeBoltHeight / 1500)}`];
  if (name === "medium_lightning/shield") return [
    `项目基础倍率 ${formatScale(worldPerParticleUnit)}，出生尺寸乘受盾者原生绑定尺寸 × ${lightningShieldBirthSize}。出生偏移不变。`,
    "盾心跟随受盾者当前中心骨。Avatar 和 LANDINGfLASH 直接贴合模型。",
  ];
  if (name.startsWith("medium_lightning/") && policy === "structure") return [`受击建筑的碰撞半径 ÷ ${sourceSize.skySplitter.value}`];
  if (name === "airdrop_bear/aura") return [`强化灼烧半径 ${data.airdrop_bear.active_skills[0].radius} ÷ 280 = ${formatScale(ruleEffectScale[name])}（原皮火圈实测）`];
  if (/^gnar\/(wallop_area|wallop_cracks)$/.test(name)) {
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
  if (policy === "baseModel") return ["整组取基础 Model 节点，各层出生尺寸按原生包围盒和声明系数计算"];
  if (policy === "rigLayers") {
    const a = name.startsWith("jayce/") ? artScales.jayce : artScales[minionEmitterKind(name)];
    return [`A ${formatScale(a)} × 40 = ${formatScale(a * 40)}`,
      name.includes("flight") || name.endsWith("/bolt")
        ? "按发射步取样，仅原生字段指定的层响应射手体型"
        : "挂点跟随持有者，尺寸与偏移按各发射器的原始字段计算"];
  }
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
    if (name === "locket") notes.push("按光环亮线的实测半径缩放，使亮线对齐授盾范围。项目半径从圆盘中心量起，包含圆盘碰撞半径。");
    if (name === "jax/cas") notes.push("各发射器的出生尺寸再乘 2");
    return notes;
  }
  const scale = fixedEffectScale[name] ?? phaseScales[name] ??
    (policy === "range" ? normal?.scale ?? enhanced?.scale : undefined) ?? stageScale(name, kind);
  return [`基础倍率 ${formatScale(scale)}`];
}
