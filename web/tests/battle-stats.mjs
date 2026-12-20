// Exercise the actual result, library and replay pages with fixed seat totals.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { BATTLE_PROTOCOL } from "../src/battle/presentation.ts";

const baseURL = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
const browser = await chromium.launch({ channel: "chrome" });
const map = JSON.parse(readFileSync(new URL("../../content/maps.json", import.meta.url)))[0];
const deck = ["olaf", "final_spark", "freeze", "ashe", "jinx", "gold_ward", "mirror", "aatrox"];
const cards = deck.map((key, i) => ({
  key, plays: i + 1, gold: (i + 1) * 4, skills: i === 0 ? 3 : 0, enhanced: i === 1 ? 1 : 0,
  damage: [4365, 3783, 0, 4809, 12314, 0, 216, 544][i], siege: i === 1 ? 964 : 0,
  taken: i === 0 ? 12642 : 0, healing: i === 0 ? 348 : 0,
}));
const stats = {
  teams: [
    { towers: 1, nexusHp: 2212, nexusMaxHp: 3200, damage: 39881, siege: 3488 },
    { towers: 2, nexusHp: 3200, nexusMaxHp: 3200, damage: 48549, siege: 5000 },
  ],
  seats: [{ cards: cards.slice(0, 2) }, { cards: [] }, { cards: cards.slice(2) }, { cards }],
};
const result = { winner: 1, reason: "Towers", tick: 3700, stats };
const match = {
  id: "stats", roomId: "stats", map: map.id, mode: "2v2", round: 2, status: "finished",
  result, me: 1, seat: 3, deck: { cards: deck, skills: {} }, playable: true,
  seatNames: ["电脑玩家", "队友名字比较长", "电脑玩家", "召唤师"], opponent: "电脑玩家、电脑玩家",
  teammate: "队友名字比较长", modelResources: [],
};

async function exercise(width, height, mobile) {
  const page = await browser.newPage({
    baseURL, viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
    reducedMotion: width === 320 ? "reduce" : "no-preference",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.context().addCookies([{ name: "clash_account", value: "guest", url: baseURL }]);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const activate = (el) => mobile ? el.tap() : el.click();
  const open = button("战后数据");
  const dialog = page.getByRole("dialog", { name: "战后数据" });
  const capture = async (name) => {
    if (!process.env.STATS_EVIDENCE) return;
    await page.screenshot({
      path: process.env.STATS_EVIDENCE + "/" + width + "-" + name + ".png", animations: "disabled",
    });
  };
  async function bounds() {
    const size = await dialog.evaluate((el) => {
      const { top, left, right, bottom } = el.getBoundingClientRect();
      const body = el.querySelector(".stats-body");
      return { top, left, right, bottom, overflow: Math.max(
        el.scrollWidth - el.clientWidth, body.scrollWidth - body.clientWidth,
      ) };
    });
    assert.ok(size.top >= -1 && size.left >= -1 && size.right <= width + 1 &&
      size.bottom <= height + 1 && size.overflow <= 1, JSON.stringify(size));
  }
  async function close() {
    if (mobile) await button("关闭").tap();
    else await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    if (!mobile) assert.ok(await open.evaluate((el) => document.activeElement === el));
  }

  let current = match;
  await page.route("**/api/matches/stats", (route) => route.fulfill({ json: current }));
  await page.goto("/play/matches/stats");
  await open.waitFor();
  await capture("result");
  await activate(open);
  await dialog.waitFor();
  const overview = await dialog.evaluate(async (el) => {
    const crystal = new Image();
    crystal.src = getComputedStyle(el.querySelector(".stats-crystal")).backgroundImage.split('"')[1];
    await Promise.all([crystal, ...el.querySelectorAll("img")].map((img) => img.decode()));
    const fills = Array.from(el.querySelectorAll(".stats-row .stats-meter i"), (bar) => {
      const style = getComputedStyle(bar);
      return [style.animationName, parseFloat(style.animationDelay)];
    });
    return { fills, height: el.offsetHeight, fans: el.querySelectorAll(".stats-fan img").length };
  });
  assert.equal(overview.fans, 8);
  if (width === 320) assert.ok(overview.fills.every(([name]) => name === "none"));
  else {
    assert.equal(overview.fills[0][0], "stats-fill");
    assert.deepEqual(overview.fills[0], overview.fills[1]);
    assert.ok(overview.fills[0][1] < overview.fills[2][1]);
  }
  await capture("summary");
  await bounds();
  assert.deepEqual(await dialog.locator(".stats-score b").allTextContents(), ["2", "1"]);
  assert.deepEqual(await dialog.locator(".stats-row").first().locator(":scope > span").allTextContents(),
    ["48,549", "总伤害", "39,881"]);
  const statsButtons = dialog.locator(".stats-players button");
  assert.equal(await statsButtons.count(), 4);
  if (mobile) await button("卡牌明细").tap();
  else {
    await button("卡牌明细").focus();
    await page.keyboard.press("Enter");
  }
  await dialog.locator(".stats-total").waitFor();
  await dialog.locator(".stats-face img").evaluateAll((images) => Promise.all(images.map((img) => img.decode())));
  await capture("cards");
  await bounds();
  const firstCard = dialog.locator(".stats-face strong").first();
  assert.equal(await firstCard.innerText(), "金克丝");
  assert.equal(await dialog.locator(".stats-face").count(), 8);
  assert.equal(await dialog.locator(".stats-total span").first().innerText(), "36");
  await activate(button("攻城"));
  assert.equal(await firstCard.innerText(), "终极闪光");
  assert.equal(await button("攻城").getAttribute("aria-pressed"), "true");
  // Change sort again before the first motion finishes. Each moving row should
  // continue from the position it occupied, with at most one active animation.
  const interrupted = await dialog.evaluate(async (el) => {
    const rows = [...el.querySelectorAll(".stats-card:not(.stats-total)")];
    const sort = (i) => el.querySelectorAll(".stats-sort button")[i].click();
    const top = (row) => row.getBoundingClientRect().top;
    sort(0);
    await Promise.resolve();
    const before = rows.map(top);
    sort(4);
    await Promise.resolve();
    return rows.map((row, i) => ({
      jump: Math.abs(before[i] - top(row)),
      opacity: getComputedStyle(row).opacity,
      moves: row.getAnimations().filter((a) => a.id === "stats-sort").length,
    }));
  });
  assert.ok(interrupted.every(({ opacity }) => opacity === "1"), JSON.stringify(interrupted));
  if (width === 320) assert.ok(interrupted.every(({ moves }) => !moves));
  else {
    assert.ok(interrupted.some(({ moves }) => moves === 1));
    assert.ok(interrupted.every(({ jump, moves }) => jump <= 1 && moves <= 1), JSON.stringify(interrupted));
  }
  assert.equal(await firstCard.innerText(), "狂战士");
  assert.equal(await dialog.locator(".stats-card[data-leading]").count(), 1);
  await activate(statsButtons.filter({ hasText: "队友" }));
  await dialog.getByText("这名玩家本局没有出牌").waitFor();
  assert.equal(await dialog.evaluate((el) => el.offsetHeight), overview.height);
  await activate(statsButtons.filter({ hasText: "自己" }));
  assert.equal(await button("承伤").getAttribute("aria-pressed"), "true");
  await activate(button("双方对比"));
  await activate(statsButtons.filter({ hasText: "对手 1" }));
  assert.equal(await dialog.locator(".stats-face").count(), 2);
  assert.equal(await dialog.locator(".stats-players [aria-pressed=true] b").innerText(), "对手 1");
  if (!mobile) assert.equal(await dialog.locator(".stats-players button:focus").count(), 1);
  await close();
  await page.reload();
  await open.waitFor();

  if (!mobile || width === 320) {
    await page.route("**/api/recordings", (route) => route.fulfill({ json: [
      { id: "stats", map: map.id, opponent: match.opponent, tick: result.tick, finished: true,
        hasStats: true, compatible: true, savedAt: 1760000000 },
      { id: "old", map: map.id, opponent: "旧对手", tick: 2020, finished: true, compatible: false, savedAt: 1750000000 },
    ] }));
    await page.goto("/play/recordings");
    current = { ...match, result: { ...result, stats: {
      ...stats, teams: [{ ...stats.teams[0], nexusHp: 0 }, stats.teams[1]],
    } } };
    await activate(open);
    await dialog.locator(".stats-score").waitFor();
    assert.equal(await dialog.locator(".stats-score [data-destroyed]").getAttribute("data-side"), "1");
    assert.equal(await dialog.evaluate((el) => el.offsetHeight), overview.height);
    await bounds();
    await close();

    // Old compatible results have no saved totals. A replay still reconstructs them at the end.
    current = { ...match, result: { ...result, stats: undefined } };
    await page.goto("/play/matches/stats");
    await page.locator(".battle-result").waitFor();
    assert.equal(await open.count(), 0);
    let stream;
    const frame = {
      type: "frame", protocol: BATTLE_PROTOCOL, map, started: true, tick: 0, result: null,
      remaining: 3700, hand: deck.slice(0, 4), next: deck[4], costs: [4, 5, 3, 4], nextCost: 4,
      version: 1, gold: 4, ack: 0, active: [null, null], activeWait: [0, 0],
      units: [], shots: [], areas: [], spells: [], pending: [], deployment: [[], [], [], []],
      presentation: { after: 0, cursor: 0, events: [] },
    };
    await page.routeWebSocket("**/api/recordings/stats/play", (ws) => {
      stream = ws;
      ws.send(JSON.stringify({ type: "replay", protocol: BATTLE_PROTOCOL, end: result.tick }));
      ws.send(JSON.stringify(frame));
    });
    await page.goto("/play/recordings/stats?battleView=debug");
    await page.locator(".battle-input").waitFor();
    assert.equal(await open.count(), 0);
    stream.send(JSON.stringify({ ...frame, result, tick: result.tick, remaining: 0 }));
    await open.waitFor();
    await capture("replay");
    const header = await page.locator(".replay-header").boundingBox();
    const badge = await page.locator(".replay-outcome").boundingBox();
    assert.ok(header.x + header.width <= badge.x, JSON.stringify({ header, badge }));
    await activate(open);
    await bounds();
    await close();
    stream.send(JSON.stringify(frame));
    await open.waitFor({ state: "hidden" });
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Battle data", width, height, mobile ? "touch" : "keyboard/mouse");
}

try {
  await exercise(1280, 850, false);
  await exercise(390, 844, true);
  await exercise(320, 568, true);
  await exercise(568, 320, true);
} finally {
  await browser.close();
}
