// Exercise the actual inspector while a particle frame is paused.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({
      baseURL: process.env.LOBBY_URL ?? "http://127.0.0.1:4317",
      viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 800 },
      isMobile: mobile,
      hasTouch: mobile,
    });
    await page.addInitScript(() => {
      window.__THREE_DEVTOOLS__ = new EventTarget();
      window.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
        if (detail.domElement?.getAttribute("aria-label") !== "原生粒子预览") return;
        const render = detail.render;
        detail.render = function (scene, camera) {
          window.fxCamera = camera;
          window.fxScene = scene;
          return render.call(this, scene, camera);
        };
      });
    });
    const kind = mobile ? "jinx" : "final_spark";
    const system = mobile ? "jinx/rocket_hit" : "final_spark/beam";
    await page.goto("/play/workbench?view=effects&model=" + kind);
    await page.getByRole("combobox", { name: "原生特效" }).click();
    await page.getByRole("option").and(page.locator('[data-value="' + system + '"]')).click();
    const canvas = page.getByLabel("原生粒子预览");
    await page.waitForFunction(id => window.fxCamera &&
      document.querySelector(".wb-fx canvas")?.dataset.system === id, system);
    const time = page.getByLabel("特效时间"), zoom = page.getByLabel("缩放", { exact: true });
    await time.fill("0.17");
    await page.waitForFunction(() => Number(document.querySelector(".wb-fx canvas").dataset.particles) > 0);
    const read = () => page.evaluate(() => ({
      position: window.fxCamera.position.toArray(),
      quaternion: window.fxCamera.quaternion.toArray(),
      zoom: window.fxCamera.zoom,
    }));
    const start = await read();
    const toggle = page.getByRole("button", { name: "作用半径" });
    const guideVisible = visible => page.waitForFunction(v =>
      window.fxScene.getObjectByName("workbench-effect-range")?.visible === v, visible);
    const guideDimensions = () => page.evaluate(() => {
      const guide = window.fxScene.getObjectByName("workbench-effect-range");
      return guide.children.filter(o => o.visible).map(o => o.scale.toArray());
    });
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    const box = await canvas.boundingBox();
    // Compare the paused canvas below the floating controls, excluding all labels.
    const sample = () => page.screenshot({ clip: {
      x: box.x + 2, y: box.y + box.height * 0.38,
      width: box.width - 4, height: box.height * 0.60,
    } });
    const withoutGuide = await sample();
    if (mobile) await toggle.tap();
    else { await toggle.focus(); await toggle.press("Space"); }
    await guideVisible(true);
    const scales = await guideDimensions();
    assert.equal(scales.length, 1);
    if (mobile) assert.ok(Math.abs(scales[0][0] - 497.8384 * 0.4545) < 0.001);
    else assert.deepEqual(scales[0], [165, 1, 3410]);
    assert.deepEqual(await read(), start);
    assert.ok(!withoutGuide.equals(await sample()), "range guide paints the paused canvas");
    const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
    if (mobile) {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", {
        type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
      await touch("touchStart", [[x, y]]);
      await touch("touchMove", [[x + 50, y - 35]]);
      await touch("touchEnd", []);
      const spread = d => [[x - d, y], [x + d, y]];
      await touch("touchStart", spread(20));
      await touch("touchMove", spread(35));
      await touch("touchEnd", []);
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 90, y - box.height * 0.24, { steps: 8 });
      await page.mouse.up();
      await page.mouse.wheel(0, -150);
    }
    await page.waitForFunction(() => window.fxCamera.zoom > 1.05);
    const moved = await read();
    assert.ok(Math.abs(moved.position[0] - start.position[0]) > 50);
    assert.ok(Math.abs(moved.position[1] - start.position[1]) > 50);
    assert.ok(Math.abs(Number(await zoom.inputValue()) - moved.zoom) <= 0.051);
    const reset = page.getByRole("button", { name: "复位视角" });
    if (mobile) await reset.tap();
    else {
      await zoom.focus();
      await zoom.press("End");
      assert.equal((await read()).zoom, 4);
      await reset.focus();
      await reset.press("Enter");
    }
    const restored = await read();
    for (const prop of ["position", "quaternion"])
      restored[prop].forEach((v, i) => assert.ok(Math.abs(v - start[prop][i]) < 1e-7, prop));
    assert.equal(restored.zoom, 1);
    assert.equal(Number(await zoom.inputValue()), 1);
    assert.equal(Number(await time.inputValue()), 0.17);
    await page.getByRole("button", { name: "播放特效" }).waitFor();
    const pick = async (card, effect) => {
      await page.getByRole("button", { name: "选择对象" }).click();
      await page.getByRole("dialog").locator('[data-value="' + card + '"]').click();
      await page.getByRole("button", { name: "关闭", exact: true }).click();
      await page.getByRole("combobox", { name: "原生特效" }).click();
      await page.getByRole("option").and(page.locator('[data-value="' + effect + '"]')).click();
      await page.waitForFunction(id => document.querySelector(".wb-fx canvas")?.dataset.system === id, effect);
      await guideVisible(true);
    };
    if (mobile) {
      await pick("sett", "sett/warning");
      const measure = await page.locator(".wb-fx-measure").boundingBox();
      assert.ok(measure.x >= 0 && measure.x + measure.width <= 390);
      assert.equal((await guideDimensions()).length, 2);
    } else {
      await pick("convergent_pulse", "convergent_pulse/pulse");
      await page.getByText("半径 105（战场单位）").waitFor();
      assert.ok(Math.abs((await guideDimensions())[0][0] - 378.6847) < 0.001);
      await page.getByRole("button", { name: "强化", exact: true }).click();
      await page.getByText("半径 130（战场单位）").waitFor();
      await pick("mega_inferno_bomb", "mega_inferno_bomb/warning_enemy");
      const radii = (await guideDimensions()).map(v => v[0]);
      assert.equal(radii.length, 2);
      assert.ok(Math.abs(radii[0] - 476.0616) < 1e-6 && Math.abs(radii[1] - 238.0308) < 1e-6);
      await pick("mega_inferno_bomb", "mega_inferno_bomb/missile");
      await time.fill("0.4");
      await page.waitForFunction(() => {
        const root = window.fxScene.getObjectByName("mega_inferno_bomb/missile");
        return root?.position.y > 800 && root.getObjectByName("TrailCenter_Dark")?.visible;
      });
      await time.fill("0.9");
      await page.waitForFunction(() => {
        const root = window.fxScene.getObjectByName("mega_inferno_bomb/missile");
        return root?.position.length() < 0.001 && !root.getObjectByName("Bomb")?.visible && root.getObjectByName("TrailCenter_Dark")?.visible;
      });
      await pick("stasis", "stasis/native/flight");
      await time.fill("0.2");
      await page.waitForFunction(() => {
        const root = window.fxScene.getObjectByName("stasis/native/flight");
        return root?.position.y > 500 && root.getObjectByName("Basic1")?.visible && root.getObjectByName("Basic2")?.visible;
      });
      await time.fill("0.45");
      await page.waitForFunction(() => {
        const root = window.fxScene.getObjectByName("stasis/native/flight");
        return root?.position.length() < 0.001 && !root.getObjectByName("Basic")?.visible && root.getObjectByName("Basic2")?.visible;
      });
      // Compare the actual floor-line vertices, in the selected particle's own
      // coordinates. Cracks face opposite the cast and the warning has an off-axis pivot.
      const outlines = () => page.evaluate(() => window.fxScene.getObjectByName("workbench-effect-range")
        .children.filter(o => o.visible).map(o => {
          const a = o.geometry.getAttribute("position");
          return Array.from({ length: a.count }, (_, i) => [a.getX(i), a.getZ(i)]);
        }));
      const close = (a, b) => assert.ok(Math.abs(a - b) < 0.002, a + " vs " + b);
      for (const effect of ["sett/warning", "sett/min", "sett/max"]) {
        await pick("sett", effect);
        const [boundary, center] = await outlines();
        close(boundary[0][1], 47);
        close((boundary[1][0] - boundary[0][0]) * 0.25, 79);
        close((boundary[2][0] - boundary[3][0]) * 0.25, 194);
        close((boundary[2][1] - boundary[1][1]) * 0.25, 183);
        close((center[1][0] - center[0][0]) * 0.25, 37);
      }
      for (const effect of ["gnar/wallop_area", "gnar/swoosh", "gnar/wallop_cracks"]) {
        await pick("gnar", effect);
        const [boundary] = await outlines(), scale = 0.36363708;
        const sign = effect.endsWith("cracks") ? -1 : 1;
        close((boundary[1][0] - boundary[0][0]) * scale, 76);
        close(sign * (boundary[2][1] - boundary[1][1]) * scale, 189);
        close((boundary[1][0] + boundary[0][0]) / 2, effect.endsWith("area") ? 13.515625 : 0);
        close(boundary[0][1], effect.endsWith("area") ? 57.734375 : sign * 27 / scale);
      }
      await pick("gwen", "gwen/snip");
      const [fan, band] = await outlines();
      close(Math.hypot(fan[1][0], fan[1][1] - 18 / 0.4) * 0.4, 135);
      close(Math.atan2(-fan[1][0], fan[1][1] - 18 / 0.4) * 360 / Math.PI, 78);
      close(Math.max(...band.map(p => p[0])) * 0.8, 30);
      await pick("gwen", "gwen_tristana/mist");
      close((await guideDimensions())[0][0], 425.593);
      await pick("ashe", "ashe/volley");
      assert.equal((await outlines()).length, 8);
      await pick("garen", "garen/spin");
      close((await guideDimensions())[0][0], 90 / 0.4);
      await pick("kayn_assassin", "kayn/assassin_dash");
      await page.getByText("冲刺宽 40 · 最远 120（战场单位）", { exact: true }).waitFor();
      await pick("kayn_assassin", "kayn/assassin_sweep");
      close((await guideDimensions())[0][0], 65 / 0.4);
      // The base card also lists its growth forms' systems for inspection.
      for (const foreign of ["kayn/assassin_dash", "kayn/assassin_sweep"]) {
        await pick("kayn", foreign);
        await page.getByLabel("参考半径（素材单位）").waitFor();
      }
      await pick("jinx", "jinx/bullet");
      await page.getByLabel("参考半径（素材单位）").fill("216");
      await page.waitForFunction(() => window.fxScene.getObjectByName("workbench-effect-range").children[0].scale.x === 216);
    }
    if (mobile) await toggle.tap();
    else await toggle.click();
    await guideVisible(false);
    console.log(system, mobile ? "touch" : "mouse and keyboard", "orbit, zoom and reset passed");
    await page.close();
  }
} finally {
  await browser.close();
}
