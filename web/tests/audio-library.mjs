// Exercise the actual preview controls and independently decode the shipped banks in Chrome.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
const catalog = JSON.parse(
  await readFile(new URL("../src/battle-audio-banks.json", import.meta.url)),
);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    baseURL: process.env.LOBBY_URL ?? "http://127.0.0.1:4317",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.previewStarts = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer && args.length >= 3)
        window.previewStarts.push({ offset: args[1], duration: args[2] });
      return start.apply(this, args);
    };
  });
  await page.goto("/play/workbench");
  await page.getByRole("button", { name: "音效试听", exact: true }).click();
  // These four actions occur in base form in live matches. Inspect their inherited
  // definitions in the alternate-form preview without injecting any live cues.
  for (const [kind, event] of [
    ["aatrox", "deploy:voice"],
    ["jayce", "deploy:voice"],
    ["jayce", "burst:start"],
    ["jinx", "deploy:start"],
  ]) {
    await page.getByRole("button", { name: "选择对象", exact: true }).click();
    await page.getByLabel("搜索卡牌").fill(kind);
    await page.getByRole("dialog").locator(`[data-value="${kind}"]`).click();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByRole("button", { name: "变身形态", exact: true }).click();
    const spec =
      catalog.profiles[catalog.variants[kind + "/1/0"]].events[event];
    const index = spec.pool.length - 1;
    const before = await page.evaluate(() => window.previewStarts.length);
    await page
      .getByRole("button", {
        name: event + " 变体 " + (index + 1),
        exact: true,
      })
      .click();
    await page.waitForFunction((n) => window.previewStarts.length > n, before);
    const actual = await page.evaluate(() => window.previewStarts.at(-1));
    const [, offset, length] = catalog.clips[spec.pool[index]];
    assert.equal(actual.offset, offset / 44100);
    assert.equal(actual.duration, length / 44100);
    await page.getByRole("button", { name: "停止", exact: true }).click();
  }
  const timeline = page.getByRole("slider", { name: "音频时间轴" });
  const playButton = (name) => page.getByRole("button", { name, exact: true });
  const duration = Number(await timeline.getAttribute("max"));
  const startPosition = duration * 0.2;
  await timeline.fill(String(startPosition));
  await playButton("继续播放").click();
  await playButton("暂停").click();
  const paused = Number(await timeline.inputValue());
  assert.ok(paused >= startPosition && paused < duration);
  await page.waitForTimeout(100);
  assert.equal(Number(await timeline.inputValue()), paused);
  await playButton("继续播放").click();
  await playButton("暂停").waitFor();
  await page.waitForFunction(
    (d) => Math.abs(window.previewStarts.at(-1).duration - d) < 0.001,
    duration - paused,
  );
  await timeline.fill(String(duration / 2));
  await page.waitForFunction(
    (d) => Math.abs(window.previewStarts.at(-1).duration - d) < 0.001,
    duration / 2,
  );
  await playButton("停止").click();
  assert.equal(Number(await timeline.inputValue()), 0);
  async function selectCard(target, kind) {
    await target.getByRole("button", { name: "选择对象", exact: true }).click();
    await target.getByLabel("搜索卡牌").fill(kind);
    await target.getByRole("dialog").locator(`[data-value="${kind}"]`).click();
    await target.getByRole("button", { name: "关闭", exact: true }).click();
  }
  const details = page.getByLabel("当前变体的音频来源与处理");
  async function gains(button, original, project) {
    assert.equal(await button.getAttribute("aria-description"),
      `原版增益 ${original}，项目增益 ${project}`);
    assert.equal(await button.locator(".wb-source-label").innerText(), "原版增益 " + original);
    assert.equal(await button.locator(".wb-project-gain").innerText(), "项目增益 " + project);
  }
  for (const kind of ["void_spawn", "void_spawn_single"]) {
    await selectCard(page, kind);
    for (const [name, gain, media] of [
      ["出生 · 吐出", "-23 dB", /241170627/],
      ["出生 · 落地", "-36 dB", /746464675/],
    ]) {
      const clip = playButton(name + " 变体 1");
      await gains(clip, gain, "0 dB");
      await clip.click();
      assert.match(await details.innerText(), media);
      await playButton("停止").click();
    }
  }
  await selectCard(page, "demacian_standard");
  const aura = playButton("攻速光环 · 军旗循环 变体 1");
  await gains(aura, "-30 dB", "0 dB");
  await aura.click();
  const info = await details.innerText();
  assert.match(info, /253084284/);
  assert.match(info, /Buff 激活.*3623187597/);
  assert.match(info, /Buff 结束.*4294466071/);
  assert.match(info, /播放节点总增益 -30 dB/);
  assert.match(info, /循环区间 0.000–3.588 秒/);
  assert.match(info, /淡入 0.25 秒/);
  assert.match(info, /线性淡出 0.25 秒/);
  await playButton("停止").click();
  await selectCard(page, "evolution_turret");
  for (const [label, gain, note, count] of [
    ["进入休眠 · 收起", "-22 dB", /339343730/, 3],
    ["正在唤醒 · 展开", "-15 dB", /2328798914/, 3],
    ["运转 · 引擎循环", "-29 dB", /循环区间 0.000–12.000 秒/, 1],
    ["attack_swing [1]", "-20 dB", /起音延迟 100 毫秒/, 3],
    ["attack_swing [2]", "-20 dB", /505325266/, 3],
    ["death", "-21 dB", /起音延迟 60 毫秒/, 3],
  ]) {
    for (let i = 1; i <= count; i++) {
      const button = playButton(label + " 变体 " + i);
      await gains(button, gain, "0 dB");
      const before = await page.evaluate(() => window.previewStarts.length);
      await button.click();
      await page.waitForFunction(n => window.previewStarts.length > n, before);
      assert.match(await details.innerText(), note);
      await playButton("停止").click();
    }
  }
  for (const [card, counts] of [
    ["severing_bolt", { launch: 3, warning: 3, impact: 3 }],
    ["pool_of_reflection", { cast: 3, zone_start: 3, zone_sustain: 1, zone_end: 3, shield_end: 3 }],
    ["tidal_wave", { cast: 3, wave: 2, hit: 3 }],
    ["convergent_pulse", { cast: 3, charge: 2, hit: 3 }],
    ["event_horizon", { cast: 3, hit: 1, zone_sustain: 2, meteor: 1, impact: 1 }],
  ]) {
    await selectCard(page, card);
    for (const [phase, count] of Object.entries(counts)) {
      const buttons = page.getByRole("button", { name: new RegExp("^spell:" + phase + " 变体 ") });
      assert.equal(await buttons.count(), count, card + " " + phase);
      await buttons.last().click();
      if (card === "pool_of_reflection") {
        const label = { cast: "-180 音分", shield_end: "高通滤波 47.299 Hz", zone_start: "Exp1 曲线淡出 0.5 秒",
          zone_sustain: "循环区间 0.567–5.112 秒" }[phase];
        if (label) assert((await details.innerText()).includes(label), label);
      }
      if (card === "event_horizon") {
        const label = { cast: "±100 音分", hit: "+630 音分", zone_sustain: "Exp1 曲线淡出 0.5 秒" }[phase];
        if (label) assert((await details.innerText()).includes(label), label);
      }
    }
  }
  await selectCard(page, "heal");
  for (const [phase, db] of [["warning", -9], ["descent", -9], ["impact", -4], ["hit", -9]]) {
    const clip = playButton(`spell:${phase} 变体 1`);
    await clip.click();
    await gains(clip, db + " dB", "0 dB");
    assert.match(await details.innerText(), new RegExp(`播放时施加 ${db} dB`));
  }
  await selectCard(page, "corrosion");
  await gains(playButton("spell:zone_sustain 变体 1"), "-12 dB", "0 dB");
  assert.match(await details.innerText(), /随事件写入文件/);
  await selectCard(page, "reksai");
  assert.equal(await playButton("pre_deploy:sustain 变体 1").locator(".wb-project-gain").innerText(), "项目增益 +12 dB");
  await selectCard(page, "corki");
  assert.ok(await page.getByLabel("事件与音源变体").getByText("项目增益 -16.5 dB", { exact: true }).count());
  await selectCard(page, "solar_flare");
  const warning = playButton("spell:warning 变体 1");
  await warning.click();
  await gains(warning, "-9 dB", "0 dB");
  assert.match(await details.innerText(), /LeonaSolarFlare_buffactivate/);
  await selectCard(page, "final_spark");
  const spark = page.getByLabel("事件与音源变体");
  assert.deepEqual(await spark.getByRole("heading").allTextContents(), ["spell:cast"]);
  const sparkCast = catalog.profiles[catalog.variants["final_spark/0/0"]].events["spell:cast"];
  assert.equal(await spark.getByRole("button").count(), 3);
  for (const [i, id] of sparkCast.pool.entries()) {
    await gains(playButton("spell:cast 变体 " + (i + 1)), "分层 -14 / -8 dB", "0 dB");
    const [, offset, length] = catalog.clips[id];
    await playButton("spell:cast 变体 " + (i + 1)).click();
    await page.waitForFunction(([start, duration]) => {
      const clip = window.previewStarts.at(-1);
      return clip?.offset === start && clip.duration === duration;
    }, [offset / 44100, length / 44100]);
  }
  await selectCard(page, "graves");
  const voice = playButton("deploy:voice 变体 2");
  await voice.focus();
  await page.keyboard.press("Enter");
  assert.equal(await voice.getAttribute("aria-pressed"), "true");
  assert.match(await details.innerText(), /未加工，保留原声/);
  assert.match(await details.innerText(), /增益 -18 dB/);
  await gains(voice, "原文件基准（客户端）", "-18 dB");
  await playButton("deploy:voice 变体 1").click();
  assert.match(await details.innerText(), /增益 0 dB/);
  await selectCard(page, "jinx");
  await playButton("death 变体 1").click();
  await gains(playButton("death 变体 1"), "-16 dB", "0 dB");
  assert.match(await details.innerText(), /文件已含 -12 dB，播放时补齐 -4 dB/);
  await playButton("deploy:start 变体 1").click();
  assert.match(await details.innerText(), /加速约 2.567 倍/);
  await selectCard(page, "stasis");
  for (const [name, variant, db] of [
    ["stasis_target:sustain", 1, -15],
    ["stasis_target:resonance", 1, -13],
    ["stasis_target:resonance", 2, -13],
  ]) {
    const clip = playButton(name + " 变体 " + variant);
    await clip.click();
    await gains(clip, db + " dB", "0 dB");
    assert.match(await details.innerText(), new RegExp(`播放时施加 ${db} dB`));
  }
  await selectCard(page, "interface_audio");
  await page.getByText(/正弦波/).waitFor();
  assert.match(await page.locator(".wb-source-details").innerText(), /-15.39 dB/);
  await playButton("确认").click();

  await selectCard(page, "freeze");
  const cast = page.getByRole("button", { name: "spell:cast 变体 1" });
  await cast.click();
  assert.match(await cast.innerText(), /外来音效/);
  await gains(cast, "不适用（外来音效）", "-12 dB");
  const external = page.getByLabel("当前变体的音频来源与处理");
  assert.match(await external.innerText(), /皇室战争/);
  assert.match(await external.innerText(), /截取前 3 秒/);
  assert.match(await external.innerText(), /增益 -12 dB/);
  await selectCard(page, "void_summoning");
  await page.locator(".wb-clip-catalog button").first().click();
  assert.ok(await page.locator(".wb-clip-catalog").evaluate(el => el.clientHeight >= 44));
  assert.ok(await page.locator(".wb-audio-panel").evaluate(el => el.scrollWidth <= el.clientWidth));
  const checked = await page.evaluate(async ({ files, clips }) => {
    const offline = new OfflineAudioContext(2, 1, 44100);
    let total = 0;
    for (let i = 0; i < files.length; i++) {
      const response = await fetch("/play/media/audio/" + files[i]);
      if (!response.ok) throw Error(files[i]);
      const buffer = await offline.decodeAudioData(
        await response.arrayBuffer(),
      );
      for (const [bank, start, size] of clips)
        if (bank === i) {
          if (
            size <= 0 ||
            start < 0 ||
            start + size > buffer.length ||
            buffer.sampleRate !== 44100
          )
            throw Error("Bad slice " + files[i]);
          total++;
        }
    }
    return total;
  }, catalog);
  assert.equal(checked, catalog.clips.length);
  assert.deepEqual(errors, []);
  console.log(
    "Chrome decoded",
    catalog.files.length,
    "banks and checked",
    checked,
    "clip boundaries; four inherited events played from the workbench",
  );
} finally {
  await browser.close();
}
