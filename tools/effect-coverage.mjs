// Rebuild the card-to-native-resource review table from the live binding selectors.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(join(root, "web/package.json"));
const json = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
const { outputFiles } = await require("esbuild").build({
  entryPoints: [join(root, "web/src/effect-bindings.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { associatedSystems } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
const { cards } = json("content/catalog.json"),
  members = json("web/src/model-members.json"),
  { systems } = json("web/src/battle-effect-assets.json");
const note = {
  aatrox: "两套普攻共五种剑轨，主轨与亮边按原皮调色板分层。移动收剑第 24 帧播放原皮粒子。赐死剑气包含剑心光、剑身流光、突刺与目标胸口命中。大灭开启和每次击杀刷新都在剑魔脚下播放原皮 R_Fear 八层粒子，3 秒加速粒子跟随中心骨",
  gnar: "怒气变大与回变分别播放暖色和蓝色原皮粒子，重击在第 12 个逻辑步落地。[原皮引用与实测](units/纳尔.md)",
  jayce: "双向变形闪光与武器光，炮锤首击命中目标胸口。超能电荷附着武器两侧，闪电领域随杰斯移动。[原皮引用与实测](units/杰斯.md)",
  jinx: "火箭命中与地面爆炸共用溅射圆心和缩放。机枪保留多弹头、暗色尾迹、枪口连射与抛壳。每次获得罪恶快感时播放闪光与烟云，持续期间从金克丝身后发出速度线。[原皮引用与实测](units/金克丝.md)",
  sona: "治疗周期、武器挂点与 R 飞行尾迹",
  ashe: "普攻从右手出箭，命中胸部。八箭从弓发射，命中目标中心，每个目标触发一次",
  final_spark: "起点、阵营方向和光束长度",
  scarecrow: "切换为费德提克后按公开目标连接汲取",
  anivia: "风暴由独立区域驱动",
  aurelionsol: "普攻双端光束和陨星区域",
  mirror: "跟随实际复制出的卡牌",
  inhibitor: "查看召唤出的单位",
  gold_ward: "查看自身凝滞",
  freeze: "场地使用原生法术效果，单位全身覆冰蓝，轮廓带浅霜",
  ivern: "查看召唤单位小菊",
  pix: "吸血回复按实际治疗事件触发",
  voidfish_ranged_army: "查看编队成员和死亡衍生物",
  voidfish_ranged: "查看增益到期与死亡衍生物",
  kayle: "远程形态与独立攻击波",
};
const lines = [
  "# 经典模式特效核对表",
  "",
  `目录包含 ${cards.length} 张卡牌和 ${cards.reduce((n, c) => n + c.skills.length, 0)} 个可选技能。资源列由正式客户端的弹体、施法、状态、事件及法术选择器生成。一次部署可能只播放其中一部分。缺少直接绑定的条目可以在工作台查看权威状态、变化后的形态或衍生单位。`,
  "",
  "[逐卡实测与未接入阶段](特效实测.md)记录各系统的战斗出图结果、坐标、比例与时间。",
  "",
  "| 卡牌 | 技能选项 | 直接关联的原生系统 | 复核重点 |",
  "| --- | --- | --- | --- |",
];
for (const c of cards) {
  const names = associatedSystems(
    c.id,
    c.skills.map((s) => s.id),
    members[c.id] ?? [],
  );
  for (const id of names)
    if (!systems[id]) throw Error(c.id + " references missing " + id);
  lines.push(
    `| ${c.name} | ${c.skills.map((s) => s.name).join("、") || "—"} | ${names.map((n) => "`" + n + "`").join("、") || "无直接绑定"} | ${note[c.id] ?? "见逐卡实测"} |`,
  );
}
const destination = join(root, "docs/battle/特效覆盖.md"),
  body = lines.join("\n") + "\n";
if (process.argv.includes("--check")) {
  if (readFileSync(destination, "utf8") !== body)
    throw Error("Run node tools/effect-coverage.mjs");
} else writeFileSync(destination, body);
console.log(
  cards.length + " cards, " + cards.flatMap((c) => c.skills).length + " skills",
);
