# 网页测试索引

从仓库根目录运行。只改一张卡时，核对选用、参数、专属触发和例外。公共逻辑有改动或出现异常时，按[公共机制回归](../../docs/battle/公共机制回归.md)选择受影响的代表场景。

## 常规回归

`npm --prefix web run test:game` 包含下表四组，不需要启动大厅。脚本组合见 [package.json](../package.json)。

| 改动范围 | 单跑命令 | 覆盖内容 |
| --- | --- | --- |
| 对局规则 | `npm --prefix web run test:rules` | [帧和卡组](frame-and-deck.mjs)、[共享落点样例](deployment-rules.mjs)、卡牌分支表 |
| 模型与动作 | `npm --prefix web run test:motion` | 模型资源、动作配置、出手节点、混合、变速和姿势对照 |
| 音效 | `node web/tests/audio-roster.mjs` | 自动调用 Rust 导出真实事件，核对命名、播放分段和选片池 |
| 特效 | `npm --prefix web run test:effects` | [工作台目录](workbench-effect-catalog.mjs)、[拖尾连续性](trail-continuity.mjs)、覆盖表 |

特效目录支持按对象筛选。例子中的两个对象共用雾行者的召唤分支。预加载隔离、骨骼与动作文件、默认命中挂点等由公共检查统一验证。详细分工见[特效目录](../../docs/battle/公共机制回归.md#特效目录)。

```sh
node web/tests/workbench-effect-catalog.mjs tombstone imp
node web/tests/workbench-effect-catalog.mjs --common
```

## Chrome 专项

用 `node web/tests/脚本名.mjs` 启动。回放需要先导出对局帧，再传入目录和席位。联机测试会写入账号、房间或录像，使用[独立开发库与大厅](../../README.md#验证)。

| 环境 | 改动范围 | 常用入口 |
| --- | --- | --- |
| 本机 Chrome | 粒子加载、采样、资源共享 | [全库](effect-library.mjs) · [粒子合成](particle-compositing.mjs) · [资源复用](effect-sharing.mjs) |
| 本机 Chrome | 场景、尺寸与挂载 | [地形开口](ruin-foundation.mjs) · [深度](battle-depth.mjs) · [命中挂点](target-anchors.mjs) · [实战与工作台对照](mount-parity.mjs) |
| Chrome 和对局帧 | 实际触发、双席位、静默跳转 | [导帧和运行参数](../../docs/battle/公共机制回归.md#画面回放) · [部队与建筑](effect-stages.mjs) · [法术](spell-presentation.mjs) |
| 开发大厅 | 部署手势、局内交互和回放 | [部署](deployment-preview.mjs) · [技能](battle-actions.mjs) · [战报](battle-stats.mjs) · [录像](recordings.mjs) |
| 开发大厅 | 账号、备战、房间和组队 | [大厅](lobby.mjs) · [设置](settings.mjs) · [拖拽](preparation-drag.mjs) · [组队](team-battle.mjs) |
| 开启工作台的开发大厅 | 桌面操作、挂载、控制和声音 | [布局](workbench-layout.mjs) · [模型挂点](workbench-mounts.mjs) · [特效挂载](workbench-mounted-effects.mjs) · [受控表现](control-presentation.mjs) · [音效](battle-audio.mjs) |
