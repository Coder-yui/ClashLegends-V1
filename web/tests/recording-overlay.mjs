import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

// Sample the actual canvas, including sub-ticks that the video encoder may skip.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../src/recordings/capture-overlay.ts", import.meta.url))],
  bundle: true, write: false, globalName: "overlay",
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    baseURL: process.env.LOBBY_URL ?? "http://127.0.0.1:4317",
    viewport: { width: 720, height: 1280 },
  });
  await page.route("**/overlay-test", route => route.fulfill({
    contentType: "text/html",
    body: '<body style="margin:0"><canvas width="720" height="1280"></canvas></body>',
  }));
  await page.goto("/overlay-test");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(async () => {
    const catalog = await (await fetch("/api/battle/catalog")).json();
    const cards = new Map(catalog.cards.map(c => [c.id, c]));
    const ctx = document.querySelector("canvas").getContext("2d");
    const photos = new Map();
    const image = src => {
      if (!photos.has(src)) {
        const img = new Image();
        img.src = src;
        photos.set(src, img);
      }
      const img = photos.get(src);
      return img.naturalWidth ? img : undefined;
    };
    const text = ctx.fillText.bind(ctx);
    const fillRect = ctx.fillRect.bind(ctx);
    ctx.fillRect = (...args) => {
      if (["#2eadff", "#ff3d47"].includes(ctx.fillStyle))
        window.growthCells.push([ctx.fillStyle, ctx.globalAlpha, ...args]);
      fillRect(...args);
    };
    const drawImage = ctx.drawImage.bind(ctx);
    ctx.drawImage = (image, ...args) => {
      if (args.length === 4 && args[2] === 30) window.handIcons.push(new URL(image.src).pathname);
      if (args.length === 4 && args[2] === 40) window.activeIcons.push(new URL(image.src).pathname);
      if (args.length === 8 && image.src.includes("kayn")) window.faces.push(new URL(image.src).pathname);
      drawImage(image, ...args);
    };
    let labels, paint, frame;
    ctx.fillText = (s, x, y, ...args) => {
      const point = ctx.getTransform().transformPoint({ x, y });
      labels[s] = { x: point.x, y: point.y, alpha: ctx.globalAlpha, color: ctx.fillStyle };
      text(s, x, y, ...args);
    };
    window.start = (hud = true) => {
      frame = {
        hand: ["olaf", "gold_ward", "solar_flare", "final_spark"], costs: [4, 5, 3, 4],
        next: "freeze", nextCost: 4, map: { id: "rift" }, active: [], remaining: 1200,
        baseline: 1, version: 0, tick: 80, gold: 6,
      };
      const deck = { cards: ["olaf", "mirror", ...frame.hand.slice(1)], skills: { olaf: "olaf.ragnarok" } };
      paint = overlay.createCaptureOverlay(ctx, { me: 0, deck }, cards, image, hud);
      return sample(80);
    };
    window.kayn = async () => {
      const deck = { cards: ["kayn", "mirror"], skills: { kayn: "kayn.reaping-slash" } };
      paint = overlay.createCaptureOverlay(ctx, { me: 0, deck }, cards, image, true);
      sample(80, { hand: ["kayn", "mirror", "heal", "zap"], costs: [4, 4, 2, 2], lastCard: "kayn",
        handForms: ["kayn", "kayn", "heal", "zap"], active: [{ caster: 7, uses: 2 }],
        activeCards: ["kayn"], units: [{ id: 7, kind: "kayn" }],
        kaynGrowth: { melee: 3, ranged: 2, unlocked: null } });
      await Promise.all(Array.from(photos.values(), img => img.decode()));
    };
    window.sample = (tick, patch = {}) => {
      frame = { ...frame, ...patch };
      labels = {};
      window.handIcons = [];
      window.activeIcons = [];
      window.faces = [];
      window.growthCells = [];
      ctx.fillStyle = "#2e4a42";
      ctx.fillRect(0, 0, 720, 1280);
      paint(frame, tick, 1, 560);
      return labels;
    };
    start();
    image(cards.get("jinx").image);
    await Promise.all(Array.from(photos.values(), img => img.decode()));
  });
  const sample = (tick, patch) => page.evaluate(([t, p]) => window.sample(t, p), [tick, patch]);
  const goldPixel = (i, y) => page.evaluate(([index, row]) =>
    document.querySelector("canvas").getContext("2d").getImageData(178 + index * 51, 1120 + row, 1, 1).data[0], [i, y]);
  const snap = async (name, y) => {
    if (process.env.HAND_MOTION_EVIDENCE) await page.screenshot({
      path: process.env.HAND_MOTION_EVIDENCE + "/video-" + name + ".png",
      clip: { x: 0, y, width: 720, height: 220 },
    });
  };
  await page.evaluate(() => kayn());
  await sample(80);
  const cells = await page.evaluate(() => window.growthCells);
  // Only the real card carries the meters. The visible mirror retains the old body.
  assert.equal(cells.length, 10);
  for (const [rows, color, lit] of [[cells.slice(0, 4), "#2eadff", 2], [cells.slice(4), "#ff3d47", 3]]) {
    assert.ok(rows.every(([c, alpha, , y], i) => c === color && (alpha === 1) === (i < lit)
      && (i === 0 || y < rows[i - 1][3])));
  }
  assert.ok(cells[0][2] < cells.at(-1)[2]);
  await snap("kayn-progress", 1060);
  const title = "凯隐已经升级为影流刺客";
  const upgraded = await sample(81, { tick: 81, handForms: ["kayn_assassin", "kayn", "heal", "zap"],
    kaynGrowth: { melee: 3, ranged: 4, unlocked: ["kayn_assassin", 81] } });
  assert.ok(upgraded["影流刺客"] && upgraded["镜·凯隐"] && upgraded[title]);
  const baseIcon = "/play/media/battle/kayn_0.webp", upgradedIcon = "/play/media/battle/kayn_q_ass.png";
  assert.deepEqual(await page.evaluate(() => window.growthCells), []);
  assert.deepEqual(await page.evaluate(() => window.handIcons), [upgradedIcon, baseIcon]);
  assert.deepEqual(await page.evaluate(() => window.activeIcons), [baseIcon]);
  await snap("kayn-upgrade", 1030);
  const queued = await sample(120.99, { tick: 120, baseline: 2, hand: ["freeze", "mirror", "heal", "zap"],
    handForms: ["freeze", "kayn_assassin", "heal", "zap"], next: "kayn", nextForm: "kayn_assassin",
    active: [{caster: 8, uses: 2}], units: [{ id: 8, kind: "kayn_assassin" }] });
  assert.ok(queued["镜·影流刺客"] && queued["影流刺客"] && queued[title]);
  assert.deepEqual(await page.evaluate(() => window.activeIcons), [upgradedIcon]);
  const faces = await page.evaluate(() => window.faces);
  assert.equal(faces.length, 2);
  assert.ok(faces[0].includes("kayn_assassin") && faces[0] === faces[1]);
  assert.equal((await sample(121, { tick: 121 }))[title], undefined);
  await page.evaluate(() => start());
  const deal = { tick: 81, version: 1, hand: ["olaf", "gold_ward", "solar_flare", "freeze"], next: "jinx", gold: 2 };
  const initial = await sample(80);
  assert.deepEqual(await page.evaluate(() => window.handIcons), ["/play/media/battle/olaf_1.webp"]);
  await sample(80, { hand: ["mirror", "gold_ward", "solar_flare", "final_spark"], lastCard: "olaf" });
  assert.deepEqual(await page.evaluate(() => window.handIcons), ["/play/media/battle/olaf_1.webp"]);
  await page.evaluate(() => start());
  const start = await sample(81, deal);
  assert.equal(start["冰冻"].x, initial["冰冻"].x);
  const flying = await sample(83.5, { tick: 83 });
  assert.ok(flying["冰冻"].x > 88 && flying["冰冻"].x < 607 && flying["冰冻"].y < initial["终极闪光"].y);
  assert.ok(await goldPixel(2, 132) > await goldPixel(5, 132), "rightmost paid cell drains first");
  assert.deepEqual(await sample(83.5), flying);
  await snap("deal", 1060);
  assert.equal((await sample(90, { tick: 90, gold: 4 }))["冰冻"].x, 607);
  assert.ok(await goldPixel(2, 134) > await goldPixel(3, 134), "third cell fills before fourth");
  await sample(92);
  assert.equal(await goldPixel(2, 134), await goldPixel(3, 134));
  await snap("gain", 1060);
  for (const [winner, title, shift] of [[0, "胜利", 1], [1, "战败", -1], [null, "平局", 0]]) {
    assert.deepEqual(await page.evaluate(() => start(false)), {});
    const result = { winner, reason: winner === null ? "Draw" : "Nexus", tick: 81 };
    const due = winner === null ? 81 : 181;
    await sample(81, { tick: 81, result });
    if (winner !== null) assert.deepEqual(await sample(due - .1), {});
    const mid = (await sample(due + 2))[title];
    assert.ok(mid.alpha > 0 && mid.alpha < 1);
    assert.equal(Math.sign(mid.y - 560), shift);
    assert.deepEqual((await sample(81))[title], mid);
    const end = (await sample(due + 14))[title];
    assert.equal(end.alpha, 1);
    assert.equal(end.y, 560);
    await snap(title, 450);
    assert.deepEqual((await sample(81, { baseline: 2 }))[title], end);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => start());
  assert.equal((await sample(81, deal))["冰冻"].x, 607);
  const final = await sample(82, { tick: 82, result: { tick: 82, reason: "Towers", winner: 1 } });
  assert.equal(final["战败"].alpha, 1);
  console.log("Recorded deal, pause, result timing and direction, HUD off, seek and reduced motion passed.");
} finally {
  await browser.close();
}
