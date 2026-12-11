// Check the host actually serving the workbench and the effects drawn from its snapshots.
import assert from "node:assert/strict";
import artScales from "../src/model-art-scales.json" with { type: "json" };
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const rules = JSON.parse(await readFile(new URL("../../content/battle_rules.json", import.meta.url)));
const minions = ["melee_minion", "ranged_minion", "siege_minion", "super_minion"];
const cards = Object.entries(rules).filter(([card, rule]) =>
  minions.includes(card) || rule.spawn_plan?.members?.some(member => minions.includes(member)));
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const Socket = WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        window.edit = command => this.send(JSON.stringify(command));
        this.addEventListener("message", ({ data }) => {
          const frame = JSON.parse(data);
          if (frame.type === "frame") window.frame = frame;
        });
      }
    };
    document.addEventListener("battle-render", ({ detail }) => {
      const capture = window.capture;
      if (!capture || frame.lab.epoch !== capture.epoch) return;
      for (const effect of detail.effects ?? []) {
        if (effect.key.startsWith("minion-birth/")) capture.births[effect.key] = effect;
        if (effect.key.startsWith("unit/") && capture.auras.includes(effect.system))
          capture.mounts[effect.key.split("/")[1]] = effect.system;
        if (effect.system === "baron/siege_hit") {
          const event = frame.presentation.events.find(e => effect.key === "hit/" + e.seq);
          if (event) capture.hit = { radius: event.fact.data.splash[1], scale: effect.scale };
        }
      }
    }, true);
  });
  const base = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
  await page.goto(base + "/play/workbench?animationTrace");
  await page.getByRole("button", { name: "场景与事件", exact: true }).click();
  await page.waitForFunction(() => window.frame?.units);

  for (const team of [0, 1]) {
    const auras = {
      melee_minion: "baron/body", super_minion: "baron/body",
      ranged_minion: team ? "baron/exalted_buf" : "baron/blue_ranged_glow",
      siege_minion: "baron/siege_glow",
    };
    for (const [card, rule] of cards) {
      const before = await page.evaluate(() => frame.lab.epoch);
      await page.evaluate(({ team, card }) => {
        window.capture = null;
        edit({ action: "clock", paused: true, speed: 1 });
        edit({ action: "scene", scene: "dummy", card, skill: card + ".hand-of-baron", team });
      }, { team, card });
      await page.waitForFunction(epoch => frame.lab.epoch > epoch, before);
      const { members, births } = await page.evaluate(({ team, auras }) => {
        window.capture = { epoch: frame.lab.epoch, auras: Object.values(auras), births: {}, mounts: {} };
        const members = frame.units.filter(u => u.team === team && u.kind in auras);
        const births = frame.effectPaths.filter(p => p.kind === "minion_birth");
        edit({ action: "clock", paused: false, speed: 1 });
        return { members, births };
      }, { team, auras });
      assert.deepEqual(members.map(u => u.kind).sort(), [...(rule.spawn_plan?.members ?? [card])].sort(), card);
      assert.equal(births.length, members.length, card);
      for (const unit of members) {
        const path = births.find(p => p.owner === unit.id);
        assert.deepEqual(path?.path, [{ x: unit.x, y: unit.y }], card);
        assert.equal(path.start, unit.deployStart);
      }
      await page.waitForFunction(n => Object.keys(capture.births).length === n, members.length);
      const rendered = await page.evaluate(() => capture.births);
      for (const unit of members) {
        const light = rendered["minion-birth/" + unit.id];
        assert.equal(light.system, team ? "minion/red_birth" : "minion/blue_birth");
        assert.ok(light.scale.every(v => Math.abs(v - artScales[unit.kind] * 40) < 1e-6));
      }
      await page.waitForFunction(() => frame.tick >= 29);
      await page.evaluate(() => edit({ action: "cast" }));
      await page.waitForFunction(ids => ids.every(id => capture.mounts[id]), members.map(u => u.id));
      const mounts = await page.evaluate(() => capture.mounts);
      for (const unit of members) assert.equal(mounts[unit.id], auras[unit.kind], card);
      if (members.some(u => u.kind === "siege_minion")) {
        await page.waitForFunction(() => window.capture.hit);
        const hit = await page.evaluate(() => capture.hit);
        assert.equal(hit.radius, 60, card + " live host radius");
        assert.deepEqual(hit.scale, [.3, .3, .3], card + " rendered impact");
      }
    }
  }
  console.log(cards.length + " single and formation cards passed for both teams on the running workbench.");
} finally {
  await browser.close();
}
