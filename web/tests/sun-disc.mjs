// Use live workbench frames so layer ownership, preload, event order and actual draws agree.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import art from "../src/model-art-scales.json" with { type: "json" };
import rig from "../src/model-effect-scales.json" with { type: "json" };
import shields from "../src/model-shields.json" with { type: "json" };

const banks = JSON.parse(readFileSync(new URL("../src/battle-audio-banks.json", import.meta.url)));
const { events } = banks.profiles[banks.variants["sun_disc/0/0"]];
const discClips = ["deploy:start", "deploy:rise", "death"].flatMap(layer =>
  events[layer].pool.map(id => ({ id, layer, clip: banks.clips[id] })));
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 854 },
    reducedMotion: "no-preference",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((clips) => {
    const hud = CanvasRenderingContext2D.prototype;
    const { clearRect, drawImage, fillRect, fillText, rect } = hud;
    // Match the bar and its overlaid crest by the unit's HUD transform.
    const bars = new Map();
    const masks = new Map();
    const origin = ctx => {
      const {e, f} = ctx.getTransform();
      return e + "," + f;
    };
    hud.clearRect = function (...args) {
      if (this.canvas.matches(".battle-overlay")) {
        bars.clear();
        masks.clear();
        window.crest = null;
      }
      clearRect.apply(this, args);
    };
    hud.rect = function (x, y, w, h) {
      if (h === 18 && this.canvas.matches(".battle-overlay")) masks.set(origin(this), [x, y, w, h]);
      rect.call(this, x, y, w, h);
    };
    hud.fillRect = function (x, y, w, h) {
      if (h === 18 && this.canvas.matches(".battle-overlay")) {
        const key = origin(this);
        if (this.fillStyle === "#1a1a1a") bars.set(key, {bar: [x, y, w, h]});
        else if (bars.has(key)) bars.get(key).fill = [this.fillStyle, w];
      }
      fillRect.call(this, x, y, w, h);
    };
    hud.fillText = function (text, x, y, ...args) {
      if (bars.size && this.fillStyle === "#ffffff" && this.canvas.matches(".battle-overlay")) {
        const state = bars.get(origin(this));
        if (state) state.label = [text, x, y];
      }
      fillText.call(this, text, x, y, ...args);
    };
    hud.drawImage = function (image, ...args) {
      if (image.src?.endsWith("/sun-disc-crest.svg") && this.canvas.matches(".battle-overlay")) {
        const [x, y, w, h] = args;
        const key = origin(this);
        window.crest = {...bars.get(key), mask: masks.get(key), center: [x + w / 2, y + h / 2],
          left: x, size: [w, h], scale: this.getTransform().a, tilt: this.getTransform().b,
          shining: this.globalCompositeOperation === "lighter"};
      }
      drawImage.call(this, image, ...args);
    };
    // A loop spans both WEMs. Check the actual Web Audio boundary and scheduled stop.
    const { start, stop } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (window.buildAudio && args.length === 3) {
        const end = Math.round((args[1] + args[2]) * 44100);
        const match = clips.find(({ clip: [, offset, count] }) => offset + count === end);
        if (match) {
          const [, offset, count] = match.clip;
          const rate = this.buffer.sampleRate;
          const data = this.buffer.getChannelData(0).subarray(
            Math.round(offset * rate / 44100), Math.round(end * rate / 44100));
          const first = data.findIndex(v => Math.abs(v) > 1 / 32768);
          const peak = data.reduce((best, v, i) => Math.abs(v) > Math.abs(data[best]) ? i : best, 0);
          const cue = { id: match.id, layer: match.layer, first: first / rate,
            peak: peak / rate, length: count / 44100, rate: this.playbackRate.value,
            skip: args[1] - offset / 44100 };
          if (match.layer === "death") {
            this.destruction = cue;
            deathAudio.push(cue);
            this.addEventListener("ended", () => cue.ended = true);
          } else {
            this.buildCue = cue;
            buildAudio.push(cue);
          }
        }
      }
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
      if (this.destruction) this.destruction.stopped = true;
      if (this.buildCue) this.buildCue.stopped = true;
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
            window.aegis = {};
            window.sounds = [];
            window.build = [];
            window.entrance = [];
            window.buildAudio = [];
            window.deathAudio = [];
            window.heights = [];
            window.shots = {};
            window.deathFrames = [];
            window.foundations = [];
            window.debris = [];
            window.beds = [];
            window.casts = [];
            window.shown = -1;
          }
          for (const shot of msg.shots ?? [])
            if (shot.sourceKind === "sun_disc") shots[shot.id] ??= shot;
          window.frame = msg;
        });
      }
    };
    document.addEventListener(
      "battle-render",
      ({ detail }) => {
        // A clear can arrive over the socket one paint before the new scene is mounted.
        if (detail.tick > window.frame?.tick) return;
        window.shown = detail.tick;
        const disc = detail.actions?.find(a => a.asset === "sun_disc");
        if (disc?.clip && /^(Idle|Attack)/.test(disc.clip))
          heights.push([detail.tick, disc.clip, disc.rootY]);
        if (disc?.clip === "Spawn") {
          if (window.crest) entrance.push({tick: detail.tick, ...crest});
          const dust = detail.effects?.find(e => e.system === "sun_disc/spawn");
          build.push([detail.tick, disc.time, dust?.sampleAge, dust?.particles]);
        }
        if (disc?.clip === "Death") deathFrames.push([detail.tick, disc.time]);
        const collapse = detail.effects?.find(e => e.system === "sun_disc/death");
        if (collapse || window.fx?.["sun_disc/death"]) {
          const ruinId = frame.ruinedTowers?.[0]?.id;
          const ruin = detail.actions?.find(a => a.id === ruinId);
          foundations.push([detail.tick, disc?.foundation ?? null, ruin?.clip ?? null]);
        }
        if (collapse) debris.push([detail.tick, collapse.sampleAge, collapse.particles]);
        for (const e of detail.effects ?? []) {
          if (["locket", "sun_disc/shield", "sun_disc/pop"].includes(e.system))
            aegis[e.key] ??= [e.system, e.start, e.scale[0]];
          if (e.system.startsWith("sun_disc/") || e.system === "locket")
            fx[e.system] ??= [
              detail.tick,
              e.start,
              e.scale[0],
              e.particles,
              e.position,
            ];
        }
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
  }, discClips);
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
    if (process.env.DISC_CAPTURE && !team) {
      for (const t of [18, 37, 46, 50, 57]) {
        await page.waitForFunction(t => shown >= frame.units.find(u => u.kind === "sun_disc")?.deployStart + t, t);
        await page.screenshot({ path: process.env.DISC_CAPTURE + "/build-" + t + ".png" });
      }
    }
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
    assert.ok(!disc.bar?.ruinFoundation);
    assert.equal(await page.evaluate(() => window.crest), null);
    assert.equal(disc.readyTick - disc.deployStart, 60);
    // Cover repeated attacks after the last deployment particles expire.
    if (!team) {
      await page.waitForFunction(t => shown > t + 110, disc.readyTick);
      if (process.env.DISC_CAPTURE)
        await page.screenshot({ path: process.env.DISC_CAPTURE + "/idle.png" });
    }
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
    if (process.env.DISC_CAPTURE && !team) {
      for (const t of [1, 6, 12, 17, 25]) {
        await page.waitForFunction(t => shown >= window.fx["sun_disc/death"]?.[1] + t, t);
        await page.screenshot({ path: process.env.DISC_CAPTURE + "/death-" + t + ".png" });
      }
    }
    // The shield can outlive both the collapsing tower and its one-shot.
    await page.waitForFunction(t => window.deathAudio[0]?.ended && shown >= t + 124, start, { timeout: 8000 });
    const record = await page.evaluate(() => ({ fx, aegis, sounds, beds, casts, build, buildAudio, heights, deathFrames, foundations, debris, deathAudio, shots }));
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
      if (key !== "shield" && key !== "pop") assert.ok(Math.abs(info[2] - 0.4) < 1e-6, key);
    }
    assert.equal(record.fx.locket[1], start);
    assert.equal(record.fx.locket[2] * 614, 270);
    const tick = (key) => record.fx["sun_disc/" + key][1];
    const sounds = (action, phase) =>
      record.sounds.filter((s) => s[0] === action && s[1] === phase);
    assert.equal(tick("spawn"), disc.deployStart);
    assert.equal(record.fx["sun_disc/ready"], undefined);
    assert.ok(record.build.some(([, , , count]) => count > 4));
    for (const [t, time, age] of record.build) {
      assert.ok(Math.abs(time - (t - disc.deployStart) * 149 / 30 / 60) < 0.001, [t, time]);
      if (age != null) assert.ok(age >= 1 && Math.abs(time - age) < 0.001, [time, age]);
    }
    assert.equal(record.fx["sun_disc/idle"], undefined);
    for (const clip of ["Attack1_BASE", "Attack2_BASE"])
      assert.ok(record.heights.some(([, name]) => name === clip), clip);
    // Both native idle loops have Root.y = 249.87–261.94 at scale 0.6.
    for (const [t, clip, y] of record.heights)
      assert.ok(y >= 149.90 && y <= 157.18, [t, clip, y]);
    const death = tick("death");
    const sourceAge = t => (t - death) / 20 * 2.5;
    assert.ok(record.deathFrames.some(([, time]) => time > 1.7));
    for (const [t, time] of record.deathFrames) {
      assert.ok(t >= death && t < death + 16, [t, death]);
      assert.ok(Math.abs(time - sourceAge(t)) < 0.001, [t, time]);
    }
    for (const [t, meshes] of record.foundations) {
      if (t < death + 16) assert.deepEqual(meshes?.sort(), ["InnerFoundation", "RuinBase"]);
      else assert.equal(meshes, null, "temporary base survived its model at " + t);
    }
    assert.ok(record.debris.some(([t]) => t >= death + 16));
    for (const [t, age, particles] of record.debris) {
      assert.ok(t < death + 24 && particles > 0);
      assert.ok(Math.abs(age - sourceAge(t)) < 0.001, [t, age]);
    }
    assert.equal(record.deathAudio.length, 1);
    const [deathSound] = record.deathAudio;
    assert.ok(!deathSound.stopped && deathSound.ended);
    assert.equal(deathSound.length, 1.5);
    assert.ok(deathSound.first >= 0 && deathSound.first < 0.05);
    assert.ok(deathSound.peak < 0.8);
    assert.equal(deathSound.rate, 1);
    assert.deepEqual(record.buildAudio.map(c => c.layer).sort(), ["deploy:rise", "deploy:start"]);
    for (const cue of record.buildAudio) {
      assert.equal(cue.rate, 1);
      assert.ok(cue.length > 3);
      const delay = cue.layer === "deploy:rise" ? 3.5 * 90 / 149 : 0;
      assert.ok(cue.first >= 0 && Math.abs(cue.first - delay) < 0.03, JSON.stringify(cue));
    }
    assert.equal(tick("cast"), disc.readyTick);
    // 5% of a 30-tick interval rounds up to two ticks including windup start.
    assert.equal(tick("bolt"), tick("cast") + 1);
    const shots = Object.values(record.shots);
    assert.deepEqual(shots.slice(0, 2).map(s => [s.cycle, s.born - disc.readyTick]), [[1, 1], [2, 31]]);
    for (const shot of shots) {
      assert.equal(shot.releaseReadyTick, disc.readyTick);
      assert.deepEqual(shot.origin, { x: disc.x, y: disc.y });
      assert.ok(Math.abs(Math.hypot(shot.releaseFacing.x, shot.releaseFacing.y) - 1) < 1e-6);
    }
    assert.equal(tick("shield"), start);
    // Two recipients. One shield is depleted, the other outlives the caster.
    const dummy = team ? "target_dummy-red" : "target_dummy-blue";
    const shieldRadius = shields[dummy].radius * 40 * art.target_dummy / rig[dummy];
    for (const [key, , scale] of Object.values(record.aegis)) {
      if (key !== "locket")
        assert.ok(Math.abs(scale * 124.629 - shieldRadius) < .002, key + " " + scale);
    }
    assert.deepEqual(Object.values(record.aegis).map(([key, at]) => [key, at]).sort(), [
      ["locket", start], ["sun_disc/shield", start], ["sun_disc/shield", start],
      ["sun_disc/pop", tick("pop")], ["sun_disc/pop", start + 120],
    ].sort());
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
  // Destroy the structure before the delayed rise. Its voices and dust must stop.
  const epoch = await page.evaluate(() => frame.lab.epoch);
  await send({ action: "clear" });
  await page.waitForFunction(old => frame.lab.epoch > old && shown >= 6, epoch);
  await deploy("sun_disc", 0, 380, 820);
  await page.waitForFunction(() => window.fx["sun_disc/spawn"] && buildAudio.length === 2);
  const building = await page.evaluate(() => frame.units.find(u => u.kind === "sun_disc"));
  await send({ action: "select", id: building.id });
  await send({ action: "kill", id: building.id });
  await page.waitForFunction(t => shown >= t + 5, building.readyTick);
  const aborted = await page.evaluate(() => ({ fx, buildAudio, deathAudio, deathFrames, debris }));
  assert.ok(aborted.fx["sun_disc/death"][1] < building.deployStart + 42);
  assert.ok(aborted.buildAudio.every(c => c.stopped));
  assert.equal(aborted.deathAudio.length, 1);
  assert.equal(aborted.deathAudio[0].length, 1.5);
  assert.ok(aborted.deathAudio[0].ended && !aborted.deathAudio[0].stopped);
  assert.ok(aborted.deathFrames.some(([, time]) => time > 1.7));
  assert.ok(aborted.debris.some(([, age]) => age > 2));
  assert.equal(aborted.fx["sun_disc/idle"], undefined);
  assert.equal(aborted.fx["sun_disc/cast"], undefined);
  // Select a corner of the real tower's rubble, rebuild and kill the disc. The
  // permanent rubble remains underneath, without a duplicate disc base.
  const oldEpoch = await page.evaluate(() => frame.lab.epoch);
  await send({ action: "clear" });
  await page.waitForFunction(old => frame.lab.epoch > old && shown >= 6, oldEpoch);
  const tower = await page.evaluate(() =>
    frame.units.find(u => u.kind === "princess_tower" && u.team === 0));
  const kill = async id => {
    await send({ action: "select", id });
    await send({ action: "kill", id });
  };
  await kill(tower.id);
  await page.waitForFunction(id => frame.ruinedTowers?.some(r => r.id === id), tower.id);
  await deploy("sun_disc", 0, tower.x + 40, tower.y - 40);
  await page.waitForFunction(() => frame.units.some(u => u.kind === "sun_disc" && shown > u.readyTick));
  const rebuilt = await page.evaluate(() => frame.units.find(u => u.kind === "sun_disc"));
  assert.deepEqual([rebuilt.x, rebuilt.y], [tower.x, tower.y]);
  assert.equal(rebuilt.hp, 1200);
  assert.ok(rebuilt.bar.ruinFoundation);
  const {full, samples} = await page.evaluate(() => ({full: window.crest, samples: window.entrance}));
  assert.equal(rebuilt.readyTick - rebuilt.deployStart, 60);
  assert.ok(samples.every(s => s.tilt === 0));
  const sun = samples.filter(s => s.tick < rebuilt.deployStart + 10);
  assert.ok(sun.every(s => !s.bar));
  assert.ok(sun.some(s => s.scale < 1) && sun.some(s => s.scale > 1.2));
  const wings = samples.filter(s => s.tick >= rebuilt.deployStart + 10 && s.tick < rebuilt.deployStart + 20);
  assert.ok(wings.length && wings.every(s => s.scale === 1 && !s.bar));
  const growing = samples.filter(s => s.mask);
  assert.ok(growing.length >= 2 && growing[0].mask[2] < growing.at(-1).mask[2]);
  for (const {tick, bar, mask, fill} of growing) {
    const progress = (tick - rebuilt.deployStart - 20) / 32;
    assert.deepEqual(bar, [-34, -49, 94, 18]);
    assert.deepEqual(fill, ["#3994ef", 94]);
    assert.deepEqual([mask[0], mask[1], mask[3]], [-34, -49, 18]);
    assert.ok(Math.abs(mask[2] - 94 * progress) < 1e-6);
  }
  assert.ok(samples.some(s => s.shining && !s.mask && s.tick > rebuilt.readyTick - 8));
  assert.ok(!full.shining && !full.mask);
  assert.deepEqual(full.center, [-42, -40]);
  assert.deepEqual(full.size, [36, 22.5]);
  assert.deepEqual(full.bar, [-34, -49, 94, 18]);
  assert.deepEqual(full.fill, ["#3994ef", 94]);
  assert.deepEqual(full.label, ["1200", 13, -35]);
  assert.deepEqual([full.left, full.bar[0] + full.bar[2]], [-60, 60]);
  if (process.env.DISC_CAPTURE) await page.screenshot({ path: process.env.DISC_CAPTURE + "/full.png" });
  await deploy("zap", 1, tower.x, tower.y);
  await page.waitForFunction(() => window.crest?.label?.[0] === "1145");
  const hit = await page.evaluate(() => window.crest);
  assert.deepEqual(hit.size, full.size);
  assert.deepEqual(hit.center, full.center);
  assert.deepEqual(hit.bar, full.bar);
  assert.equal(hit.fill[0], "#3994ef");
  assert.ok(Math.abs(hit.fill[1] - 94 * 1145 / 1200) < 1e-6);
  if (process.env.DISC_CAPTURE) await page.screenshot({ path: process.env.DISC_CAPTURE + "/hit.png" });
  await kill(rebuilt.id);
  await page.waitForFunction(() => shown > window.fx["sun_disc/death"]?.[1] + 31);
  assert.equal(await page.evaluate(() => window.crest), null);
  const shared = await page.evaluate(() => ({ start: fx["sun_disc/death"][1], foundations }));
  assert.ok(shared.foundations.some(([t]) => t < shared.start + 16));
  assert.ok(shared.foundations.some(([t]) => t > shared.start + 24));
  for (const [t, base, ruin] of shared.foundations) {
    assert.deepEqual(base, t < shared.start + 16 ? [] : null);
    assert.equal(ruin, "Destroyed");
  }
  // After the first death, the other team can reuse the same foundation.
  await deploy("sun_disc", 1, tower.x - 40, tower.y + 40);
  await page.waitForFunction(() => window.crest?.mask?.[2] > 12);
  await deploy("zap", 0, tower.x, tower.y);
  await page.waitForFunction(() => window.crest?.mask && crest.label?.[0] === "1145");
  const damaged = await page.evaluate(() => window.crest);
  assert.ok(damaged.mask[2] < damaged.fill[1]);
  assert.ok(Math.abs(damaged.fill[1] - 94 * 1145 / 1200) < 1e-6);
  await page.waitForFunction(() => frame.units.some(u => u.kind === "sun_disc" && u.team === 1 &&
    shown > u.readyTick + 10));
  const enemy = await page.evaluate(() => frame.units.find(u => u.kind === "sun_disc"));
  assert.deepEqual([enemy.x, enemy.y, enemy.hp], [tower.x, tower.y, 1145]);
  assert.ok(enemy.bar.ruinFoundation);
  const red = await page.evaluate(() => window.crest);
  assert.deepEqual(red.center, [-42, -76]);
  assert.deepEqual(red.bar, [-34, -85, 94, 18]);
  assert.equal(red.fill[0], "#f24742");
  assert.deepEqual(red.fill, damaged.fill);
  assert.deepEqual(red.label, ["1145", 13, -71]);
  assert.deepEqual(await page.evaluate(() => foundations.at(-1).slice(1)), [[], "Destroyed"]);
  // A third deployment dies while the reveal is active. No completion flash may follow.
  await kill(enemy.id);
  await page.waitForFunction(() => !window.crest && !frame.units.some(u => u.kind === "sun_disc"));
  await deploy("sun_disc", 0, tower.x, tower.y);
  await page.waitForFunction(() => window.crest?.mask?.[2] > 10);
  const interrupted = await page.evaluate(() => frame.units.find(u => u.kind === "sun_disc"));
  await kill(interrupted.id);
  await page.waitForFunction(() => !window.crest && !frame.units.some(u => u.kind === "sun_disc"));
  assert.ok(await page.evaluate(ready => shown < ready, interrupted.readyTick));
  await page.waitForFunction(ready => shown > ready + 2, interrupted.readyTick);
  assert.equal(await page.evaluate(() => window.crest), null);
  assert.ok(await page.evaluate(start => !entrance.some(s => s.tick >= start && s.shining), interrupted.deployStart));
  // The workbench has no private active slot. Check the match renderer with
  // the rebuilt disc once its skill is ready.
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("../src/models/health-bars.ts", import.meta.url))],
    bundle: true, write: false, globalName: "discHud", minify: true,
  });
  await page.addScriptTag({content: bundle.outputFiles[0].text});
  const marks = await page.evaluate(unit => {
    const ctx = document.createElement("canvas").getContext("2d", {willReadFrequently: true});
    const mark = {skill: {name: "日耀庇护"}, progress: 1};
    const visible = (friendly, ready) => {
      ctx.clearRect(0, 0, 300, 150);
      discHud.drawHealthBar(ctx, unit, friendly, 100, 100, 1, 0,
        unit.readyTick, undefined, ready ? mark : undefined);
      // Right edge at x=160, icon center 14 pixels beyond it.
      return ctx.getImageData(174, friendly ? 60 : 24, 1, 1).data[3] > 0;
    };
    return [visible(true, true), visible(false, true), visible(true, false)];
  }, rebuilt);
  assert.deepEqual(marks, [true, false, false]);
  if (process.env.DISC_CAPTURE)
    console.log(JSON.stringify({ tower: tower.id, rebuilt: rebuilt.id, ...shared }));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
