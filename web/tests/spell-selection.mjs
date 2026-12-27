// Check actual play admission, both private seats, release and an input-log replay.
import assert from "node:assert/strict";
import { act, api, launchLobby, observe, seat } from "./battle-lab.mjs";
const browser = await launchLobby();
const errors = [];
try {
  const pages = await Promise.all([false, true].map(touch => seat(browser, errors, touch)));
  const [blue, red] = pages;
  const room = await api(blue, "rooms", { kind: "friend", mode: "classic", map: "rift" });
  await api(red, "join", {code: room.code});
  const catalog = await api(blue, "battle/catalog");
  // Observe the actual icon, border pixels and screen position on both canvases.
  for (const page of pages) await page.addInitScript(paths => {
    window.notices = [];
    const pending = [];
    const original = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function(image, ...args) {
      original.call(this, image, ...args);
      if (!this.canvas.classList.contains("battle-overlay") || !image.src) return;
      const path = new URL(image.src).pathname;
      if (!paths.includes(path)) return;
      const { a, e: x, f: y } = this.getTransform();
      pending.push({ ctx: this, path, scale: a, x, y, alpha: this.globalAlpha, size: args[2] });
    };
    // The slim rim is painted on top of the art, so inspect the completed HUD.
    document.addEventListener("battle-render", ({ detail }) => {
      for (const { ctx, path, scale, x, y, alpha, size } of pending.splice(0)) {
        const [r, g, b] = ctx.getImageData(x + scale * 27.5, y, 1, 1).data;
        window.notices.push({
          path, x: x - detail.shakeX, y: y - detail.shakeY, tick: detail.tick,
          scale, alpha, size, rgb: [r, g, b], center: ctx.canvas.width / 2, half: ctx.canvas.height / 2,
        });
      }
    }, true);
  }, catalog.cards.flatMap(c => c.skills.map(s => s.image)));
  const cards = ["heal", "stellar_convergence", "melee_minion", "ranged_minion", "gold_ward", "target_dummy", "melee_minion_squad", "ranged_minion_squad"];
  const deck = { cards, skills: {} };
  for (const id of cards) deck.skills[id] = catalog.cards.find(c => c.id === id).skills[0].id;
  for (const page of pages) await act(page, room.id, "deck", {deck});
  await act(blue, room.id, "ready", {ready:true});
  const { matchId } = await act(red, room.id, "ready", {ready:true});
  const frames = pages.map(observe);
  await Promise.all(pages.map(p => p.goto("/play/matches/" + matchId + "?battleMetrics")));
  const cases = await Promise.all(pages.map(async (page, side) => {
    const log = frames[side], tap = el => side ? el.tap() : el.click();
    await page.waitForSelector(".battle-hand button:enabled");
    const until = async fn => {
      for (let n = 0; n < 400; n++) {
        if (log.length && fn(log.at(-1))) return log.at(-1);
        await page.waitForTimeout(50);
      }
      throw Error("time limit at " + JSON.stringify([side, log.at(-1)?.hand,log.at(-1)?.gold]));
    };
    const field = page.getByLabel("对战战场");
    const box = await field.boundingBox();
    for (let attempt = 0; attempt < 7; attempt++) {
      const f = await until(f => f.started && !f.pending.length && f.gold >= 4);
      const hand = f.spellOptions.findIndex(Boolean);
      const slot = hand >= 0 ? hand : f.costs.indexOf(Math.min(...f.costs));
      const button = page.locator(".battle-hand button").nth(slot);
      if (hand >= 0) {
        const spell = catalog.cards.find(c => c.id === f.hand[slot]);
        assert.equal(await button.locator(".hand-skill").getAttribute("src"), spell.skills[0].image);
        const toggle = page.locator('.spell-skill[data-hand="' + slot + '"]');
        await tap(toggle);
        await page.waitForSelector('.spell-skill[aria-pressed="true"]');
        if (!side) await tap(toggle);
        assert.equal(log.at(-1).version, f.version);
        assert.equal(log.at(-1).ack, f.ack);
        assert.equal(await button.locator(".coin-cost").innerText(), String(f.costs[slot] + side));
      } else await tap(button);
      const position = { x: box.width * (attempt % 2 ? .67 : .32), y: box.height * .65 };
      if (side) await field.tap({position}); else await field.click({position});
      // A click and the polling interval can span several host ticks. Read
      // the first frame acknowledging this command, never a later idle frame.
      // A rollback increments the hand version without accepting another play.
      await until(next => next.ack > f.ack);
      const at = log.findIndex(next => next.ack > f.ack);
      const accepted = log[at], prior = log[at - 1];
      assert.equal(accepted.ack, f.ack + 1);
      assert.equal(accepted.version, f.version + 1);
      if (hand < 0) continue;
      // A regeneration tick can coincide with an accepted play.
      const cost = f.costs[slot] + side;
      assert.ok([cost, cost - 1].includes(prior.gold - accepted.gold),
        JSON.stringify({ side, cost, prior: [prior.tick, prior.gold], accepted: [accepted.tick, accepted.gold] }));
      await until(next => next.spells.some(s => s.key === f.hand[slot] && s.team === side));
      const frame = log.find(next => next.spells.some(s => s.key === f.hand[slot] && s.team === side));
      const spell = frame.spells.find(s => s.key === f.hand[slot] && s.team === side);
      assert.equal(spell.enhanced, !!side);
      console.log("seat", side, spell.key, "enhanced", spell.enhanced, "gold", prior.gold, accepted.gold);
      return { frame, spell, skill: f.spellOptions[slot].skill };
    }
    throw Error("spell did not rotate into the hand");
  }));
  const enhanced = cases[1];
  const image = catalog.cards.find(c => c.id === enhanced.spell.key).skills.find(s => s.id === enhanced.skill).image;
  for (const [side, page] of pages.entries()) {
    const notice = [enhanced.spell.born, 1, enhanced.skill];
    await page.waitForFunction(() => window.notices.some(i => i.scale >= 1 && i.alpha === 1) &&
      window.notices.at(-1)?.y < window.notices[0]?.y);
    const icons = await page.evaluate(() => window.notices);
    assert.ok(icons.every(i => i.path === image && i.x === i.center && (i.y > i.half) === !!side));
    assert.ok(icons.at(-1).y < icons[0].y, "the image rises on both screens");
    const { map, units } = enhanced.frame;
    const nexus = units.find(u => u.kind === "nexus" && u.team === 1);
    const baseY = icons[0].half + (side ? -1 : 1) * (nexus.y - map.height / 2);
    for (const icon of icons) {
      const y = (icon.y - baseY) * map.projection;
      const progress = (icon.tick - notice[0]) / 24;
      const rise = (side ? 76 : 9) * (1 - (1 - progress) ** 3);
      assert.ok(Math.abs(y + rise + 29) < .01, "fixed launch point at the idle crystal centre");
      assert.equal(icon.size, 56);
      if (!side) assert.ok(y - 30 * icon.scale > -71, "enemy health stays legible");
    }
    assert.ok(icons.some(({ rgb: [r, , b] }) => side ? b > r + 75 : r > b + 75),
      "thin rim uses the viewer's team colour");
    const uses = frames[side].filter(f => f.skillUses?.length);
    assert.ok(uses.length > 0);
    for (const f of uses) assert.deepEqual(f.skillUses, [notice]);
  }
  // The live host durably checkpoints on commands and every second.
  const saved = 20 * Math.ceil(Math.max(...cases.map(c => c.frame.tick)) / 20);
  await blue.waitForFunction(t => Number(document.querySelector(".battle-input").dataset.tick) >= t, saved);
  const replay = [];
  blue.on("websocket", ws => {
    if (ws.url().includes("/recordings/")) ws.on("framereceived", ({payload}) => {
      const f = JSON.parse(payload);
      if (f.type === "frame") replay.push(f);
    });
  });
  await blue.goto("/play/recordings/" + matchId);
  await blue.waitForSelector(".battle-overlay");
  for (const {frame, spell} of cases) {
    const slider = blue.getByRole("slider", {name:"回放进度"});
    assert.ok(Number(await slider.getAttribute("max")) >= frame.tick);
    await slider.fill(String(frame.tick));
    await blue.waitForFunction(t => Number(document.querySelector(".battle-input").dataset.tick) === t, frame.tick);
    assert.deepEqual(replay.at(-1).spells.find(s => s.id === spell.id), spell);
    assert.deepEqual(replay.at(-1).skillUses, frame.skillUses);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
