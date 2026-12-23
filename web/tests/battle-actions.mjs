// Run against a disposable running lobby. Creates a two-seat classic match.
import assert from "node:assert/strict";
import { motionFor, profileFor } from "../src/motion/index.ts";
import { act, api, launchLobby, observe, seat } from "./battle-lab.mjs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const browser = await launchLobby();
const errors = [];
const pantheon = process.argv.includes("--pantheon");
const melee = pantheon ? "pantheon" : "melee_minion";
async function deploy(page, frames, depth) {
  const start = Date.now();
  let last = 0, usedAshe = false, sawPantheon = false, completedRotation = false;
  while (Date.now() - start < 65000) {
    if (frames.at(-1)?.result) break;
    const f = frames.at(-1);
    if (f?.started && f.tick > last + 10 && f.gold) {
      if (pantheon) {
        sawPantheon ||= f.units.some(u => u.kind === melee);
        completedRotation ||= f.units.some(u => u.kind === melee && u.attack?.released && u.attack.cycle >= 4);
      }
      const priority = pantheon && !sawPantheon && f.hand.includes(melee) ? melee : "ashe";
      const preferred = f.hand.indexOf(priority);
      const slot =
        preferred >= 0 && (priority !== "ashe" || !usedAshe)
          ? f.gold >= f.costs[preferred]
            ? preferred
            : -1
          : f.hand.findIndex(
              (k, i) => f.costs[i] <= f.gold && (k !== "ashe" || !usedAshe),
            );
      if (slot >= 0) {
        const field = page.getByLabel("对战战场");
        await page.locator(".battle-hand button").nth(slot).click();
        const box = await field.boundingBox();
        await field.click({
          position: {
            x: box.width * (depth === 0 ? 0.19 : 0.81),
            y: box.height * 0.55,
          },
        });
        last = f.tick;
        if (f.hand[slot] === "ashe") {
          await page
            .waitForFunction(
              () =>
                document.querySelector(
                  '.battle-hand button[aria-pressed="true"]',
                ) === null,
              null,
              { timeout: 2500 },
            )
            .catch(() => {});
          usedAshe = frames.at(-1)?.version > f.version;
        }
      }
    }
    const sample = await page.evaluate(() => window.renderFrames.at(-1));
    if (usedAshe && sample?.launches >= 3 && f.tick > 320 && (!pantheon || completedRotation)) break;
    await page.waitForTimeout(250);
  }
}
function summarize(samples) {
  const percentile = (a, p) =>
    a.sort((x, y) => x - y)[Math.floor((a.length - 1) * p)];
  const costs = samples.map((s) => s.ms),
    intervals = samples.slice(1).map((s, i) => s.time - samples[i].time);
  return {
    frames: samples.length,
    cpuP50: percentile(costs, 0.5),
    cpuP95: percentile(costs, 0.95),
    intervalP95: percentile(intervals, 0.95),
    intervalP99: percentile(intervals, 0.99),
    actors: Math.max(...samples.map((s) => s.actors ?? 0)),
    draws: Math.max(...samples.map((s) => s.calls ?? 0)),
  };
}
try {
  const [blue, red] = await Promise.all([seat(browser, errors), seat(browser, errors)]);
  const room = await api(blue, "rooms", {
    kind: "friend",
    mode: "classic",
    map: "rift",
  });
  await api(red, "join", { code: room.code });
  const catalog = await api(blue, "battle/catalog");
  const cards = [
    "ashe",
    melee,
    "melee_minion_squad",
    "ranged_minion",
    "target_dummy",
    "zap",
    "heal",
    "gold_ward",
  ];
  const deck = { cards, skills: {} };
  for (const key of cards) {
    const c = catalog.cards.find((c) => c.id === key);
    if (c.skills.length) deck.skills[key] = c.skills[0].id;
  }
  for (const p of [blue, red]) await act(p, room.id, "deck", { deck });
  await act(blue, room.id, "ready", { ready: true });
  const { matchId } = await act(red, room.id, "ready", { ready: true });
  const frames = observe(blue),
    other = observe(red);
  const match = await api(blue, "matches/" + matchId);
  const path = "/play/matches/" + matchId + "?battleMetrics=1";
  await Promise.all([blue.goto(path), red.goto(path)]);
  for (const p of [blue, red]) {
    await p.waitForFunction(() => window.renderFrames.length > 0);
    const seatMatch = await api(p, "matches/" + matchId);
    const requested = await p.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((e) => new URL(e.name).pathname)
        .filter((path) => path.startsWith("/play/media/models/"))
        .map((path) => path.split("/").pop())
        .filter((n) => n.endsWith(".glb")),
    );
    assert.deepEqual(
      [...new Set(requested)].sort(),
      seatMatch.modelResources.map((name) => name + ".glb").sort(),
    );
    assert.ok(requested.includes("ashe-volley.glb"));
    assert.ok(!requested.includes("ashe-review.glb"));
  }
  await Promise.all([deploy(blue, frames, 0), deploy(red, other, 1)]);
  const metrics = await Promise.all(
    [blue, red].map((p) =>
      p.evaluate(() => window.renderFrames.filter((v) => v.actors > 0)),
    ),
  );
  const events = new Map(
    frames.flatMap((f) => f.presentation.events.map((e) => [e.seq, e])),
  );
  const byKind = Object.fromEntries(
    [...new Set([...events.values()].map((e) => e.fact.kind))].map((k) => [
      k,
      [...events.values()].filter((e) => e.fact.kind === k).length,
    ]),
  );
  const gpu = await blue.evaluate(() => {
    const gl = document.querySelector(".battle-models").getContext("webgl2");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "unknown";
  });
  console.log(
    JSON.stringify({
      gpu,
      matchId,
      events: byKind,
      active: metrics.map(summarize),
      last: metrics.map((m) => m.at(-1)),
      errors,
    }),
  );
  assert.deepEqual(errors, []);
  for (const m of metrics) {
    assert.ok(m.at(-1).meleeContacts > 0, "melee contact sampled");
    assert.ok(
      m.at(-1)?.launches >= 2,
      "both seats render arrows from the hand",
    );
    assert.ok(m.at(-1).maxMarkerError < 0.001);
  }
  const attacking = frames.filter((f) =>
    f.units.some((u) => u.kind === "ashe" && u.attack?.released),
  );
  assert.ok(attacking.length > 0);
  for (const kind of ["ashe", melee]) {
    const count = kind === "pantheon" ? 4 : 2;
    const cycles = new Set(
      frames.flatMap((f) =>
        f.units
          .filter((u) => u.kind === kind && u.attack?.released)
          .map((u) => u.attack.cycle % count),
      ),
    );
    assert.equal(cycles.size, count, "all attack variants: " + kind);
  }
  if (process.env.ACTION_CAPTURE)
    await blue.screenshot({ path: process.env.ACTION_CAPTURE });
  const file = join(tmpdir(), "clash-action-replay-" + matchId + ".json");
  await writeFile(file, JSON.stringify({ matchId, match, frames }));
  console.log("Recorded " + file);
  // Reload the running match. The first frame is a baseline and historic launches stay silent.
  await blue.reload();
  await blue.waitForFunction(() =>
    window.renderFrames.some((f) => f.actors > 0),
  );
  assert.equal(
    await blue.evaluate(
      () => window.renderFrames.find((f) => f.actors > 0).launches,
    ),
    0,
  );
  console.log(
    "Both seats, alternating attacks, hand release and reconnect passed.",
  );

  // Use the real recording socket and slider. Seek both directions without
  // replaying launch events and inspect the final mixer, not an event probe.
  const seeks = [];
  blue.on("websocket", (ws) => {
    if (!ws.url().includes("/recordings/")) return;
    ws.on("framereceived", ({ payload }) => {
      const f = JSON.parse(payload);
      if (f.type === "frame" && f.presentation.baseline) seeks.push(f);
    });
  });
  await blue.goto("/play/recordings/" + matchId + "?animationTrace");
  const slider = blue.getByRole("slider", { name: "回放进度" });
  await blue.waitForSelector(".battle-overlay");
  const selected = new Set();
  // Seek all four releases of one actor, even when the two teams field several.
  const fourth = pantheon && frames.flatMap(f => f.units).find(u =>
    u.kind === melee && u.attack?.released && u.attack.cycle === 4);
  if (pantheon) assert.ok(fourth, "missing fourth Pantheon strike");
  if (pantheon) {
    const arrival = frames.flatMap(f => f.effectPaths ?? []).find(p => p.kind === melee && p.owner === fourth.id);
    assert.ok(arrival, "missing deployment path in live match");
    assert.equal(arrival.impact - arrival.start, 45);
    const prefix = "travel/" + arrival.owner + "/" + arrival.start + "/pantheon/";
    const indicator = fourth.team === match.me ? "indicator_blue" : "indicator_red";
    for (const age of [20, 0, 31, 44, 45, 51, 20]) {
      const tick = arrival.start + age;
      await slider.fill(String(tick));
      await blue.waitForFunction(([t, prefix, id, visible]) => {
        const f = window.renderFrames.at(-1);
        return f?.tick === t && f.effects?.some(e => e.key.startsWith(prefix)) &&
          (!visible || f.actions?.some(a => a.id === id));
      }, [tick, prefix, arrival.owner, age >= 45]);
      const sample = await blue.evaluate(([prefix, id]) => {
        const f = window.renderFrames.at(-1);
        return { parts: f.effects.filter(e => e.key.startsWith(prefix)), pose: f.actions.find(a => a.id === id) };
      }, [prefix, arrival.owner]);
      const parts = sample.parts.map(e => e.key.slice(prefix.length));
      assert.deepEqual(parts.filter(k => k.startsWith("indicator_")), age < 44 ? [indicator] : []);
      assert(sample.parts.every(e => e.scale.every(x => Math.abs(x - 8/45) < 1e-6)));
      if (age === 0) assert.deepEqual(parts, [indicator]);
      if (age === 20) assert(parts.includes("spear_impact") && parts.includes("spear_flight"));
      if (age === 31) assert(parts.includes("damage") && parts.includes("slide"));
      if (age === 44 || age === 45) assert(parts.includes("aftershock"));
      assert.equal(sample.pose?.clip, age < 45 ? undefined : age === 45 ? "Spell4_Hit" : "Spell4_Hit_ToIdle");
      console.log("Deployment replay", age, parts, sample.pose?.clip);
    }
  }
  const requests = pantheon ? [1, 2, 3, 4].map(cycle => ({ kind: melee, cycle })) : [{ kind: melee }];
  requests.push({ kind: "ashe" });
  const releases = requests.map(({ kind, cycle }) => {
    const atRelease = f => f.units.find(u => u.kind === kind && (!cycle || (u.id === fourth.id && u.attack?.cycle === cycle)) &&
      u.attack?.released && u.attack.release === f.tick);
    const frame = frames.find(f => !selected.has(f.tick) && atRelease(f));
    assert.ok(frame, "missing live " + kind + " release");
    selected.add(frame.tick);
    return { frame, unit: atRelease(frame) };
  }).sort((a, b) => b.frame.tick - a.frame.tick);
  assert.ok(frames.slice(1).every(f => f.presentation.baseline || !f.presentation.motion));
  for (const { frame, unit } of [...releases, releases[0]]) {
    const { tick } = frame;
    const motion = motionFor(unit, profileFor(unit), tick);
    assert.ok(Number(await slider.getAttribute("max")) >= tick);
    await slider.fill(String(tick));
    await blue.waitForFunction(([tick, id]) => {
      const painted = window.renderFrames.at(-1);
      return painted?.tick === tick && painted.actions?.some(a => a.id === id);
    }, [tick, unit.id]);
    const sample = await blue.evaluate(id => {
      const f = window.renderFrames.at(-1);
      return { pose: f.actions.find(a => a.id === id), launches: f.launches };
    }, unit.id);
    const rebuilt = seeks.at(-1);
    assert.equal(rebuilt.tick, tick);
    assert.deepEqual(rebuilt.units, frame.units);
    assert.deepEqual(rebuilt.shots, frame.shots);
    assert.deepEqual(rebuilt.presentation.events, []);
    assert.ok(rebuilt.presentation.motion[unit.id]?.keys.length > 0);
    assert.equal(sample.launches, 0);
    assert.equal(sample.pose.clip, motion.clip);
    if (unit.kind === "pantheon")
      assert.equal(sample.pose.clip, ["Attack1", "Attack2", "Attack3", "Attack2"][unit.attack.cycle - 1]);
    assert.deepEqual(sample.pose.outgoing, []);
    assert.ok(Math.abs(sample.pose.time - motion.marker) < .001);
    console.log("Replay", tick, unit.kind, sample.pose.clip, sample.pose.time);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
