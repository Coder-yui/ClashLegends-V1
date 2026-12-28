import { BATTLE_PROTOCOL } from "../src/battle/presentation.ts";
// Fixed hand and seat snapshots keep the pointer, resource and orientation cases reproducible.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const base = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
const maps = JSON.parse(
  readFileSync(new URL("../../content/maps.json", import.meta.url)),
);
const map = maps[0];
// These coordinates are also checked by the Rust core on the same map.
const { deploymentCard, placementAt, playCost, rules } = await import("../src/battle/deployment-preview.ts");
// Resolve mirrored forms and enhancement prices the same way for the hand,
// placement preview and the board mask, even when current gold differs.
{
  const frame = {hand: ["mirror"], lastCard: "kayle", costs: [6], gold: 4};
  assert.equal(deploymentCard(frame, 0).form, "kayle_ranged");
  assert.equal(deploymentCard({...frame, handForms: ["kayle"]}, 0).form, "kayle");
  assert.equal(deploymentCard({...frame, lastCard: null}, 0), undefined);
  const skill = "zap.multi-zap";
  const spell = {...frame, lastCard: "zap", costs: [2], spellOptions: [{skill, cost: 1}]};
  assert.equal(deploymentCard(spell, 0).key, "zap");
  assert.equal(playCost(spell, 0), 2);
  assert.equal(playCost(spell, 0, skill), 3);
}
const cases = JSON.parse(readFileSync(new URL("../../battle-core/tests/deployment-cases.json", import.meta.url)));
for (const { card, side, point, ruin, members, occupant, release } of cases) {
  const zone = rules[card].deploy_zone === "global"
    ? [{x:0, y:0, width:map.width / map.tile, height:map.height / map.tile}]
    : map.home.map(([x,y,width,height]) => ({
    x: side ? map.width / map.tile - width - x : x,
    y: side ? map.height / map.tile - height - y : y, width, height,
  }));
  const units = occupant ? [{kind: occupant.key, x: occupant.point[0], y: occupant.point[1], controls: occupant.stasis ? ["Stasis"] : [],
    radius: rules[occupant.key].radius, structure: rules[occupant.key].type === "building"}] : [];
  // The paired Rust fixture starts with both sides' towers and removes only the specified ruin.
  for (const x of map.towerColumns) for (const y of [map.towerDepth, map.height - map.towerDepth]) {
    if (x !== ruin?.[0] || y !== ruin?.[1])
      units.push({kind: "princess_tower", x, y, radius: 50, structure: true, controls: []});
  }
  for (const played of [card, "mirror"]) {
    const frame = { map, hand: [played], lastCard: card, costs: [1], gold: 10, units, deployment: [zone],
      ruinedTowers: ruin ? [{x:ruin[0], y:ruin[1]}] : [] };
    const preview = placementAt(frame, 0, {x:point[0], y:point[1]}, side);
    const label = played === card ? card : `mirror of ${card}`;
    assert.equal(preview?.state, members ? "legal" : "invalid", label);
    if (!members && occupant) {
      const empty = placementAt({ ...frame, units: [] }, 0, {x:point[0], y:point[1]}, side);
      assert.equal(empty.state, "legal", label);
      assert.deepEqual([preview.x, preview.y], [empty.x, empty.y], label);
    }
    if (release !== undefined) {
      const settled = placementAt(frame, 0, { x: point[0], y: point[1] }, side, undefined, "release");
      if (release) assert.deepEqual([settled.state, settled.x, settled.y], ["legal", ...release], label);
      else assert.equal(settled.state, "invalid", label);
    }
    if (members) assert.deepEqual(preview.members.map(p => [p.x,p.y]), members, label);
  }
}
// The opposing player's stealthed box occupies its public footprint.
for (const side of [0, 1]) {
  const point = { x: 360, y: side ? 400 : 880 };
  const box = { ...point, kind: "jack_in_the_box", structure: true, controls: [],
    hidden: true, team: 1 - side, radius: rules.jack_in_the_box.radius };
  for (const card of ["melee_minion", "target_dummy", "mirror"]) {
    const frame = { map, hand: [card], lastCard: "target_dummy", costs: [1], gold: 10,
      units: [box], deployment: [[{ x: 0, y: 0, width: map.width / map.tile, height: map.height / map.tile }]] };
    assert.equal(placementAt(frame, 0, point, side).state, "invalid");
    assert.equal(placementAt({ ...frame, units: [] }, 0, point, side).state, "legal");
  }
}
// Surveyed towers are off grid. Never round the aim to the nearest
// buildable cell before testing the original tower footprint.
const dock = maps.find(m => m.id === "lowtide-dock");
for (const side of [0, 1]) {
  for (const [x, y] of dock.landmarks.flatMap(l => l.towers)) {
    const frame = { map: dock, hand: ["sun_disc"], costs: [7], gold: 7,
      deployment: [[{x: 0, y: 0, width: 34, height: 54}]], units: [], ruinedTowers: [{ x, y }] };
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
      const aim = { x: x + dx * dock.tile, y: y + dy * dock.tile };
      const site = placementAt(frame, 0, aim, side);
      assert.deepEqual([site.state, site.ruin, site.x, site.y], ["legal", true, x, y]);
    }
    const outside = { x: x + (x < dock.width / 2 ? 1 : -1) * 2 * dock.tile, y };
    assert.equal(placementAt(frame, 0, outside, side).state, "invalid");
  }
}
const hand = ["olaf", "gold_ward", "solar_flare", "final_spark"];
const deck = {
  cards: ["stellar_convergence", ...hand, "mirror", "freeze", "jinx"],
  skills: {},
};
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const me of [0, 1]) {
    const mobile = me === 1;
    const page = await browser.newPage({
      baseURL: base,
      hasTouch: mobile,
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1280, height: 900 },
    });
    const errors = [],
      plays = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const fill = CanvasRenderingContext2D.prototype.fill;
      CanvasRenderingContext2D.prototype.fill = function (path) {
        if (window.checkRuins && path instanceof Path2D && this.canvas.classList.contains("battle-overlay")) {
          this.save();
          this.resetTransform();
          window.ruinMask = [[100, 220], [180, 300], [100, 980], [220, 940], [260, 1020]]
            .map(([x, y]) => this.isPointInPath(path, x, y));
          this.restore();
        }
        return fill.apply(this, arguments);
      };
      document.addEventListener(
        "battle-render",
        (e) => {
          window.ghosts = e.detail.previewModels;
        },
        true,
      );
      const original = CanvasRenderingContext2D.prototype.arc;
      window.radii = new Set();
      window.oldSpellMarker = false;
      const strokeRect = CanvasRenderingContext2D.prototype.strokeRect;
      CanvasRenderingContext2D.prototype.strokeRect = function (x, y, w, h) {
        if (
          this.canvas.classList.contains("battle-overlay") &&
          this.strokeStyle === "#f6df99" &&
          w === 16 &&
          h === 16
        )
          window.oldSpellMarker = true;
        return strokeRect.call(this, x, y, w, h);
      };
      window.rectangles = new Set();
      const rect = CanvasRenderingContext2D.prototype.rect;
      CanvasRenderingContext2D.prototype.rect = function (x, y, w, h) {
        if (this.canvas.classList.contains("battle-overlay"))
          window.rectangles.add([x, y, w, h].join(","));
        return rect.call(this, x, y, w, h);
      };
      CanvasRenderingContext2D.prototype.arc = function (x, y, r, ...rest) {
        if (this.canvas.classList.contains("battle-overlay")) {
          window.radii.add(r);
          if (r === 60 && this.strokeStyle === "#ffd77b") window.goldExecuteRing = true;
        }
        return original.call(this, x, y, r, ...rest);
      };
    });
    await page.route("**/api/matches/preview", (r) =>
      r.fulfill({
        json: {
          id: "preview",
          status: "claimed",
          round: 1,
          opponent: "测试席位",
          map: "rift",
          mode: "classic",
          deck: { ...deck, skills: { stellar_convergence: "stellar_convergence.black-hole-devour" } },
          me,
          playable: true,
          result: null,
        },
      }),
    );
    const home = [{ x: 0, y: me ? 0 : 17, width: 18, height: 15 }];
    const frame = {
      type: "frame",
      protocol: BATTLE_PROTOCOL,
      tick: 1,
      started: true,
      remaining: 2000,
      map,
      hand,
      deployment: [home, home, [{ x: 0, y: 0, width: 18, height: 32 }], home],
      version: 1,
      gold: 4,
      costs: [4, 5, 3, 4],
      next: "freeze",
      nextCost: 4,
      active: [null, null],
      activeWait: [0, 0],
      activeCards: [null, null],
      activeCost: [0, 0],
      pending: [],
      ack: 0,
      units: [],
      shots: [],
      spells: [
        {
          id: 7,
          key: "solar_flare",
          team: me,
          origin: { x: 360, y: 1160 },
          position: { x: 300, y: 820 },
          born: 1,
          impact: 20,
          end: 40,
          radius: 100,
        },
      ],
      areas: [],
      presentation: { after: 0, cursor: 0, events: [] },
      result: null,
    };
    let socket;
    await page.routeWebSocket("**/api/matches/preview/live", (ws) => {
      socket = ws;
      ws.onMessage((msg) => {
        const command = JSON.parse(msg);
        if (command.type === "ready") ws.send(JSON.stringify(frame));
        if (command.action === "play") {
          plays.push(command);
          ws.send(JSON.stringify({ type: "receipt", error: null }));
          frame.tick++;
          frame.version++;
          frame.ack++;
          ws.send(JSON.stringify(frame));
        }
      });
      ws.send(
        JSON.stringify({ type: "connected", protocol: BATTLE_PROTOCOL, preview: false }),
      );
    });
    await page.goto("/play/matches/preview?battleMetrics&vfx=off");
    const cards = page.locator(".battle-hand button");
    await cards.first().waitFor();
    await page.waitForSelector(".battle-hand button:enabled");
    const box = await page.locator(".battle-input").boundingBox();
    const homePoint = {
      x: box.x + box.width * 0.4,
      y: box.y + box.height * 0.7,
    };
    const enemy = { x: homePoint.x, y: box.y + box.height * 0.22 };
    const state = (value) =>
      page.locator('.placement-state[data-state="' + value + '"]').waitFor();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, p) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [p] : [] });
    if (!mobile) {
      const atRest = await cards.first().boundingBox();
      await page.mouse.move(homePoint.x, homePoint.y);
      await page.keyboard.press("q");
      await state("legal");
      await page.waitForFunction(() => window.ghosts === 2);
      await page.waitForFunction(
        (y) =>
          document.querySelector(".battle-hand button").getBoundingClientRect()
            .y <
          y - 4,
        atRest.y,
      );
      await page.mouse.move(enemy.x, enemy.y);
      await state("invalid");
      await page.mouse.click(enemy.x, enemy.y);
      assert.equal(plays.length, 0);
      await page.keyboard.press("w");
      await page.mouse.move(homePoint.x, homePoint.y);
      await state("poor");
      await page.waitForFunction(
        () => window.ghosts === 1 && window.rectangles.has("-40,-40,80,80"),
      );
      await page.mouse.click(homePoint.x, homePoint.y);
      assert.equal(plays.length, 0);
      frame.gold = 6;
      frame.tick++;
      socket.send(JSON.stringify(frame));
      await state("legal");
      await page.mouse.click(homePoint.x, homePoint.y);
      await page.waitForFunction(() => window.ghosts === 0);
      assert.equal(plays.length, 1);
      await cards.nth(2).click();
      await page.mouse.move(enemy.x, enemy.y);
      await state("legal");
      await page.waitForFunction(
        () => window.radii.has(100) && window.radii.has(40),
      );
      await page.keyboard.press("Escape");
      assert.equal(await cards.nth(2).getAttribute("aria-pressed"), "false");
      await page.keyboard.press("r");
      await page.locator(".battle-input").focus();
      await page.mouse.move(homePoint.x, homePoint.y);
      await state("legal");
      await page.keyboard.press("ArrowDown");
      await state("legal");
      await page.waitForFunction(() =>
        window.rectangles.has("-20,-800,40,800"),
      );
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => !document.querySelector(".battle-hand [aria-pressed=true]"),
      );
      assert.equal(plays.length, 2);
      assert.ok(Math.abs(plays[1].y - (map.height * 0.7 + map.tile)) < 3);
    } else {
      await cards.first().tap();
      await page.getByRole("button", { name: "游戏设置" }).tap();
      const dialog = page.getByRole("dialog");
      const bounds = await dialog.boundingBox();
      assert.ok(
        bounds.x >= 0 &&
          bounds.y >= 0 &&
          bounds.x + bounds.width <= 391 &&
          bounds.y + bounds.height <= 845,
      );
      await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
      assert.equal(await cards.first().getAttribute("aria-pressed"), "true");
      await touch("touchStart", enemy);
      await state("invalid");
      await touch("touchMove", homePoint);
      await state("legal");
      await page.waitForFunction(() => window.ghosts === 2);
      await touch("touchCancel");
      await page.waitForFunction(() => window.ghosts === 0);
      assert.equal(plays.length, 0);
      await touch("touchStart", homePoint);
      await state("legal");
      await touch("touchEnd");
      await page.waitForFunction(
        () => !document.querySelector(".battle-hand [aria-pressed=true]"),
      );
      assert.equal(plays.length, 1);
      assert.ok(
        Math.abs(plays[0].x - map.width * 0.6) < 2 &&
          Math.abs(plays[0].y - map.height * 0.3) < 2,
      );
    }
    const moveTo = (point) =>
      mobile ? touch("touchMove", point) : page.mouse.move(point.x, point.y);
    const letGo = () => (mobile ? touch("touchEnd") : page.mouse.up());
    async function cardCenter(slot) {
      const card = await cards.nth(slot).boundingBox();
      return { x: card.x + card.width / 2, y: card.y + card.height / 2 };
    }
    async function grab(slot) {
      const start = await cardCenter(slot);
      if (mobile) await touch("touchStart", start);
      else {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
      }
    }
    const cleared = () =>
      page.waitForFunction(
        () =>
          !document.querySelector(
            ".battle-hand [aria-pressed=true], .placement-state",
          ) && window.ghosts === 0,
      );
    const beforeDrag = plays.length;
    await grab(0);
    await moveTo(enemy);
    await state("invalid");
    await letGo();
    assert.equal(await cards.first().getAttribute("aria-pressed"), "true");
    assert.equal(plays.length, beforeDrag);

    // Return to another slot and release: no deployment and no trailing click on either card.
    await grab(0);
    await moveTo(enemy);
    await state("invalid");
    await moveTo(homePoint);
    await state("legal");
    await page.waitForFunction(() => window.ghosts === 2);
    assert.deepEqual(
      await page.evaluate(() => [...window.rectangles].filter(r => r.endsWith(",40,40"))),
      ["-20,-20,40,40"],
    );
    await moveTo(await cardCenter(1));
    await page.waitForFunction(
      () => !document.querySelector(".placement-state"),
    );
    await letGo();
    await cleared();
    assert.equal(plays.length, beforeDrag);

    // A visible building blocks the original pointer on both seats. No
    // adjacent legal site may turn the release into a play.
    frame.gold = 6;
    frame.units = [{
      id: 8, kind: "gold_ward", team: me, structure: true, radius: 22,
      x: me ? 440 : 280, y: me ? 400 : 880, hp: 640, maxHp: 640,
      controls: [], activity: "Idle", facing: { x: 0, y: me ? 1 : -1 },
      attack: null, target: null, movementRate: 1000, since: 0, actionSerial: 0,
      skill: null, castStart: 0, impactTick: 0, castEnd: 0, frozen: false,
    }];
    frame.tick++;
    socket.send(JSON.stringify(frame));
    await grab(1);
    await moveTo(homePoint);
    await state("invalid");
    await letGo();
    assert.equal(plays.length, beforeDrag);
    frame.units = [];
    frame.gold = 3;
    frame.tick++;
    socket.send(JSON.stringify(frame));
    await grab(1);
    await moveTo(homePoint);
    await state("poor");
    await page.waitForFunction(() => window.ghosts === 1);
    assert.equal(await page.locator(".placement-state").innerText(), "金币不足");
    await letGo();
    assert.equal(plays.length, beforeDrag);
    // Dragging the selected card again must still deploy. A change of funds applies mid-gesture.
    await grab(1);
    await moveTo(homePoint);
    await state("poor");
    frame.gold = 6;
    frame.tick++;
    socket.send(JSON.stringify(frame));
    await state("legal");
    await letGo();
    await cleared();
    assert.equal(plays.length, beforeDrag + 1);
    assert.equal(plays.at(-1).slot, 1);
    assert.ok(Math.abs(plays.at(-1).y - map.height * (me ? 0.3 : 0.7)) < 3);

    await grab(2);
    await moveTo(enemy);
    await state("legal");
    await page.waitForFunction(
      () => window.radii.has(100) && window.radii.has(40),
    );
    await letGo();
    await cleared();
    assert.equal(plays.length, beforeDrag + 2);
    assert.equal(plays.at(-1).slot, 2);

    await grab(0);
    await moveTo(homePoint);
    await state("legal");
    if (mobile) await touch("touchCancel");
    else {
      await page.keyboard.press("Escape");
      await letGo();
    }
    await cleared();
    assert.equal(plays.length, beforeDrag + 2);
    // A hand version change while the card is held cannot deploy its replacement.
    await grab(0);
    await moveTo(homePoint);
    await state("legal");
    frame.version++;
    frame.tick++;
    socket.send(JSON.stringify(frame));
    await cleared();
    await letGo();
    assert.equal(plays.length, beforeDrag + 2);
    assert.equal(await page.evaluate(() => window.oldSpellMarker), false);
    frame.hand = [...hand];
    frame.hand[2] = "stellar_convergence";
    frame.costs[2] = 3;
    frame.spellOptions = [null, null, { slot: 0, skill: "stellar_convergence.black-hole-devour", cost: 1 }, null];
    frame.spells = [];
    frame.version++;
    frame.tick++;
    socket.send(JSON.stringify(frame));
    await page.waitForFunction(() => document.querySelectorAll(".battle-hand button")[2]?.textContent.includes("星芒凝汇"));
    await page.evaluate(() => window.radii.clear());
    await grab(2);
    await moveTo(homePoint);
    await state("legal");
    await page.waitForFunction(() => window.radii.has(160));
    assert.equal(await page.evaluate(() => window.radii.has(60)), false);
    await letGo();
    await cleared();
    assert.equal(plays.at(-1).enhanced, false);
    const paid = plays.length;
    const toggle = page.locator(".spell-skill");
    const press = el => mobile ? el.tap() : el.click();
    const armed = async yes => {
      await page.locator('.spell-skill[aria-pressed="' + yes + '"]').waitFor();
      assert.equal(await cards.nth(2).locator(".coin-cost").textContent(), yes ? "4" : "3");
    };
    await press(toggle);
    await armed(true);
    await press(toggle);
    await armed(false);
    await press(toggle);
    await press(cards.first());
    await armed(false);
    if (mobile) await press(toggle);
    else await page.keyboard.press("d");
    await armed(true);
    await press(cards.nth(2));
    await armed(true);
    frame.gold = 3;
    frame.tick++;
    socket.send(JSON.stringify(frame));
    await grab(2);
    await moveTo(homePoint);
    await state("poor");
    await letGo();
    assert.equal(plays.length, paid);
    await armed(true);
    frame.gold = 4;
    frame.tick++;
    socket.send(JSON.stringify(frame));
    await grab(2);
    await moveTo(homePoint);
    await state("legal");
    await page.waitForFunction(() => window.radii.has(60) && window.goldExecuteRing);
    assert.equal(plays.length, paid);
    if (process.env.SPELL_PREVIEW_EVIDENCE)
      await page.locator(".battle-input").screenshot({ path: process.env.SPELL_PREVIEW_EVIDENCE + "/aim-" + me + ".png" });
    await letGo();
    await cleared();
    await armed(false);
    assert.equal(plays.length, paid + 1);
    assert.equal(plays.at(-1).enhanced, true);
    assert.equal(plays.at(-1).slot, 2);
    frame.spellOptions = [null, null, null, null];
    frame.tick++;
    socket.send(JSON.stringify(frame));
    await toggle.waitFor({ state: "detached" });
    const tray = await page.locator(".battle-controls").boundingBox();
    assert.ok(Math.abs(tray.x + tray.width / 2 - page.viewportSize().width / 2) < 1,
      "Touch, focus and hand drag keep the full tray centered");

    // Hold the short HUD animations for geometry checks, including on slow GPUs.
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      window.moves = [];
      Element.prototype.animate = function (...args) {
        const motion = animate.apply(this, args);
        if (motion.id.startsWith("tray-")) {
          motion.pause();
          window.moves.push(motion);
        }
        return motion;
      };
    });
    async function update(changes) {
      await page.evaluate(() => window.moves.length = 0);
      Object.assign(frame, changes);
      frame.tick++;
      socket.send(JSON.stringify(frame));
      await page.waitForFunction(t => Number(document.querySelector(".battle-input").dataset.tick) === t, frame.tick);
      return page.evaluate(() => window.moves.map(a => a.id));
    }
    async function snapshot(name, milliseconds) {
      if (!process.env.HAND_MOTION_EVIDENCE) return;
      await page.evaluate(t => {
        for (const a of window.moves) a.currentTime = t;
        for (const a of document.querySelector(".battle-hand").getAnimations({ subtree: true }))
          if (a instanceof CSSTransition) a.finish();
      }, milliseconds);
      await page.screenshot({
        path: process.env.HAND_MOTION_EVIDENCE + "/" + name + "-" + me + ".png",
        clip: { ...tray, y: tray.y - tray.height, height: tray.height * 2 },
      });
    }
    const history = frame.presentation;
    assert.deepEqual(await update({ gold: 4, presentation: { ...history, baseline: true } }), []);
    const gains = await update({ gold: 6, presentation: history, active: [null, { caster: 1, uses: 1 }] });
    assert.equal(gains.filter(id => id === "tray-gain").length, 2);
    for (const name of ["count", "coin", "ready", "affordable"]) assert.ok(gains.includes("tray-" + name), name);
    const meter = page.getByRole("meter", { name: "金币" });
    assert.equal(await meter.getAttribute("aria-valuenow"), "6");
    assert.equal(await meter.locator("[data-filled]").count(), 6);
    await snapshot("gain", 110);
    await page.evaluate(() => window.moves.forEach(a => a.finish()));
    assert.deepEqual(await update({}), []);
    const next = await page.locator(".battle-next .battle-card").boundingBox();
    const last = cards.nth(3);
    await press(last);
    assert.equal(await meter.locator("[data-spend]").count(), 4);
    await snapshot("select", 0);
    const deal = await update({
      hand: [...frame.hand.slice(0, 3), frame.next], next: "jinx", nextCost: 5,
      version: frame.version + 1, gold: 2,
    });
    assert.equal(deal.filter(id => id === "tray-spend").length, 4);
    assert.equal(deal.filter(id => id === "tray-deal").length, 1);
    assert.ok(deal.includes("tray-preview"));
    const face = last.locator(".battle-card");
    const start = await face.boundingBox();
    for (const field of ["x", "y", "width", "height"]) assert.ok(Math.abs(start[field] - next[field]) < 1, field);
    await page.evaluate(() => {
      for (const a of window.moves) a.currentTime = a.effect.getTiming().duration * .36;
    });
    const mid = await face.boundingBox(), end = await last.boundingBox();
    assert.ok(mid.x > start.x && mid.x < end.x && mid.y < end.y);
    await snapshot("deal", 125);
    // The input target remains in its own slot and interrupts a deal immediately.
    await press(last);
    assert.equal(await last.getAttribute("aria-pressed"), "true");
    assert.equal(await face.evaluate(el => el.getAnimations().length), 0);
    await press(last);
    assert.deepEqual(await update({ hand: [...frame.hand.slice(0, 3), "final_spark"],
      version: frame.version + 1, next: "freeze", gold: 6 }), []); // refund
    assert.deepEqual(await update({ hand: ["freeze", ...frame.hand.slice(1)],
      version: frame.version + 1, next: "jinx", gold: 3, presentation: { ...history, baseline: true } }), []);
    assert.equal(await page.locator(".battle-controls").evaluate(el =>
      el.getAnimations({ subtree: true }).filter(a => a.id.startsWith("tray-")).length), 0);
    await update({ hand: [...frame.hand.slice(0, 3), "anivia"], lastCard: "anivia", next: "mirror", gold: 9 });
    const cap = await update({ gold: 10, presentation: history });
    assert.equal(cap.filter(id => id === "tray-gain").length, 1);
    await page.evaluate(() => window.moves.forEach(a => a.finish()));
    assert.deepEqual(await update({}), []);
    assert.equal(await meter.locator("[data-filled]").count(), 10);
    const trackBox = await meter.boundingBox();
    assert.ok(Math.abs(trackBox.x - tray.x - tray.width * 154 / 720) < 1);
    for (const area of [last, page.locator(".battle-next")]) {
      const name = await area.locator(".card-title").boundingBox();
      const coin = await area.locator(".coin-cost").boundingBox();
      assert.ok(name.y >= coin.y + coin.height, "Long names fit below the coin");
    }
    await snapshot("cap", 500);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
    assert.deepEqual(await update({ gold: 6, presentation: history }), []);
    assert.deepEqual(await update({ hand: ["mirror", ...frame.hand.slice(1)],
      version: frame.version + 1, next: "olaf", gold: 2 }), []);
    assert.equal(await cards.first().getAttribute("data-card"), "mirror");
    assert.equal(await meter.getAttribute("aria-valuenow"), "2");
    // Both views aim at the far-side corner. Only the snapped preview moves
    // to the centre. Submit the actual pointer for the host to validate.
    const world = (x, y) => me ? { x: map.width - x, y: map.height - y } : { x, y };
    const screen = (x, y) => ({ x: box.x + box.width * x / map.width, y: box.y + box.height * y / map.height });
    await page.evaluate(() => window.checkRuins = true);
    await update({ gold: 10, lastCard: "sun_disc", costs: [7, ...frame.costs.slice(1)],
      hand: [mobile ? "mirror" : "sun_disc", ...frame.hand.slice(1)], version: frame.version + 1,
      ruinedTowers: [{ id: 11, team: me, ...world(140, 1020) }, { id: 12, team: 1 - me, ...world(140, 260) }] });
    const count = plays.length;
    await grab(0);
    await moveTo(screen(220, 940));
    await state("invalid");
    await page.waitForFunction(() => window.ruinMask);
    assert.deepEqual(await page.evaluate(() => window.ruinMask), [true, true, true, false, true]);
    await letGo();
    assert.equal(plays.length, count);
    await grab(0);
    await moveTo(screen(100, 220));
    await state("legal");
    await page.waitForFunction(() => window.ghosts === 1 && window.rectangles.has("-60,-60,120,120"));
    await letGo();
    await cleared();
    assert.equal(plays.length, count + 1);
    const aim = world(100, 220);
    assert.ok(Math.hypot(plays.at(-1).x - aim.x, plays.at(-1).y - aim.y) < 4);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(
      mobile
        ? "Red touch aim, hand drag, tray cancellation and release passed"
        : "Desktop placement, hand drag, tray cancellation, spells and keyboard passed",
    );
  }
} finally {
  await browser.close();
}
