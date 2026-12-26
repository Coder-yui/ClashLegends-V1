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
  await page.addInitScript(() => {
    if (new URL(location.href).searchParams.get("model") !== "pantheon") return;
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
      if (detail.isScene) window.previewScene = detail;
    });
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (/THREE\.PropertyBinding|WebGLProgram: Shader Error/.test(m.text()))
      errors.push(m.text());
  });
  for (const [model, name] of [
    ["garen", "Dance_Base"],
    ["pantheon", "Spell1_Hit_Toidle"],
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
  for (const [kind, forms] of [
    ["reksai", [["Spell2_Knockup", "Respawn"]]],
    ["gwen", [["Idle_anm", "Attack1_To_Idle", "Attack2_To_Idle", "Attack3_To_Idle"]]],
    ["jax", [["Idle1_Base", "Idle_In", "Attack1_To_Idle", "Attack2_To_Idle"]]],
    ["belveth", [["Idle_Ult_anm", "Idle_Ult_In_anm"]]],
    ["kayle", [["Idle1_Base", "Idle_In"]]],
    ["kayle_ranged", [["IdlePassive", "Kayle_IdleInPassive_anm"]]],
    ["missfortune", [["Idle1_Base", "Idle_In"]]],
    ["samira", [["Idle_anm", "Idle_Gun_IN_anm", "Idle_Sword_IN_anm"]]],
    ["teemo", [["Attack1_ToIdle", "Idle_In"]]],
    ["jack_in_the_box", [["Attack1", "Run"]]],
    ["scarecrow", [["fiddlesticks_idle1", "fiddlesticks_idlein1"]]],
    ["pantheon", [["Idle1", "IdleIn", "IdleIn_To_Idle", "Idle2", "Crit"]]],
    ["gnar", [
      ["Idle1_Base", "Idle1_In2", "Idle1_Alt_A", "Idle1_Alt_B", "Idle1_Alt_C", "Gnar_Idle1_ALT_D_anm"],
      ["Idle1_Base", "Idle1_In", "Idle1_Alt_A"],
    ]],
    ["jinx", [
      ["Jinx_Rlauncher_idle1_anm", "Rlauncher_Idlein1", "IdleIn1"],
      ["Idle1_Base", "Rlauncher_Idlein1", "IdleIn1", "Respawn"],
    ]],
    ["jayce", [["Ranged_Run", "Ranged_Passive"], ["Melee_Passive", "Jayce_melee_idle2_anm"]]],
    ["aatrox", [["Idle_in_sheath", "Passive_Idle"], ["Aatrox_ULT_Idle_anm", "ULT_Idlein"]]],
  ]) {
    await page.goto("/play/workbench?view=models&model=" + kind);
    const clips = page.getByRole("listbox", { name: "动作片段" });
    for (const [i, [active, ...unused]] of forms.entries()) {
      if (i) {
        await page.getByRole("combobox", { name: "形态", exact: true }).click();
        await page.getByRole("option", { name: "变身形态", exact: true }).click();
      }
      const green = clips.locator('[data-value="' + active + '"][data-bound="true"]');
      await green.waitFor();
      const color = await green.evaluate(el => getComputedStyle(el).color);
      if (kind === "pantheon") {
        // The first visit above primed both stable filenames. Even a 304
        // transfers headers, whereas a fresh disk-cache hit transfers nothing.
        for (const file of ["pantheon.glb", "pantheon-comet-spear.glb"]) {
          const checked = await page.evaluate(name => {
            const url = new URL("/play/media/models/" + name, location.href);
            return performance.getEntriesByName(url.href, "resource").some(r => r.transferSize > 0);
          }, file);
          assert.ok(checked, file + " reused without checking for a new model");
        }
        for (const [name, frame, last] of [["Attack1", 8.97, 80], ["Attack2", 7.8, 80],
          ["Attack3", 7.8, 82], ["Spell1_Hit", 7.5, 11]]) {
          await clips.locator('[data-value="' + name + '"][data-bound="true"]').click();
          await page.getByRole("button", { name: /定位出手/ }).click();
          const slider = page.getByLabel("动作时间轴");
          assert.ok(Math.abs(Number(await slider.inputValue()) - frame / 30) < .001, name + " marker");
          assert.ok(Math.abs(Number(await slider.getAttribute("max")) - last / 30) < .001, name + " length");
        }
        await clips.locator('[data-value="Death"][data-bound="true"]').click();
        const slider = page.getByLabel("动作时间轴");
        assert.ok(Math.abs(Number(await slider.getAttribute("max")) - 5.5) < .001);
        for (const time of ["2.566", "2.567", "4.100", "1.000"]) {
          await slider.fill(time);
          const expected = Number(time) >= 77 / 30 ? "Head+Helmet" : "HeadHelmet+Helmet";
          await page.waitForFunction(head => {
            const parts = [];
            window.previewScene.traverseVisible(o => {
              if (o.isSkinnedMesh && /head|helm/i.test(o.material.name)) parts.push(o.material.name);
            });
            return parts.sort().join("+") === head;
          }, expected);
          if (process.env.PANTHEON_REVIEW_TRACE)
            await page.getByLabel("模型观察").screenshot({ path: process.env.PANTHEON_REVIEW_TRACE + "/" + time + ".png" });
        }
      }
      for (const name of unused) {
        const option = clips.locator('[data-value="' + name + '"]');
        assert.equal(await option.getAttribute("data-bound"), "false", name);
        assert.match(await option.innerText(), /未接入/);
        assert.notEqual(await option.evaluate(el => getComputedStyle(el).color), color, name);
        await option.click();
        assert.equal(await option.getAttribute("aria-selected"), "true");
      }
    }
    console.log("Active and review-only clips", kind);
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
    const anchors = await overlay.locator("g:visible").evaluateAll(nodes =>
      nodes.map(node => node.dataset.anchor).sort());
    assert.deepEqual(anchors, [
      "bottom", "center", "dynamicCenter", "ground", "head", "modelBase", "overhead", "surface", "top",
    ], model + " visible anchors");
    assert.ok((await coord("dynamicCenter")).every(Number.isFinite));
    const guides = await overlay.locator(".wb-body-guide").evaluateAll(lines => lines.map(l => ({
      width: l.x2.baseVal.value - l.x1.baseVal.value, y: l.y1.baseVal.value,
      height: Number(l.parentElement.querySelector("text").textContent.split(" ").pop()),
    })));
    assert.equal(guides.length, 3);
    assert(guides.every(g => g.width > 0 && Number.isFinite(g.height)));
    const [upper, middle, lower] = guides;
    assert(upper.y < middle.y && middle.y < lower.y);
    assert(Math.abs((upper.height + lower.height) / 2 - middle.height) <= .11);
    if (model === "princess_tower") assert.equal(middle.height, 88.5);
    const body = await coord("center");
    if (model === "nocturne") {
      assert.equal(middle.height, 140);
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
