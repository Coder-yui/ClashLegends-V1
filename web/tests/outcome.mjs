// Simulate the seat stream so each ending is reproducible without waiting
// for several real matches. Keep the match page, clocks and input handlers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { BATTLE_PROTOCOL } from "../src/battle/presentation.ts";

const baseURL = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
const browser = await chromium.launch({ channel: "chrome" });
const map = JSON.parse(readFileSync(new URL("../../content/maps.json", import.meta.url)))[0];
const deck = ["olaf", "gold_ward", "solar_flare", "final_spark", "freeze", "jinx", "mirror", "ashe"];

function nexusDeath(tick, team) {
  const position = { x: 360, y: team ? 120 : 1160 };
  const owner = team + 1;
  return {
    effectPaths: [{
      kind: "nexus", team: team ? "Red" : "Blue", owner, path: [position],
      start: tick, impact: tick, end: tick + 160,
      pose: { facing: { x: 0, y: team ? 1 : -1 }, radius: 60, cast_end: tick + 160 },
    }],
    presentation: {
      after: 0, cursor: 1,
      events: [{
        seq: 1, tick, fact: { kind: "died", data: owner },
        sounds: [{ kind: "nexus", phase: "death", key: tick, owner, team, position }],
      }],
    },
  };
}

async function run({ reason, winner, skip = false, reduced = false, full = false }) {
  const mobile = skip;
  const page = await browser.newPage({
    baseURL,
    isMobile: mobile,
    hasTouch: mobile,
    viewport: mobile ? { width: 568, height: 320 } : { width: 1280, height: 800 },
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  await page.context().addCookies([{ name: "clash_account", value: "guest", url: baseURL }]);
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let archive = null;
  await page.route("**/api/matches/outcome", (route) => route.fulfill({
    json: {
      id: "outcome", mode: "classic", map: map.id, round: 1, me: 0, seat: 0,
      status: archive ? "finished" : "claimed", result: archive, playable: true,
      deck: { cards: deck, skills: {} }, opponent: "测试席位",
      modelResources: full ? ["nexus-red"] : [],
    },
  }));
  const frame = {
    type: "frame", protocol: BATTLE_PROTOCOL, map, started: true,
    tick: full ? 1 : reason === "Draw" ? 6099 : 3699,
    remaining: full ? 3699 : 1, overtime: reason === "Draw",
    hand: deck.slice(0, 4), costs: [4, 5, 3, 4], next: deck[4], nextCost: 4,
    version: 1, gold: 4, ack: 0, active: [null, null], activeWait: [0, 0],
    units: [], shots: [], areas: [], spells: [], pending: [], deployment: [[], [], [], []],
    presentation: { after: 0, cursor: 0, events: [] }, result: null,
  };
  let socket;
  await page.routeWebSocket("**/api/matches/outcome/live", (ws) => {
    socket = ws;
    ws.onMessage((raw) => {
      if (JSON.parse(raw).type === "ready") ws.send(JSON.stringify(frame));
    });
    ws.send(JSON.stringify({ type: "connected", protocol: BATTLE_PROTOCOL, preview: full }));
    if (full) ws.send(JSON.stringify({ ...frame, started: false, tick: 0, remaining: 3700 }));
  });
  async function advance(patch) {
    Object.assign(frame, patch);
    socket.send(JSON.stringify(frame));
    await page.locator(`.battle-input[data-tick="${frame.tick}"]`).waitFor();
  }

  if (full) {
    // Check that revealing the score never replaces the battlefield or
    // freezes the crystal's death animation behind the panel.
    await page.addInitScript(() => {
      window.deathTime = 0;
      document.addEventListener("battle-render", ({ detail }) => {
        const death = detail.actions?.find((a) => a.asset === "nexus-red" && a.clip === "Death");
        if (death && !document.querySelector(".battle-result")) window.deathTime = death.time;
      }, true);
    });
  }
  await page.goto("/play/matches/outcome?" + (full ? "animationTrace" : "battleView=debug"));
  await page.locator(".battle-hand button:enabled").first().waitFor();
  const phase = page.locator(".battle-phase");
  if (full) {
    assert.equal(await page.locator('.battle-phase[data-phase="start"]').innerText(), "战斗开始");
    await page.keyboard.press("q");
    await page.locator('.battle-hand button[aria-pressed="true"]').waitFor();
    await page.keyboard.press("Escape");
    await phase.waitFor({ state: "hidden" });
    await advance({ tick: 3699, remaining: 1 });
    await advance({ tick: 3700, remaining: 2400, overtime: true });
    assert.equal(await page.locator('.battle-phase[data-phase="overtime"]').innerText(), "进入加时");
    await phase.waitFor({ state: "hidden" });
  } else {
    assert.equal(await phase.count(), 0, "A mid-match connection should not replay the start");
  }
  if (reason === "Towers") {
    await socket.close();
    await page.getByText("正在重新连接战场…").waitFor();
    assert.equal(await page.locator(".battle-hand button:enabled").count(), 0);
    await page.getByText("战场连接已恢复").waitFor();
    await page.locator(".battle-hand button:enabled").first().waitFor();
    assert.equal(await phase.count(), 0, "Reconnecting should not replay the start");
  }

  const outcome = winner === null ? "draw" : winner === 0 ? "win" : "loss";
  const label = { draw: "平局", win: "胜利", loss: "战败" }[outcome];
  const panel = page.locator(`.battle-result[data-outcome="${outcome}"]`);
  const title = panel.locator("h1");
  const skipButton = page.locator(".battle-ended .skip-finale");
  const canvas = await page.locator(".battle-models").elementHandle();
  const tick = frame.tick + 1;
  const result = { winner, reason, tick };
  const start = performance.now();
  await advance({
    tick, result, remaining: frame.remaining - 1,
    ...(reason === "Nexus" && nexusDeath(tick, 1 - winner)),
  });
  if (full || skip) {
    await skipButton.waitFor({ timeout: 1800 });
    assert.equal(await title.count(), 0);
    assert.equal(await page.locator(".battle-hand button:enabled").count(), 0);
    if (skip) await skipButton.tap();
  }
  await page.waitForFunction(() => document.querySelector(".battle-result h1"), null, {
    timeout: full ? 7500 : 2200,
  });
  const elapsed = performance.now() - start;
  assert.equal(await title.innerText(), label);
  await panel.locator("h1:focus").waitFor({ timeout: 1500 });
  assert.equal(await skipButton.count(), 0);
  assert.ok(await canvas.evaluate((el) => el.isConnected), "The battlefield was remounted");
  if (reduced) assert.equal(await panel.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  if (!skip && !reduced) {
    const timeline = await panel.evaluate((el) => {
      const title = el.querySelector("h1");
      const animation = title.getAnimations().find(a => a.effect.pseudoElement == null);
      const first = animation.effect.getKeyframes()[0];
      animation.pause();
      animation.currentTime = animation.effect.getTiming().delay + 50;
      const y = new DOMMatrix(getComputedStyle(title).transform).m42;
      animation.play();
      const delays = [".result-crest", "h1", ".result-details", ".footer-actions"]
        .map(selector => parseFloat(getComputedStyle(el.querySelector(selector)).animationDelay));
      return { first: Number(first.opacity), y: Math.sign(y), delays };
    });
    assert.equal(timeline.first, 0, "The title must fade in");
    assert.equal(timeline.y, { win: 1, loss: -1, draw: 0 }[outcome]);
    assert.ok(timeline.delays.every((delay, i, list) => !i || delay > list[i-1]),
      "Reveal the crest, title, details, then actions");
  }
  if (full) {
    assert.ok(elapsed >= 4500 && elapsed < 7500, `Nexus reveal took ${elapsed}ms`);
    const time = await page.evaluate(() => window.deathTime);
    assert.ok(time >= 4.9 && time < 5.7, `Result shown at crystal clip time ${time}s`);
    await panel.getByRole("link", { name: "返回大厅" }).waitFor();
    archive = result;
    await page.reload();
    await title.waitFor({ timeout: 2500 });
    assert.equal(await skipButton.count(), 0);
  }
  if (mobile) {
    const box = await panel.evaluate((el) => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom, overflow: el.scrollWidth - el.clientWidth };
    });
    assert.ok(box.left >= -1 && box.right <= 569 && box.top >= -1 && box.bottom <= 321 &&
      box.overflow <= 1, `Result exceeds 568 × 320: ${JSON.stringify(box)}`);
    const back = panel.getByRole("link", { name: "返回大厅" });
    await back.focus();
    assert.ok(await back.evaluate((el) => el === document.activeElement));
    await back.tap();
    await page.getByRole("heading", { name: "对战大厅" }).waitFor();
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log({ reason, outcome, skip, reduced, revealMs: Math.round(elapsed) });
}

try {
  await run({ reason: "Nexus", winner: 0, full: true });
  await run({ reason: "Nexus", winner: 1, skip: true });
  await run({ reason: "Nexus", winner: 0, reduced: true });
  await run({ reason: "Towers", winner: 1 });
  await run({ reason: "Draw", winner: null });
} finally {
  await browser.close();
}
