// Run the same weighted, paused tracks as the battle renderer on a real mixer.
import assert from "node:assert/strict";
import { AnimationClip, AnimationMixer, NumberKeyframeTrack, Object3D } from "three";
import { MotionBlend } from "../src/motion-blend.ts";
import { motionBlendTicks, MotionSequence } from "../src/battle-motion.ts";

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
