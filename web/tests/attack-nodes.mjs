// Drive the production sampler for every calibrated role, form and team.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { attackClipMarker, clipTime, motionFor, profileFor } from "../src/motion/index.ts";
import { BattleClock } from "../src/battle/clock.ts";

const catalog = JSON.parse(await readFile(new URL("../../content/attack_nodes.json", import.meta.url)));
const timings = JSON.parse(await readFile(new URL("../../content/attack_timing.json", import.meta.url)));
const cards = JSON.parse(await readFile(new URL("../src/preparation-data.json", import.meta.url)));
for (const [key, card] of Object.entries(cards)) {
  for (const { attributes } of card.sections) {
    const i = attributes.findIndex(a => a.name === "攻击间隔");
    const j = attributes.findIndex(a => a.name === "前摇 / 后摇");
    assert.equal(j, i < 0 ? -1 : i + 1, key);
  }
}
const phaseText = (key, section = 0) =>
  cards[key].sections[section].attributes.find(a => a.name === "前摇 / 后摇").value;
assert.equal(phaseText("pantheon"), "0.17 / 0.73 秒");
assert.deepEqual(catalog.profiles.pantheon.attack.map(n => n.markerUs), [299000, 260000, 260000, 260000]);
assert.deepEqual(timings.pantheon.base.attack, [190312]);
assert.equal(phaseText("ashe"), "0.22 / 0.78 秒");
assert.equal(phaseText("sett"), "左拳 0.13 / 0.30 秒；右拳 0.30 / 1.27 秒");
assert.equal(phaseText("samira"), "远程 0.21 / 1.19 秒；近战 0.21 / 0.79 秒");
assert.equal(phaseText("heavy_minion_squad", 2), phaseText("siege_minion"));
assert.equal(phaseText("tombstone", 1), "0.17 / 0.52 秒");
assert.match(cards.aatrox.passives.find(p => p.name === "赐死剑气").attackTiming, /0\.22 \/ 0\.88/);
assert.match(cards.garen.skills[0].attackTiming, /0\.22 秒，接普通攻击时后摇 0\.90/);
assert.equal(cards.garen.skills[1].attackTiming, undefined);
assert.match(cards.ziggs.skills[0].attackTiming, /强化前摇 0\.30 秒，接普通攻击时后摇 1\.20/);
assert.match(phaseText("sivir"), /等待回旋镖接回/);
const passiveText = (key, name) => cards[key].passives.find(p => p.name === name).description;
const publicCards = JSON.parse(await readFile(new URL("../../content/catalog.json", import.meta.url))).cards;
for (const text of [cards.queen_nest.brief, publicCards.find(c => c.id === "queen_nest").description]) {
  assert.match(text, /出巢.*立即行动/);
  assert.doesNotMatch(text, /等待1\.1秒/);
}
for (const text of [cards.tryndamere.brief, passiveText("tryndamere", "战斗狂怒"),
  publicCards.find(c => c.id === "tryndamere").description]) {
  assert.match(text, /普通刀命中获得1点怒气.*满怒起手立即耗尽怒气.*本刀造成2倍伤害.*暴击不产怒/);
}
assert.match(passiveText("tryndamere", "战斗狂怒"), /效果盾也算命中.*被打断或落空不返怒/);
assert.match(cards.tryndamere.skills[0].description, /立即满怒.*暴击不消耗怒气.*已起手的普通刀仍是普通刀/);
assert.match(cards.xin.skills[1].description, /突进结束时攻速提高40%/);
assert.match(passiveText("masteryi", "双重打击"), /分别判定闪避和护盾.*死亡或原目标失效/);
assert.match(cards.pantheon.skills[0].description, /普攻出手获得1层红怒/);
assert.match(passiveText("jax", "无情连打"), /普攻命中获得1层/);
assert.match(passiveText("jax", "范围打击"), /主击生效后/);
assert.match(cards.yorick.skills[0].description, /主击生效时回复120/);
for (const key of ["sivir", "nocturne"]) {
  assert.match(cards[key].skills[0].description, /仍计入攻击者的命中次数与资源/);
}
// Gameplay classes share a cost, even with independent contact markers.
assert.deepEqual(catalog.profiles.aatrox.attack.map(n => n.markerUs), [366667, 300000, 250000, 400000]);
assert.deepEqual(timings.aatrox.base.attack, [197368]);
assert.deepEqual(timings.aatrox.alternate.attack, [197368]);
assert.deepEqual(timings.sett.base.attack, [214286]);
assert.deepEqual(timings.garen.base.attack, [180000]);
assert.deepEqual(timings.garen.base.empowered_attack, [200000]);
assert.deepEqual(catalog.profiles.reksai.empowered_attack.map(n => [n.clip, n.markerUs]),
  [["Spell1", 300000], ["Spell1B", 300000], ["Spell1", 300000]]);
assert.deepEqual(catalog.profiles.enraged_reksai.attack, catalog.profiles.reksai.empowered_attack.slice(0, 2));
assert.deepEqual(catalog.profiles.nest_reksai.attack, catalog.profiles.reksai.attack);
for (const kind of ["enraged_reksai", "nest_reksai"]) {
  assert.deepEqual(Object.keys(catalog.profiles[kind]), ["attack"]);
  assert.deepEqual(Object.keys(timings[kind].base), ["attack"]);
}
for (const [id, forms] of Object.entries(timings)) {
  for (const [form, roles] of Object.entries(forms)) {
    for (const [role, nodes] of Object.entries(roles)) {
      if (id === "garen" && role === "empowered_attack") continue;
      assert.deepEqual(nodes, roles.attack, [id, form, role].join("/"));
    }
  }
}
for (const [kind, ppm] of Object.entries({
  ranged_minion: 313333, melee_minion: 491250, siege_minion: 300000,
  super_minion: 347222, tibbers: 400000, voidfish: 491250,
  voidfish_ranged: 491250, sun_disc: 50000, princess_tower: 139000,
  sand_soldier: 206250, shurima_guard: 206250, jinx: 168750,
  jayce: 95000, blitzcrank: 270000, reksai: 200000, enraged_reksai: 200000,
  nest_reksai: 200000, hecarim: 250000, soul_tentacle: 200000, sivir: 120000,
  darius: 200000, teemo: 200000, ziggs: 200000, yorick: 206250, malzahar: 190000, gnar: 146000,
})) assert.ok(timings[kind].base.attack.every(v => v === ppm), kind);
assert.deepEqual(timings.sion.alternate.attack, [249094]);
assert.deepEqual(timings.jayce.alternate.first_strike_attack, [95000]);
assert.deepEqual(timings.jayce.base.active_buff_attack, [95000]);
assert.deepEqual(timings.gnar.alternate.attack_structure, [208333]);
assert.deepEqual(timings.jinx.alternate.attack, [177081]);
for (const [asset, frame] of [["ranged-order", 14.1], ["ranged-chaos", 14]]) {
  assert.deepEqual(catalog.profiles[asset].attack.map(node => node.markerUs),
    Array(2).fill(Math.round(frame / 30 * 1e6)));
}
for (const [kind, { base, red }] of Object.entries(catalog.units)) {
  if (!red || kind === "ranged_minion") continue;
  for (const [role, nodes] of Object.entries(catalog.profiles[base])) {
    assert.deepEqual(catalog.profiles[red][role].map(node => node.markerUs),
      nodes.map(node => node.markerUs), kind + "/" + role);
  }
}

// A non-locking shield gesture must never take a hit frame or resume after
// the next state change. Evaluate from snapshots, including direct seeks.
for (const [kind, cue, clip] of [
  ["nocturne", "effect_shield:start", "Spell2"], ["sion", "shield:explode", "Spell2_B"],
  ["sivir", "attack:return", "Spell1_Catch"],
]) {
  const idle = { kind, team: 0, readyTick: 1, activity: "Idle", since: 2,
    controls: [], movementRate: 1000, visual: { action: [cue, 10, 20] } };
  const profile = profileFor(idle);
  const goal = (state, tick) => motionFor({ ...idle, ...state }, profile, tick);
  assert.equal(goal({}, 10).clip, clip);
  assert.equal(goal({}, 20).clip, profile.idle);
  if (kind === "sivir") {
    assert.equal(goal({ activity: "Recover", since: 5 }, 10).clip, clip);
    assert.equal(goal({ activity: "WaitingToAttack", since: 11 }, 11).clip, clip);
    assert.equal(goal({ activity: "WaitingToAttack", since: 12 }, 12).clip, profile.idle);
  }
  assert.equal(goal({ since: 12, activity: "March" }, 12).clip, profile.run);
  assert.equal(goal({ since: 13 }, 13).clip, profile.idle);
  assert.notEqual(goal({ castStart: 12, castEnd: 18 }, 12).clip, clip);
  assert.notEqual(goal({ controls: ["Stun"] }, 12).clip, clip);
  const attack = { cycle: 1, segment: 0, role: "attack", start: 8, release: 12, end: 25 };
  const swing = catalog.profiles[profile.asset].attack[0];
  assert.equal(goal({ attack, activity: "Windup", since: 8 }, 10).clip, swing.clip);
  for (const start of [8, 12]) {
    const hit = goal({ activity: "Recover", since: 12,
      attack: { ...attack, start, released: true } }, 12);
    assert.equal(hit.clip, swing.clip);
    assert.equal(clipTime(hit, 12, 2), swing.markerUs / 1e6);
  }
  assert.equal(goal({ activity: "Recover", since: 8,
    attack: { ...attack, start: 4, release: 8, released: true } }, 10).clip, clip);
}
// A cosmetic buff may play a gesture at rest. It cannot take over a swing
// or a walk, including when we reconstruct the pose from a single snapshot.
for (const [kind, skill] of [["kayle", "kayle.celestial-blessing"], ["hecarim", "hecarim.spirit-of-dread"]]) {
  const unit = {kind, skill, team: 0, readyTick: 1, since: 2, activity: "Idle", controls: [],
    castStart: 10, castEnd: 18, impactTick: 10, movementRate: 1000, visual: {parallelCast: true}};
  const profile = profileFor(unit);
  for (const state of [
    {activity: "Windup", since: 8, attack: {cycle: 1, segment: 0, role: "attack", start: 8, release: 13, end: 25}},
    {activity: "March", since: 8}, {activity: "Idle", since: 11},
  ]) {
    const frame = {...unit, ...state};
    assert.equal(motionFor(frame, profile, 12).clip, motionFor({...frame, skill: null}, profile, 12).clip, kind);
  }
}
for (const structure of [false, true]) {
  const last = { kind: "gnar", team: 0, activity: "Transforming", alternateForm: false,
    controls: [], attack: null, visual: { formStart: 132, formTicks: 27, formContact: [128, 3, structure] } };
  const old = profileFor(last, 132);
  assert.equal(old.asset, "gnar-alt");
  const hit = motionFor(last, old, 132);
  assert.equal(hit.clip, structure ? "GnarBig_Turret_Attack01_anm" : "GnarBig_Attack2_anm");
  assert.ok(Math.abs(clipTime(hit, 132, 2) - (structure ? 11 : 12) / 30) < 1e-6);
  const next = { ...last, visual: { formStart: 132, formTicks: 27 } };
  const revert = motionFor(next, profileFor(next, 133), 133);
  assert.equal(revert.clip, "gnar_runtime_Revert_Transform");
  assert.equal(revert.start, 132);
}
let checked = 0;
for (const [kind, variants] of Object.entries(catalog.units)) {
  for (const [variant, asset] of Object.entries(variants)) {
    const unit = { kind, team: Number(variant === "red"), alternateForm: variant === "alternate",
      readyTick: 0, hp: 100, maxHp: 100, since: 0, facing: { x: 0, y: 1 }, x: 0, y: 0 };
    const profile = profileFor(unit);
    for (const [role, nodes] of Object.entries(catalog.profiles[asset])) {
      for (const [segment, node] of nodes.entries()) {
        if (kind === "princess_tower") {
          assert.equal(profile.surfaceMode, "tower");
          for (const [stage, hp, clip] of [[0, 201, profile.idle], [1, 200, "State2"], [2, 100, "State3"]]) {
            const pose = { ...unit, hp, maxHp: 300 };
            assert.equal(motionFor(pose, profile, 15).clip, clip);
            assert.equal(motionFor({ ...pose, hp: 300, visual: { towerStage: stage } }, profile, 15).clip, clip);
          }
          assert.equal(node.clip, "");
          continue;
        }
        const label = [kind, variant, role, segment].join("/");
        const sourceMark = node.markerUs / 1e6;
        assert.equal(attackClipMarker(profile, node.clip), sourceMark, label);
        const attack = { start: 10, release: 20, end: 35, cycle: segment + 1,
          segment, role, phaseTick: 15, progress: 500, released: false };
        const motion = motionFor({ ...unit, activity: "Windup", attack }, profile, 15);
        assert.equal(motion.clip, node.clip, label);
        assert.equal(motion.marker, sourceMark, label);
        // A split start ends at release. Its hit clip can have a different local origin.
        assert.ok(Math.abs(clipTime(motion, 20, 30) - sourceMark) < 1e-6, label);
        let t = clipTime(motion, 15, 30);
        for (const [tick, release, progress] of [[16, 26, 550], [17, 19, 650]]) {
          const updated = motionFor({ ...unit, activity: "Windup",
            attack: { ...attack, release, phaseTick: tick, progress } }, profile, tick);
          const next = clipTime(updated, tick, 30);
          assert.ok(next >= t && next <= sourceMark, label);
          t = next;
        }
        const hit = motionFor({ ...unit, activity: "Recover", attack: { ...attack, released: true } }, profile, 20);
        const hits = role === "empowered_attack" && profile.roles?.empowered_attack_hit
          || profile.roles?.attack_hit;
        assert.equal(hit.clip, hits?.[segment] ?? node.clip, label);
        checked++;
      }
    }
  }
}
const clock = new BattleClock();
const u = { id: 1, x: 0, y: 0, kind: "aatrox", facing: { x: 0, y: 1 } };
const frame = (tick, release, progress) => ({ tick, shots: [], units: [
  { ...u, attack: { start: 1, release, phaseTick: tick, progress, released: false } },
] });
clock.push(frame(4, 7, 400), 100);
clock.push(frame(5, 10, 460), 150);
const mid = clock.sample(225);
assert.equal(mid.tick, 4.5);
assert.equal(mid.frame.units[0].attack.progress, 430);
assert.equal(mid.frame.units[0].attack.phaseTick, 4.5);
// Ornn holds the same outgoing swing at forge entry. Moving the anchor
// to the render fraction would shorten the remaining attack pose.
{
  const forge = new BattleClock();
  const prior = frame(104, 106, 750);
  const next = frame(105, 106, 750);
  next.units[0].attack.phaseTick = 104;
  for (const f of [prior, next]) {
    Object.assign(f.units[0], { kind: "ornn", activity: "Windup", since: 98 });
    f.units[0].attack.start = 98;
  }
  Object.assign(next.units[0], { activity: "Channeling", since: 105, visual: { action: ["ornn_forge", 105, 125] } });
  forge.push(prior, 100);
  forge.push(next, 150);
  for (const t of [212.5, 225, 237.5]) {
    const attack = forge.sample(t).frame.units[0].attack;
    assert.equal(attack.progress, 750);
    assert.equal(attack.phaseTick, 104);
  }
}
// The last projectile position lives on the hit event. A lost shot has no
// terminal coordinate. Neither event may be dispatched during interpolation.
for (const sourceKind of ["jinx", "jayce", "gnar", "teemo", "corki"]) {
  const arrival = new BattleClock();
  const shot = { id: 7, sourceKind, target: 1, position: { x: 30, y: 10 } };
  const hit = { tick: 5, fact: { kind: "projectileHit", data: { projectile: 7, position: { x: 48, y: 4 } } } };
  arrival.push({ ...frame(4, 7, 400), shots: [shot, { ...shot, id: 8 }], cues: [] }, 100);
  arrival.push({ ...frame(5, 7, 460), cues: [hit] }, 150);
  const sample = arrival.sample(225).frame;
  assert.deepEqual(sample.shots.map(s => s.position), [{ x: 39, y: 7 }, shot.position]);
  assert.deepEqual(sample.shots[0].contact, { from: shot.position, tick: 4, fraction: 0.5 });
  assert.equal(sample.shots[1].contact, undefined);
  assert.equal(sample.shots[0].held, undefined);
  assert.equal(sample.shots[1].held, true);
  for (const s of sample.shots)
    assert.deepEqual(s.stepOrigin, [4, shot.position, { x: 0, y: 0 }]);
  assert.deepEqual(sample.cues, []);
  assert.deepEqual(arrival.sample(250).frame.shots, []);
}
// Only a terminating trajectory may bend toward the defense. The earlier
// snapshot never leaks the defender text, impact or audio ahead of contact.
for (const [defense, path, expected] of [
  ["shield", "homing", {x:35,y:0}], ["dodge","homing",{x:38.25,y:5}],
  ["shield","pierce",{x:30,y:0}], ["dodge","return",{x:30,y:0}],
  ["shield","first",{x:40,y:0}], ["dodge","ground",{x:30,y:0}],
]) {
  const arrival = new BattleClock();
  const shot = {id:7, target:1, position:{x:30,y:0}};
  const impact = {tick:5, fact:{kind:"projectileDefended",data:{
    projectile:7,target:1,position:{x:50,y:0},path,defense}}};
  arrival.push({...frame(4,7,400),shots:[shot],cues:[]},100);
  arrival.push({...frame(5,7,460),units:[{...u,radius:10}],cues:[impact]},150);
  const mid = arrival.sample(225).frame;
  assert.deepEqual(mid.shots[0].position,expected);
  assert.deepEqual(mid.cues,[]);
  assert.deepEqual(arrival.sample(250).frame.shots,[]);
}
// Snapshots can arrive one animation frame late while the display remains at 60 Hz.
const jittered = new BattleClock();
let received = -1, lastTick = 0;
for (let i = 0; i <= 100; i++) {
  const now = i * 1000 / 60;
  const next = received + 1;
  if (now >= next * 50 + (next % 3 === 1 ? 15 : 0)) {
    received = next;
    jittered.push(frame(next, 7, 400), now);
  }
  const sample = jittered.sample(now);
  assert(sample.tick <= received && sample.tick >= lastTick);
  if (i > 8) assert(Math.abs(sample.tick - lastTick - 1 / 3) < 1e-6);
  lastTick = sample.tick;
}
assert.equal(jittered.sample(2000).tick, received); // Buffer drained.
assert.equal(jittered.sample(2010, 0).tick, received);
jittered.push(frame(received + 1, 7, 400), 2020);
const resumed = jittered.sample(2020, 2);
assert(resumed.tick > received && resumed.tick <= received + 1);
jittered.push(frame(3, 7, 400), 2050);
assert.equal(jittered.sample(2050).tick, 3); // Backward seek starts a new baseline.
console.log(checked, "unit/form/team attack segments passed release and mid-swing speed checks");

// Previously the same Ashe swing sampled 0.90s then 0.75s on a slowdown.
for (const [kind, segment] of [["ashe", 0], ["darius", 0], ["samira", 0], ["azir", 0], ["sett", 1]]) {
  const unit = { kind, team: 0, controls: [], activity: "Recover", since: 12 };
  const attack = { start: 10, release: 12, end: 30, cycle: segment + 1, segment, released: true };
  const profile = profileFor(unit);
  const sample = (tick, extra = {}) => {
    const m = motionFor({ ...unit, attack: { ...attack, ...extra } }, profile, tick);
    return { clip: m.clip, time: clipTime(m, tick, 2.1) };
  };
  const slow = { end: 40, recovery: { tick: 20, progress: 8 / 18, span: 18 } };
  const fast = { end: 29, recovery: { tick: 24, progress: (8 + 10 * 4 / 20) / 18, span: 18 } };
  let prev = sample(20);
  for (let tick = 20.25; tick < 29; tick += .25) {
    const next = sample(tick, tick <= 24 ? slow : fast);
    assert.equal(next.clip, prev.clip, kind);
    assert.ok(next.time > prev.time, JSON.stringify({ kind, tick, prev, next }));
    prev = next;
  }
}

// Interpolate the last half-step without publishing the attack before release.
const releaseClock = new BattleClock();
releaseClock.push(frame(11, 13, 750), 100);
releaseClock.push({ tick: 12, shots: [], units: [{ ...u, attack: {
  start: 1, phaseTick: 12, progress: 1000, release: 12, released: true, end: 30,
} }] }, 150);
const before = releaseClock.sample(225).frame.units[0].attack;
assert.equal(before.released, false);
assert.equal(before.progress, 875);
assert.equal(before.release, 12);
assert.equal(releaseClock.sample(250).frame.units[0].attack.released, true);

const slower = new BattleClock();
for (const tick of [18, 19]) {
  const change = tick === 19 ? { end: 40, recovery: { tick: 18, progress: 1 / 3, span: 18 } } : {};
  slower.push({ tick, shots: [], units: [{ ...u, kind: "ashe", team: 0, activity: "Recover",
    controls: [], attack: { start: 10, release: 12, end: 30, released: true, cycle: 1, ...change },
  }] }, 100 + (tick - 18) * 50);
}
for (let i = 0; i <= 4; ++i) {
  const { frame, tick } = slower.sample(200 + i * 12.5);
  const archer = frame.units[0];
  const motion = motionFor(archer, profileFor(archer), tick);
  assert.ok(Math.abs(clipTime(motion, tick, 2.1) - (.9 + 1.2 * i / 88)) < 1e-6);
}
// When the rate changes during a split hit, cross the clip boundary exactly once.
for (const kind of ["samira", "sett"]) {
  const segment = kind === "sett" ? 1 : 0;
  const actor = { kind, team: 0, controls: [], activity: "Recover", since: 12 };
  const profile = profileFor(actor);
  const attack = { start: 10, release: 12, end: 42, cycle: segment + 1, segment, released: true,
    recovery: { tick: 15, progress: 3 / 18, span: 18 } };
  const at = tick => motionFor({ ...actor, attack }, profile, tick);
  const cross = 15 + 27 * 3 / 15;
  assert.equal(at(cross - .01).clip, profile.roles.attack_hit[segment]);
  assert.equal(at(cross + .01).clip, profile.roles.attack_recover[segment]);
  assert.ok(clipTime(at(cross + .01), cross + .01, 1) < .001);
}
