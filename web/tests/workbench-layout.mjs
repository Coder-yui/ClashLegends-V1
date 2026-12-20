// Exercise the shared picker and the visible controls at desktop sizes.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    baseURL: process.env.LOBBY_URL ?? "http://127.0.0.1:4317",
  });
  await page.addInitScript(() =>
    localStorage.setItem(
      "clash.workbench.slots.v1",
      JSON.stringify([
        "ashe",
        "heavy_minion_squad",
        "stellar_convergence",
        "voidfish_ranged_army",
        "apex_turret",
        "aurelionsol",
        "gnar",
        "mega_inferno_bomb",
      ]),
    ),
  );
  await page.goto("/play/workbench");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const pick = async (id) => {
    await button("选择对象").click();
    await page
      .getByRole("dialog")
      .locator('[data-value="' + id + '"]')
      .click();
    await button("关闭").click();
  };
  for (const [width, height] of [
    [1366, 768],
    [1024, 640],
  ]) {
    await page.setViewportSize({ width, height });
    for (const [tab, selector] of [
      ["实战观察", ".wb-arena"],
      ["模型与动作", ".wb-view canvas"],
      ["音效试听", ".wb-player"],
      ["特效预览", ".wb-fx canvas"],
      ["卡牌资料", ".prep-detail dt"],
    ]) {
      await button(tab).click();
      await button("选择对象").click();
      const dialog = page.getByRole("dialog");
      if (tab === "实战观察") {
        const filters = dialog.getByRole("group", { name: "卡牌分类" });
        assert.deepEqual(await filters.getByRole("button").allTextContents(),
          ["全部", "地面", "空军", "建筑", "法术", "系统对象"]);
        const fitsRow = await dialog.locator(".wb-picker-filters").evaluate(row => {
          const bounds = row.getBoundingClientRect();
          const controls = [...row.querySelectorAll("input, button")].map(el => el.getBoundingClientRect());
          return controls.every(r => Math.abs(r.top - bounds.top) < 1 && r.width > 20)
            && Math.abs(controls[0].left - bounds.left) < 1
            && Math.abs(controls.at(-1).right - bounds.right) < 1
            && bounds.right <= innerWidth && row.scrollWidth <= row.clientWidth + 1;
        });
        assert.ok(fitsRow, `search and categories must fill one row at ${width}×${height}`);
        await button("地面").press("Enter");
        await dialog.locator('[data-value="ashe"]').waitFor();
        assert.equal(await dialog.locator('[data-value="anivia"]').count(), 0);
        await button("空军").click();
        assert.equal(await dialog.locator('[data-value="ashe"]').count(), 0);
        await page.getByLabel("搜索卡牌").fill("anivia");
        const bird = dialog.locator('[data-value="anivia"]');
        await bird.press("Enter");
        assert.equal(await bird.getAttribute("aria-pressed"), "true");
        assert.equal(await button("空军").getAttribute("aria-pressed"), "true");
        assert.equal(await page.getByLabel("搜索卡牌").inputValue(), "anivia");
        await page.keyboard.press("Escape");
        assert.ok(await dialog.isVisible());
        await page.getByLabel("搜索卡牌").fill("");
        await button("系统对象").click();
        await dialog.locator('[data-value="sand_soldier"]').waitFor();
        assert.equal(await dialog.locator('[data-value="gold_ward"]').count(), 0);
      }
      await dialog.getByRole("button", { name: "建筑", exact: true }).click();
      assert.equal(await dialog.locator('[data-value="ashe"]').count(), 0);
      assert.ok(await dialog.locator('[data-value="gold_ward"]').count());
      await dialog.getByRole("button", { name: "全部", exact: true }).click();
      await page.getByLabel("搜索卡牌").fill("sand_soldier");
      const art = dialog.locator('[data-value="sand_soldier"] img');
      await art.waitFor();
      assert.ok(
        await art.evaluate(async (img) => {
          await img.decode();
          return img.naturalWidth > 0;
        }),
      );
      await page.getByLabel("搜索卡牌").fill("ashe");
      await dialog.locator('[data-value="ashe"]').click();
      await button("关闭").press("Enter");
      assert.ok(await button("选择对象").evaluate(el => document.activeElement === el));
      await page.locator(selector).first().waitFor();
      if (tab === "特效预览") {
        await page.getByRole("combobox", { name: "原生特效" }).click();
        const ids = await page
          .getByRole("listbox", { name: "原生特效" })
          .getByRole("option")
          .evaluateAll((opts) => opts.map((o) => o.dataset.value));
        assert.ok(
          ids.length && ids.every((id) => id.startsWith("ashe/")),
          JSON.stringify(ids),
        );
        await page.keyboard.press("Escape");
        await pick("sun_disc");
        const filters = page.getByRole("group", { name: "特效分组" });
        const filter = name => filters.getByRole("button", { name });
        const fx = page.getByRole("combobox", { name: "原生特效" });
        const list = page.getByRole("listbox", { name: "原生特效" });
        const shown = id => page.locator('canvas[data-system="' + id + '"]').waitFor();
        await fx.click();
        assert.deepEqual(await list.getByRole("group").evaluateAll(groups =>
          groups.map(g => [g.ariaLabel, g.querySelectorAll('[role="option"]').length])),
          [["部署", 1], ["普攻", 3], ["技能 · 日耀庇护", 3], ["死亡", 1]]);
        await fx.press("Home");
        await fx.press("ArrowDown");
        await fx.press("Enter");
        await shown("sun_disc/cast");
        await filter(/^普攻/).click();
        assert.ok(await button("上一个特效").isDisabled());
        await button("下一个特效").click();
        await shown("sun_disc/bolt");
        await button("下一个特效").click();
        await shown("sun_disc/hit");
        const basis = page.locator(".wb-size-basis");
        assert.match(await basis.innerText(), /0\.4.*受击者主体中心/);
        assert.doesNotMatch(await basis.innerText(), /护盾|受盾者|原生高度/);
        await filter(/日耀庇护/).press("Enter");
        await shown("locket");
        assert.match(await basis.innerText(), /270.*614/);
        await fx.click();
        assert.equal(await list.getByRole("option").count(), 3);
        await fx.press("End");
        await fx.press("Enter");
        await shown("sun_disc/pop");
        assert.match(await basis.innerText(), /主体半径.*动态主体中心/);
        assert.ok(await button("下一个特效").isDisabled());
        await filter(/^全部/).click();
        await shown("sun_disc/pop");
        await button("下一个特效").click();
        await shown("sun_disc/death");
        await filter(/^部署/).click();
        await shown("sun_disc/spawn");
        await button("挂载到模型").click();
        const slider = page.getByLabel("特效时间");
        const scrub = async (id, time, minimum, length = 3) => {
          await page.locator(`canvas[data-model="sun_disc"][data-system="${id}"]`).waitFor();
          assert.ok(Math.abs(Number(await slider.getAttribute("max")) - length) < 1e-4);
          await slider.evaluate((el, t) => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(t));
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }, time);
          await page.waitForFunction(min => {
            const n = Number(document.querySelector('canvas[data-model="sun_disc"]').dataset.particles);
            return min ? n >= min : n === 0;
          }, minimum, { timeout: 3000 });
        };
        await scrub("sun_disc/spawn", 1.8, 4);
        await scrub("sun_disc/spawn", 0.5, 0);
        await scrub("sun_disc/spawn", 1.8, 4);
        await filter(/^死亡/).click();
        await scrub("sun_disc/death", 0.3, 4, 1.2);
        await scrub("sun_disc/death", 0.82, 1, 1.2);
        await scrub("sun_disc/death", 1.19, 0, 1.2);
        await scrub("sun_disc/death", 0.12, 4, 1.2);
        await button("挂载到模型").click();
        await filter(/^死亡/).click();
        await pick("stellar_convergence");
        assert.equal(await filter(/^全部/).getAttribute("aria-pressed"), "true");
        await page.getByRole("combobox", { name: "原生特效" }).click();
        await page
          .locator('[role="option"][data-value="stellar_convergence/core"]')
          .click();
        await page.getByRole("button", { name: "下一页发射器" }).click();
        await page.locator(".wb-fx summary").click();
      }
      if (tab === "卡牌资料") {
        await pick("jinx");
        await button("查看大厅信息面板").click();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "返回工作台" })
          .click();
        // Detailed form stats can exceed a short viewport. Check that both ends
        // of the scrollable panel and its skill picker remain keyboard-accessible.
        const body = page.getByRole("region", { name: "卡牌资料正文" });
        await body.focus();
        await page.keyboard.press("End");
        const skill = body.getByRole("combobox", { name: "主动技能" });
        await skill.focus();
        await skill.press("Enter");
        await body.getByRole("option").first().waitFor();
        await skill.press("Escape");
        await body.focus();
        await page.keyboard.press("Home");
        assert.ok(await body.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        assert.ok(await body.locator(".prep-identity + p").evaluate(el =>
          el.clientWidth > 100 && el.getBoundingClientRect().right <= innerWidth));
      }
      if (tab === "实战观察") {
        await button("场景与事件").click();
        await button("重建场景").click();
        await button("部署与单位").click();
        await page.getByRole("button", { name: "施加 1 秒" }).waitFor();
      }
      const metrics = await page.evaluate(() => {
        const visible = [
          ...document.querySelectorAll(
            ".wb button,.wb input,.wb canvas,.wb .prep-detail,.wb-arena,.wb-info,.wb-fx-path,.wb-emitter-list",
          ),
        ].filter(
          (e) =>
            e.getClientRects().length &&
            !e.closest(".game-list,.wb-log,.wb-clip-catalog,.wb-info .prep-detail"),
        );
        return {
          clipped: [
            ...document.querySelectorAll(".wb-tools,.wb-fx aside"),
          ]
            .filter((e) => e.scrollHeight > e.clientHeight + 2)
            .map((e) => [e.className, e.clientHeight, e.scrollHeight]),
          height: document.documentElement.scrollHeight,
          width: document.documentElement.scrollWidth,
          outside: visible
            .filter((e) => {
              const r = e.getBoundingClientRect();
              return (
                r.top < -1 ||
                r.bottom > innerHeight + 1 ||
                r.right > innerWidth + 1 ||
                r.left < -1
              );
            })
            .map(
              (e) => e.ariaLabel || e.textContent?.slice(0, 28) || e.tagName,
            ),
        };
      });
      assert.ok(
        metrics.height <= height + 1 &&
          metrics.width <= width + 1 &&
          !metrics.outside.length &&
          !metrics.clipped.length,
        JSON.stringify({ width, height, tab, ...metrics }),
      );
    }
    const fitsPanel = async selector => {
      const overflow = await page.locator(selector).evaluate(el =>
        Math.max(0, el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth));
      assert.ok(overflow <= 1, selector + " overflowed by " + overflow + " at " + width + "×" + height);
    };
    await button("卡面摄影").click();
    await page.getByLabel("卡面取景").waitFor();
    await fitsPanel(".photo-tools");
    await button("机位与光线").click();
    await page.locator(".photo-color summary").click();
    await fitsPanel(".photo-tools");
    await button("模型对比").click();
    await page.locator(".comparison-tag:visible").nth(18).waitFor();
    await fitsPanel(".comparison-controls");
    const board = await page.getByLabel("模型部署网格").boundingBox();
    const editor = await page.getByRole("spinbutton", { name: "碰撞半径" }).boundingBox();
    assert.ok(board.width > 450 && board.x + board.width <= editor.x);
    await button("实战观察").click();
  }
  await button("选择对象").click();
  await page.getByLabel("搜索卡牌").fill("freeze");
  await page.getByRole("dialog").locator('[data-value="freeze"]').click();
  await button("关闭").click();
  await button("模型与动作").click();
  await page.getByText(/暂无可预览的模型/).waitFor();
  await button("音效试听").click();
  await page.locator(".wb-audio-panel").waitFor();
  assert.ok((await button("选择对象").innerText()).includes("冰"));
  await pick("match");
  await button("特效预览").click();
  await page.getByText("当前对象暂无已接入的特效。").waitFor();
  assert.equal(
    await page.getByRole("combobox", { name: "原生特效" }).count(),
    0,
  );
  console.log(
    "Shared picker, derived portrait, spell selection and all viewport layouts passed.",
  );
} finally {
  await browser.close();
}
