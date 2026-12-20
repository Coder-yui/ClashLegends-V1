// Run against the live workbench. Use a normal source spell for both copies.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { join } from "node:path";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1500, height: 960 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.addInitScript(() => {
    window.mirrorPaths = {};
    window.voices = [];
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        window.edit = (c) => this.send(JSON.stringify(c));
        this.addEventListener("message", ({ data }) => {
          const f = JSON.parse(data);
          if (f.type === "error") throw Error(f.message);
          if (f.type !== "frame") return;
          if (window.latest?.lab.epoch !== f.lab.epoch) {
            window.spells = new Map();
            window.mirrorPaths = {};
          }
          for (const e of f.presentation.events)
            if (e.fact.kind === "spellPlayed")
              spells.set(e.seq, [e.tick, e.fact.data.enhanced]);
          window.latest = f;
          window.mirrorPaths[f.tick] = f.effectPaths.filter(
            (p) => p.kind === "mirror",
          );
        });
      }
    };
    document.addEventListener(
      "battle-audio",
      ({ detail }) => {
        if (detail.sound?.kind === "mirror" && detail.action === "layerStart")
          voices.push([
            detail.sound.owner,
            detail.tick,
            detail.sound.phase,
            detail.offset,
          ]);
      },
      true,
    );
    document.addEventListener(
      "battle-render",
      ({ detail }) => {
        window.shown = detail.tick;
        window.draws = detail.effects?.filter((e) =>
          e.system.startsWith("mirror/"),
        );
      },
      true,
    );
  });
  await page.goto(
    (process.env.LOBBY_URL ?? "http://127.0.0.1:4317") +
      "/play/workbench?animationTrace",
  );
  await page.getByRole("button", { name: "场景与事件", exact: true }).click();
  await page.waitForFunction(() => window.latest && window.shown !== undefined);
  for (const enhanced of [false, true]) {
    const epoch = await page.evaluate((enhanced) => {
      const epoch = latest.lab.epoch;
      edit({ action: "clock", paused: true, speed: 4 });
      edit({ action: "clear" });
      window.voices = [];
      for (const team of [0, 1]) {
        edit({
          action: "deploy",
          card: "heal",
          skill: null,
          team,
          x: team ? 580 : 140,
          y: 500,
        });
        edit({
          action: "deploy",
          card: "mirror",
          skill: enhanced ? "mirror" : null,
          team,
          x: team ? 500 : 220,
          y: 820,
        });
      }
      return epoch;
    }, enhanced);
    await page.waitForFunction(
      (e) =>
        latest.lab.epoch > e &&
        latest.presentation.events.filter((x) => x.fact.kind === "spellPlayed")
          .length === 2,
      epoch,
      { timeout: 5000 },
    );
    await page.evaluate(() =>
      edit({ action: "clock", paused: false, speed: 4 }),
    );
    await page.waitForFunction(() => latest.tick >= 69 && shown >= 68, null, {
      timeout: 7000,
    });
    const result = await page.evaluate(() => {
      edit({ action: "clock", paused: true, speed: 4 });
      return {
        frames: window.mirrorPaths,
        voices,
        casts: Array.from(spells.values()),
      };
    });
    console.log({
      enhanced,
      voices: result.voices,
      casts: result.casts,
      errors,
    });
    assert.deepEqual(result.casts, [
      [0, false],
      [0, false],
      [20, enhanced],
      [20, enhanced],
    ]);
    for (let i = 1; i <= 68; i++) {
      const marks = result.frames[i];
      assert.equal(marks.length, i >= 10 && i <= 67 ? 2 : 0);
      marks.forEach((p, k) => {
        assert.deepEqual(
          [
            p.team,
            p.start,
            p.impact,
            p.end,
            p.sourceKind === "mirror_enhanced",
          ],
          [k ? "Red" : "Blue", 10, 20, i >= 20 ? 67 : 20, enhanced],
        );
        assert.deepEqual(p.path, [{ x: k ? 500 : 220, y: 820 }]);
      });
    }
    for (const p of result.frames[10]) {
      const suffix = enhanced ? "_enhanced" : "";
      assert.deepEqual(
        result.voices.filter((v) => v[0] === p.owner).map((v) => v.slice(1, 3)),
        [
          [10, "mirror:mark" + suffix],
          [20, "mirror:burst" + suffix],
        ],
      );
    }
    {
      await page.evaluate((enhanced) => {
        edit({ action: "clear" });
        for (const team of [0, 1]) {
          edit({
            action: "deploy",
            card: "heal",
            skill: null,
            team,
            x: 140,
            y: 400,
          });
          edit({
            action: "deploy",
            card: "mirror",
            skill: enhanced ? "mirror" : null,
            team,
            x: team ? 500 : 220,
            y: 820,
          });
        }
      }, enhanced);
      await page.waitForFunction((e) => latest.lab.epoch === e + 2, epoch);
      let last = 0;
      for (const to of [
        10, 11, 12, 14, 16, 17, 18, 19, 20, 21, 23, 26, 28, 29, 33, 45,
      ]) {
        await page.evaluate((n) => {
          while (n-- > 0) edit({ action: "step" });
        }, to - last);
        await page.waitForFunction((t) => shown === t, to, { timeout: 4000 });
        const drawn = await page.evaluate(() => window.draws);
        console.log(
          to,
          drawn?.map((x) => [x.system, x.position, x.particles]),
        );
        const system =
          "mirror/" +
          (enhanced ? "enhanced_" : "") +
          (to < 20 ? "form" : "burst");
        assert.deepEqual(
          drawn.map((x) => [x.system, x.position]),
          to >= 29
            ? []
            : [
                [system, [-140, 0, 180]],
                [system, [140, 0, 180]],
              ],
        );
        assert.ok(drawn.every((x) => x.particles > 0));
        if (process.env.MIRROR_CAPTURE)
          await page.screenshot({
            clip: { x: 760, y: 355, width: 460, height: 335 },
            path: join(
              process.env.MIRROR_CAPTURE,
              "mirror-" + enhanced + "-" + to + ".png",
            ),
          });
        if (to === 17) {
          for (const [quality, count] of [
            ["low", drawn[0].particles - 12],
            ["off", 0],
            ["high", drawn[0].particles],
          ]) {
            await page.getByRole("combobox", { name: "特效画质" }).click();
            await page
              .locator('[role="option"][data-value="' + quality + '"]')
              .click();
            await page.waitForFunction(
              (expected) =>
                expected
                  ? window.draws.length === 2 &&
                    window.draws.every((x) => x.particles === expected)
                  : window.draws.length === 0,
              count,
              { timeout: 3000 },
            );
            if (quality === "off" && process.env.MIRROR_CAPTURE)
              await page.screenshot({
                clip: { x: 760, y: 355, width: 460, height: 335 },
                path: join(
                  process.env.MIRROR_CAPTURE,
                  "clear-" + enhanced + ".png",
                ),
              });
          }
        }
        last = to;
      }
    }
  }
  // Check a copied unit at the same landing point as the spell check above.
  await page.evaluate(() => {
    edit({ action: "clear" });
    edit({
      action: "deploy",
      card: "ashe",
      skill: null,
      team: 0,
      x: 460,
      y: 820,
    });
    edit({
      action: "deploy",
      card: "mirror",
      skill: "mirror",
      team: 0,
      x: 220,
      y: 820,
    });
  });
  await page.waitForFunction(
    () => latest.tick === 0 && latest.units.some((u) => u.kind === "ashe"),
  );
  let previous = 0;
  for (const to of [17, 20, 21, 23, 26]) {
    await page.evaluate((n) => {
      while (n-- > 0) edit({ action: "step" });
    }, to - previous);
    await page.waitForFunction((t) => shown === t, to, { timeout: 4000 });
    assert.equal(
      await page.evaluate(
        () => latest.units.filter((u) => u.kind === "ashe").length,
      ),
      to >= 20 ? 2 : 1,
    );
    if (process.env.MIRROR_CAPTURE)
      await page.screenshot({
        clip: { x: 760, y: 355, width: 460, height: 335 },
        path: join(process.env.MIRROR_CAPTURE, "unit-" + to + ".png"),
      });
    previous = to;
  }
  // The burst follows the actual release, including sub-tile body corrections.
  for (const [source, obstacle, stasis] of [
    ["target_dummy", "training_unit_dummy"],
    ["target_dummy", "training_unit_dummy", true],
    ["target_dummy", "gold_ward"],
    ["melee_minion", "target_dummy"],
  ]) {
    const troop = source === "melee_minion";
    const aim = troop ? { x: 340, y: 860 } : { x: 360, y: 880 };
    const start = await page.evaluate(({ source, aim }) => {
      const epoch = latest.lab.epoch;
      edit({ action: "clear" });
      edit({ action: "deploy", card: source, skill: null, team: 0, x: 180, y: 820 });
      edit({ action: "deploy", card: "mirror", skill: null, team: 0, ...aim });
      for (let i = 0; i < 10; i++) edit({ action: "step" });
      return epoch;
    }, { source, aim });
    await page.waitForFunction((e) => latest.lab.epoch > e && shown === 10, start);
    const mark = await page.evaluate(() => mirrorPaths[10][0]);
    assert.deepEqual(mark.path, [aim]);
    await page.evaluate(({card, stasis}) => {
      edit({ action: "deploy", card, skill: null, team: 1, x: 360, y: 880 });
      if (stasis) edit({ action: "control", kind: "stasis" });
      for (let i = 0; i < 10; i++) edit({ action: "step" });
    }, {card: obstacle, stasis});
    await page.waitForFunction(() => shown === 20 && latest.tick === 20);
    const result = await page.evaluate(() => ({
      path: mirrorPaths[20][0], draws: window.draws, units: latest.units,
    }));
    assert.equal(result.path.owner, mark.owner);
    const [{ x, y }] = result.path.path;
    if (troop) {
      const delta = (23 + 12 + 1.5) / Math.SQRT2;
      assert.ok(Math.hypot(x - (360 - delta), y - (880 - delta)) < 0.001);
    } else {
      // The troop snaps to (380,900). Its stasis body clears the adjacent
      // center, whereas overlapping 2x2 buildings need two full tiles.
      assert.deepEqual([x, y], [360, stasis ? 840 : obstacle === "gold_ward" ? 800 : 880]);
    }
    assert.deepEqual(result.draws.map(d => d.position), [[x - 360, 0, y - 640]]);
    const copies = result.units.filter(u => u.kind === source);
    assert.equal(copies.length, 2);
    assert.ok(copies.some(u => Math.hypot(u.x - x, u.y - y) < 0.001));
    const blocker = result.units.find(u => u.kind === obstacle);
    if (stasis) {
      assert.ok(blocker.controls.includes("Stasis"));
      assert.deepEqual([blocker.x, blocker.y], [380, 900]);
    } else if (blocker.structure) assert.deepEqual([blocker.x, blocker.y], [360, 880]);
    else assert.ok(Math.hypot(blocker.x - 360, blocker.y - 880) >= 42.49);
    console.log({ source, obstacle, stasis: !!stasis, x, y });
    if (process.env.MIRROR_CAPTURE)
      await page.screenshot({
        clip: { x: 760, y: 355, width: 460, height: 335 },
        path: join(process.env.MIRROR_CAPTURE, "blocked-" + obstacle + (stasis ? "-stasis" : "") + ".png"),
      });
  }
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("音效试听").click();
  await button("选择对象").click();
  await page.getByLabel("搜索卡牌").fill("mirror");
  await page.getByRole("dialog").locator('[data-value="mirror"]').click();
  await button("关闭").click();
  for (const [name, count] of [
    ["普通 Q · 成镜", 3],
    ["普通 Q · 引爆", 3],
    ["强化 RQ · 成镜", 2],
    ["强化 RQ · 引爆", 3],
  ]) {
    const variants = page.getByRole("button", {
      name: new RegExp("^" + name + " 变体 "),
    });
    await variants.first().waitFor();
    assert.equal(await variants.count(), count);
    for (let i = 0; i < count; i++) {
      await variants.nth(i).click();
      await button("暂停").waitFor({ timeout: 4000 });
      await button("停止").click();
    }
  }
  await button("特效预览").click();
  await button("暂停特效").click();
  const timeline = page.getByRole("slider", { name: "特效时间" });
  assert.equal(await timeline.getAttribute("max"), "0.95");
  const surface = page.getByLabel("魔镜预览");
  await button("普通").click();
  await button("友方").click();
  for (const [label, seconds] of [
    ["水银汇聚", 0.08],
    ["镜面铺开", 0.22],
    ["查看成镜", 0.4],
  ]) {
    await button(label).click();
    assert.equal(Number(await timeline.inputValue()), seconds);
    if (process.env.MIRROR_CAPTURE)
      await surface.screenshot({
        path: join(process.env.MIRROR_CAPTURE, "preview-" + seconds + ".png"),
      });
  }
  await timeline.fill("0.38");
  for (const variant of ["普通", "强化"]) {
    await button(variant).click();
    for (const side of ["友方", "敌方"]) {
      await button(side).click();
      const key =
        (side === "敌方" ? "red" : "blue") +
        "-" +
        (variant === "强化" ? "double" : "single");
      await page
        .locator('canvas[data-mirror="' + key + '"]')
        .waitFor({ timeout: 4000 });
      if (process.env.MIRROR_CAPTURE)
        await surface.screenshot({
          path: join(process.env.MIRROR_CAPTURE, key + ".png"),
        });
    }
  }
  if (process.env.MIRROR_CAPTURE) {
    for (const t of [0.05, 0.12, 0.25, 0.32, 0.45, 0.48, 0.5, 0.65]) {
      await timeline.fill(String(t));
      await surface.screenshot({
        path: join(process.env.MIRROR_CAPTURE, "double-" + t + ".png"),
      });
    }
  }
  await button("引爆首帧").click();
  assert.equal(await timeline.inputValue(), "0.5");
  await button("后一 Tick").click();
  assert.equal(await timeline.inputValue(), "0.55");
  if (process.env.MIRROR_CAPTURE)
    await page.screenshot({
      path: join(process.env.MIRROR_CAPTURE, "workbench.png"),
    });
  if (process.env.MIRROR_CAPTURE)
    await surface.screenshot({
      path: join(process.env.MIRROR_CAPTURE, "burst.png"),
    });
  assert.deepEqual(errors, []);
  console.log(
    "Mirror, both teams, 11 audio previews and 4 visual variants passed",
  );
} finally {
  await browser.close();
}
