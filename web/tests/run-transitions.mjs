// Check the clock at the end of each run entrance, using the shipped track lengths.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clipTime, modelProfiles, MotionSequence, sharedBody } from "../src/motion/index.ts";
import swordGraph from "../src/aatrox-animation-graph.json" with { type: "json" };

function tracks(file) {
  const b = readFileSync(new URL("../public/media/models/" + file + ".glb", import.meta.url));
  const gltf = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)));
  return gltf.animations.map(a => [a.name, Math.max(...a.samplers.map(s => gltf.accessors[s.input].max[0]))]);
}

const failures = [], counts = new Map();
function count(asset) {
  counts.set(asset, (counts.get(asset) ?? 0) + 1);
}
for (const p of modelProfiles) {
  const roles = p.roles ?? {};
  const edges = Object.entries(p.transitions ?? {}).filter(([key]) => />(run|\w+_move)$/.test(key));
  if (!roles.move_enter && !roles.attack_to_move && !roles.empowered_attack_to_move &&
      !roles.attack_sheath_move && !edges.length) continue;
  const files = [sharedBody(p.asset), ...Object.values(p.packFiles ?? {})];
  const lengths = new Map(files.flatMap(tracks));
  const duration = clip => {
    assert.ok(lengths.get(clip) > 0, p.asset + " missing " + clip);
    return lengths.get(clip);
  };
  const run = { key: "run", clip: p.run, start: 20 };
  function check(from, goal, entry, loop = goal.clip, afterStance = false) {
    count(p.asset);
    const label = [p.asset, from.clip, entry, loop].join(" / ");
    for (const rate of [1, 1.35]) {
      const seq = new MotionSequence(p, duration);
      const move = { ...goal, rate };
      const at = afterStance ? p.timing.attack_stance_duration * 20 : 20;
      seq.resolve(from, afterStance ? 0 : 19);
      if (afterStance) {
        seq.resolve(move, 20);
        assert.equal(seq.resolve(move, at - 1).clip, roles.attack_move[from.segment], label);
      }
      const bridge = seq.resolve(move, at);
      assert.equal(bridge.clip, entry, label);
      assert.equal(seq.resolve(move, bridge.end - .001).clip, entry, label);
      // The faster run skips the exact boundary to simulate a sparse render.
      for (const dt of rate === 1 ? [0, .25, 2] : [.25, 2]) {
        const time = bridge.end + dt;
        const next = seq.resolve(move, time);
        assert.equal(next.clip, loop, label);
        const offset = clipTime(next, time, duration(loop)) - dt * rate / 20;
        if (Math.abs(offset) > 1e-6) {
          failures.push(label + " offset " + offset.toFixed(4));
          return;
        }
      }
      if (roles.move_cycle) {
        const at = bridge.end + duration(loop) * 20 / rate + .1;
        const next = seq.resolve(move, at);
        assert.equal(next.clip, roles.move_cycle[1], label);
        assert.ok(Math.abs(clipTime(next, at, duration(next.clip)) - .1 * rate / 20) < 1e-6, label);
      }
    }
  }
  const previous = clip => ({ key: "prior", clip, start: 0, end: 20 });
  if (p.asset === "samira") {
    for (const segment of [0, 1, 2, 3]) {
      const seq = new MotionSequence(p, duration);
      const move = { ...run, start: 38, stance: [segment, 37] };
      const wait = { key: "idle", clip: p.idle, start: 128, stance: move.stance };
      const running = roles.attack_sheath_move[segment];
      const standing = roles.attack_sheath_idle[segment];
      assert.equal(seq.resolve(move, 116).clip, roles.attack_move[segment]);
      const enter = seq.resolve(move, 117);
      assert.equal(enter.clip, running);
      const pause = seq.resolve(wait, 128);
      assert.equal(pause.clip, standing);
      assert.ok(Math.abs(clipTime(pause, 128, duration(standing)) - .55) < 1e-6);
      const resumed = seq.resolve(move, 149);
      assert.equal(resumed.clip, running);
      assert.equal(resumed.start, enter.start);
      assert.equal(resumed.end, enter.end);
      // The running variant finishes four source frames before the idle
      // variant. Stopping in that gap must not restart a completed sheath.
      assert.equal(seq.resolve(move, 184).clip, p.run);
      assert.equal(seq.resolve(wait, 185).clip, p.idle);
      const held = new MotionSequence(p, duration);
      held.resolve(move, 130);
      assert.equal(held.resolve(move, 131, true).start, 117);
      const thaw = held.resolve({ ...move, stance: [segment, 57] }, 152);
      assert.equal(thaw.clip, running);
      assert.ok(Math.abs(clipTime(thaw, 152, duration(running)) - .75) < 1e-6);
      count(p.asset);
    }
  }
  if (p.asset === "aatrox") {
    const base = new Map(tracks(sharedBody(p.asset)));
    for (const [edge, entry] of Object.entries(swordGraph.bridges)) {
      const [from, clip] = edge.split(">");
      if (base.has(from) && ["Run_Base", "Passive_Run"].includes(clip))
        check(previous(from), { key: "sword:" + clip, clip, start: 20 }, entry);
    }
    for (const [clip, target] of [["Aatrox_unsheath_anm", "Run_Base"], ["Unsheath_to_Passive", "Passive_Run"]]) {
      const seq = new MotionSequence(p, duration);
      seq.resolve({ key: "draw:5", clip, start: 5, end: 20 }, 19);
      const next = seq.resolve({ key: "sword:" + target, clip: target, start: 5, rate: 1 }, 20);
      if (next.start !== 20) failures.push(clip + " includes draw time");
      count(p.asset);
    }
    continue;
  }
  if (roles.move_enter) {
    check(previous(p.idle), run, roles.move_enter[0]);
    const seq = new MotionSequence(p, duration);
    seq.resolve(run, 20);
    seq.resolve({ key: "idle", clip: p.idle, start: 21 }, 21);
    const restarted = seq.resolve({ ...run, start: 24 }, 24);
    assert.equal(restarted.clip, roles.move_enter[0]);
    assert.equal(restarted.start, 24);
  }
  for (const [edge, binding] of edges) {
    const [source, key] = edge.split(">");
    if (!lengths.has(source)) continue; // Role labels cannot match lastClip.
    check(previous(source), { ...run, key, clip: key === "run" ? p.run : roles[key][0] }, binding.clip);
  }
  for (const empowered of [false, true]) {
    const entries = empowered ? roles.empowered_attack_to_move : roles.attack_to_move;
    for (const [segment, entry] of (entries ?? []).entries()) {
      if (!entry) continue;
      const from = { ...previous(roles.attack[segment]), key: "swing:0", segment, empowered };
      check(from, run, entry, roles.attack_move?.[segment] ?? p.run);
      const sheath = roles.attack_sheath_move?.[segment];
      if (sheath) check(from, run, sheath, p.run, true);
    }
  }
}
console.log(counts.size, "profiles,", [...counts.values()].reduce((a, b) => a + b, 0), "transitions", Object.fromEntries(counts));
assert.deepEqual(failures, []);
