// Drive the battle selector with the real published clip lengths, including fractional ticks.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import review from "../src/model-review.json" with { type: "json" };
import { blendDecision, castPack, clipRoles, clipTime, motionBlendTicks, motionFor, modelProfiles, MotionSequence, profileFor, sharedBody, skillPacks } from "../src/motion/index.ts";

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
    const start = 30;
    const loop = sequence.resolve(rest, start);
    assert.equal(loop.clip, idle);
    assert.equal(clipTime(loop, start, duration(idle)), 0);
    assert.equal(loop.end, undefined);
    for (let tick = Math.ceil(start); tick < 1300; tick++)
      assert.deepEqual(sequence.resolve(rest, tick), loop);
    assert.deepEqual(new MotionSequence(profile, duration).resolve(rest, 1299), loop);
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
  console.log(asset, "direct", idle);
}

// The full track advances from castFrame even after combat recovery ends.
// A single stationary snapshot must be enough to reconstruct it after a seek.
{
  const unit = { kind: "pantheon", team: 0, since: 0, controls: [], movementRate: 1000 };
  const profile = profileFor(unit);
  const clips = [...clipRoles(profile).keys()];
  assert.deepEqual(profile.roles.deploy, ["Spell4_Hit", "Spell4_Hit_ToIdle"]);
  assert.deepEqual(clips.filter(c => /to_?idle|^idlein/i.test(c)), ["Spell4_Hit_ToIdle"]);
  assert.deepEqual(blendDecision(profile, "Spell1_Hit", { clip: "Idle1" }), { source: "default", ticks: 2 });
  for (const from of clips) {
    const nativeDeath = ["Attack1", "Attack2", "Death", "Idle1", "Run_Base", "Run_Passive"].includes(from);
    assert.deepEqual(blendDecision(profile, from, profile.death),
      { source: nativeDeath ? "native" : "entry", ticks: 0 }, from + " to Death");
  }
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
    assert.deepEqual(goal(4, "WaitingToAttack", { visual }), goal(4, "Idle"),
      "a previous swing leaked into the attack wait");
    const seq = sequence();
    const end = 3 + (duration(clip) / marker - 1) * 3.426;
    assert.equal(swing.key, goal(1, "Windup", { attack: { ...windup, segment } }).key);
    assert.equal(seq.resolve(swing, 3).clip, clip);
    for (const tick of [3, 17, 18, end - .01, end + .01, end + 5, 120]) {
      const next = seq.resolve(rest(tick), tick);
      assert.deepEqual(next, sequence().resolve(rest(tick), tick));
      assert.deepEqual(next, sequence().resolve(ended(tick, attack, visual), tick));
      if (tick < end) {
        assert.equal(next.key, swing.key);
        near(clipTime(next, tick, duration(clip)), marker * (1 + (tick - 3) / 3.426));
      } else assert.equal(next.clip, "Idle1");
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
      assert.equal(sequence().resolve(changed, slowEnd + .01).clip, "Idle1");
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
      assert.equal(moving.resolve(goal(50, "Idle"), 50).clip, "Idle1");
      assert.equal(moving.resolve(goal(55, "Idle", { controls: ["Stun"] }), 55).clip, "Idle1");
    }
    assert.equal(motionBlendTicks(profile, clip, { clip: "Spell1_Hit" }), 0);
    assert.equal(motionBlendTicks(profile, clip, { clip: "Attack2" }), 1);
  }
  console.log("pantheon attack recovery, idle, seek, interruption and both runs");
}

// Stance changes share some bodies and skill packs. Only the union of actually
// bound clips may ship to battle, and every skill pack must match its manifest.
const bodies = new Map();
function forBody(asset) {
  const body = sharedBody(asset);
  if (!bodies.has(body)) bodies.set(body, { used: new Set(), files: new Set([body]) });
  return bodies.get(body);
}
for (const profile of modelProfiles) {
  const { used, files } = forBody(profile.asset);
  const clips = clipRoles(profile);
  for (const clip of clips.keys()) used.add(clip);
  for (const edge of Object.keys(profile.transitions ?? {})) {
    const [source] = edge.split(">");
    assert.ok(source === "*" || clips.has(source), profile.asset + " unreachable " + edge);
  }
  if (profile.followup) forBody(profile.followup.asset).used.add(profile.followup.clip);
  for (const skill of skillPacks(profile)) {
    const pack = castPack(profile, skill);
    const names = profile.packs?.[skill] ?? [profile.casts[skill].clip];
    assert.deepEqual(timings(pack).map(([name]) => name).sort(), [...names].sort(), pack);
    files.add(pack);
  }
}
const published = new Set(Object.values(review).flatMap(entry => entry.packs));
for (const [asset, { used, files }] of bodies) {
  const shipped = [...files].flatMap(file => timings(file).map(([name]) => name));
  assert.deepEqual(shipped.sort(), [...used].sort(), asset + " battle clips");
  for (const file of files) published.add(file);
}
const packaged = readdirSync(new URL("../public/media/models/", import.meta.url))
  .filter(name => name.endsWith(".glb")).map(name => name.slice(0, -4));
assert.deepEqual(new Set(packaged), published, "unreferenced or missing GLB");
assert.ok(!bodies.get("jayce").used.has("Ranged_Passive"));
assert.equal(clipRoles(profileFor({ kind: "jayce", team: 0, alternateForm: true })).get("Melee_Passive"), "战锤叠加姿势");

// Even a one-step chase can interrupt a strike. Stop during the run entrance
// and again during the loop. A fresh snapshot needs no previous run to exit.
let mobile = 0;
for (const profile of modelProfiles) {
  const { asset, idle, run } = profile;
  if (!run || run === idle || profile.intro) continue;
  const lengths = new Map([sharedBody(asset), ...Object.values(profile.packFiles ?? {})].flatMap(timings));
  const fresh = () => new MotionSequence(profile, clip => {
    assert.ok(lengths.has(clip), asset + " missing " + clip);
    return lengths.get(clip);
  });
  const goal = (activity, since, extra = {}) => motionFor({
    kind: asset.split("-")[0], team: 0, activity, since, controls: [], movementRate: 1000, ...extra,
  }, profile, since);
  const wait = goal("WaitingToAttack", 61);
  assert.deepEqual(wait, goal("Idle", 61), asset + " changed pose while waiting to attack");
  for (const stop of [
    { movementRate: 0 }, { inFlight: true }, { knockedBack: true },
    ...["Root", "Stun", "Freeze", "Stasis"].map(control => ({ controls: [control] })),
  ]) {
    for (const activity of ["Chase", "March"]) {
      const blocked = goal(activity, 61, stop);
      assert.deepEqual(blocked, goal("Idle", 61, stop), asset + " ran while blocked " + JSON.stringify(stop));
    }
  }
  if (profile.attacks.length) {
    const seq = fresh();
    const attack = { start: 34, cycle: 1, segment: 0, release: 39, end: 55, released: true };
    const strike = seq.resolve(goal("Recover", 39, { attack }), 39);
    const standing = fresh();
    standing.resolve(strike, 54);
    const rest = standing.resolve(goal("Idle", 55), 55);
    assert.equal(rest.clip, profile.roles?.attack_idle?.[0] ?? wait.clip, asset + " added a second tail");
    const chase = seq.resolve(goal("Chase", 40), 40);
    assert.notEqual(chase.clip, strike.clip, asset + " replayed a hit instead of chasing");
    const stop = seq.resolve(goal("WaitingToAttack", 41), 41);
    assert.equal(stop.clip, profile.roles?.attack_idle?.[0] ?? wait.clip, asset);
    assert.equal(stop.start, 41, asset);
    assert.equal(stop.end, undefined, asset);
    const ready = { ...attack, start: 42, release: 45, end: 60, released: false };
    const direct = goal("Windup", 42, { attack: ready });
    assert.equal(seq.resolve(direct, 42).clip, direct.clip, asset + " waited for idle blend");
  }
  for (const start of [10, 60]) {
    const seq = fresh();
    const move = goal("Chase", start);
    seq.resolve(move, start);
    seq.resolve(move, 60);
    const stop = seq.resolve(wait, 61);
    assert.deepEqual(stop, fresh().resolve(wait, 61), asset + " resumed an old bridge");
    assert.notEqual(stop.clip, run, asset);
    assert.equal(stop.end, undefined, asset);
    assert.equal(stop.start, 61, asset);
    const stunned = seq.resolve(goal("Idle", 62, { controls: ["Stun"] }), 62);
    assert.equal(stunned.clip, wait.clip, asset);
    const rooted = seq.resolve(goal("March", 63, { controls: ["Root"] }), 63);
    assert.equal(rooted.clip, wait.clip, asset);
    if (profile.attacks.length) {
      const attack = { start: 64, cycle: 1, release: 66, end: 84, released: false };
      const swing = goal("Windup", 64, { attack });
      assert.equal(seq.resolve(swing, 64).clip, swing.clip, asset);
      assert.equal(seq.resolve(goal("Idle", 65), 65).clip, wait.clip, asset + " cancelled windup");
    }
  }
  mobile++;
}
console.log(mobile, "mobile profiles stop directly, including interrupted starts and control");

// The original entrance clips stay available for inspection without shipping
// them to either team's battle. Role-specific deploy and sheathe clips remain.
for (const [asset, ...names] of [
  ["hecarim", "Hecarim_Idle3_anm"], ["tryndamere", "DeployIdle"],
  ["belveth", "Idle_Ult_In_anm"], ["gnar", "Idle1_In2"], ["gnar-alt", "Idle1_In"],
  ["gwen", "Attack1_To_Idle", "Attack2_To_Idle", "Attack3_To_Idle"],
  ["jax", "Idle_In", "Attack1_To_Idle", "Attack2_To_Idle"], ["kayle", "Idle_In"], ["kayle_ranged", "Kayle_IdleInPassive_anm"],
  ["missfortune", "Idle_In"], ["pantheon", "IdleIn", "IdleIn_To_Idle"],
  ["samira", "Idle_Gun_IN_anm", "Idle_Sword_IN_anm"], ["teemo", "Idle_In"],
  ["scarecrow", "fiddlesticks_idlein1"],
  ["reksai", "Respawn"], ["nest_reksai", "Respawn"], ["enraged_reksai", "Respawn"],
  ["aurelionsol", "Spell1_2Run"], ["ekko", "Spell4_End_To_Idle"],
  ["jax", "Spell3_Run_Intro_anm", "Spell3_B_Idle_anm", "Spell3b_run"],
  ["xin", "Spell4_To_Run"], ["imp", "Spawn1"],
]) {
  const profile = modelProfiles.find(p => p.asset === asset);
  const bound = clipRoles(profile);
  const shipped = [sharedBody(asset), ...review[asset].packs].flatMap(file => timings(file).map(([name]) => name));
  const preview = review[asset].review.flatMap(hash => {
    const file = new URL("../public/review-animations/" + hash + ".glb.gz", import.meta.url);
    const bytes = gunzipSync(readFileSync(file));
    return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12))).animations.map(a => a.name);
  });
  for (const name of names) {
    assert.ok(!bound.has(name) && !shipped.includes(name) && preview.includes(name), asset + "/" + name);
  }
}

for (const kind of ["scuttle_crab", "void_scuttle_crab"]) {
  const unit = {kind, id: 8, team: 0, controls: [], activity: "Mending", since: 37, target: 42, movementRate: 1000};
  const profile = profileFor(unit);
  const duration = new Map(timings(profile.asset)).get("Crab_Dance");
  assert.ok(Math.abs(duration - 1.6) < 1e-5, kind);
  const dancing = motionFor(unit, profile, 73);
  assert.equal(dancing.clip, "Crab_Dance");
  assert.ok(Math.abs(clipTime(dancing, 73, duration) - .2) < 1e-5);
  assert.equal(motionFor({...unit, controls: ["Stun"]}, profile, 73).clip, "Idle1");
  assert.equal(motionFor({...unit, activity: "Chase"}, profile, 73).clip, "Run");
  assert.equal(motionFor({...unit, activity: "Idle"}, profile, 73).clip, "Idle1");
  assert.equal(profile.channel, undefined);
}
