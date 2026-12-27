// Run the same weighted, paused tracks as the battle renderer on a real mixer.
import assert from "node:assert/strict";
import { AnimationClip, AnimationMixer, NumberKeyframeTrack, Object3D } from "three";
import { MotionBlend } from "../src/models/blend.ts";
import { phaseMotion, clipTime } from "../src/motion/timing.ts";
import { blendDecision, motionBlendTicks, MotionSequence, profileFor, motionFor } from "../src/motion/index.ts";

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
// Spell2 → Attack3 uses 0.16 s. Fractional tick subtraction must not
// leave a near-zero contribution registered on the old bones.
begin(idle, .5);
sample(16.2 - 13, 3.2, 25);
assert.equal(blend.outgoing.size, 0);
assert.equal(mixer.stats.actions.inUse, 1);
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

for (const [kind, name, seconds, source] of [["garen", "judgment", 0, "native"], ["nocturne", "effect_shield:start", .18, "exit"]]) {
  const u = { kind, team: 0, since: 0, controls: [], activity: "Idle" };
  const p = profileFor(u);
  for (const end of [21, 40]) {
    const timeline = new MotionSequence(p, () => 1);
    const cast = { ...u, visual: { action: [name, 20, 40] } };
    const from = timeline.resolve(motionFor(cast, p, 20), 20);
    const to = timeline.resolve(motionFor(u, p, end), end);
    assert.deepEqual(blendDecision(p, from.clip, to), { source, ticks: seconds * 20 });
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
// The common death entry fallback must not override a native edge or the
// missing-edge policy of a complete graph.
for (const [kind, from, source, ticks] of [
  ["scarecrow", "fiddlesticks_spell2_channel_toidle", "entry", 0],
  ["soul_tentacle", "illaoiminion_idleangry", "entry", 0],
  ["ashe", "Attack1", "native", 0],
  ["jinx", "Jinx_Rlauncher_attack1_anm", "native", 2],
  ["aatrox", "Attack1", "native", 2],
  ["gnar", "Gnar_Attack1_anm", "native-default", 2],
]) {
  const p = profileFor({ kind, team: 0 });
  assert.deepEqual(blendDecision(p, from, p.death), { source, ticks }, kind + " death");
}

// Only the graph's declared direction wins. Test the values independently of the export.
for (const [asset, origin, target, seconds] of [
  ["ashe", "Attack1", "Death", 0],
  ["darius", "Run", "Spell4", .15],
  ["ornn", "Spell3_Dash", "Spell3_Hit", .01],
  ["sand_soldier", "Attack2_BASE", "Idle1_Base", .5],
  ["kassadin", "Respawn", "Idle1", 0],
  ["yorick", "IdleIn", "Spell1", .05],
  ["sett", "Attack1_Start", "Attack1_Hit", .02],
  ["teemo", "Attack1_ASU_Teemo_anm", "Spell1", .05],
]) {
  const profile = { asset, clipBlends: { [origin + ">" + target]: 9 } };
  assert.deepEqual(blendDecision(profile, origin, {clip: target, blend: 7}),
    { source: "native", ticks: seconds * 20 }, asset);
}
assert.equal(motionBlendTicks({asset:"test", clipBlends:{"*>jump":1}}, "walk", {clip:"jump"}), 1);
// Spell4 > Run has an empty TimeBlendData, not an explicit zero.
assert.deepEqual(blendDecision({asset:"darius"}, "Spell4", {clip:"Run"}), {source:"default", ticks:2});

// Haymaker has two timing ranges on one uninterrupted take. A second mixer
// entry would blend the hit back into itself and respawn the max-grit trail.
for (const name of ["active", "active_strong"]) {
  const action = profileFor({kind: "sett", team: 0}).actions[name];
  const windup = phaseMotion(action, name, 0, 28, 15);
  const impact = phaseMotion(action, name, 0, 28, 16);
  assert.equal(impact.key, windup.key);
  assert.ok(Math.abs(clipTime(impact, 16, 2) - .8) < 1e-8);
  assert.ok(Math.abs(clipTime(windup, 16, 2) - .8) < 1e-8);
}
const snips = profileFor({kind: "gwen", team: 0}).actions.active_3;
const cuts = new Set(Array.from({length: 200}, (_, i) => phaseMotion(snips, "snip", 0, 200, i).key));
assert.equal(cuts.size, snips.clips.length, "each repeated snip starts a new take");
