// Use live workbench frames so layer ownership, preload, event order and actual draws agree.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 854 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    // A loop spans both WEMs. Check the actual Web Audio boundary and scheduled stop.
    const { start, stop } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop && window.beds) {
        const samples = Math.round((this.loopEnd - this.loopStart) * 44100);
        if (samples === 168776) {
          this.bed = { samples };
          beds.push(this.bed);
        }
      }
      // The entire active cast is a single one-shot, never limited by shield duration.
      if (Math.round(args[2] * 44100) === 102074 && window.casts) {
        this.cast = {};
        casts.push(this.cast);
      }
      return start.apply(this, args);
    };
    AudioBufferSourceNode.prototype.stop = function (when) {
      if (this.bed) this.bed.fade = when - this.context.currentTime;
      if (this.cast) this.cast.stopped = true;
      return stop.call(this, when);
    };
    const WS = WebSocket;
    window.WebSocket = class extends WS {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        window.edit = (command) => this.send(JSON.stringify(command));
        this.addEventListener("message", ({ data }) => {
          const msg = JSON.parse(data);
          if (msg.type === "error") console.error(msg.message);
          if (msg.type !== "frame") return;
          if (msg.lab.epoch !== window.frame?.lab.epoch) {
            window.fx = {};
            window.sounds = [];
            window.beds = [];
            window.casts = [];
            window.shown = -1;
          }
          window.frame = msg;
        });
      }
    };
    document.addEventListener(
      "battle-render",
      ({ detail }) => {
        window.shown = detail.tick;
        for (const e of detail.effects ?? [])
          if (e.system.startsWith("sun_disc/") || e.system === "locket")
            fx[e.system] ??= [
              detail.tick,
              e.start,
              e.scale[0],
              e.particles,
              e.position,
            ];
      },
      true,
    );
    document.addEventListener(
      "battle-audio",
      ({ detail: e }) => {
        if (e.sound?.kind === "sun_disc")
          sounds.push([
            e.action,
            e.sound.phase,
            e.sound.owner,
            e.tick,
            e.clip,
            e.reason,
            e.shown,
          ]);
      },
      true,
    );
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.goto(
    (process.env.LOBBY_URL ?? "http://127.0.0.1:4317") +
      "/play/workbench?animationTrace&model=sun_disc",
  );
  await page.getByRole("button", { name: "场景与事件", exact: true }).click();
  await page.waitForFunction(() => window.frame?.units);
  const send = (command) => page.evaluate((c) => edit(c), command);
  const deploy = (card, team, x, y) =>
    send({
      action: "deploy",
      card,
      team,
      x,
      y,
      skill: card === "sun_disc" ? "sun_disc.solar-aegis" : null,
    });
  for (const team of [0, 1]) {
    const epoch = await page.evaluate(() => frame.lab.epoch);
    await send({ action: "clear" });
    await page.waitForFunction((old) => frame.lab.epoch > old, epoch);
    const y = team ? 460 : 820;
    await deploy("training_unit_dummy", team, 220, y);
    await deploy("training_unit_dummy", team, 500, y);
    await deploy("training_dummy", team, 380, y + (team ? -120 : 120));
    await deploy("training_dummy", 1 - team, 380, y + (team ? 100 : -100));
    // Let the new scene establish its live audio cursor before sending the first cue.
    await page.waitForFunction(() => window.shown >= 6 && frame.tick >= 6);
    await deploy("sun_disc", team, 380, y);
    await page.waitForFunction(
      () =>
        frame.units.some(
          (u) => u.kind === "sun_disc" && frame.tick >= u.readyTick + 14,
        ),
      null,
      { timeout: 8000 },
    );
    const disc = await page.evaluate(() =>
      frame.units.find((u) => u.kind === "sun_disc"),
    );
    assert.equal(disc.radius, 50);
    await send({ action: "cast" });
    await page.waitForFunction(
      () => frame.units.some((u) => u.visual?.solarAegis),
      null,
      { timeout: 3000 },
    );
    const units = await page.evaluate(() =>
      frame.units.map((u) => [u.id, u.kind, u.visual?.solarAegis, u.shield]),
    );
    const targets = units.filter((u) => u[2]);
    assert.deepEqual(
      targets.map((u) => u[1]),
      ["training_unit_dummy", "training_unit_dummy"],
    );
    assert.ok(targets.every((u) => u[2][1] === disc.id && u[3] === 180));
    const start = targets[0][2][0];
    await page.waitForFunction((t) => frame.tick >= t + 4, start);
    if (process.env.DISC_CAPTURE)
      await page.screenshot({
        path: process.env.DISC_CAPTURE + "/shield-" + team + ".png",
      });
    await deploy("explosive_cask", 1 - team, 220, y);
    await page.waitForFunction((t) => frame.tick >= t + 48, start);
    await send({ action: "select", id: disc.id });
    await send({ action: "kill", id: disc.id });
    await page.waitForFunction((t) => frame.tick >= t + 132, start);
    const record = await page.evaluate(() => ({ fx, sounds, beds, casts }));
    if (process.env.DISC_CAPTURE)
      console.log(JSON.stringify({ team, start, ...record, errors }));
    for (const key of [
      "spawn",
      "cast",
      "bolt",
      "hit",
      "death",
      "shield",
      "pop",
    ]) {
      const info = record.fx["sun_disc/" + key];
      assert.ok(info && info[3] > 0, key);
      assert.ok(Math.abs(info[2] - 0.4) < 1e-6, key);
    }
    assert.equal(record.fx.locket[1], start);
    assert.equal(record.fx.locket[2] * 614, 270);
    const tick = (key) => record.fx["sun_disc/" + key][1];
    const sounds = (action, phase) =>
      record.sounds.filter((s) => s[0] === action && s[1] === phase);
    assert.equal(record.fx["sun_disc/ready"], undefined);
    assert.equal(tick("cast"), disc.readyTick);
    assert.equal(tick("bolt"), tick("cast") + 3);
    assert.equal(tick("shield"), start);
    for (const removed of ["block", "beam_ally", "beam_enemy"])
      assert.equal(record.fx["sun_disc/" + removed], undefined);
    assert.deepEqual(
      sounds("play", "spawn").map((s) => s[3]),
      [tick("spawn"), tick("spawn")],
    );
    for (const [action, phase, effect] of [
      ["play", "windup", "cast"],
      ["layerStart", "projectileFlight", "bolt"],
      ["layerEnd", "projectileFlight", "hit"],
      ["play", "hit", "hit"],
      ["play", "death", "death"],
    ])
      assert.equal(sounds(action, phase)[0]?.[3], tick(effect), phase);
    assert.deepEqual(
      sounds("play", "shield:cast").map((s) => s[3]),
      [start],
      JSON.stringify(record.sounds.filter(s => s[1] === "shield:cast")),
    );
    assert.deepEqual(
      sounds("play", "solar_aegis:end").map((s) => [s[2], s[3]]),
      [
        [targets[0][0], tick("pop")],
        [targets[1][0], start + 120],
      ],
    );
    assert.deepEqual(record.casts, [{}]);
    assert.equal(record.beds.length, 2);
    assert.ok(record.beds.every((b) => Math.abs(b.fade - 0.5) < 0.01));
    const starts = sounds("layerStart", "solar_aegis:sustain");
    const ends = sounds("layerEnd", "solar_aegis:sustain");
    assert.deepEqual(
      starts.map((s) => s[2]).sort(),
      targets.map((u) => u[0]).sort(),
    );
    assert.ok(starts.every((s) => s[3] === start));
    assert.deepEqual(
      ends.map((s) => [s[2], s[3]]),
      [
        [targets[0][0], tick("pop")],
        [targets[1][0], start + 120],
      ],
    );
    assert.ok(tick("pop") < tick("death") && tick("death") < start + 120);
    if (!process.env.DISC_CAPTURE)
      console.log(
        "sun_disc team %d passed, cast T%d, shield ends T%d and T%d",
        team,
        start,
        tick("pop"),
        start + 120,
      );
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
