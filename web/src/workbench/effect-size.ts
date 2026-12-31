import { walkerPreviews } from "./walker-previews";
import { tapRange } from "../effects/bindings/pantheon";
import { standardFlagScale, standardTeamGlow } from "../bindings/demacian-standard";
import { baronMeleeHits } from "../effects/bindings/attack-impact";
import { jinxParticleScale } from "../effects/bindings/jinx-effects";
import artScales from "../model-art-scales.json" with { type: "json" };
import { isLaneMinion } from "../effects/bindings/structure-effects";
import { rigProfile, rigScales } from "./effect-rig";
import data from "../../../content/battle_rules.json" with { type: "json" };
import { profileFor, type ModelProfile } from "../motion/index";
import {
  wallopSwing,
  castEffects,
  controlEffects,
  projectileScales,
  missiles,
  staffCrystalScale,
  stagedSystems,
} from "../effects/bindings/units";
import {
  electrocute,
  electrocuteHeight,
  apexBeamHeadOffset,
  apexBeamScale,
  fixedEffectScale,
  pillarRadii,
  ownerScale,
  haymakerScale,
  haymakerWidthScale,
  phaseScales,
  ruleEffectDimensions,
  ruleEffectScale,
  stormsurge,
  stormsurgeBoltHeight,
  gnarMiniScale,
  gnarMegaScale,
  wallopWarning,
} from "../effects/size/calibration";
import {
  aatroxParticleScale,
  effectTuning,
  isStaffCrystalGlow,
  referenceHeight,
  worldPerParticleUnit,
  type LayerSizeRule,
} from "../effects/size/dimensions";
import { shieldSourceRadius, sizePolicy } from "../effects/size/policy";
import { arrivalIndicators, arrivalScale } from "../bindings/pantheon-arrival";
import { sourceSize, warningCenterReference } from "../effects/size/spell-references";
import { formatScale, scaleRatio, type EffectRange } from "./effect-range";

const casts = Object.values(castEffects).flat();
export const axeGlowSpan = 100;
export const linkPreviewSpan = 2 * referenceHeight;

export function fishBirthAsset(kind: string) {
  return kind.startsWith("voidfish_ranged") ? "voidfish_ranged" : "voidfish";
}

// Stage-specific bases used by BattleEffects outside the cast/projectile registries.
export function stageScale(name: string, kind: string) {
  const walkerHost = walkerPreviews[name]?.host;
  if (walkerHost) return artScales[walkerHost] * 40;
  if (name === "gold_ward/death") return artScales.gold_ward * 40;
  if (name.startsWith("sun_disc/") && sizePolicy(name) === "structure") return artScales.sun_disc * 40;
  if (name === "voidfish_ranged/spawn") return artScales[fishBirthAsset(kind)] * 40;
  if (name === "voidfish/idle_teeth") return artScales.voidfish * 40;
  if (name === "voidfish_ranged/idle_teeth" || name === "voidfish_ranged/regeneration") return artScales.voidfish_ranged * 40;
  if (name === wallopSwing.system) return wallopSwing.scale;
  if (name === "gnar/grow" || name === "gnar/transform" || name.startsWith("gnar/wallop_")) return gnarMegaScale;
  if (name === "gnar/revert" || name === "gnar/boomerang") return gnarMiniScale;
  if (name.startsWith("jinx/") && sizePolicy(name) !== "range") return jinxParticleScale;
  if (ownerScale[name]) return ownerScale[name];
  if (projectileScales[name]) return projectileScales[name];
  if (name === "kayn/dash") return (kind === "kayn_slayer" ? artScales.kayn_slayer : artScales.kayn) * 40;
  if (stagedSystems.pantheon.includes(name)) return arrivalScale;
  if (name.startsWith("ekko/r-RewindPose")) return .538;
  if (name === "ekko/end") return 140 / 375;
  if (name === "sona/wave") return .5;
  if (/^pool_of_reflection\/(break|shield)$/.test(name)) return .5;
  if (Object.values(controlEffects).includes(name)) return .25;
  return casts.find(c => c.system === name)?.scale ?? worldPerParticleUnit;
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
  if (tapRange[name]) return tapRange[name].scale;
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
  if (policy === "targetLayers") return worldPerParticleUnit;
  const profile = host?.profile ?? rigProfile(name, kind, members, team);
  if ((policy === "rig" || policy === "baseRig" || policy === "structure") && profile && rigScales[profile.asset]) {
    return rigScales[profile.asset] * profile.scale * (effectTuning[name]?.scale ?? 1);
  }
  return ruleEffectScale[name] ?? ownerScale[name] ?? projectileScales[name] ?? fixedEffectScale[name] ?? phaseScales[name] ?? host?.scale ?? stageScale(name, kind);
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
  if (name === "olaf/buf_glow") return [
    ...rigBasis(name, kind, members),
    "挂载时两把斧子分别从握柄连到斧头，端点随骨骼移动。原版连线端点待验证。",
    `单播沿武器发光层的本地 Y 轴展示，两个发光点相距 ${axeGlowSpan}。`,
  ];
  if (name === "azir/beam") return [
    `单播示意长度 ${linkPreviewSpan}。实战从武器连到本次攻击目标的身体中心。`,
  ];
  if (name.startsWith("tombstone/")) {
    const note = name === "tombstone/pass" ? "预留 · 穿墙时的雾气，仅供预览。" :
      name === "tombstone/damage" ? "亡者集结 · 施放时在墓碑本体播放一次，持续 0.5 秒。普通受击和自动出兵不触发。" :
      name === "tombstone/death" ? "死亡 · 两方共用崩解素材，敌方冷色光转为红色。" :
      "部署与常驻 · 单播看原版时序，挂载看实战的持续地裂与阵营光。墓碑拆除时地裂消散。";
    return [note + "预览倍率 " + formatScale(stageScale(name, kind)) + "。"];
  }
  const walker = walkerPreviews[name];
  if (walker) {
    const usage = name === "imp/ghoul_activate" ? "雾行者部署" : "预留";
    return [`${usage} · ${walker.note}预览倍率 ${formatScale(stageScale(name, kind))}。`];
  }
  if (name === "heimerdinger/charged")
    return [`弹体倍率 ${formatScale(apexBeamScale)}，四层保留原始比例。弹头向炮口方向后移 ${formatScale(-apexBeamHeadOffset * apexBeamScale)} 个战场单位，使箭尖贴合判定前缘。`];
  if (name === "apex_turret/beam_hit")
    return [
      `通用受击倍率 ${formatScale(worldPerParticleUnit)}。每个被激光扫到的地面敌人触发一次。`,
      "挂点随受击者的主体中心移动。原版四层的尺寸和偏移均不随体型变化，底层蓝光在 0.3 秒内逐渐脱离。",
    ];
  if (name === "jack_in_the_box/hit") return ["破隐或主动惊吓成功眩晕时，每个目标播放一次。挂在目标主体中心，基础倍率 0.4。普攻仅保留弹体和命中声。"];
  if (name === "heal/hit") return ["预留 · 救赎的友方受疗特效。以目标脚下为原点，保留地面光和上升粒子的高度差，基础倍率 0.4。实战沿用通用回血。"];
  if (name === "corrosion/hit") return ["预留 · 莫甘娜 W 的持续特效候选，逐次伤害触发条件未确认。以目标脚下为原点，按 0.4 倍预览 5 秒。"];
  if (name === "solar_flare/hit") return ["预留 · 蕾欧娜 R 的目标特效，内外圈触发条件未确认。挂在目标主体中心，基础倍率 0.4。"];
  if (name === "medium_lightning/hit") return ["预留 · 沃利贝尔 E 的 Hit_01，含模型覆层、焦痕和闪光。以目标脚下为原点，基础倍率 0.4。"];
  if (name === "medium_lightning/hit_right") return ["预留 · 沃利贝尔 E 法术字段指定的右爪命中。以目标脚下为原点，基础倍率 0.4。与 E 的 Hit_01 分开预览。"];
  if (name === "tibbers/hit") return ["焚怒降临召唤的提伯斯每次普攻命中时播放，攻速加成结束后仍保留。受击初值 0.4，挂在目标主体中心。"];
  if (name === "voidfish/melee_hit") return ["近战虚空鱼尚无技能，仅供展台预览。受击初值 0.4，挂在目标主体中心。"];
  if (name === "voidfish_ranged/hit") return ["仅虚空再生期间发射的弹体命中时播放。受击初值 0.4，挂在目标主体中心。"];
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
  if (name === "corki/blast" || name === "corki/big_blast") return [
    scaleRatio(data.corki.active_skills[0].projectile_explosion_radius, name === "corki/blast" ? "corkiRocket" : "corkiBigRocket"),
    "首碰时在碰撞点播放一次，拦截者抵挡仍保留爆炸。飞满射程未接触目标时不播放。"];
  if (name === "baron/siege_hit") return [scaleRatio(data.siege_minion.active_skills[0].projectile_explosion_radius, "baronSiege"),
    "每发在世界落点播放一组五层爆炸，handglow 白光与紫色中心光 Glow 同高。Praxis、OmniPraxis 的原版偏移绑定对象待核实，当前保留素材偏移"];
  if (isStaffCrystalGlow(name)) {
    const blue = name === "baron/blue_ranged_glow";
    return [`按${blue ? "蓝方右杖" : "红方左杖"}水晶大小校准杖头光，两队共用倍率 ${formatScale(staffCrystalScale)}。`,
      `两队 HitBubble 使用相同的网格尺寸。出生偏移跟随本方持杖者，体型 1 时偏移因子为 ${blue ? "0.90255" : "1.01246"}。`];
  }
  if (baronMeleeHits.includes(name))
    return [`近战兵与超级兵强化命中共用近战普攻闪光，跟随受击者主体中心，倍率 ${formatScale(worldPerParticleUnit)}。`,
      "按攻击方选择蓝色原图或红色替换图，命中后 0.1 秒闪现。"];
  if (name === "baron/ranged_hit")
    return [`逐目标受击初值 ${formatScale(worldPerParticleUnit)}，跟随受击者主体中心。Motes 没有尺寸或偏移绑定。`];
  if (name === "mega_inferno_bomb/hit")
    return [`强化逐目标受击基础倍率 ${formatScale(worldPerParticleUnit)}，不随法术半径变化。`,
      "从命中时目标脚下起播。Implode 偏移和 cone_add 出生尺寸按目标原生体型计算。"];
  if (name.startsWith("powder_keg/warning_"))
    return [`${name.endsWith("_ally") ? "己方蓝青" : "敌方红色"}预警圈。以原网格亮线半径 565.5 对齐爆炸半径 ${data.powder_keg.death_burst_radius}。`];
  if (name === "powder_keg/hit")
    return ["仅主动引爆逐目标播放。受击初值 0.4，闪光留在命中点，火星跟随受击者。两层仅偏移按目标原生绑定尺寸调整。"];
  if (name === "explosive_cask/hit")
    return ["仅烈性火药触发。受击初值 0.4，命中时取目标主体中心高度。击退后留在命中点，尺寸和偏移分别按发射器声明计算。"];
  if (name === "final_spark/hit")
    return ["仅夺目光辉触发。七层受击跟随目标主体中心，基础倍率 0.4，不随光束长宽或目标体型变化。"];
  if (name === "sun_disc/hit")
    return [`普攻受击基础倍率 ${formatScale(worldPerParticleUnit)}，跟随受击者主体中心。三层仅出生尺寸随目标身高调整，偏移不变。`];
  if (standardTeamGlow.includes(name))
    return [`${name === standardTeamGlow[0] ? "友方" : "敌方"}军旗落地后在旗脚持续发光。沿用军旗倍率 ${formatScale(standardFlagScale)}，与攻速光环范围无关。关闭装饰特效时保留。`];
  if (name === "demacian_standard/shield")
    return ["自身盾挂军旗模型原点，保留原生高度和模型倍率。", "友军盾挂动态主体中心，按主体半径 ÷ 165 缩放并抵消主环上移的 80 个源单位。可在模型挂载展台的外加护盾中查看。"];
  if (policy === "bodyShield")
    return [`受盾者标定的主体半径 ÷ 主壳参考半径 ${shieldSourceRadius[name]}，盾心跟随动态主体中心。`,
      "半径按轮廓和主体高度标定。小盾多留边，大盾减少余量。局内随体型等比缩放，破盾沿用盾壳比例，贴肤层只跟随模型。"];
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
  if (tapRange[name]) {
    const tap = data.pantheon.active_skills[0], axes = tapRange[name];
    return [`普通和红怒短刺从潘森中心向前 ${tap.length}，全宽 ${tap.near_width}。`,
      `两档按宽度等比缩放，横向和前向均为 ${formatScale(axes.scale)}。枪光高度跟随模型，倍率为 ${formatScale(axes.scaleY)}。`];
  }
  if (stagedSystems.pantheon.includes(name)) return [
    `整套入场特效按 240 ÷ 1350 ＝ 80 ÷ 450 缩放，战场倍率为 ${formatScale(arrivalScale)}。`,
    arrivalIndicators.includes(name)
      ? `${name === arrivalIndicators[0] ? "友方蓝色" : "敌方红色"}预警固定在撞地点，向前 6 格对准插矛点，随滑行剪影退场。`
      : "预警后 0.80 秒飞矛，1 秒插地，1.55 秒撞地。彗星与气罩同步滑行 6 格，2.25 秒时实体取矛。",
  ];
  if (name === "pantheon/enraged") return [
    ...rigBasis(name, kind, members),
    "满层时闪光一次，枪盾覆光随蒙皮保持到消耗。四个 DarkGlow 层的出生尺寸和偏移各乘原生绑定尺寸 × 0.005。",
  ];
  if (name === "pantheon/tap_hit" || name === "pantheon/tap_hit_empowered")
    return ["每个命中目标一组，跟随主体中心。倍率 0.4，无尺寸或偏移绑定。"];
  if (name === "severing_bolt/hit") return ["基础倍率 0.4，条件命中播放完整 QW 受击（5 层）"];
  if (name === "jayce/field") return [scaleRatio(data.jayce.active_skills[0].radius, "jayceField")];
  if (name === "kayle/native/sword") return [`基础形态弹体绑定 ${missiles.kayle.scale}，远程形态 ${missiles.kayle_ranged.scale}`];
  if (name === "kayle/native/wave") return ["本次剑浪宽度 ÷ 360"];
  if (name === "blitzcrank/qmis" || name === "blitzcrank/qreturn") return [
    `抓取弹道和返回缆绳取机器人 A × 40 = ${formatScale(missiles.blitzcrank.scale)}`,
    `单播示意长度 ${linkPreviewSpan}。实战按手臂和飞爪的实时位置连接。`,
  ];
  if (name === electrocute) return [`整组高度 ${electrocuteHeight} ÷ 1500 = ${formatScale(phaseScales[name])}`];
  if (name === stormsurge) return [...(normal?.notes ?? []), `四层空中雷光高度 ${stormsurgeBoltHeight} ÷ 1500 = ${formatScale(stormsurgeBoltHeight / 1500)}`];
  if (name.startsWith("medium_lightning/") && policy === "structure") return [`受击建筑的碰撞半径 ÷ ${sourceSize.skySplitter.value}`];
  if (name === "airdrop_bear/aura") return [`强化灼烧半径 ${data.airdrop_bear.active_skills[0].radius} ÷ 280 = ${formatScale(ruleEffectScale[name])}（原皮火圈实测）`];
  if (/^gnar\/(wallop_area|wallop_cracks)$/.test(name)) {
    const rule = data.gnar.active_skills[0];
    if (name === "gnar/wallop_area") return [
      `判定 ${rule.length} × ${rule.width}。预警左右居中，前端横线对齐身前 ${rule.length}。`,
      `三轴等比 ${formatScale(gnarMegaScale)}，保留原宽。仅贴图平移，局部 X ${formatScale(wallopWarning.x * gnarMegaScale)}，Z ${formatScale(wallopWarning.z * gnarMegaScale)}。`,
    ];
    return [`从纳尔中心向前判定 ${rule.length} × ${rule.width}。特效三轴按大纳尔 A × 40 = ${formatScale(gnarMegaScale)} 等比缩放，保留原生偏移。`];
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
  if (policy === "targetLayers") return ["受击初值 0.4。仅原生声明的尺寸和偏移随受击目标变化。"];
  if (policy === "rig" || policy === "baseRig" || policy === "structure") {
    const values = rigBasis(name, kind, members);
    return values.length ? values : ["取当前骨架的素材换算系数 × 模型场景倍率"];
  }
  if (name === "freeze/body" || name === "annie/stunned") return ["素材已收录，当前控制表现未绑定此粒子"];
  if (name === "pillar_of_ice/pillar") return [`柱身 ${formatScale(fixedEffectScale[name])}，裂纹、冷雾、暗底按光环半径分别除以 ${pillarRadii.ice_cracks}、${pillarRadii.smoke_fall}、${pillarRadii.black_circle}，其他层随柱身`];
  if (name === "aurelionsol_q" || name === "malzahar/grasp") {
    const dragon = name === "aurelionsol_q";
    return [`起点跟随 ${dragon ? "Jaw" : "head 局部偏移 (0, 5, 10)"}，终点跟随目标主体中心。基础倍率为施法者原皮比例 × 40 = ${formatScale(ownerScale[name])}。`,
      `挂载预览沿正前方取射程 ${dragon ? data.aurelionsol.range : data.malzahar.range}，终点高度 40。`];
  }
  if (name.startsWith("aurelionsol_r/")) {
    if (name.endsWith("wave_hit")) return ["逐人命中，基础倍率 0.4。两层亮闪的出生偏移与黑洞中心的出生尺寸分别乘目标绑定尺寸 × 0.005。"];
    if (name.endsWith("wave") || name.endsWith("wave_enemy")) {
      const skill = data.aurelionsol.active_skills[0];
      return [`从落地起 ${skill.shockwave_duration} 秒内扩至半径 ${skill.shockwave_end_radius}。按当前半径除以同一时刻主环的原始外径一半。`];
    }
    if (name.includes("missile")) return ["本次落星半径 ÷ 420"];
    if (name.includes("tell")) return ["本次落星半径 ÷ 350"];
    return [`技能半径 ${data.aurelionsol.active_skills[0].radius} ÷ 560`];
  }
  if (/^scuttle_crab\/.*(shrine|visionring|antenna)/.test(name)) return ["该次祭坛的治疗半径 ÷ 250.15558"];
  if (/^anivia\/storm(_red|_full)?$/.test(name)) return ["冰雪风暴最大半径 ÷ 395.5019"];
  if (name === "anivia/egg_timer") return ["原版 6 秒倒计时按复生时间等比加速。"];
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
