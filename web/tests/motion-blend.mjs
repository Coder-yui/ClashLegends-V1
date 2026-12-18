// Run the same weighted, paused tracks as the battle renderer on a real mixer.
import assert from "node:assert/strict";
import { AnimationClip, AnimationMixer, NumberKeyframeTrack, Object3D } from "three";
import { MotionBlend } from "../src/motion-blend.ts";
import { phaseMotion } from "../src/motion/timing.ts";
import { blendDecision, motionBlendTicks, MotionSequence, profileFor, motionFor } from "../src/battle-motion.ts";

const root = new Object3D();
const mixer = new AnimationMixer(root);
function clip(name, from) {
  return mixer.clipAction(new AnimationClip(name, 1, [
    new NumberKeyframeTrack(".position[x]", [0, 1], [from, from + 10]),
  ]));
}
const run = clip("run", 0), idle = clip("idle", 20), hit = clip("attack", 40);
const blend = new MotionBlend();
let active;
function begin(next, time) {
  blend.begin(active, undefined, next);
  active = next.reset().play();
  active.time = time;
  active.paused = true;
}
function sample(t, duration, expected) {
  active.setEffectiveWeight(blend.sample(t, duration));
  mixer.update(0);
  assert.ok(Math.abs(root.position.x - expected) < 1e-5, root.position.x + " vs " + expected);
}
for (let i = 0; i < 100; i++) {
  begin(run, .8);
  sample(0, 0, 8);
  begin(idle, 0);
  sample(1, 2, 14);
  begin(run, .1);
  sample(0, 2, 14);
  sample(1, 2, 7.5);
  begin(hit, .3);
  sample(0, 1, 7.5);
  sample(1, 1, 43);
  begin(hit, 0);
  sample(0, 2, 43);
  sample(1, 2, 41.5);
  sample(2, 2, 40);
  assert.equal(mixer.stats.actions.total, 3);
  assert.equal(mixer.stats.actions.inUse, 1);
}
const profile = {
  asset: "test",
  clipBlends: { "run>attack": 0, "attack>run": 1 },
  transitions: { "idle>run": { clip: "entry", outBlend: 0 } },
};
const seq = new MotionSequence(profile, () => 1);
seq.resolve({ clip: "idle", key: "idle", start: 0 }, 0);
assert.equal(seq.resolve({ clip: "run", key: "run", start: 1 }, 1).clip, "entry");
const attack = seq.resolve({ clip: "attack", key: "swing:2", start: 2 }, 2);
assert.equal(motionBlendTicks(profile, "entry", attack), 2);
assert.equal(motionBlendTicks(profile, "run", attack), 0);
assert.equal(motionBlendTicks(profile, "attack", { clip: "run" }), 1);
console.log("100 interrupted run, idle and repeated attack blends, directed zero, missing edge and mixer cleanup");

for (const [kind, name, seconds] of [["garen", "judgment", 0], ["nocturne", "effect_shield:start", .18]]) {
  const u = { kind, team: 0, since: 0, controls: [], activity: "Idle" };
  const p = profileFor(u);
  for (const end of [21, 40]) {
    const timeline = new MotionSequence(p, () => 1);
    const cast = { ...u, visual: { action: [name, 20, 40] } };
    const from = timeline.resolve(motionFor(cast, p, 20), 20);
    const to = timeline.resolve(motionFor(u, p, end), end);
    assert.deepEqual(blendDecision(p, from.clip, to), { source: "exit", ticks: seconds * 20 });
  }
}
const phases = { clips: ["a", "b"], blend_out: .18, sequence_blend: .03 };
const timeline = new MotionSequence({asset: "test"}, () => 1);
const phase = (key, t) => timeline.resolve(phaseMotion(phases, key, 0, 20, t), t);
phase("cast", 0);
const part = phase("cast", 10);
assert.deepEqual(blendDecision(profile, "a", part), { source: "entry", ticks: .6 });
const again = phase("next", 12);
assert.deepEqual(blendDecision(profile, "b", again), { source: "exit", ticks: .18 * 20 });
const edge = { ...again, clip: "attack", transitionBlend: 1 };
assert.deepEqual(blendDecision(profile, "run", edge), { source: "edge", ticks: 0 });
assert.deepEqual(blendDecision(profile, "idle", edge), { source: "transition", ticks: 1 });
assert.deepEqual(blendDecision(profile, "idle", { clip: "walk" }), { source: "default", ticks: 2 });
for (const asset of ["gnar", "aatrox"]) {
  assert.deepEqual(blendDecision({ asset }, "missing", edge), { source: "native-default", ticks: 2 });
}
