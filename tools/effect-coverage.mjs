// Rebuild the card-to-native-resource review table from the live binding selectors.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(join(root, "web/package.json"));
const json = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
const { outputFiles } = await require("esbuild").build({
  stdin: { contents: 'export * from "./effects/bindings/units"; export * from "./effects/size/policy"; export { modelProfiles } from "./motion/index";',
    resolveDir: join(root, "web/src") },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { associatedSystems, controlEffects, sizeGroups, sizePolicy, sizeDescription, modelProfiles } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
const { cards } = json("content/catalog.json"),
  rules = json("content/battle_rules.json"),
  members = json("web/src/model-members.json"),
  { systems } = json("web/src/battle-effect-assets.json"),
  provenance = json("content/effect_provenance.json");
const derivatives = Object.entries(rules).filter(
  ([, rule]) => rule.selectable === false && typeof rule.hp === "number",
);
const note = {
  tombstone: "墓碑按观察席选择 W 破土和常驻光，亡者集结时墙体闪过一次受击材质，击破与到期均播放崩解和地裂消散。每只雾行者在出生点播放一次唤醒，普攻不播专用命中。命中、坟墓标记和消散只保留在雾行者展台。[墓碑和雾行者复核](units/墓碑.md)",
  thorn_spitter: "普攻保留荆棘弹体。致命棘刺期间发射的弹体才有 Q 植物命中，按离手状态判断。[双株复核](units/荆棘喷射者与藤蔓鞭击者.md)",
  vine_lasher: "两段鞭击均保留减速，缠绕之根期间生效的鞭击才有 E 植物命中。[双株复核](units/荆棘喷射者与藤蔓鞭击者.md)",
  soul_tentacle: "双方共用青色身体，敌方另有橙红地光，省去通用阵营盘。预警按观察席着色，拍空保留地面拍击。过界信仰期间，每名实际命中的目标各有一次蓝闪，火花沿拍击方向散开。[逐卡记录](units/灵魂触手.md)",
  target_dummy: `余震减伤附身，到期在木桩中心按半径 ${rules.target_dummy.active_skills[0].radius} 爆炸，每个命中目标各播一次闪光和火花。[逐卡记录](units/训练木桩.md)`,
  powder_keg: "敌我预警圈从部署持续至移除，死亡共用桶心爆炸。仅主动烈性火药追加逐目标命中。[逐卡记录](units/火药桶.md)",
  pillar_of_ice: "柱身和光环共用原皮 E 的 11 个启用层，冰封领域只扩大光环。巨魔 W 仅借音效。[逐卡记录](units/凛冬之柱.md)",
  jack_in_the_box: "部署开始在盒脚播放一次闪光和烟雾。普攻仅发射弹体。破隐与主动惊吓共用范围波纹，成功眩晕时逐目标播放命中粒子。[逐卡记录](units/惊吓魔盒.md)",
  evolution_turret: "两式普攻共用原皮炮口喷焰和追踪弹体。组装火花只用于海克斯修复，不另播部署和命中特效。[逐卡记录](units/进化炮台.md)",
  apex_turret: "自制火焰炮弹与半径 40 的爆炸。强化普攻沿矩形穿透，每个受击者播放一次原皮 Charged_Tar。死亡保留闪光、气浪、火花和余烬，去掉烟柱。[逐卡记录](units/尖端炮台.md)",
  severing_bolt: "孤立或硬控命中才有目标粒子，普通播放 QW 受击全部五层，攢聚惊雷显示彗被动受击。两者的基准倍率均为 0.4。",
  aatrox: "剑轨、被动突刺、开启大灭与击杀刷新。[原皮引用与实测](特效系统.md#剑魔原皮复核)",
  gnar: "形态转换、重击地裂与逐目标受击。[原皮引用与实测](units/纳尔.md)",
  pantheon: "部署时友方蓝色、敌方红色预警覆盖滑行路径。长矛飞入插地，俯冲撞地后彗星与气罩同步扫过，余震后实体取矛。部署伤害不播目标命中特效。无常驻，普攻枪盾轨迹，满层覆光，普通和强化短 Q 按宽度在地面等比缩放，高度跟随模型，从中心向前判定 200 × 40，逐目标受击沿出枪方向消散。[逐卡记录](units/潘森.md)",
  jayce: "双形态常驻肩光、炮形态常驻武器电弧、换形闪光、挥锤轨迹、被动首击和双形态 W。[原皮引用与实测](units/杰斯.md)",
  jinx: "机枪开火、火箭溅射及被动刷新。[原皮引用与实测](units/金克丝.md)",
  airdrop_bear: "仅焚怒降临召唤的提伯斯有普攻命中火花，攻速加成结束后仍保留。落地和周期灼烧分别结算。[命中专项](复核证据/2026-12-27/提伯斯焚怒命中/复核.md)",
  heal: "救赎预警与落地按观看席位分色，生命实际增加时使用项目通用回血特效。[治疗术复核](units/治疗术.md)",
  sona: "治疗周期、武器挂点与 R 飞行尾迹",
  ashe: "普攻从右手出箭，万箭齐发从弓发射八箭。同一轮齐射对每个目标只触发一次命中。两种受击均挂静态主体中心。",
  final_spark: "起手与光束共用。仅夺目光辉逐目标播放七层受击，按 0.4 倍跟随主体中心。[双席实测](units/终极闪光.md#夺目光辉逐目标受击)",
  scarecrow: "切换为费德提克后按公开目标连接汲取",
  anivia: "冰弹命中预留。风暴独立扩张，每跳逐人命中。化蛋倒计时，复生成功才爆开",
  aurelionsol: "普攻双端光束和陨星区域",
  mirror: "通用等待后，水银在落点上空用 0.5 秒凝成镜面，成功释放时每面碎为 22 片。单面直径 52，中心离地 140。友方冷银蓝，敌方暗红，强化时增加一面错位的香槟金后镜。[镜像法术](units/镜像法术.md)",
  inhibitor: "部署完成进入待机，施放超级增援时水晶闪光，摧毁时播放碎晶。产兵、技能和死亡增援各在小兵出生点播放一次。[专项复核](units/高地水晶.md)",
  gold_ward: "完美时机随守卫蒙皮。死亡挂 Ward_Tip，冰片跟随，闪光和雪花出生后脱离。实战观察可看产金条与到账提示。[整卡记录](units/金币守卫.md)",
  demacian_standard: "落地后按敌我在旗脚播放原版分色地光，关闭装饰特效时保留。动态旗面共用一套。鼓舞波扩到规则边界，就绪时过渡为常驻攻速光环，凝滞或阵亡时撤下。黄金圣盾在施法军旗保留原生高度，在友方部队按动态主体中心和标定半径挂载。[逐卡记录](units/德邦军旗.md)",
  sun_disc: "部署、普攻和死亡使用圆盘原皮。日耀庇护只使用装备 3190 的施放光环、持续护盾和消散。[太阳圆盘](units/太阳圆盘.md)",
  freeze: "场地使用原生法术效果，单位全身覆冰蓝，轮廓带浅霜",
  ivern: "查看召唤单位小菊",
  pix: "吸血回复按实际治疗事件触发",
  void_summoning: "近战鱼显形时亮起牙齿常驻光。近战命中素材仅供工作台预览。",
  voidfish_ranged_army: "六只鱼分别判定。仅虚空再生期间发射的弹体有命中粒子，原地重新孵化的鱼不继承强化。[专项记录](units/虚空召唤.md)",
  voidfish_ranged: "三只鱼分别判定。仅虚空再生期间发射的弹体有命中粒子，原地重新孵化的鱼不继承强化。[专项记录](units/虚空召唤.md)",
  kayle: "远程形态与独立攻击波",
};
for (const kind of ["melee_minion", "ranged_minion", "siege_minion", "super_minion"])
  note[kind] = "每个小兵的出生点播一次出生光，己方蓝、敌方红。近战兵和超级兵共用蒙皮覆层，远程兵挂杖头光，炮车挂炮筒光。强化后近战兵和超级兵按敌我使用近战普攻蓝闪或红闪，远程兵用紫色散点，炮车每发播放一次范围爆炸。[红蓝小兵专项](units/小兵男爵之力.md)";
const referenced = new Set();
function systemList(id, skills) {
  const names = associatedSystems(id, skills, members[id] ?? []);
  for (const name of names) {
    if (!systems[name]) throw Error(id + " references missing " + name);
    referenced.add(name);
  }
  return names.map((name) => "`" + name + "`").join("、") || "无直接绑定";
}
const skillsCount = cards.reduce((n, card) => n + card.skills.length, 0);
const published = Object.values(systems);
const builds = new Map();
for (const name of Object.keys(systems)) {
  const build = provenance.systems[name].sourceVersion ?? provenance.sourceVersion;
  builds.set(build, (builds.get(build) ?? 0) + 1);
}
const sources = [...builds].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
  .map(([build, count]) => `\`${build}\`（${count} 套）`).join("、");
const lines = [
  "# 经典模式特效核对表",
  "",
  `目录包含 ${cards.length} 张卡牌、${skillsCount} 个可选技能及 ${derivatives.length} 个工作台衍生物与独立形态。当前发布清单有 ${published.length} 套原生系统、${published.reduce((n, s) => n + s.layers, 0).toLocaleString("en-US")} 个绘制层。`,
  "",
  `[逐系统导入构建](../../content/effect_provenance.json)按条目版本优先、缺省时沿用整包版本统计。共 ${sources}。`,
  "",
  "[验收进度](战场对象验收清单.md) · [命中挂点与朝向](战场特效挂点.md) · [特效验收清单](../tools/特效接入检查清单.md)",
  "",
  "资源列按客户端的弹体、施法、状态、动作事件和法术选择器生成，包含编队成员、关联形态和技能变体。实际播放取决于该次部署的技能、目标和战斗事件。[绑定选择器](../../web/src/effects/bindings/units.ts) · [生成脚本](../../tools/effect-coverage.mjs)",
  "",
  "原包引用、战场复测范围和待验证阶段见[部队特效复核](部队特效复核.md)与[法术卡视听复核](法术卡视听复核.md)。专项记录包括[建筑破坏与回放残骸](部队与建筑特效复核.md#地图设施与祭坛)和[部队材质深浅底抽查](复核证据/2026-12-02/部队材质/README.md)。",
  "",
  "11 月 21 日的 279 组逐卡快照与双席位专项回放保存在[历史实测](特效实测.md)，可查当时的挂点、坐标、比例、时序与截图。",
  "",
  "## 卡牌与技能",
  "",
  "| 卡牌 | 技能选项 | 关联的原生系统 | 特殊触发与专项记录 |",
  "| --- | --- | --- | --- |",
];
for (const card of cards) {
  const skills = card.skills.map((s) => s.id);
  lines.push(
    `| ${card.name} | ${card.skills.map((s) => s.name).join("、") || "—"} | ${systemList(card.id, skills)} | ${note[card.id] ?? "—"} |`,
  );
}
lines.push(
  "",
  "## 衍生物与独立形态",
  "",
  "工作台单独列出有生命值且不可选作卡牌的对象。以下使用与工作台对象列表相同的技能标识。[工作台对象定义](../../battle-core/src/classic/workbench.rs)",
  "",
  "| 对象 | 对象 ID | 技能 | 关联的原生系统 |",
  "| --- | --- | --- | --- |",
);
for (const [id, rule] of derivatives) {
  const skills = rule.active_skills ?? [];
  const names = skills.map((s) => s.name).join("、") || "—";
  const resources = systemList(id, skills.map((s) => s.id ?? s.name));
  lines.push(`| ${rule.name} | \`${id}\` | ${names} | ${resources} |`);
}
const publicUses = new Map([
  ["anivia/hit", "冰晶凤凰普通冰弹命中，仅供展台预览"],
  ["tombstone/pass", "约里克墙体穿越雾气，仅供展台预览"],
  ["yorick/ghoul_hit", "雾行者三式普攻命中，仅供展台预览"],
  ["imp/grave", "约里克己方坟墓标记，仅供展台预览"],
  ["imp/grave_enemy", "约里克敌方坟墓标记，仅供展台预览"],
  ["imp/grave_stop", "己方坟墓标记消散，仅供展台预览"],
  ["imp/grave_stop_enemy", "敌方坟墓标记消散，仅供展台预览"],
  ["annie/stunned", "特效工作台独立预览"],
  ["status/move_slow", "通用移动减速，受影响单位主动行走时按实际路径绘制原版 Global_Slow"],
  ["freeze/body", "特效工作台独立预览"],
  ["voidfish/melee_hit", "近战虚空鱼尚无技能，命中素材仅供展台预览"],
  ["convergent_pulse/hit", "聚合脉冲受击预留，仅供展台预览"],
  ["tidal_wave/hit", "浪潮受击预留，仅供展台预览"],
  ["heal/hit", "救赎的友方受疗粒子，仅供展台预览"],
  ["corrosion/hit", "莫甘娜 W 的持续粒子候选，仅供展台预览"],
  ["solar_flare/hit", "蕾欧娜 R 的目标粒子，仅供展台预览"],
  ["medium_lightning/hit", "沃利贝尔 E 的 Hit_01，仅供展台预览"],
  ["medium_lightning/hit_right", "沃利贝尔 E 命中字段指定的右爪受击，仅供展台预览"],
]);
for (const name of Object.values(controlEffects)) {
  publicUses.set(name, "通用控制状态，归受控目标");
}
for (const name of associatedSystems("princess_tower", [])) {
  const usage = name.endsWith("_idle") ? "防御塔常驻，己方蓝、敌方红"
    : name.endsWith("explosion") ? "防御塔摧毁，己方蓝、敌方红"
    : name.startsWith("turret/break_") ? "防御塔受损或摧毁，归该塔"
    : "防御塔普攻，己方塔发射为蓝、敌方塔发射为红";
  publicUses.set(name, usage);
}
for (const name of associatedSystems("nexus", [])) {
  publicUses.set(name, "主水晶常驻或摧毁，己方蓝、敌方红");
}
for (const id of publicUses.keys()) {
  if (!systems[id]) throw Error("Missing public or preview system " + id);
}
const otherSystems = Object.keys(systems).filter((id) => !referenced.has(id));
if (otherSystems.length) {
  lines.push(
    "",
    "## 其他发布系统",
    "",
    "冰冻和眩晕的战场表现另有当前的皮肤材质及头顶标记。[硬控制表现](硬控制表现规划.md)",
    "",
    "| 系统 | 使用位置 |",
    "| --- | --- |",
  );
  for (const id of otherSystems.sort()) {
    if (!publicUses.has(id)) throw Error("System has no card, derived unit or public binding " + id);
    lines.push(`| \`${id}\` | ${publicUses.get(id)} |`);
  }
}
const referenceHeights = json("web/src/effect-reference-heights.json");
for (const profile of modelProfiles) {
  if (!(referenceHeights[profile.asset] > 0)) throw Error("Missing calibrated model height: " + profile.asset);
}
for (const name of Object.keys(systems)) sizePolicy(name);
lines.push("", "## 全部发布特效的尺寸依据", "",
  "工作台在每套特效旁显示相同的尺寸策略。下表按发射器统计原包字段。[外加护盾](外加护盾体型适配.md)按主体半径整组缩放，停用原包的逐层尺寸和偏移绑定。某层可以同时声明尺寸和偏移。场地效果沿用原生参考值，受击效果在触发时采样，持续附身状态随持有者的离散体型变化更新。[运行时策略](../../web/src/effects/size/policy.ts) · [尺寸与时机](特效系统.md#体型与粒子缩放)", "",
  "| 尺寸依据 | 系统数 | 声明尺寸的层 | 声明偏移的层 | 系统 |", "| --- | ---: | ---: | ---: | --- |");
for (const [policy, names] of Object.entries(sizeGroups)) {
  const fields = names.flatMap(name => {
    if (!systems[name]) throw Error("Size policy for unpublished system " + name);
    return Object.values(systems[name].sizeLayers ?? {});
  });
  lines.push(`| ${sizeDescription[policy]} | ${names.length} | ${fields.filter(f => f.size).length} | ${fields.filter(f => f.offset).length} | ${names.map(name => "`" + name + "`").join("、")} |`);
}
const destination = join(root, "docs/battle/特效覆盖.md"),
  body = lines.join("\n") + "\n";
if (process.argv.includes("--check")) {
  if (readFileSync(destination, "utf8") !== body)
    throw Error("Run node tools/effect-coverage.mjs");
} else writeFileSync(destination, body);
console.log(
  `${cards.length} cards, ${skillsCount} skills, ${derivatives.length} derivatives, ${published.length} systems`,
);
