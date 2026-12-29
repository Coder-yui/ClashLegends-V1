// Exercise accepted controls, held action poses and HUD marks on the actual workbench.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  if (process.env.RESISTANCE_CAPTURE) await page.exposeFunction("captureNotice", kind =>
    page.locator(".wb-arena").screenshot({path:process.env.RESISTANCE_CAPTURE + "/" + kind + ".png"}));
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
    const stroke = context.stroke, clear = context.clearRect, fill = context.fillText;
    const labels = ["减速免疫", "控制免疫", "闪避", "不可阻挡", "未命中"];
    window.combatNotices = [];
    context.fillText = function (text, ...args) {
      if (this.canvas.matches(".battle-overlay") && labels.includes(text)) {
        const { e, f } = this.getTransform();
        window.combatNotices.push({ text, x: e, y: f, alpha: this.globalAlpha });
      }
      return fill.call(this, text, ...args);
    };
    context.clearRect = function (...args) {
      if (this.canvas.matches(".battle-overlay")) {
        marks.clear();
        window.combatNotices = [];
      }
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
      if (!condition) throw Error(message + " at " + window.frame.tick + (pose() ? " " + JSON.stringify(pose()) : ""));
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
    // Trigger actual rejections on the paused host. The text follows the moving
    // body and the original contact tick, independent of the player's wall clock.
    const resistance = async (card, kind, text, capture = kind) => {
      const id = unit(card).id;
      const cue = window.frame.impactTails?.find(e => e.fact.kind === "resisted" &&
        e.fact.data.target === id && e.fact.data.resistance === kind);
      check(cue?.tick === window.frame.tick, "missing retained " + kind);
      await untilPaint(() => window.combatNotices.length === 1 && window.combatNotices[0].text === text);
      const label = window.combatNotices[0];
      check(label.alpha === 1 && Math.abs(label.x - (160 + unit(card).x)) < .01 &&
        label.y < 160 + unit(card).y, "expected model centre for " + kind);
      await window.captureNotice?.(capture);
      return label;
    };
    async function untilPaint(test) {
      for (let i = 0; i < 120 && !test(); i++) await raf();
      check(test(), "unexpected text " + JSON.stringify(window.combatNotices));
    }
    await send({action:"scene", scene:"dummy", card:"ashe", team:0});
    await apply("blind");
    check(!window.combatNotices.length && unit("ashe").visual?.blind, "blind grant should only mark the status");
    await until(() => window.frame.impactTails?.some(e => e.fact.kind === "missed"), 80);
    const [miss, ...extra] = window.frame.impactTails.filter(e => e.fact.kind === "missed");
    check(!extra.length && miss.tick === window.frame.tick && miss.fact.data.source === unit("ashe").id &&
      miss.fact.data.target === unit("training_dummy").id && !unit("ashe").visual?.blind &&
      !window.frame.shots.some(s => s.owner === unit("ashe").id), "expected one miss and no projectile");
    await untilPaint(() => window.combatNotices.length === 1 && window.combatNotices[0].text === "未命中");
    const mark = window.combatNotices[0];
    check(mark.alpha === 1 && Math.abs(mark.x - unit("ashe").x - 160) < .01 &&
      mark.y < unit("ashe").y + 160 && mark.y > unit("training_dummy").y + 160, "miss belongs to the attacker");
    await window.captureNotice?.("missed");
    await until(() => window.frame.tick === miss.tick + 16);
    check(!window.combatNotices.length, "miss did not expire");
    await send({action:"clear"});
    await send({action:"deploy", card:"masteryi", skill:"masteryi.highlander", team:0, x:140, y:830});
    await until(() => unit("masteryi")?.visual?.walked);
    await send({action:"cast"});
    check(!window.combatNotices.length, "granting immunity emitted a label");
    await apply("moveSlow");
    const startLabel = await resistance("masteryi", "slowImmunity", "减速免疫");
    const contactTick = window.frame.tick;
    await until(() => window.frame.tick === contactTick + 13);
    const faded = window.combatNotices[0];
    check(Math.abs(faded.alpha - .5) < .001 && faded.y < startLabel.y, "fade or movement lost");
    await until(() => window.frame.tick === contactTick + 16);
    check(!window.combatNotices.length, "expired text");
    await apply("attackSlow");
    await untilPaint(() => window.combatNotices.length === 1);
    await apply("stasis");
    await untilPaint(() => !window.combatNotices.length);
    await send({action:"scene", scene:"dummy", card:"olaf", skill:"olaf.ragnarok", team:1});
    await until(() => unit("olaf")?.readyTick < window.frame.tick);
    await apply("stun");
    await send({action:"cast"});
    check(!window.combatNotices.length, "cleansing emitted a label");
    await apply("freeze");
    await resistance("olaf", "controlImmunity", "控制免疫");
    await send({action:"clear"});
    await send({action:"deploy", card:"ashe", team:1, x:380, y:740});
    await send({action:"deploy", card:"jax", skill:"jax.counter-strike", team:0, x:380, y:860});
    await until(() => unit("jax")?.readyTick < window.frame.tick);
    await send({action:"cast"});
    check(!window.combatNotices.length, "starting counter strike emitted a label");
    await until(() => window.frame.impactTails?.some(e => e.fact.kind === "resisted"), 40);
    await resistance("jax", "dodge", "闪避");
    await send({action:"clear"});
    await send({action:"deploy", card:"training_dummy", team:1, x:380, y:740});
    await send({action:"deploy", card:"rift_herald", team:0, x:380, y:940});
    await until(() => unit("rift_herald")?.inFlight);
    await apply("moveSlow");
    check(!window.combatNotices.length, "rush suppression emitted a label");
    await apply("stun");
    await resistance("rift_herald", "unstoppable", "不可阻挡");
    await step();
    await apply("freeze");
    await untilPaint(() => window.combatNotices.length === 1 && window.combatNotices[0].text === "不可阻挡");
    await send({action:"kill", id:unit("rift_herald").id});
    await untilPaint(() => !window.combatNotices.length);
    // Spell4 fills the one-second action lock at a single constant speed.
    await send({ action:"scene", scene:"dummy", card:"anivia", skill:"anivia.glacial-storm", team:1 });
    await until(() => unit("anivia")?.readyTick < window.frame.tick);
    const bird = unit("anivia").id;
    const stormStart = (await send({ action:"cast" })).tick;
    const birdPose = () => window.paint.actions.find(a => a.id === bird);
    await untilPaint(() => birdPose()?.clip === "Spell4" && hasFx("anivia/storm_red") && hasFx("anivia/storm_hit"));
    for (const age of [0, 1, 5, 10, 16, 19]) {
      await until(() => window.frame.tick === stormStart + age);
      check(!hasFx("anivia/storm"), "allied storm under enemy rim");
      check(birdPose()?.clip === "Spell4" && Math.abs(birdPose().time - birdPose().clipDuration * age / 20) < .00001, "Spell4 playback");
    }
    await step();
    check(birdPose()?.clip.startsWith("Attack") && birdPose().motionStart === stormStart + 20 &&
      hasFx("anivia/storm_red"), "attack after Spell4 lock");
    // Immediate release survives even a same-step change of form.
    for (const release of [false, true]) {
      await send({ action:"scene", scene:"dummy", card:"anivia", skill:"anivia.glacial-storm", team:0 });
      await until(() => unit("anivia")?.readyTick < window.frame.tick);
      const id = unit("anivia").id;
      const storm = () => window.frame.areas.some(a => a.effect === "frost_storm");
      if (release) {
        const cast = await send({ action:"cast" });
        check(storm() && cast.areas[0].born === cast.tick, "instant storm");
        await untilPaint(() => hasFx("anivia/storm"));
      }
      const born = (await send({ action:"kill", id })).tick;
      check(unit("anivia_egg")?.id === id && unit("anivia_egg").hp === 165, "egg identity");
      await untilPaint(() => hasFx("anivia/egg_timer"));
      await apply("freeze");
      await resistance("anivia_egg", "unstoppable", "不可阻挡", release ? "egg-storm" : "egg-no-cast");
      check(!unit("anivia_egg").controls.includes("Freeze"), "frozen revival");
      await step();
      check(storm() === release && hasFx("anivia/storm") === release, "storm followed the egg");
      if (release) {
        await send({ action:"kill", id });
        await until(() => window.frame.tick === born + 45);
        check(!hasFx("anivia/egg_timer") && !hasFx("anivia/rebirth") && hasFx("anivia/storm_full"), "shatter / maximum");
        await until(() => window.frame.tick === born + 89);
        check(!unit("anivia_egg") && storm() && hasFx("anivia/storm"), "shatter cancelled the storm");
        check(!hasFx("anivia/storm_red"), "enemy storm under allied rim");
        await step();
        check(!storm() && hasFx("anivia/storm"), "wind outlives the damaging zone");
        await until(() => window.frame.tick === born + 110);
        check(!hasFx("anivia/storm"), "expired storm");
      } else {
        await until(() => window.frame.tick === born + 59);
        await apply("stasis");
        await resistance("anivia_egg", "unstoppable", "不可阻挡", "egg-last-tick");
        await step();
        check(!hasFx("anivia/egg_timer") && hasFx("anivia/rebirth"), "hatch handoff");
        await apply("stun");
        check(unit("anivia")?.id === id && unit("anivia").controls.includes("Stun"), "hatch protection leaked");
      }
    }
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
    await until(() => !hasFx("status/move_slow"), 50);
    await apply("stasis");
    await step();
    check(!hasFx("status/move_haste"), "stasis retained wind");
    // A field already attached to its owner has its own clock. It survives
    // the interrupted cast pose, and stasis hides only its current samples.
    await send({ action: "scene", scene: "dummy", card: "hecarim", skill: "hecarim.spirit-of-dread", team: 0 });
    await until(() => unit("hecarim")?.readyTick < window.frame.tick);
    await send({ action: "cast" });
    const fieldStart = unit("hecarim").castStart;
    const field = () => window.paint.effects.find(f => f.system === "hecarim/aoe" && f.cutoff == null);
    const layer = () => window.frame.soundLayers?.find(s => s.kind === "hecarim" && s.phase === "active_buff:sustain");
    const liveField = () => hasFx("hecarim/aoe") && field()?.start === fieldStart && layer()?.key === fieldStart;
    await until(liveField, 15);
    await apply("freeze");
    await step();
    check(liveField(), "freeze cancelled the field");
    await apply("stasis");
    await step();
    check(!hasFx("hecarim/aoe") && !layer(), "stasis retained the field or its sound");
    await until(liveField, 28);
    await until(() => window.frame.tick === fieldStart + 79);
    check(liveField(), "field lost its original clock");
    await step();
    check(!field() && !layer(), "expired field restarted");
    // Pause with a live missile, then put its original target in stasis
    // without advancing the simulation. Observe both host and WebGL state.
    const projectileSamples = [];
    for (const [card, homing] of [["ashe", true], ["ziggs", false]]) {
      await send({ action: "clear" });
      await send({ action: "deploy", card, team: 0, x: 380, y: 900 });
      await send({ action: "deploy", card: "training_unit_dummy", team: 1, x: 380, y: 705 });
      const drawn = id => window.paint.effects.find(f => f.key === "shot/" + id);
      const shot = () => window.frame.shots.find(s => s.sourceKind === card &&
        (homing ? drawn(s.id)?.shotLayers?.includes("icearrow1") : !!drawn(s.id)));
      await until(() => !!shot());
      const { id } = shot();
      const flying = drawn(id);
      const before = window.frame.tick;
      await apply("stasis");
      check(window.frame.tick === before, "control advanced the paused simulation");
      check(window.frame.shots.some(s => s.id === id) === !homing, "wrong flight lifetime");
      // A projectile emitter also owns loose dust and wind particles. Check
      // the visible arrow and its two attached glows independently of the tail.
      for (let i = 0; i < 12 && homing && drawn(id) && drawn(id).cutoff == null; i++) await raf();
      const after = drawn(id);
      projectileSamples.push({card, tick: before, before: flying.shotLayers, after: after?.shotLayers, cutoff: after?.cutoff});
      if (homing) {
        check(!after || (after.cutoff != null && after.position.join() === flying.position.join() &&
          after.shotLayers.every(name => ["frellines", "WindTunnel", "WindTunnel1", "Dust"].includes(name))),
          "lost missile retained its body, glows or movement " + JSON.stringify(after));
        check(window.frame.presentation.events.some(e => e.fact.kind === "projectileLost" && e.fact.data === id),
          "missing projectile loss event");
        check(!window.frame.presentation.events.some(e => e.fact.kind === "projectileHit" && e.fact.data.projectile === id),
          "lost missile produced a hit");
        await until(() => !drawn(id), 12);
        check(!hasFx("ashe/hit"), "lost missile created an impact during tail decay");
      } else {
        check(after && after.cutoff == null, "ground shot disappeared");
      }
    }
    // Heal the damaged Garen while Ashe is still firing. The area flash and
    // old footprints are independent of the cross and hit attached to Garen.
    await send({ action: "scene", scene: "duel", card: "ashe", team: 0 });
    await until(() => window.frame.tick === 37);
    const victim = unit("garen");
    check(victim.hp < victim.maxHp, "expected a damaged receiver");
    await send({ action: "deploy", card: "heal", skill: "heal.overheal", team: 1, x: victim.x, y: victim.y });
    await send({ action: "select", id: victim.id });
    await until(() => hasFx("heal/restoration") && hasFx("ashe/hit"), 65);
    const healedAt = unit("garen").visual.healPulseStart;
    await apply("stasis");
    await step();
    check(hasFx("stasis/native/body") && !hasFx("heal/restoration") && !hasFx("ashe/hit") &&
      !window.hasMark("#ffe189"), "gold retained the heal, attached impact or focus ring");
    await until(() => hasFx("heal/impact_red"), 6);
    check(hasFx("status/move_slow") && !hasFx("heal/restoration"), "area flash or detached wake lost");
    await until(() => !unit("garen").controls.includes("Stasis"));
    check(window.frame.tick > healedAt + 16 && !hasFx("heal/restoration") &&
      window.hasMark("#ffe189"), "thaw replayed a spent heal or lost selection");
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
    return { punch, projectileSamples, hasteCues: window.hasteCues.size, frozenClip: captured.clip, frozenTime: captured.time, hasteEnd: end, restoredAt };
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
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
