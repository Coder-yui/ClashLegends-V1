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
    const box = await canvas.boundingBox();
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
    console.log(system, mobile ? "touch" : "mouse and keyboard", "orbit, zoom and reset passed");
    await page.close();
  }
} finally {
  await browser.close();
}
