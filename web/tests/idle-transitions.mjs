// Drive the battle selector with the real published clip lengths, including fractional ticks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clipRoles, clipTime, motionBlendTicks, motionFor, MotionSequence, profileFor, sharedBody } from "../src/battle-motion.ts";

function timings(asset) {
  const bytes = readFileSync(new URL("../public/media/models/" + asset + ".glb", import.meta.url));
  const g = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
  return g.animations.map(a => [a.name, Math.max(...a.samplers.map(s => g.accessors[s.input].max[0]))]);
}

for (const [kind, idleClips] of [
  ["aatrox", ["Aatrox_Idle1_anm", "Aatrox_ULT_Idle_anm"]],
  ["jinx", ["Jinx_Rlauncher_idle1_anm", "Idle1_Base"]],
  ["gnar", ["Idle1_Base", "Idle1_Base"]],
  ["jayce", ["jayce_ranged_idle1_anm", "jayce_melee_idle1_anm"]],
]) for (const alternateForm of [false, true]) {
  const unit = { kind, alternateForm, id: 5, team: 0, controls: [], movementRate: 1000 };
  const profile = profileFor(unit);
  const { asset } = profile;
  const idle = idleClips[Number(alternateForm)];
  const entry = kind === "gnar" && (alternateForm ? "Idle1_In" : "Idle1_In2");
  const lengths = new Map(timings(sharedBody(asset)));
  if (asset === "aatrox-alt" || asset === "jinx-alt")
    for (const [clip, length] of timings(Object.values(profile.packFiles)[0])) lengths.set(clip, length);
  const duration = clip => {
    assert.ok(lengths.get(clip) > 0, asset + " " + clip);
    return lengths.get(clip);
  };
  const bound = clipRoles(profile);
  assert.ok(bound.has(idle));
  if (kind === "gnar") assert.ok(![...bound.keys()].some(c => /idle1_alt/i.test(c)));
  if (kind === "jinx") assert.ok(![...bound.keys()].some(c => /idlein1/i.test(c)));
  const goal = (activity, since, tick, extra = {}) =>
    motionFor({ ...unit, activity, since, ...extra }, profile, tick);
  for (const previous of ["March", "Recover"]) {
    const sequence = new MotionSequence(profile, duration);
    const prior = goal(previous, 0, 0, previous === "Recover"
      ? { attack: { cycle: 2, start: 0, release: 12, end: 30 } } : {});
    sequence.resolve(prior, 0);
    sequence.resolve(prior, 29);
    const rest = goal("Idle", 30, 30);
    const start = 30 + (entry ? duration(entry) * 20 : 0);
    if (entry) {
      assert.equal(sequence.resolve(rest, 30).clip, entry);
      assert.equal(sequence.resolve(rest, start - .001).clip, entry);
    }
    const loop = sequence.resolve(rest, start);
    assert.equal(loop.clip, idle);
    assert.equal(clipTime(loop, start, duration(idle)), 0);
    assert.equal(loop.end, undefined);
    for (let tick = Math.ceil(start); tick < 1300; tick++)
      assert.deepEqual(sequence.resolve(rest, tick), loop);
    assert.deepEqual(new MotionSequence(profile, duration).resolve(rest, 1299), loop);
    if (entry) {
      sequence.resolve(goal("March", 1300, 1300), 1300);
      assert.equal(sequence.resolve(goal("Idle", 1320, 1320), 1320).clip, entry);
      assert.equal(sequence.resolve(goal("Idle", 1322, 1322, { controls: ["Stun"] }), 1322).clip, idle);
      assert.equal(sequence.resolve(goal("Idle", 1330, 1330), 1330).clip, entry);
    }
  }
  if (asset === "aatrox") {
    for (const [type, clip, ticks] of [["standing", "Idle_in_sheath", 23], ["passiveStanding", "Resheath_To_Idle", 20]]) {
      const visual = { swordDrawnUntil: 60, swordFold: [type, 60 + ticks] };
      const select = tick => goal("Idle", 0, tick, { visual }).clip;
      assert.equal(select(59), "Idle1");
      assert.equal(select(60), clip);
      assert.equal(select(60 + ticks - 1), clip);
      assert.equal(select(60 + ticks), idle);
    }
  }
  console.log(asset, entry || "direct", idle);
}

// The full track advances from castFrame even after combat recovery ends.
// A single stationary snapshot must be enough to reconstruct it after a seek.
{
  const unit = { kind: "pantheon", team: 0, since: 0, controls: [], movementRate: 1000 };
  const profile = profileFor(unit);
  const lengths = new Map(timings(profile.asset));
  const duration = name => lengths.get(name);
  const sequence = () => new MotionSequence(profile, duration);
  const goal = (tick, activity, extra = {}) => motionFor({ ...unit, activity, ...extra }, profile, tick);
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < .00001, actual + " vs " + expected);
  const cancelled = sequence();
  const windup = { segment: 0, start: 0, release: 3, end: 19, released: false };
  cancelled.resolve(goal(1, "Windup", { attack: windup }), 1);
  assert.equal(cancelled.resolve(goal(3, "Idle"), 3).clip, "Idle1");
  const ended = (tick, attack, visual) => motionFor({ ...unit, activity: "Recover", attack, visual }, profile, tick, 4);
  assert.equal(ended(10, windup).clip, "Idle1");
  for (const [segment, clip] of ["Attack1", "Attack2", "Attack3", "Attack2"].entries()) {
    const marker = (segment === 0 ? 8.97 : 7.8) / 30;
    near(duration(clip), (segment === 2 ? 82 : 80) / 30);
    const attack = { segment, start: 0, release: 3, end: 18, released: true };
    const clock = { start: 0, release: 3, segment, tick: 3, elapsed: 0, windup: 3426, rate: 1000 };
    const visual = { swingPlayback: clock };
    const swing = goal(3, "Recover", { attack, visual });
    const rest = tick => goal(tick, "Idle", { visual });
    const seq = sequence();
    const end = 3 + (duration(clip) / marker - 1) * 3.426;
    const loop = end + duration("IdleIn_To_Idle") * 20;
    assert.equal(swing.key, goal(1, "Windup", { attack: { ...windup, segment } }).key);
    assert.equal(seq.resolve(swing, 3).clip, clip);
    for (const tick of [3, 17, 18, end - .01, end + .01, end + 5, loop + .01, 120]) {
      const next = seq.resolve(rest(tick), tick);
      assert.deepEqual(next, sequence().resolve(rest(tick), tick));
      assert.deepEqual(next, sequence().resolve(ended(tick, attack, visual), tick));
      if (tick < end) {
        assert.equal(next.key, swing.key);
        near(clipTime(next, tick, duration(clip)), marker * (1 + (tick - 3) / 3.426));
      } else assert.equal(next.clip, tick < loop ? "IdleIn_To_Idle" : "Idle1");
    }
    // Varying the attack rate changes time spent reaching a pose, not the pose.
    for (const rate of [500, 1250, 1500, 2000]) {
      const visual = { swingPlayback: { ...clock, tick: 8, elapsed: 5000, rate } };
      const changed = goal(8, "Recover", { attack, visual });
      near(clipTime(changed, 3, duration(clip)), marker);
      near(clipTime(changed, 8, duration(clip)), clipTime(swing, 8, duration(clip)));
      near(clipTime(changed, 10, duration(clip)), marker * (1 + (5000 + 2 * rate) / clock.windup));
      const slowEnd = 8 + (end - 8) * 1000 / rate;
      assert.equal(sequence().resolve(changed, slowEnd - .01).clip, clip);
      assert.equal(sequence().resolve(changed, slowEnd + .01).clip, "IdleIn_To_Idle");
    }
    for (const at of [18, 22, end + 3]) {
      const interrupted = sequence();
      interrupted.resolve(rest(at - 1), at - 1);
      const start = goal(at, "Windup", { attack: { segment: 0, start: at, release: at + 3, end: at + 18 } });
      assert.equal(interrupted.resolve(start, at).clip, "Attack1");
    }
    for (const full of [false, true]) {
      const moving = sequence();
      moving.resolve(swing, 4);
      const run = goal(5, "March", { since: 5, visual: { full } });
      const entry = moving.resolve(run, 5);
      assert.equal(entry.clip, full ? clip + "_To_PassiveRun" : "Run_Base");
      const start = full ? entry.end : 5;
      const loop = moving.resolve(run, start);
      assert.equal(loop.clip, full ? "Run_Passive" : "Run_Base");
      near(clipTime(loop, start, duration(loop.clip)), 0);
      assert.equal(moving.resolve(goal(50, "Idle"), 50).clip, "IdleIn");
      assert.equal(moving.resolve(goal(55, "Idle", { controls: ["Stun"] }), 55).clip, "Idle1");
    }
    assert.equal(motionBlendTicks(profile, clip, { clip: "Spell1_Hit" }), 0);
    assert.equal(motionBlendTicks(profile, clip, { clip: "Attack2" }), 1);
  }
  console.log("pantheon attack recovery, idle, seek, interruption and both runs");
}

// Stance changes share some bodies and skill packs. Only the union of actually
// bound clips may ship to battle, and every skill pack must match its manifest.
for (const kind of ["aatrox", "jinx", "gnar", "jayce", "pantheon"]) {
  const used = new Set(), files = new Set();
  for (const alternateForm of [false, true]) {
    const profile = profileFor({ kind, alternateForm, team: 0 });
    for (const clip of clipRoles(profile).keys()) used.add(clip);
    files.add(sharedBody(profile.asset));
    for (const [skill, pack] of Object.entries(profile.packFiles)) {
      assert.deepEqual(timings(pack).map(([name]) => name).sort(), [...profile.packs[skill]].sort(), pack);
      files.add(pack);
    }
  }
  const shipped = new Set([...files].flatMap(file => timings(file).map(([name]) => name)));
  assert.deepEqual(shipped, used, kind + " battle clips");
  if (kind === "jayce") {
    assert.ok(!shipped.has("Ranged_Passive"));
    assert.equal(clipRoles(profileFor({ kind, team: 0, alternateForm: true })).get("Melee_Passive"), "战锤叠加姿势");
  }
}
