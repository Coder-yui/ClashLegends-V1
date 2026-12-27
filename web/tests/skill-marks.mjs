// Run against a disposable local lobby. Observe the actual overlay in both seats.
import assert from "node:assert/strict";
import { act, api, launchLobby, observe, seat } from "./battle-lab.mjs";

const browser = await launchLobby();
const errors = [];
try {
  const pages = await Promise.all([seat(browser, errors), seat(browser, errors, true)]);
  const [desktop, mobile] = pages;
  const room = await api(desktop, "rooms", {kind: "friend", mode: "classic", map: "rift"});
  await api(mobile, "join", {code: room.code});
  const catalog = await api(desktop, "battle/catalog");
  const casters = ["evolution_turret", "apex_turret"];
  const icons = [];
  for (const [side, page] of pages.entries()) {
    const first = [casters[side], "zap"];
    const cards = [...(side ? first.reverse() : first), "melee_minion", "ranged_minion",
      "melee_minion_squad", "ranged_minion_squad", "heal", "tidal_wave"];
    const skills = {};
    for (const id of cards) {
      const s = catalog.cards.find(c => c.id === id).skills[0];
      if (s) skills[id] = s.id;
      if (id === casters[side]) icons.push(s.image);
    }
    await act(page, room.id, "deck", {deck: {cards, skills}});
    await page.addInitScript(() => {
      const ctx = CanvasRenderingContext2D.prototype;
      const {clearRect, drawImage} = ctx;
      ctx.clearRect = function(...args) {
        if (this.canvas.matches(".battle-overlay")) window.marks = [];
        return clearRect.apply(this, args);
      };
      ctx.drawImage = function(image, ...args) {
        // Public cast notices are larger and appear over the crystal.
        if (this.canvas.matches(".battle-overlay") && image.src && args[2] === 17) {
          const {a, e, f} = this.getTransform();
          window.marks.push({image: new URL(image.src).pathname, x: e, y: f, scale: a, rim: this.strokeStyle});
        }
        return drawImage.call(this, image, ...args);
      };
    });
  }
  await act(desktop, room.id, "ready", {ready: true});
  const {matchId} = await act(mobile, room.id, "ready", {ready: true});
  const frames = pages.map(observe);
  await Promise.all(pages.map(p => p.goto("/play/matches/" + matchId)));
  const buttons = pages.map((p, side) => p.locator(".skill-slot").nth(side).locator("button[data-caster]"));
  // An opening turret can expire while the other seat cycles its whole deck.
  const inHand = pages.map(() => Promise.withResolvers());
  await Promise.all(pages.map(async (page, side) => {
    const hand = page.locator(".battle-hand button");
    const field = page.getByLabel("对战战场");
    await page.waitForSelector(".battle-hand button:enabled");
    const box = await field.boundingBox();
    const until = async predicate => {
      for (let i = 0; i < 800; i++) {
        const f = frames[side].at(-1);
        if (f && predicate(f)) return f;
        await page.waitForTimeout(50);
      }
      throw Error("Timeout waiting for " + predicate);
    };
    const card = casters[side];
    const slot = f => f.hand.includes(card) ? f.hand.indexOf(card) : f.costs.indexOf(Math.min(...f.costs));
    for (let i = 0; i < 5; i++) {
      const f = await until(f => f.started && !f.pending.length && f.gold >= f.costs[slot(f)]);
      const index = slot(f), deploy = f.hand[index] === card;
      if (deploy) {
        const icon = hand.nth(index).locator(".hand-skill");
        assert.equal(await icon.getAttribute("src"), icons[side]);
        assert.equal(await icon.evaluate(el => getComputedStyle(el).borderRadius), "50%");
        inHand[side].resolve();
        await inHand[1 - side].promise;
      }
      const position = {x: box.width * (deploy ? .36 : .7), y: box.height * (deploy ? .72 : .6)};
      if (side) { await hand.nth(index).tap(); await field.tap({position}); }
      else { await hand.nth(index).click(); await field.click({position}); }
      await until(g => g.version > f.version);
      if (deploy) break;
    }
    await page.waitForFunction(icon => window.marks?.some(m => m.image === icon && m.scale === 1), icons[side]);
    assert.ok(await buttons[side].isEnabled());
    const f = frames[side].at(-1);
    const unit = f.units.find(u => u.id === f.active[side].caster);
    const marks = await page.evaluate(() => window.marks);
    assert.deepEqual(marks.map(m => m.image), [icons[side]]);
    const overlay = await page.locator(".battle-overlay").evaluate(c => [c.width, c.height]);
    const x = (overlay[0] - f.map.width) / 2 + (side ? f.map.width - unit.x : unit.x);
    const y = (overlay[1] - f.map.height) / 2 + (side ? f.map.height - unit.y : unit.y);
    assert.ok(marks[0].x > x && marks[0].x < x + 90 && marks[0].y < y);
    console.log(card, side, unit.id, f.tick, marks);
  }));
  await buttons[0].hover();
  await desktop.waitForFunction(() => window.marks[0]?.rim === "#9ee6ff");
  await desktop.mouse.move(10, 10);
  await desktop.waitForFunction(() => window.marks[0]?.rim === "#ffda7b");
  await desktop.keyboard.press("Tab");
  await buttons[0].focus();
  await desktop.waitForFunction(() => window.marks[0]?.rim === "#9ee6ff");
  await buttons[0].blur();
  await desktop.waitForFunction(() => window.marks[0]?.rim === "#ffda7b");
  for (const [i, page] of pages.entries()) {
    assert.deepEqual(await page.evaluate(() => window.marks.map(m => m.image)), [icons[i]]);
    if (process.env.SKILL_MARK_OUTPUT)
      await page.screenshot({path: process.env.SKILL_MARK_OUTPUT + "/seat-" + i + ".png"});
  }
  await Promise.all([buttons[0].click(), buttons[1].tap()]);
  await Promise.all(pages.map(p => p.waitForFunction(() => window.marks.length === 0)));
  await desktop.waitForFunction(icon => window.marks.some(m => m.image === icon), icons[0]);
  assert.ok(await buttons[0].isEnabled());
  // The laser can be ready again if the turret has already fired it.
  assert.deepEqual(await mobile.evaluate(() => window.marks.map(m => m.image)),
    await buttons[1].isEnabled() ? [icons[1]] : []);
  assert.deepEqual(errors, []);
  console.log("Seat privacy, hover, desktop cast, touch cast and cooldown recovery passed.");
} finally {
  await browser.close();
}
