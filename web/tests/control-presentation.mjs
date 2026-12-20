// Exercise accepted controls, held action poses and HUD marks on the actual workbench.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    const Socket = WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        let pending;
        window.edit = cmd => new Promise((resolve, reject) => {
          pending = { resolve, reject };
          this.send(JSON.stringify(cmd));
        });
        this.addEventListener("message", ({ data }) => {
          const f = JSON.parse(data);
          if (f.type === "error") pending?.reject(Error(f.message));
          if (f.type !== "frame") return;
          if (f.lab.epoch !== window.frame?.lab.epoch) window.hasteCues = new Set();
          for (const event of f.presentation.events) {
            if (event.sounds?.some(s => s.kind === "jinx" && s.phase === "structure_haste:start"))
              window.hasteCues.add(event.seq);
          }
          window.frame = f;
          pending?.resolve(f);
          pending = undefined;
        });
      }
    };
    const marks = new Set();
    const context = CanvasRenderingContext2D.prototype;
    const stroke = context.stroke, clear = context.clearRect;
    context.clearRect = function (...args) {
      if (this.canvas.matches(".battle-overlay")) marks.clear();
      return clear.apply(this, args);
    };
    context.stroke = function (...args) {
      if (this.canvas.matches(".battle-overlay")) marks.add(this.strokeStyle);
      return stroke.apply(this, args);
    };
    window.hasMark = color => marks.has(color);
    document.addEventListener("battle-render", e => { window.paint = e.detail; }, true);
  });
  await page.goto((process.env.LOBBY_URL ?? "http://127.0.0.1:4317") + "/play/workbench?animationTrace");
  await page.getByRole("button", { name: "暂停战斗" }).click();
  await page.waitForFunction(() => window.frame?.lab.paused);
  const report = await page.evaluate(async () => {
    const raf = () => new Promise(requestAnimationFrame);
    const send = async cmd => {
      const f = await window.edit(cmd);
      for (let i = 0; i < 240 && window.paint?.tick !== f.tick; i++) await raf();
      await raf();
      return f;
    };
    const step = () => send({ action: "step" });
    const unit = kind => window.frame.units.find(u => u.kind === kind);
    const hasFx = system => window.paint.effects.some(f => f.system === system && f.particles > 0);
    const pose = () => window.paint.actions.find(a => a.id === unit("sett")?.id);
    const apply = kind => send({ action: "control", kind });
    const check = (condition, message) => {
      if (!condition) throw Error(message + " at " + window.frame.tick + " " + JSON.stringify(pose()));
    };
    const until = async (predicate, limit = 200) => {
      for (let i = 0; !predicate() && i < limit; i++) await step();
      check(predicate(), "condition timed out: " + predicate);
    };
    // Read the rendered model canvas before WebGL clears its drawing buffer.
    const pixels = () => new Promise(resolve => document.addEventListener("battle-render", () => {
      const canvas = document.querySelector(".battle-models");
      const gl = canvas.getContext("webgl2");
      const rgba = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      resolve(rgba);
    }, { capture: true, once: true }));
    const recolored = (before, after, gold) => {
      let count = 0;
      for (let i = 0; i < after.length; i += 4) {
        const r = after[i], g = after[i + 1], b = after[i + 2];
        if ((gold ? r > g && g > b + 35 : b > r + 25 && g > r + 15) &&
          Math.max(Math.abs(before[i] - r), Math.abs(before[i + 2] - b)) > 30) count++;
      }
      return count;
    };
    const scene = () => send({ action: "scene", scene: "dummy", card: "sett", skill: "sett.haymaker", team: 0 });
    await scene();
    await until(() => unit("sett")?.readyTick < window.frame.tick && pose());
    await send({ action: "cast" });
    const start = unit("sett").castStart;
    await until(() => window.frame.tick === start + 8);
    const punch = pose().clip;
    await apply("stun");
    await until(() => window.frame.tick === start + 16);
    check(unit("sett").skill === "sett.haymaker" && window.hasMark("#d19aff"), "stun did not coexist with punch");
    check(hasFx("sett/min") || hasFx("sett/max") || window.frame.presentation.events.some(e => e.fact.kind === "skillImpact"), "missing impact");
    await until(() => window.frame.tick === start + 28);
    check(window.hasMark("#d19aff") && !unit("sett").skill, "remaining stun");
    await scene();
    await until(() => unit("sett")?.readyTick < window.frame.tick && pose());
    await send({ action: "cast" });
    const second = unit("sett").castStart;
    await until(() => window.frame.tick === second + 8);
    await apply("attackSlow");
    await apply("blind");
    const originalPixels = await pixels();
    await apply("freeze");
    const frozenPixels = await pixels();
    check(recolored(originalPixels, frozenPixels, false) > 25, "frost missing on the paused application frame");
    await step();
    const captured = pose();
    check(hasFx("status/attack_slow") && window.hasMark("#ff687f") && !hasFx("freeze/body"), "missing debuff marks or obsolete full-body frost");
    await apply("stasis");
    const goldPixels = await pixels();
    check(recolored(frozenPixels, goldPixels, true) > 25, "gold missing on the paused application frame");
    // Identify the held body by its gold transition. Compare the warmest and
    // coolest quarters before/after icing, allowing both to shift toward blue.
    const body = [];
    let chilled = 0;
    for (let i = 0; i < goldPixels.length; i += 4) {
      const r = goldPixels[i], g = goldPixels[i + 1], b = goldPixels[i + 2];
      if (r <= g || g <= b + 30 || r <= originalPixels[i] + 35) continue;
      body.push([originalPixels[i] - originalPixels[i + 2], frozenPixels[i] - frozenPixels[i + 2]]);
      if (frozenPixels[i + 2] - originalPixels[i + 2] > 22) chilled++;
    }
    check(body.length > 25 && chilled > body.length * 0.7, "frost did not cover the body " + chilled + "/" + body.length);
    body.sort((a, b) => a[0] - b[0]);
    const quarter = Math.floor(body.length / 4);
    let originalContrast = 0, frozenContrast = 0;
    for (let i = 0; i < quarter; i++) {
      const cool = body[i], warm = body[body.length - 1 - i];
      originalContrast += warm[0] - cool[0];
      frozenContrast += warm[1] - cool[1];
    }
    check(originalContrast > 25 * quarter && frozenContrast > originalContrast * 0.4,
      "frost erased the contrast between warm and cool materials " + frozenContrast + "/" + originalContrast);
    await step();
    check(hasFx("stasis/native/body") && !hasFx("freeze/body") && !hasFx("status/attack_slow") && !window.hasMark("#ff687f"), "gold must mask attached marks");
    check(pose().clip === captured.clip && pose().time === captured.time && !unit("sett").skill, "pose advanced or cast survived");
    const stasisStart = unit("sett").visual.controlStarts.Stasis;
    await until(() => window.frame.tick === stasisStart + 15);
    await apply("stasis");
    await until(() => window.frame.tick === stasisStart + 23);
    const late = await pixels();
    await until(() => window.frame.tick === stasisStart + 30);
    const later = await pixels();
    let brightening = 0, darkening = 0;
    for (let i = 0; i < late.length; i += 4) {
      if (goldPixels[i] <= originalPixels[i] + 35 || late[i] <= late[i + 1] ||
          late[i + 1] <= late[i + 2] + 30 || later[i] <= later[i + 2] + 30) continue;
      const delta = later[i + 1] - late[i + 1];
      if (delta > 14) brightening++;
      if (delta < -14) darkening++;
    }
    check(unit("sett").visual.controlStarts.Stasis === stasisStart && pose().time === captured.time,
      "refresh restarted stasis or advanced the held pose");
    check(Math.min(brightening, darkening) > 3 && window.paint.effects.find(f => f.system === "stasis/native/body")?.particles === 1,
      "expected simultaneous light and dark regions in the single gold layer " + brightening + "/" + darkening);
    await until(() => !unit("sett").controls.includes("Stasis"));
    check(window.hasMark("#ff687f") && !hasFx("status/attack_slow") && !hasFx("sett/warning"), "blind should return, cancelled warning should not");
    // A chase, a refresh and a forced stop on real simulation steps.
    await send({ action:"clear" });
    await send({ action:"deploy", card:"sett", team:0, x:140, y:830 });
    await until(() => unit("sett")?.visual?.walked);
    await apply("moveSlow");
    check(!hasFx("status/move_slow"), "new slow invented a path");
    await until(() => hasFx("status/move_slow"), 4);
    const slow = window.paint.effects.find(f => f.system === "status/move_slow");
    await apply("moveSlow");
    check(window.paint.effects.find(f => f.system === "status/move_slow")?.start === slow.start, "refresh broke path");
    for (let i = 0; i < 10; i++) await step();
    const wake = () => window.paint.effects.find(f => f.key === slow.key);
    const contact = wake().position.join();
    await apply("root");
    await step();
    check(wake()?.cutoff != null && wake().position.join() === contact, "stopped footprint missing");
    const lastBirth = wake().cutoff;
    for (let i = 0; i < 6; i++) await step();
    check(wake()?.cutoff === lastBirth && wake().position.join() === contact, "rooted unit emitted a new trace");
    await until(() => unit("sett")?.visual?.walked);
    await apply("moveHaste");
    await step();
    check(unit("sett").movementRate === 1500 && hasFx("status/move_haste") &&
      !hasFx("tidal_wave/haste") && !window.paint.effects.some(f => f.system === "status/move_slow" && f.cutoff == null),
      "generic haste must be independent of tidal wave");
    await until(() => !hasFx("status/move_slow"), 42);
    await apply("stasis");
    await step();
    check(!hasFx("status/move_haste"), "stasis retained wind");
    // Pause with a live missile, then put its original target in stasis
    // without advancing the simulation. Observe both host and WebGL state.
    for (const [card, homing] of [["ashe", true], ["ziggs", false]]) {
      await send({ action: "clear" });
      await send({ action: "deploy", card, team: 0, x: 380, y: 900 });
      await send({ action: "deploy", card: "training_unit_dummy", team: 1, x: 380, y: 705 });
      const shot = () => window.frame.shots.find(s => s.sourceKind === card &&
        window.paint.effects.some(f => f.key === "shot/" + s.id));
      await until(() => !!shot());
      const { id } = shot();
      const before = window.frame.tick;
      await apply("stasis");
      check(window.frame.tick === before, "control advanced the paused simulation");
      check(window.frame.shots.some(s => s.id === id) === !homing, "wrong flight lifetime");
      for (let i = 0; i < 12 && homing && window.paint.effects.some(f => f.key === "shot/" + id); i++) await raf();
      check(window.paint.effects.some(f => f.key === "shot/" + id) === !homing, "wrong missile visibility");
      if (homing) {
        check(window.frame.presentation.events.some(e => e.fact.kind === "projectileLost" && e.fact.data === id),
          "missing projectile loss event");
        check(!window.frame.presentation.events.some(e => e.fact.kind === "projectileHit" && e.fact.data.projectile === id),
          "lost missile produced a hit");
      }
    }
    await send({ action: "clear" });
    await send({ action: "deploy", card: "demacian_standard", team: 1, x: 380, y: 740 });
    await send({ action: "deploy", card: "jinx", team: 0, x: 380, y: 880 });
    await until(() => hasFx("jinx/passive_buff") && unit("jinx").visual?.structureHaste);
    check(!hasFx("status/move_haste"), "generic wind doubled Jinx's existing speed lines");
    const end = unit("jinx").visual.structureHaste[1];
    check(window.hasteCues.size === 1, "missing initial haste sound");
    await until(() => window.frame.tick >= end - 60);
    await apply("stasis");
    // The lab button applies one second. Refresh before expiry to hold the gold
    // surface across two seconds without restarting the status or the pose.
    await until(() => window.frame.tick >= end - 41);
    await apply("stasis");
    await until(() => window.frame.tick >= end - 25);
    check(!hasFx("jinx/passive_buff") && hasFx("stasis/native/body"), "streaks continued during stasis");
    await until(() => hasFx("jinx/passive_buff"), 12);
    check(unit("jinx").visual.structureHaste[1] === end && !hasFx("jinx/passive_on_kill"), "haste was retriggered");
    const restoredAt = window.frame.tick;
    await until(() => window.frame.tick >= end);
    check(!unit("jinx").visual?.structureHaste && !hasFx("jinx/passive_on_kill"), "expired haste");
    check(window.hasteCues.size === 1, "thaw replayed the haste sound");
    return { punch, hasteCues: window.hasteCues.size, frozenClip: captured.clip, frozenTime: captured.time, hasteEnd: end, restoredAt };
  });
  const picker = page.getByRole("combobox", { name: "控制效果" });
  await picker.click();
  await picker.press("End");
  await picker.press("Enter");
  assert.match(await picker.innerText(), /攻击减速/);
  await picker.click();
  await page.getByRole("option", { name: "致盲" }).click();
  await page.getByRole("button", { name: "施加 1 次" }).click();
  await page.waitForFunction(() => window.frame.units.some(u => u.kind === "jinx" && u.visual?.blind));
  assert.deepEqual(errors, []);
  console.log(report);
} finally {
  await browser.close();
}
