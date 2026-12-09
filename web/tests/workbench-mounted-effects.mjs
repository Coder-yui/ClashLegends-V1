// Exercise the actual picker, both rigs and per-layer controls in the workbench.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto((process.env.LOBBY_URL ?? "http://127.0.0.1:4317") + "/play/workbench");
  const button = name => page.getByRole("button", { name, exact: true });
  const choose = async (label, name) => {
    await page.getByRole("combobox", {name: label}).click();
    await page.getByRole("option", {name, exact: true}).click();
  };
  const seek = async seconds => {
    await page.getByRole("slider", {name: "特效时间"}).evaluate((slider, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, value);
      slider.dispatchEvent(new Event("input", {bubbles: true}));
    }, String(seconds));
    await page.waitForFunction(() => document.querySelector(".wb-fx-stage button") &&
      [...document.querySelectorAll(".wb-fx-stage button")].some(b => b.textContent === "播放特效"));
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  await button("特效预览").click();
  await button("选择对象").click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('[data-value="siege_minion"]').click();
  await dialog.getByRole("button", {name: "关闭"}).click();
  await choose("原生特效", "baron/siege_glow");
  const toggle = button("挂载到模型");
  await toggle.click();
  for (const [team, asset, factor] of [["蓝方", "siege-order", 1.103915], ["红方", "siege-chaos", 1.120728]]) {
    await choose("挂载模型", team + " · 炮车兵");
    const canvas = page.locator('canvas[data-model="' + asset + '"]');
    await canvas.waitFor();
    await seek(.22);
    await page.waitForFunction(asset => Number(document.querySelector('canvas[data-model="' + asset + '"]')?.dataset.particles) > 0, asset);
    assert.equal(Number(await canvas.getAttribute("data-scale")), .4);
    assert.ok(Math.abs(Number(await canvas.getAttribute("data-bound-size")) * .005 - factor) < .000001);
    const glow = page.getByRole("checkbox", {name: "handglow"});
    const bubble = page.getByRole("checkbox", {name: /HitBubble/});
    assert.equal(await glow.count(), 0);
    await bubble.uncheck();
    await page.waitForFunction(() => document.querySelector("canvas[data-model]")?.dataset.particles === "0");
    await bubble.check();
    await page.waitForFunction(() => Number(document.querySelector("canvas[data-model]")?.dataset.particles) > 0);
    if (process.env.CLASH_MOUNT_SCREENSHOTS) await page.locator(".wb-fx").screenshot({path: process.env.CLASH_MOUNT_SCREENSHOTS + "/" + team + "炮筒光挂载.png"});
    await choose("原生特效", "baron/siege_cast");
    await canvas.waitFor();
    await seek(.2);
    await page.waitForFunction(() => Number(document.querySelector("canvas[data-model]")?.dataset.particles) > 0);
    if (process.env.CLASH_MOUNT_SCREENSHOTS) await page.locator(".wb-fx").screenshot({path: process.env.CLASH_MOUNT_SCREENSHOTS + "/" + team + "炮口蓄力挂载.png"});
    await seek(.5);
    assert.equal(await canvas.getAttribute("data-particles"), "0");
    await choose("原生特效", "baron/siege_glow");
    await canvas.waitFor();
  }
  await button("播放特效").click();
  await page.waitForFunction(() => Number(document.querySelector('input[aria-label="特效时间"]').value) > 8.2 &&
    Number(document.querySelector("canvas[data-model]")?.dataset.particles) > 0);
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  await choose("原生特效", "baron/siege_flight");
  assert.equal(await toggle.count(), 0);
  await choose("原生特效", "baron/siege_hit");
  assert.equal(await toggle.count(), 0);
  await page.getByRole("checkbox", {name: /handglow/}).waitFor();
  for (const [kind, system, asset] of [
    ["melee_minion", "baron/body", "melee-order"],
    ["ranged_minion", "baron/blue_ranged_glow", "ranged-order"],
    ["super_minion", "baron/body", "super-order"],
  ]) {
    await button("选择对象").click();
    await dialog.locator('[data-value="' + kind + '"]').click();
    await dialog.getByRole("button", {name: "关闭"}).click();
    await choose("原生特效", system);
    await toggle.click();
    await page.waitForFunction(asset => Number(document.querySelector('canvas[data-model="' + asset + '"]')?.dataset.particles) > 0, asset);
  }
  assert.deepEqual(errors, []);
  console.log("Red and blue cannon attachments, scale, per-layer switches and detached stages passed.");
} finally {
  await browser.close();
}
