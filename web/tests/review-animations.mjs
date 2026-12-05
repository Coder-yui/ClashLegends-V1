// Exercise both prepared scenes and actions recovered directly from the League WAD.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const baseURL = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1250, height: 860 },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (/THREE\.PropertyBinding|WebGLProgram: Shader Error/.test(m.text()))
      errors.push(m.text());
  });
  for (const [model, name] of [
    ["garen", "Dance_Base"],
    ["reksai", "Dance"],
    ["scarecrow", "Spell4"],
  ]) {
    await page.goto("/play/workbench?view=models&model=" + model);
    const list = page.getByRole("listbox", { name: "动作片段" });
    const option = list.locator('[data-value="' + name + '"]');
    await option.waitFor();
    assert.match(await option.innerText(), /未接入/);
    const states = await list
      .getByRole("option")
      .evaluateAll((opts) => opts.map((o) => o.dataset.bound));
    assert.equal(states[0], "true");
    assert.ok(
      states.slice(states.indexOf("false")).every((x) => x === "false"),
    );
    await list.locator('[aria-selected="true"]').press("End");
    assert.equal(
      await list.getByRole("option").last().getAttribute("aria-selected"),
      "true",
    );
    await option.click();
    assert.equal(await option.getAttribute("aria-selected"), "true");
    await page.getByRole("button", { name: "暂停动作" }).click();
    const slider = page.getByLabel("动作时间轴");
    const canvas = page.getByLabel("模型观察");
    const before = await canvas.screenshot();
    const bounds = await slider.boundingBox();
    const position = { x: bounds.width * 0.55, y: bounds.height / 2 };
    await slider.click({ position });
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        ),
    );
    assert.notDeepEqual(
      await canvas.screenshot(),
      before,
      model + " pose did not change",
    );
    console.log("desktop", model, states.length, name);
  }
  const toggle = page.getByRole("button", { name: "特效挂点", exact: true });
  const overlay = page.getByRole("img", { name: "当前模型的通用特效挂点" });
  const circle = id => overlay.locator(`[data-anchor="${id}"] circle`);
  const coord = id => circle(id).evaluate(el => [el.cx.baseVal.value, el.cy.baseVal.value]);
  for (const model of ["garen", "nocturne", "princess_tower", "gnar"]) {
    await page.goto("/play/workbench?view=models&model=" + model);
    await page.getByRole("button", { name: "暂停动作" }).click();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    await toggle.press("Enter");
    await overlay.locator('[data-anchor="ground"] circle[cx]').waitFor();
    assert.equal(await overlay.locator("g:visible").count(), 6);
    const body = await coord("center");
    if (model === "nocturne") {
      assert.ok((await coord("ground"))[1] > (await coord("modelBase"))[1] + 5);
      const origin = await coord("ground");
      const canvas = await page.getByLabel("模型观察").boundingBox();
      const x = canvas.x + canvas.width / 2, y = canvas.y + canvas.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 65, y + 45, { steps: 6 });
      await page.mouse.up();
      await page.mouse.wheel(0, -120);
      await page.waitForFunction(previous => {
        const dot = document.querySelector('[data-anchor="ground"] circle');
        return Math.abs(dot.cy.baseVal.value - previous[1]) > 1;
      }, origin);
      await page.getByRole("button", { name: "复位视角" }).click();
      await page.waitForFunction(previous => {
        const dot = document.querySelector('[data-anchor="ground"] circle');
        return Math.abs(dot.cy.baseVal.value - previous[1]) < .01;
      }, origin);
    }
    if (model === "garen") {
      const head = await coord("head");
      await page.getByRole("listbox", { name: "动作片段" }).locator('[data-value="Dance_Base"]').click();
      await page.getByLabel("动作时间轴").fill("0.6");
      await page.waitForFunction(previous => {
        const dot = document.querySelector('[data-anchor="head"] circle');
        return Math.hypot(dot.cx.baseVal.value - previous[0], dot.cy.baseVal.value - previous[1]) > 1;
      }, head);
      assert.deepEqual(await coord("center"), body);
    }
    if (model === "gnar") {
      await page.getByRole("combobox", { name: "形态", exact: true }).click();
      await page.getByRole("option", { name: "变身形态", exact: true }).click();
      await overlay.locator('[data-anchor="ground"] circle[cx]').waitFor();
      assert.equal(await toggle.getAttribute("aria-pressed"), "true");
      assert.notDeepEqual(await coord("center"), body);
    }
    if (model === "nocturne" && process.env.MODEL_ANCHOR_CAPTURE)
      await page.locator(".wb-view").screenshot({ path: process.env.MODEL_ANCHOR_CAPTURE });
    await toggle.click();
    assert.equal(await overlay.count(), 0);
    console.log("desktop anchors", model);
  }
  assert.deepEqual(errors, []);
  await context.close();
} finally {
  await browser.close();
}
