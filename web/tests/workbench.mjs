// Run against a local lobby with the development workbench enabled.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { join } from "node:path";
import { tmpdir } from "node:os";

const base = process.env.LOBBY_URL ?? "http://127.0.0.1:4430";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 1320, height: 920 },
  });
  const page = await context.newPage();
  const frames = [],
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (
      /Battle model unavailable|战场使用几何视图|THREE.WebGLProgram/.test(
        m.text(),
      )
    )
      errors.push(m.text());
  });
  page.on("websocket", (socket) => {
    if (socket.url().endsWith("/workbench/live"))
      socket.on("framereceived", ({ payload }) => {
        const f = JSON.parse(payload);
        if (f.type === "frame") frames.push(f);
      });
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const wait = async (predicate, message) => {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      if (predicate(frames.at(-1))) return;
      await page.waitForTimeout(40);
    }
    assert.fail(message);
  };
  await page.goto(base + "/play/");
  await page.getByRole("link", { name: "开发工作台" }).click();
  await wait((f) => f && !f.lab.paused && f.tick > 1, "running by default");
  await button("场景与事件").click();
  await button("暂停战斗").click();
  await wait((f) => f?.lab.paused, "explicit pause");
  await button("重建场景").click();
  await wait(
    (f) => f?.lab.selected && f.units.some((u) => u.kind === "training_dummy"),
    "dummy scene",
  );
  const actor = frames.at(-1).lab.selected;
  await button("单步 1 Tick").click();
  await wait((f) => f.tick === 1, "one authoritative tick");
  await button("继续战斗").click();
  await wait(
    (f) => f.presentation.events.some((e) => e.fact.kind === "fired"),
    "Ashe fired at dummy",
  );
  await button("暂停战斗").click();
  await wait((f) => f.lab.paused, "pause acknowledged");
  await button("部署与单位").click();
  await page.keyboard.press("d");
  await wait(
    (f) => f.presentation.events.some((e) => e.fact.kind === "cast"),
    "manual cast",
  );
  await button("施加 1 秒").click();
  await wait(
    (f) => f.units.find((u) => u.id === actor)?.frozen,
    "single-target control",
  );
  await page.screenshot({ path: join(tmpdir(), "clash-workbench-battle.png") });
  await button("模型与动作").click();
  const clip = page.getByLabel("动作片段");
  await clip.locator('[data-value="Attack1"]').click();
  assert.equal(await clip.getByRole("option").count(), 25);
  assert.equal(await clip.locator('[data-bound="true"]').count(), 6);
  assert.equal(await page.locator("select").count(), 0);
  await button("暂停动作").click();
  await button("定位出手 · 0.30 秒").click();
  assert.equal(Number(await page.getByLabel("动作时间轴").inputValue()), 0.3);
  await page.screenshot({ path: join(tmpdir(), "clash-workbench-model.png") });
  const modelCanvas = page.getByLabel("模型观察");
  const viewport = await modelCanvas.boundingBox();
  const cx = viewport.x + viewport.width / 2, cy = viewport.y + viewport.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 30, cy - viewport.height * 0.24, { steps: 10 });
  await page.mouse.up();
  const pixelsFromBelow = await modelCanvas.evaluate(canvas => new Promise(resolve =>
    requestAnimationFrame(() => {
      const gl = canvas.getContext("webgl2");
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let visible = 0;
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 127) visible++;
      resolve(visible);
    }),
  ));
  assert.ok(pixelsFromBelow > 100, "model can be inspected from below");
  const frozen = frames.at(-1).tick;
  const pick = async (id) => {
    await button("选择对象").click();
    await page.getByLabel("搜索卡牌").fill(id);
    await page.getByRole("dialog").locator(`[data-value="${id}"]`).click();
    await button("关闭").click();
  };
  // Both sides use the same tunnel GLB. Changing team must keep its WebGL
  // context alive and change the light even on a zero-duration idle clip.
  await pick("queen_nest");
  await clip.locator('[data-value="reksaitunnel_idle1"]').click();
  for (const side of ["蓝方", "红方"]) {
    await button(side).waitFor();
    await page.waitForFunction(blue => {
      const canvas = document.querySelector('canvas[aria-label="模型观察"]');
      const gl = canvas?.getContext("webgl2");
      if (!gl || gl.isContextLost()) return false;
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let lit = 0;
      for (let i = 0; i < pixels.length; i += 16) {
        const delta = pixels[i + 2] - pixels[i];
        if ((blue ? delta : -delta) > 45) lit++;
      }
      return lit > 200;
    }, side === "蓝方", { timeout: 6000 });
    await button(side).click();
  }
  await pick("melee_minion");
  await button("蓝方").click();
  await button("红方").waitFor();
  await clip.locator('[data-value="Attack2"]').click();
  assert.equal(await button("卡牌信息").count(), 0);
  assert.equal(frames.at(-1).tick, frozen);
  await button("卡牌资料").click();
  await page.getByRole("heading", { name: "近战兵", exact: true }).waitFor();
  await pick("ashe");
  await page.getByRole("heading", { name: "艾希", exact: true }).waitFor();
  await button("实战观察").click();
  await pick("sand_soldier");
  await button("场景与事件").click();
  await button("重建场景").click();
  await wait(
    (f) => f.units.some((u) => u.kind === "sand_soldier" && u.team === 1),
    "system object",
  );
  const box = await page.getByLabel("对战战场").boundingBox();
  assert.ok(box.width > 160 && box.height > 300);
  const place = async (x, y) =>
    page.mouse.click(
      box.x + (box.width * x) / 720,
      box.y + (box.height * y) / 1280,
    );
  await page.keyboard.press("2");
  await place(380, 880);
  await wait(
    (f) => f.units.some((u) => u.kind === "melee_minion" && u.team === 1),
    "opposite-half placement",
  );
  const count = frames.at(-1).units.length;
  await button("部署与单位").click();
  await button("放置").click();
  await button("选择单位").waitFor();
  await place(380, 880);
  await wait(
    (f) =>
      f.units.find((u) => u.id === f.lab.selected)?.kind === "melee_minion",
    "selection",
  );
  assert.equal(frames.at(-1).units.length, count);
  await page.keyboard.press("f");
  await wait((f) => !f.lab.selected && f.units.length === count - 1, "kill selection");
  await page.keyboard.press("q");
  await button("蓝方").waitFor();
  await page.keyboard.press("w");
  await button("放置").waitFor();
  for (const [key, label, structure] of [["a", "敌方单位木桩", false], ["s", "敌方建筑木桩", true]]) {
    await page.keyboard.press(key);
    assert.equal(await button(label).getAttribute("aria-pressed"), "true");
    await place(structure ? 500 : 420, 980);
    await wait((f) => f.units.some(u => u.id === f.lab.selected && u.structure === structure &&
      u.name === label.slice(2) && u.team === 1), label);
    await page.keyboard.press(key);
    assert.equal(await button(label).getAttribute("aria-pressed"), "false");
  }
  await page.keyboard.press("e");
  await wait((f) => f.units.length === 6 && !f.lab.selected, "clear field");
  // Clearing preserves objectives. Restarting opens a fresh field and resets the controls.
  await page.keyboard.press("w");
  await place(360, 1160);
  await wait(f => f.units.some(u => u.kind === "nexus" && u.id === f.lab.selected), "select nexus");
  await button("死亡").click();
  await wait(f => f.units.length === 5, "kill nexus");
  await button("清场").click();
  await wait(f => f.units.length === 5 && f.tick === 0, "clear keeps ruined nexus");
  await page.keyboard.press("q");
  await page.keyboard.press("s");
  await page.keyboard.press("r");
  await wait(f => f.units.length === 6 && !f.lab.selected && !f.lab.paused && f.lab.epoch === 0, "restart");
  await button("蓝方").waitFor();
  await button("放置").waitFor();
  assert.equal(await button("敌方建筑木桩").getAttribute("aria-pressed"), "false");
  const other = await page.context().newPage();
  const entry = await other.goto(base + "/play/workbench");
  assert.match(entry.headers()["cache-control"] ?? "", /\bno-cache\b/, "revalidate the workbench entry on each visit");
  await other.getByRole("button", { name: "场景与事件" }).click();
  await other.getByRole("button", { name: "重建场景" }).click();
  await other.getByRole("button", { name: "部署与单位" }).click();
  await other.getByText(/艾希 #/).waitFor();
  assert.equal(frames.at(-1).units.length, 6);
  await other.close();
  await page.bringToFront();
  await page.reload();
  await page.getByTitle("黄沙士兵", { exact: true }).waitFor();
  await wait(
    (f) => f.tick > 2 && !f.lab.paused,
    "running before opening library",
  );
  await button("选择对象").click();
  await wait((f) => f.lab.paused, "library pauses running battle");
  const pausedAt = frames.at(-1).tick;
  await page.getByLabel("搜索卡牌").fill("爆破酒桶");
  assert.equal(frames.at(-1).tick, pausedAt);
  await button("爆破酒桶").click();
  assert.equal(frames.at(-1).tick, pausedAt);
  await button("关闭").click();
  await wait(
    (f) => f.tick > pausedAt && !f.lab.paused,
    "closing library restores the clock",
  );
  await button("场景与事件").click();
  await button("暂停战斗").click();
  await wait((f) => f.lab.paused, "pause for spell placement");
  await button("部署与单位").click();
  await page.getByRole("checkbox", { name: "启用法术技能" }).check();
  await button("场景与事件").click();
  await button("重建场景").click();
  await wait(
    (f) =>
      f.spells.some((s) => s.key === "explosive_cask") &&
      f.lab.selected === null,
    "enhanced spell can be placed",
  );
  await button("选择对象").click();
  for (const id of ["ashe", "melee_minion", "sand_soldier", "explosive_cask"])
    await button("移除 " + id).click();
  await button("关闭").click();
  await page.reload();
  await page.getByText("使用「选择对象」添加快捷槽。").waitFor();
  await pick("heal");
  await button("特效预览").click();
  await page.locator('canvas[data-system="heal/warning"]').waitFor();
  await button("暂停特效").click();
  await button("后一 Tick").click();
  assert.equal(await page.getByLabel("特效时间").getAttribute("max"), "2.6");
  const fresh = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await fresh.goto(base + "/play/workbench");
  const click = name => fresh.getByRole("button", { name, exact: true }).click();
  await click("蓝方");
  await click("红方");
  await click("放置");
  await click("敌方单位木桩");
  await fresh.getByRole("button", { name: "放置", exact: true }).waitFor();
  await click("敌方建筑木桩");
  assert.equal(await fresh.getByRole("button", { name: "敌方单位木桩" }).getAttribute("aria-pressed"), "false");
  const arena = fresh.getByLabel("对战战场");
  const fieldBox = await arena.boundingBox();
  await arena.click({ position: { x: fieldBox.width * 0.6, y: fieldBox.height * 0.7 } });
  await fresh.getByText(/建筑木桩 #/).waitFor();
  await click("死亡");
  await fresh.getByRole("button", { name: "死亡", exact: true, disabled: true }).waitFor();
  await click("选择对象");
  const search = fresh.getByLabel("搜索卡牌");
  await search.pressSequentially("qwerasdf");
  assert.equal(await search.inputValue(), "qwerasdf");
  await search.fill("");
  await click("空军");
  const picker = fresh.getByRole("dialog", { name: "选择对象" });
  for (const kind of ["anivia", "corki"]) {
    const card = picker.locator(`[data-value="${kind}"]`);
    await card.click();
    assert.equal(await card.getAttribute("aria-pressed"), "true");
    await picker.getByRole("button", { name: "移除 " + kind }).waitFor();
  }
  await click("关闭");
  await click("重置");
  await fresh.getByRole("button", { name: "暂停战斗", exact: true, disabled: false }).waitFor();
  assert.equal(await fresh.getByRole("button", { name: "敌方建筑木桩" }).getAttribute("aria-pressed"), "false");
  await fresh.close();
  assert.deepEqual(errors, []);
  console.log("Workbench browser checks passed. Evidence:", tmpdir());
} finally {
  await browser.close();
}
