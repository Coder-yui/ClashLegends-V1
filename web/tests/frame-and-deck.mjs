import assert from "node:assert/strict";
import test from "node:test";
import { battleTime, formatTime, secondsAt, ticksAt } from "../src/battle/time.ts";
import { attackImpact } from "../src/effects/bindings/attack-impact.ts";
import { animationClipEffects } from "../src/effects/bindings/animation-effects.ts";
import { baselineCursor, endsFlight, firstContactBlast, flightContact, FrameStream } from "../src/battle/presentation.ts";
import { BattleClock } from "../src/battle/clock.ts";
import { entranceShake } from "../src/field/entrance-shake.ts";
import { drawCombatNotices } from "../src/field/combat-text.ts";
import { drawSummonFlight } from "../src/battle/summon-flight.ts";
import { bodyOpacity, controlRow, WalkPath, moveStatus, restoreSlowStrips, rewindHidesBody, showUntargetable, slowLifetime } from "../src/battle/status-effects.ts";
import {
  activeSlots,
  blankDeck,
  deckSize,
  randomDeck,
  replaceCard,
  restoreDeck,
  swapCards,
} from "../src/cards/deck.ts";
import { cardSources } from "../src/bindings/loadout.ts";
import { cardArt } from "../src/cards/card-art.ts";
import { formSkill, kaynFace, kaynNotice, kaynProgress, noticeSkill } from "../src/cards/kayn.ts";
import { activeSkillState } from "../src/match/active-skill.ts";
import { readySkillMarks } from "../src/models/skill-mark.ts";

test("the two Pix flights keep their fixed endpoints and bright core after Lulu leaves", () => {
  for (const side of [0, 1]) for (const sign of [-1, 1]) {
    const x = v => side ? 720 - v : v;
    const y = v => side ? 1280 - v : v;
    const flight = {source: 7, sourceScale: 1, sourceAirborne: false, airborne: true,
      origin: { x: 300, y: 820 }, destination: { x: 300 + sign * 60, y: 820 }, start: 165, arrival: 170};
    const projection = Math.cos(Math.PI / 5);
    const lift = 40 * Math.tan(Math.PI / 5);
    for (const age of [0, 3, 4.5, 5]) {
      const circles = [];
      const ctx = { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
        arc(px, py, r) { circles.push([px, py, r, this.fillStyle]); } };
      drawSummonFlight(ctx, flight, 165 + age, projection, x, y);
      const head = circles.slice(-3);
      assert.deepEqual(head.map(c => c[2]), [9, 4, 1.8]);
      for (const [px, py] of head) {
        assert.ok(Math.abs(px - x(300 + sign * 12 * age)) < 1e-6);
        assert.ok(Math.abs(py - (y(820) - lift * (.7 + (2.55 - .7) * age / 5))) < 1e-6);
      }
    }
  }
});

test("Kayn's offer can upgrade in the queue while his mirror and active body keep their own forms", () => {
  const skill = { id: "kayn.reaping-slash", image: "/play/media/battle/kayn_0.webp", cost: 2 };
  const frame = { tick: 40, pending: [], gold: 4, hand: ["mirror"], activeWait: [0],
    active: [{ caster: 7, uses: 2 }], units: [{ id: 7, kind: "kayn" }, { id: 8, kind: "kayn_slayer" }],
    kaynGrowth: { melee: 5, ranged: 3, unlocked: null } };
  assert.equal(kaynProgress(frame, "kayn"), frame.kaynGrowth);
  assert.equal(kaynProgress(frame, "mirror"), undefined);
  assert.equal(kaynNotice(frame), undefined);
  assert.equal(kaynProgress({}, "kayn"), undefined);
  const button = () => activeSkillState(frame, 0, { type: "unit" }, skill, true, null);
  for (const [form, name, icon, color] of [
    ["kayn_assassin", "影流刺客", "kayn_q_ass.png", "#2eadff"],
    ["kayn_slayer", "拉亚斯特", "kayn_q_slay.png", "#ff3d47"],
  ]) {
    frame.kaynGrowth.unlocked = [form, 40];
    assert.equal(kaynProgress(frame, "kayn"), undefined);
    assert.equal(kaynNotice(frame, 39.99), undefined);
    assert.deepEqual(kaynNotice(frame), { text: "凯隐已经升级为" + name, color });
    assert.deepEqual(kaynNotice(frame, 79.99), kaynNotice(frame));
    assert.equal(kaynNotice(frame, 80), undefined);
    assert.equal(kaynFace(form).name, name);
    assert.ok(kaynFace(form).image);
    assert.equal(kaynFace(form).image, cardArt({id: form}));
    assert.equal(formSkill(skill, form).image, "/play/media/battle/" + icon);
    assert.equal(formSkill(skill, "kayn"), skill);
    assert.equal(button().mark.skill, skill);
  }
  frame.active[0].caster = 8;
  assert.equal(button().mark.skill.image, "/play/media/battle/kayn_q_slay.png");
  assert.equal(button().skill.image, button().mark.skill.image);
});

test("Kayn's visible skill badges survive a seek without duplicating the silent casts or exposing hidden ones", () => {
  const skill = { id: "kayn.reaping-slash", image: "base" };
  const cast = (seq, team, kind) => ({ seq, tick: 80, fact: { kind: "cast", data: {
    skill: skill.id, caster: 70 + seq, sourceTeam: team, source_kind: kind,
  } } });
  const skillUses = [0, 1, 0].map(team => [80, team, skill.id]);
  const a = cast(21, 0, "kayn_slayer"), b = cast(22, 0, "kayn_assassin");
  const icons = frame => skillUses.map(use => noticeSkill({ ...frame, skillUses }, use, skill).image);
  const expected = ["/play/media/battle/kayn_q_slay.png", "base", "/play/media/battle/kayn_q_ass.png"];
  assert.deepEqual(icons({ cues: [a, b] }), expected);
  assert.deepEqual(icons({ presentation: { contactTails: [a, b] }, cues: [] }), expected);
  assert.deepEqual(icons({ presentation: { contactTails: [a] }, cues: [a, b] }), expected);
  assert.deepEqual(icons({}), ["base", "base", "base"]);
  const legacy = { ...cast(20, undefined, undefined),
    sounds: [{ owner: 90, phase: "active:cast", kind: "kayn_slayer", team: 0 }] };
  assert.deepEqual(icons({ cues: [legacy] }), [expected[0], "base", "base"]);
});

test("only a usable private unit skill marks its current caster", () => {
  const card = { type: "unit" }, skill = { id: "ashe.volley", cost: 2 };
  const frame = { active: [{ caster: 42, uses: 1 }], gold: 2, activeWait: [0], pending: [] };
  const state = (change = {}, ready = true, pending = null) =>
    activeSkillState({ ...frame, ...change }, 0, card, skill, ready, pending);
  assert.deepEqual(state().mark, { caster: 42, skill, slot: 0 });
  for (const unavailable of [
    state({}, false), state({}, true, 0), state({ pending: [[10, 1, 0]] }),
    state({ active: [null] }), state({ active: [{ caster: 42, uses: 0 }] }),
    state({ activeWait: [12] }), state({ gold: 1 }), state({ buttons: [{ locked: true }] }),
    state({ skillResource: [[4, 5, true]], buttons: [{locked: false}] }),
  ]) {
    assert.ok(unavailable.disabled);
    assert.equal(unavailable.mark, undefined);
  }
  assert.equal(activeSkillState(frame, 0, {type:"spell"}, skill, true, null).mark, undefined);
  assert.equal(state({gold: 0, activeCost: [0], buttons: [{freeRecast:true}]}).mark.caster, 42);
  assert.equal(state({skillResource: [[4, 5, false]]}).mark.caster, 42);
  const sample = readySkillMarks(() => undefined);
  const first = state().mark, next = state({active: [{caster: 99, uses: 1}]}).mark;
  assert.equal(sample([first], 0, false).get(42).progress, 0);
  const hovered = sample([{...first, highlighted:true}], 160, false).get(42);
  assert.equal(hovered.progress, .5);
  assert.ok(hovered.highlighted);
  assert.equal(sample([first], 500, false).get(42).progress, 1);
  const rebound = sample([next], 520, false);
  assert.ok(!rebound.has(42));
  assert.equal(rebound.get(99).progress, 0);
  assert.equal(sample([], 540, false).size, 0);
  assert.equal(sample([next], 560, true).get(99).progress, 1);
  assert.equal(sample(undefined, 600, false).size, 0);
});

function packet(tick, after, cursor, baseline = false) {
  const events = Array.from({ length: cursor - after }, (_, i) => ({ seq: i + after + 1, tick }));
  return { tick, presentation: { after, cursor, baseline, events, motion: { tick } } };
}
const sequences = (events) => events.map((e) => e.seq);

test("combat labels restore on seek and only the current visible body carries the latest contact", () => {
  const unit = {id: 5, x: 120, y: 800, hp: 500, controls: []};
  const contact = (target, resistance, tick, seq) =>
    ({tick, seq, fact: {kind:"resisted", data:{target, resistance}}});
  const stream = new FrameStream();
  const packet = {
    tick: 33, map: {width:760, height:1280, projection:.8},
    units: [unit, {...unit, id:6, controls:["Stasis"]}, {...unit, id:7, hp:0}],
    presentation:{baseline:true, after:5, cursor:5, events:[]},
    impactTails: [contact(5,"dodge",18,1), contact(5,"slowImmunity",20,2),
      contact(6,"dodge",21,3), contact(7,"controlImmunity",22,4), contact(8,"unstoppable",23,5)],
  };
  const draw = (tick, me, models) => {
    const {frame, incoming} = stream.read({...packet, tick});
    assert.equal(incoming.length, 0);
    const marks = [];
    const ctx = {
      globalAlpha:1, save(){}, restore(){this.globalAlpha=1;}, strokeText(){},
      translate(x,y){this.x=x;this.y=y;},
      scale(x,y){assert.equal(x,1);assert.equal(y,1/.8);},
      fillText(text){marks.push([text, this.x, this.y, this.globalAlpha]);},
    };
    drawCombatNotices(ctx, frame, me, tick, true, models);
    return marks;
  };
  assert.deepEqual(draw(33, 0), [["减速免疫",120,800,.5]]);
  assert.deepEqual(draw(33, 1), [["减速免疫",640,480,.5]]);
  assert.deepEqual(draw(36, 1), []);
  assert.deepEqual(draw(19, 0), [["闪避",120,800,1]]);
  assert.deepEqual(draw(25, 1, {bodyCenter: () => ({x:640,y:440})}), [["减速免疫",640,440,1]]);

  // A blind miss and a dodge against a different attack can coexist.
  // A seek restores the last consumed blind charge without a blind status.
  packet.units = [unit, {...unit, id:9, x:320}];
  packet.impactTails = [
    {tick:20, seq:4, fact:{kind:"missed", data:{source:5, target:9}}},
    contact(9,"dodge",20,5),
  ];
  assert.deepEqual(draw(19, 0), []);
  assert.deepEqual(draw(20, 0), [["未命中",120,800,1], ["闪避",320,800,1]]);
  assert.deepEqual(draw(33, 1), [["未命中",640,480,.5], ["闪避",440,480,.5]]);
  assert.deepEqual(draw(36, 1), []);
  packet.units = [unit];
  assert.deepEqual(draw(21, 0), [["未命中",120,800,1]]);
  unit.controls = ["Stasis"];
  assert.deepEqual(draw(21, 0), []);
  packet.units = [{...unit, controls:[], skill:"ekko.chronobreak", castStart:16, impactTick:25}];
  assert.deepEqual(draw(21, 0), []);
});

test("overhead controls share one centered row at every body size", () => {
  const marks = ["Stun", "Taunt", "Silence"];
  for (let mask = 1; mask < 8; mask++) {
    const controls = marks.filter((_, i) => mask & (1 << i));
    const row = controlRow({controls, radius: 12});
    assert.deepEqual(row, controlRow({controls, radius: 60}));
    const slots = [[row.stunX,15], [row.tauntX,6], [row.silenceX,15]].filter((_, i) => mask & (1 << i));
    const left = slots[0][0] - slots[0][1], right = slots.at(-1)[0] + slots.at(-1)[1];
    assert.equal(left + right, 0);
    for (let i = 1; i < slots.length; i++)
      assert.ok(slots[i][0] - slots[i - 1][0] >= slots[i][1] + slots[i - 1][1]);
    if (controls.includes("Silence")) assert.equal(row.lift, 26);
    assert.equal(controlRow({controls, bar:{untargetable:true}}).lift, row.lift + 18);
  }
});

test("body opacity follows the sampled state, with stasis taking precedence", () => {
  const unit = { controls: [], hidden: true };
  const protectedUnit = { ...unit, bar: { untargetable: true } };
  assert.equal(bodyOpacity(unit), .46);
  assert.equal(bodyOpacity(protectedUnit), .58);
  assert.equal(bodyOpacity({ controls: [], dormant: true }), .58);
  assert.equal(bodyOpacity({ ...protectedUnit, controls: ["Stasis"] }), 1);
  assert.equal(bodyOpacity({ ...unit, hidden: false }), 1);
});

test("Chronobreak uses only the original charge and disappearance", () => {
  const u = {skill: "ekko.chronobreak", castStart: 90, impactTick: 105, controls: [], bar: {untargetable: true}};
  assert.equal(bodyOpacity(u), 1);
  assert.equal(showUntargetable(u), false);
  assert.equal(rewindHidesBody(u, 94), false);
  assert.equal(rewindHidesBody(u, 95), true);
  assert.equal(rewindHidesBody(u, 104), true);
  assert.equal(rewindHidesBody(u, 105), false);
});

test("8+ gold spawns shake both axes irregularly for half a second with diminishing peaks", () => {
  const shake = entranceShake([
    { id: "light", type: "unit", cost: 7 },
    { id: "heavy", type: "unit", cost: 8 },
    { id: "tower", type: "building", cost: 9 },
    { id: "giant", type: "unit", cost: 10 },
  ]);
  function spawn(seq, tick, kind, team = 0) {
    return {
      map: { height: 1280, projection: 0.81 }, presentation: { cursor: seq },
      units: [{ id: seq, kind, team, deployStart: tick }],
      cues: [{ seq, tick, fact: { kind: "spawned", data: seq } }],
    };
  }
  const rest = { x: 0, y: 0 };
  assert.deepEqual(shake.sample(spawn(1, 1, "light"), 2, true), rest);
  assert.deepEqual(shake.sample(spawn(2, 2, "tower"), 3, true), rest);
  const first = spawn(3, 3, "heavy");
  assert.deepEqual(shake.sample(first, 3, true), rest);
  const next = spawn(4, 4, "giant", 1);
  const samples = Array.from({ length: 501 }, (_, ms) =>
    shake.sample(ms < 50 ? first : next, 3 + ticksAt(ms / 1000), true));
  for (const axis of ["x", "y"]) {
    assert.ok(samples.some(p => p[axis] < 0) && samples.some(p => p[axis] > 0));
  }
  const distance = samples.map(p => Math.hypot(p.x / first.map.projection, p.y));
  const peaks = distance.flatMap((d, i) => d > distance[i - 1] && d > distance[i + 1] ? [i] : []);
  assert.ok(peaks.length >= 5);
  assert.ok(new Set(peaks.slice(1).map((ms, i) => ms - peaks[i])).size >= 3);
  assert.ok(peaks.slice(1).every((ms, i) => distance[ms] < distance[peaks[i]]));
  assert.ok(distance[peaks[0]] < first.map.height * 0.005);
  assert.ok(distance[490] > 0);
  assert.deepEqual(samples[500], rest);
  const enemy = spawn(5, 23, "giant", 1);
  const other = shake.sample(enemy, 24, true);
  assert.notDeepEqual(other, rest);
  assert.notDeepEqual(other, samples[50]);
  assert.deepEqual(shake.sample(enemy, 24, true), other);
  assert.deepEqual(shake.sample(enemy, 24, false), rest);
  first.units[0].deployStart = 50;
  assert.deepEqual(shake.sample({ ...enemy, units: first.units, cues: [] }, 51, true), rest);
  shake.reset(enemy.presentation.cursor);
  assert.deepEqual(shake.sample(enemy, 24, true), rest);
  const pending = spawn(6, 64, "heavy");
  pending.units[0].deployStart = 84;
  assert.deepEqual(shake.sample(pending, 65, true), rest);
});

test("slow trails require actual self-propelled steps, even between two host frames", () => {
  const unit = { id: 3, kind: "sett", hp: 300, activity: "Chase", movementRate: 500,
    x: 0, y: 0, controls: [], facing: {x: 0, y: 1}, visual: { moveSlow: true, walked: true } };
  assert.equal(moveStatus(unit), "slow");
  const clock = new BattleClock();
  clock.push({ ...packet(4,0,0), units: [unit], shots: [] }, 0);
  clock.push({ ...packet(5,0,0), units: [{ ...unit, y: 4, visual: {...unit.visual, walked: false} }], shots: [] }, 50);
  const mid = clock.sample(125);
  assert.equal(mid.frame.units[0].y, 2);
  assert.equal(mid.frame.units[0].visual.walked, false);
  assert.equal(unit.visual.walked, true);
  for (const change of [
    {activity: "WaitingToAttack"}, {activity:"Idle"}, {activity:"Windup"}, {inFlight:true},
    {knockedBack:true}, {movementRate:0}, {visual:mid.frame.units[0].visual},
    ...["Root","Freeze","Stasis","Stun"].map(control => ({controls:[control]})),
  ]) {
    const path = new WalkPath("slow");
    path.sample(unit, 1);
    path.sample({...unit, y:2}, 2);
    assert.equal(path.points.length, 2);
    path.sample({...unit, y:5, ...change}, 3);
    assert.equal(path.points.length, 0);
    path.sample({...unit, y:7}, 4);
    assert.equal(path.points.length, 1);
  }
  const path = new WalkPath("slow");
  const sample = (tick, y, cues) => path.sample({...unit, y}, tick, cues);
  for (let i = 0; i <= 200; i++) sample(i/4, i/4);
  assert.equal(slowLifetime, 2.4);
  assert.ok(path.points.length <= ticksAt(slowLifetime)+2 && path.points.length >= ticksAt(slowLifetime));
  assert.equal(path.points.at(-1).distance, 50);
  sample(50,50);
  assert.equal(path.points.at(-1).distance, 50);
  sample(51,50); // Pursuit with no progress.
  assert.equal(path.points.length, 1);
  sample(52,52);
  sample(53,54,[{tick:53,fact:{kind:"blinked",data:[unit.id]}}]);
  assert.equal(path.points.length, 1);
  sample(54,55);
  sample(55,155);
  assert.equal(path.points.length, 1);
  sample(56,156);
  sample(15,154);
  assert.equal(path.points.length, 1);
  assert.equal(moveStatus({...unit,visual:{},movementRate:1500}), "haste");
  assert.equal(moveStatus({...unit,movementRate:1200}), "slow");
  for (const [kind, key] of [["sett","tidalHaste"],["jinx","structureHaste"],["aatrox","formHaste"]]) {
    const spedUp = {...unit,kind,visual:{[key]:[1,50]},movementRate:1300};
    assert.equal(moveStatus(spedUp), undefined);
  }
  assert.equal(moveStatus({...unit,visual:{},movementRate:1000}), undefined);
  assert.equal(moveStatus({...unit,hp:0}), undefined);
  assert.equal(moveStatus({...unit,structure:true}), undefined);
});

test("the slow wake interpolates confirmed strides without moving a retired tip past its host step", () => {
  const start = { id: 7, kind: "hecarim", hp: 500, movementRate: 500, activity: "March",
    controls: [], facing: {x:0, y:1}, x:3, y:4, visual:{ moveSlow:true, walked:true } };
  for (const [extendsWalk, change] of [
    [true, {}], [false, {visual:{walked:true}, movementRate:1000}],
    [false, {visual:{moveSlow:true, walked:false}}], [false, {controls:["Root"]}],
    [false, {knockedBack:true}], [false, {x:25}], [false, {x:3}], [false, {hp:0}],
  ]) {
    const clock = new BattleClock();
    clock.push({ ...packet(66,0,0), units:[start], shots:[] }, 0);
    clock.push({ ...packet(67,0,0), units:[{...start, x:7, ...change}], shots:[] }, 50);
    const {frame, tick} = clock.sample(137.5);
    assert.equal(tick, 66.75);
    const path = new WalkPath("slow");
    path.sample({...start, x:0, y:0}, 65);
    const points = path.slowPoints(frame.units[0], tick, frame);
    const confirmed = [{x:0,y:0,tick:65,distance:0}, {x:3,y:4,tick:66,distance:5}];
    assert.deepEqual(points, extendsWalk ? [...confirmed, {x:6,y:4,tick:66.75,distance:8}] : confirmed);
    assert.deepEqual(path.points, confirmed);
    assert.deepEqual(path.slowPoints(frame.units[0], tick, frame), points);
  }
});

test("a recovered slow strip keeps the distance walked before its retained window", () => {
  const active = new Map(), strips = [];
  const points = Array.from({ length: 49 }, (_, i) => ({ x: 3 * i, y: 4 * i }));
  const presentation = { slowStrips: [
    { id: 7, start: 5, first: 17, distance: 60, points },
    { id: 8, start: 11, first: 11, points: points.slice(0, 25) },
  ] };
  restoreSlowStrips({ tick: 65, presentation }, active, (_, path, end) => strips.push([path.start, end.distance]));
  assert.deepEqual(strips, [[5, 300], [11, 120]]);
  assert.equal(active.has(8), false);
  const moving = active.get(7);
  moving.sample({ x: 147, y: 196, activity: "Chase", movementRate: 700, controls: [] }, 66);
  assert.equal(moving.points.at(-1).distance, 305);
  assert.equal(moving.points[0].distance, 65);
});

test("silent contacts survive a batched baseline but never become live or cross a seek", () => {
  const stream = new FrameStream();
  const first = packet(20, 0, 3, true);
  first.presentation.contactTails = [{seq: 2, tick: 18, fact: {kind: "effectBlocked", data: 86}}];
  assert.equal(baselineCursor(stream.read(first).frame), 3);
  const next = stream.read(packet(21, 3, 4));
  assert.equal(baselineCursor(next.frame), 3);
  assert.deepEqual(next.frame.presentation.contactTails, first.presentation.contactTails);
  assert.deepEqual(sequences(next.frame.cues), [4]);
  assert.deepEqual(sequences(next.incoming), [4]);
  assert.equal(stream.read(packet(17, 0, 2, true)).frame.presentation.contactTails, undefined);
});

test("a contact keeps the same visible path before a batched paint or a seek", () => {
  for (const baseline of [true, false]) for (const hide of [true, false]) {
    const reader = new FrameStream();
    const hit = { seq: 1, tick: 10, fact: { kind: "damage", data: { target: 9 } },
      receiver: { x: 200, y: 90, radius: 18, through: 14 } };
    if (!baseline) reader.read(packet(9, 0, 0, true));
    const frame = tick => reader.read({
      tick, units: hide && tick === 12 ? [] : [{id: 9, x: tick, y: tick * 2, radius: 18, controls: [], kind: "training_unit_dummy"}],
      presentation: { cursor: 1, after: 0, events: [hit],
        ...(baseline && tick === 10 && { baseline: true, contactTails: [hit] }) },
    });
    const path = ({frame: f}) => (baseline ? f.presentation.contactTails : f.cues)[0].receiver.path;
    const initial = frame(10), first = frame(11);
    frame(12); frame(13); frame(14);
    const after = frame(15);
    assert.equal(path(initial), undefined);
    assert.deepEqual(path(first), [[11, 11, 22, 18]]);
    assert.deepEqual(path(after), (hide ? [11] : [11,12,13,14]).map(t => [t,t,2*t,18]));
    assert.deepEqual(after.incoming, []);
    assert.equal(reader.read(packet(9,0,0,true)).frame.presentation.contactTails, undefined);
  }
});

test("a delta before the first paint keeps visible bodies and projectile paths without reviving a prior timeline", () => {
  const stream = new FrameStream();
  const body = {id:7,kind:"soul_tentacle",x:80,y:120,radius:24,team:1,deployStart:4,readyTick:24,
    facing:{x:0,y:1}, alternateForm:false, equip:"private"};
  const keys = [[24, { activity:"Idle" }]], motion = {7:{keys,hit:29}};
  const shotPaths = {9:[[28,{x:45,y:51},{x:80,y:120}]]};
  const frame = stream.read({ tick:30, units:[body], presentation:{ after:4,cursor:4,events:[],motion,shotPaths } }).frame;
  const delta = (tick, events=[]) => stream.read({ tick, units:[], presentation:{
    after:4, cursor:5, events,
  } });
  const died = { tick:30,seq:5,fact:{kind:"died",data:7} };
  const { frame: next, incoming } = delta(31, [died]);
  assert.deepEqual(incoming,[died]);
  assert.equal(baselineCursor(next),4);
  assert.equal(next.presentation.shotPaths,shotPaths);
  assert.equal(frame.presentation.motion[7].death,undefined);
  const restored = next.presentation.motion[7];
  assert.equal(restored.keys,keys);
  assert.equal(restored.death[0],30);
  assert.equal(restored.death[1].deployStart,4);
  assert.equal(restored.death[1].equip,undefined);
  assert.equal(restored.hit,undefined);
  assert.equal(delta(32).frame.presentation.motion[7],restored);
  assert.equal(delta(36).frame.presentation.motion,undefined);
  stream.read(frame);
  stream.reconnect();
  assert.equal(delta(32).frame.presentation.shotPaths,undefined);
});

test("a first paint after a bounce keeps only the new public arc, then its silent tail", () => {
  const stream = new FrameStream();
  const origin = {x: 70, y: 120}, direction = {x: 0, y: -1};
  const groundArc = { first: { x: 70, y: 83 }, step: 10, impact: 48, hopDistance: 18, hopTicks: 2 };
  const shot = (bounce, y) => ({id: 22, owner: 7, target: 8, sourceKind: "ziggs", born: 45,
    origin, direction, bounce, groundArc, position: {x: 70, y}});
  const first = shot(0, 91), second = shot(1, 83), last = shot(1, 75);
  const path = [[47, first.position, {x: 70, y: 60}]];
  const send = (tick, shots, seed = {}) => stream.read({tick, shots, units: [],
    presentation: {after: 5, cursor: 5, events: [], ...seed}}).frame;
  const before = send(47, [first], {shotPaths: {22: path}});
  const current = send(48, [second]);
  send(49, [last]);
  const end = send(50, []);
  assert.deepEqual(before.presentation.shotPaths[22], path);
  assert.deepEqual(current.presentation.shotPaths[22], [[48, second.position, origin]]);
  assert.deepEqual(end.presentation.shotPaths[22], [[48, second.position, origin], [49, last.position, origin]]);
  assert.deepEqual(end.presentation.shotTails, [{stop: 50, shot: last, aim: undefined}]);
  assert.deepEqual(end.shots, []);
  assert.deepEqual(end.cues, []);
  send(68, [], {baseline: true, shotTails: end.presentation.shotTails, shotPaths: end.presentation.shotPaths});
  assert.equal(send(69, []).presentation.shotTails[0].shot.groundArc, groundArc);
  const retired = send(70, []);
  assert.equal(retired.presentation.shotTails, undefined);
  assert.equal(retired.presentation.shotPaths, undefined);
  assert.equal(send(71, [], {baseline: true}).presentation.shotPaths, undefined);
});

test("a defended projectile records its terminal point only on the silent flight tail", () => {
  const stream = new FrameStream();
  const target = {id: 8, kind: "sivir", radius: 20, x: 110, y: 80, controls: []};
  const shot = {id: 22, owner: 7, target: 8, sourceKind: "teemo", born: 45,
    origin: {x: 110, y: 200}, position: {x: 110, y: 95}};
  const position = {x: 111, y: 82};
  stream.read({tick: 48, shots: [shot], units: [target], presentation: {after: 5, cursor: 5, events: [],
    shotPaths: {22: [[48, shot.position, {x: 110, y: 80}]]}}});
  const end = stream.read({tick: 49, shots: [], units: [{...target, ...position}],
    presentation: {after: 5, cursor: 6, events: [{seq: 6, tick: 49, fact: {
      kind: "projectileDefended", data: {projectile: 22, target: 8, path: "homing", defense: "shield", position},
    }}]}});
  assert.deepEqual(end.frame.presentation.shotTails, [{stop: 49, shot,
    aim: {x: 110, y: 80, radius: 20, air: false}, defended: position}]);
  assert.equal(end.frame.presentation.contactTails, undefined);
  assert.deepEqual(stream.read({tick: 50, shots: [], units: [target],
    presentation: {after: 6, cursor: 6, events: []}}).incoming, []);
});

test("batched releases keep the public muzzle position and only earlier flinches", () => {
  const owner = {id: 7, kind: "jinx", controls: [], x: 24, y: 51, facing: {x: 0, y: -1}};
  const target = {id: 8, kind: "teemo", controls: [], x: 24, y: 18, radius: 13};
  const shot = {id: 12, owner: 7, sourceKind: "jinx", target: 8, born: 12,
    origin: {x: 23, y: 50}, position: {x: 24, y: 38}};
  const hit = {kind: "damage", data: {target: 7, lost: 0, killed: false}};
  const fired = {kind: "fired", data: [7, 8, 12]};
  for (const early of [true, false]) {
    const stream = new FrameStream();
    stream.read({tick: 11, units: [owner, target], shots: [],
      presentation: {after: 1, cursor: 1, events: [], motion: {7: {keys: []}}}});
    const events = (early ? [hit, fired] : [fired, hit]).map((fact, i) => ({tick: 12, seq: i + 2, fact}));
    const release = stream.read({tick: 12, units: [owner, target], shots: [shot],
      presentation: {after: 1, cursor: 3, events}}).frame;
    assert.deepEqual(release.presentation.shotPaths[12][0][3], [{x: 24, y: 51}, early ? 12 : null]);
    const next = stream.read({tick: 13, units: [owner], shots: [],
      presentation: {after: 3, cursor: 3, events: []}});
    assert.deepEqual(next.frame.presentation.shotTails[0].aim, {x: 24, y: 18, radius: 13, air: false});
    assert.equal(next.frame.presentation.motion[7].hit, 12);
    assert.deepEqual(next.incoming, []);
  }
});

test("batched Jinx weapon changes preserve the previous pose and split streaks at stasis", () => {
  const stream = new FrameStream();
  const facing = {x: 0, y: 1};
  const render = (tick, extra = {}) => stream.read({tick, units: [{
    id: 7, kind: "jinx", x: tick, y: 30, facing, controls: tick === 22 ? ["Stasis"] : [],
    alternateForm: tick === 21, visual: {structureHaste: [18, 90], stasisExit: tick > 22 ? 23 : undefined},
  }], presentation: {after: 0, cursor: 0, events: [], ...extra}}).frame.presentation.motion[7];
  const initial = render(20, {motion: {7: {keys: [], streaks: {start: 18, from: 18,
    points: [[20, {x: 20, y: 30}, facing]]}}}});
  render(21);
  const paused = render(22);
  assert.deepEqual(paused.streaks.points.map(p => p[0]), [20, 21]);
  assert.equal(paused.keys.at(-1)[1].alternateForm, true);
  render(23);
  const resumed = render(24);
  assert.deepEqual(resumed.streaks, {start: 18, from: 23, points: [[23, {x: 23, y: 30}, facing]]});
  assert.equal(initial.streaks.points.length, 1);
});

test("a blind dart seeds only its two emission steps across a render gap", () => {
  for (const empowered of [false, true]) {
    const stream = new FrameStream();
    const hit = {seq: 1, tick: 11, fact: {kind: "projectileHit", data: {
      source_kind: "teemo", target: 7, empowered,
    }}};
    const render = tick => stream.read({
      tick, presentation: {after: tick <= 11 ? 0 : 1, cursor: tick < 11 ? 0 : 1,
        events: tick === 11 ? [hit] : [], ...(tick === 10 ? {motion: {7: {keys: []}}} : {})},
      units: [{id: 7, kind: "ashe", facing: {x: 0, y: -1}, radius: 24, x: tick, y: 10, controls: [], visual: {}}],
    }).frame.presentation.motion[7];
    for (let tick = 10; tick <= 14; tick++) render(tick);
    assert.deepEqual(render(15).idleTrail?.map(([t, p]) => [t, p.x]), empowered ? [[11, 11], [12, 12]] : undefined);
  }
});

test("a blind dart shares two head samples with a drain without prolonging the channel", () => {
  const stream = new FrameStream();
  const hit = {seq: 1, tick: 11, fact: {kind: "projectileHit", data: {
    source_kind: "teemo", target: 7, empowered: true,
  }}};
  const render = tick => stream.read({
    tick, presentation: {after: tick <= 11 ? 0 : 1, cursor: tick < 11 ? 0 : 1,
      events: tick === 11 ? [hit] : [], ...(tick === 10 ? {motion: {7: {keys: []}, 8: {keys: []}}} : {})},
    units: [
      {id: 7, kind: "scarecrow", facing: {x: 0, y: 1}, radius: 24, x: tick, y: 10, controls: [],
        activity: tick < 11 ? "Idle" : tick < 14 ? "Channeling" : "Recover",
        visual: tick === 11 || tick === 12 ? {drainTargets: [8]} : {}},
      {id: 8, kind: "ashe", facing: {x: 0, y: -1}, radius: 24, x: 31, y: tick, controls: [], visual: {}},
    ],
  }).frame.presentation.motion;
  for (let tick = 10; tick <= 12; tick++) render(tick);
  const warm = render(13);
  assert.deepEqual(warm[8].drain.map(([t, p]) => [t, p.y]), [[11, 11], [12, 12]]);
  const transition = render(14);
  assert.deepEqual(transition[7].drainSource.map(([t, p]) => [t, p.x]), [[11, 11], [12, 12]]);
  assert.equal(transition[8].drain, undefined);
  const ended = render(15);
  assert.equal(ended[7].drainSource, undefined);
  assert.deepEqual(ended[7].idleTrail.map(([t, p]) => [t, p.x]), [[11, 11], [12, 12]]);
});

test("a compressed socket path holds the last stationary root at a window boundary", () => {
  const stream = new FrameStream();
  const facing = {x: 0, y: -1};
  const roots = [48, 61].map(t => [t, {x: t, y: 10}, facing, 24, null]);
  const render = tick => stream.read({
    tick, presentation: {after: 0, cursor: 0, events: [], ...(tick === 80 ? {
      motion: {7: {keys: [], idleTrail: roots}},
    } : {})},
    units: [{id: 7, kind: "jinx", facing, radius: 24, x: 61, y: 10, controls: [], visual: {}}],
  }).frame.presentation.motion[7];
  const initial = render(80);
  render(81);
  assert.deepEqual(render(82).idleTrail.slice(0, 2).map(([t, p]) => [t, p.x]), [[60, 48], [61, 61]]);
  assert.deepEqual(render(83).idleTrail[0], roots[1]);
  assert.equal(initial.idleTrail[0][0], 48);
});

test("delayed first paint retains fitted births across thaw and drops them after the tail", () => {
  const facing = {x: 0, y: -1};
  for (const [kind, start, window] of [["samira", 25, 20], ["tryndamere", 25, 60], ["daisy", 5, 20]]) {
    const pose = kind === "daisy" ? {activity: "Deploying"} : {activity: "Recover", attack: {start}};
    const frozenPose = {tick: 30, facing, controls: [], visual: {}, ...pose};
    for (const first of [103, 103 + window]) {
      const stream = new FrameStream();
      const keys = [[30, {frozenAt: 30, ...pose}]];
      if (first >= 105) keys.push([105, {activity: "Idle"}]);
      const roots = [[start, {x: 3, y: 10}, facing, 24, null]];
      const render = tick => stream.read({
        tick, presentation: {after: 0, cursor: 0, events: [], ...(tick === first ? {
          motion: {7: {keys, idleTrail: roots}},
        } : {})},
        units: [{id: 7, kind, deployStart: 5, facing, radius: 24, x: 3, y: 10, visual: {},
          ...(tick < 105 ? {controls: ["Freeze"], frozenPose} : {controls: [], activity: "Idle"})}],
      }).frame.presentation.motion[7].idleTrail[0][0];
      for (let t = first; t <= first + 2; t++) assert.equal(render(t), start, kind);
      assert.equal(render(first + 3), first < 105 ? start : 105, kind);
    }
  }
});

test("Wild Growth keeps the puff origins through its last fractional cast step", () => {
  const stream = new FrameStream();
  const facing = {x: 0, y: -1};
  const render = tick => stream.read({
    tick, presentation: {after: 0, cursor: 0, events: [], ...(tick === 79 ? {
      motion: {7: {keys: [], idleTrail: [[77, {x: 300, y: 900}, facing, 22.1, null]]}},
    } : {})},
    units: [{id: 7, kind: "lulu", x: 300, y: tick < 82 ? 900 : 897, radius: 22.1,
      controls: [], facing, visual: {}, skill: tick < 82 ? "lulu.wild-growth" : null, castStart: 77}],
  }).frame.presentation.motion[7];
  render(79);
  render(80);
  render(81);
  assert.deepEqual(render(82).idleTrail.map(([t, p]) => [t, p.y]), [[77, 900], [80, 900], [81, 900]]);
  assert.equal(render(83).idleTrail, undefined);
});

test("root spheres retain both sides of a blink for the full detached lifetime", () => {
  const stream = new FrameStream();
  const facing = {x: 0, y: -1};
  const roots = [79, 95].map(t => [t, {x: t, y: 10}, facing, 20, null]);
  const render = tick => stream.read({
    tick, presentation: {after: 0, cursor: 0, events: [], ...(tick === 124 ? {
      motion: {7: {keys: [], idleTrail: roots}},
    } : {})},
    units: [{id: 7, kind: "ekko", facing, radius: 20, x: 95, y: 10, controls: ["Root"], visual: {}}],
  }).frame.presentation.motion[7];
  render(124);
  render(125);
  assert.deepEqual(render(126).idleTrail.slice(0, 2).map(([t, p]) => [t, p.x]), [[94, 79], [95, 95]]);
  assert.deepEqual(render(127).idleTrail[0], roots[1]);
  assert.equal(roots[0][0], 79);
});

test("a cancelled Haymaker keeps its first swipe sample while the pose is frozen", () => {
  const stream = new FrameStream();
  const facing = {x: 0, y: -1};
  const frozenPose = {tick: 63, facing, skill: "sett.haymaker", castStart: 58, controls: [], visual: {}};
  const render = tick => stream.read({
    tick, presentation: {after: 0, cursor: 0, events: [], ...(tick === 80 ? {
      motion: {7: {keys: [], idleTrail: [58, 63, 64].map(t => [t, {x: 3, y: 10}, facing, 24, null])}},
    } : {})},
    units: [{id: 7, kind: "sett", facing, radius: 24, x: 3, y: 10, visual: {},
      ...(tick < 84 ? {controls: ["Freeze"], frozenPose} : {controls: []})}],
  }).frame.presentation.motion[7];
  for (let tick = 80; tick <= 83; tick++) assert.equal(render(tick).idleTrail[0][0], 58);
  render(84);
  assert.equal(render(85).idleTrail[0][0], 64);
});

test("Snip Snip keeps the first turn until the last cut hands off to an attack", () => {
  const stream = new FrameStream();
  const facing = {x: 0, y: -1};
  const roots = [58, 59, 70].map(t => [t, {x: 3, y: 10}, t <= 58 ? {x: 1, y: 0} : facing, 20, null]);
  const render = tick => stream.read({
    tick, presentation: {after: 0, cursor: 0, events: [], ...(tick === 81 ? {
      motion: {7: {keys: [], idleTrail: roots}},
    } : {})},
    units: [{id: 7, kind: "gwen", facing, radius: 20, x: 3, y: 10, visual: {}, controls: [],
      ...(tick < 85 ? {skill: "gwen.snip-snip", castStart: 58} : {attack: {start: 85}})}],
  }).frame.presentation.motion[7];
  for (let tick = 81; tick <= 84; tick++) render(tick);
  const casting = render(85);
  assert.deepEqual(casting.idleTrail.slice(0, 2), roots.slice(0, 2));
  assert.equal(render(86).idleTrail[0][0], 65);
});

test("the first public socket history sample after stasis starts at the exit pose", () => {
  const stream = new FrameStream();
  const facing = {x: 0, y: -1};
  const render = (tick, extra = {}) => stream.read({
    tick, presentation: {after: 0, cursor: 0, events: [], ...extra},
    units: [{id: 7, kind: "hecarim", facing, radius: 24, x: tick, y: 10,
      controls: tick < 22 ? ["Stasis"] : [], visual: tick < 22 ? {} : {stasisExit: 22}}],
  }).frame.presentation.motion[7];
  const old = render(20, {motion: {7: {keys: [], idleTrail: [[19, {x: 19, y: 10}, facing, 24, null]]}}});
  render(21);
  assert.deepEqual(render(22).idleTrail, [[22, {x: 22, y: 10}, facing, 24, null]]);
  render(23);
  assert.deepEqual(render(24).idleTrail.map(sample => sample[0]), [22, 23]);
  assert.equal(old.idleTrail[0][0], 19);
});

test("a batched slow strip follows walking, stops at a blink, and clears on a seek or a full lab frame", () => {
  const first = packet(22,0,0,true);
  first.presentation.slowStrips = [{id:7,start:1,first:21,distance:42,points:[{x:2,y:3},{x:5,y:7}]}];
  const unit = {id:7, x:8,y:11,hp:100,activity:"Chase",movementRate:700,controls:[],visual:{moveSlow:true}};
  for (const blink of [false,true]) {
    const stream = new FrameStream();
    stream.read(first);
    const events = blink ? [{tick:23,seq:1,fact:{kind:"blinked",data:[7]}}] : [];
    const {frame} = stream.read({tick:23, units:[unit],presentation:{after:0,cursor:events.length,events}});
    const active = new Map(), out = [];
    restoreSlowStrips(frame,active,(_,path,end)=>out.push([path.start,end.tick,end.distance]));
    assert.deepEqual(out,[[1,blink ? 22 : 23,blink ? 47 : 52]]);
    assert.equal(active.get(7).start,blink ? 23 : 1);
    assert.equal(active.get(7).points.length,blink ? 1 : 3);
    assert.equal(first.presentation.slowStrips[0].points.length,2);
    assert.equal(stream.read(packet(23,0,1)).frame.presentation.slowStrips,undefined);
    stream.read(first);
    assert.equal(stream.read(packet(22,0,0,true)).frame.presentation.slowStrips,undefined);
  }
});

test("slow history preserves off-screen turns beyond the initial baseline and retires each tail", () => {
  const stream = new FrameStream();
  const walk = (tick, x, y, active) => stream.read({ tick, presentation: { after:0, cursor:0, events:[] },
    units:[{id:7, kind:"hecarim", x, y, hp:500, activity:"March", controls:[], movementRate:500,
      visual:{moveSlow:active, walked:true}}] }).frame.presentation.slowStrips;
  for (let t = 0; t < 35; t++) walk(t, 0, 0, false);
  walk(35, 0, 0, true);
  walk(36, 3, 4, true);
  const early = walk(37, 6, 0, true);
  walk(38, 9, 4, false);
  walk(39, 15, 4, true);
  walk(40, 18, 8, true);
  const traces = walk(40, 19, 7, true); // replace, never append a duplicate
  assert.deepEqual(traces.map(s => [s.start, s.points]), [
    [35, [{x:0,y:0}, {x:3,y:4}, {x:6,y:0}]], [39, [{x:15,y:4}, {x:19,y:7}]],
  ]);
  assert.equal(early.length, 1);
  for (let t = 41; t < 85; t++) assert.equal(walk(t, 20, 7, false).length, 2);
  assert.deepEqual(walk(85, 20, 7, false).map(s => s.start), [39]);
  assert.equal(walk(88, 20, 7, false), undefined);
  for (let t = 89; t < 155; t++) walk(t, t * 3, t * 4, true);
  const [long] = walk(155, 465, 620, true);
  assert.deepEqual([long.start, long.first, long.distance, long.points.length], [89, 107, 90, 49]);
  stream.reconnect();
  assert.equal(walk(15, 0, 0, false), undefined);
});

test("an intermediate turn and a new channel survive multiple deltas before the first paint", () => {
  const stream = new FrameStream();
  const first = packet(22, 0, 0, true);
  first.presentation.motion = {8:{keys:[[20,{activity:"Idle"}]]}};
  first.presentation.slowStrips = [{id:7,start:1,first:21,distance:42,points:[{x:2,y:3},{x:5,y:7}]}];
  stream.read(first);
  const receive = (tick,x,y,walking) => stream.read({tick, presentation:{after:0,cursor:0,events:[]}, units:[
    {id:7, x,y,hp:100,activity:"Chase",movementRate:700,controls:[],visual:{moveSlow:walking}},
    {id:8,kind:"scarecrow",x:85,y:123,activity:"Channeling",since:23,target:7,
      equippedSkill:"private",controls:[],visual:{action:["channel",23,28]}},
  ]}).frame;
  const turn = receive(23,8,11,true);
  receive(24,11,7,true);
  const stopped = receive(25,14,7,false);
  const active = new Map(), out = [];
  restoreSlowStrips(stopped, active, (_,path,end) => out.push([path.start,end.tick,end.distance]));
  assert.deepEqual(out,[[1,24,57]]);
  assert.equal(active.size,0);
  assert.equal(turn.presentation.slowStrips[0].points.length,3);
  assert.equal(turn.presentation.motion[8].keys.length,1);
  const keys = stopped.presentation.motion[8].keys;
  assert.deepEqual(keys.map(([tick,pose]) => [tick,pose.activity]),[[20,"Idle"],[23,"Channeling"],[24,"Channeling"]]);
  assert.equal(keys[1][1].target,7);
  assert.equal(keys[1][1].x,undefined);
  assert.equal(keys[1][1].equippedSkill,undefined);
  assert.deepEqual(stopped.cues,[]);
});

test("snapshots keep motion, skip historical cues and accept new events at the same tick", () => {
  const stream = new FrameStream();
  const first = packet(20, 0, 3);
  const start = stream.read(first);
  assert.equal(start.frame.presentation.motion, first.presentation.motion);
  assert.equal(start.frame.baseline, 1);
  assert.deepEqual(start.frame.cues, []);
  assert.deepEqual(start.incoming, []);
  const next = stream.read(packet(20, 2, 5));
  assert.deepEqual(sequences(next.incoming), [4, 5]);
  const overlap = stream.read(packet(21, 3, 6));
  assert.deepEqual(sequences(overlap.incoming), [6]);
  assert.deepEqual(sequences(overlap.frame.cues), [4, 5, 6]);
  assert.deepEqual(stream.read(packet(21, 4, 6)).incoming, []);
  assert.deepEqual(sequences(stream.read(packet(44, 6, 6)).frame.cues), [4, 5, 6]);
  assert.deepEqual(sequences(stream.read(packet(45, 6, 6)).frame.cues), [6]);
  assert.deepEqual(sequences(next.frame.cues), [4, 5]);
});

test("gap, cursor rollback, rewind, seek, explicit baseline and reconnect reset only this viewer", () => {
  const stream = new FrameStream();
  const other = new FrameStream();
  stream.read(packet(10, 1, 3), 1);
  other.read(packet(10, 1, 3), 1);
  stream.read(packet(11, 3, 4), 1);
  let count = 1;
  function reset(frame, epoch = 1) {
    const result = stream.read(frame, epoch);
    assert.equal(result.reset, true);
    assert.equal(result.frame.baseline, ++count);
    assert.deepEqual(result.frame.cues, []);
    assert.deepEqual(result.incoming, []);
  }
  reset(packet(13, 5, 7));
  reset(packet(14, 2, 6));
  reset(packet(9, 4, 6));
  reset(packet(9, 4, 6), 2);
  reset(packet(10, 6, 7, true), 2);
  stream.reconnect();
  reset(packet(10, 6, 7), 2);
  assert.deepEqual(sequences(stream.read(packet(11, 7, 8), 2).incoming), [8]);
  assert.deepEqual(sequences(other.read(packet(11, 3, 4), 1).incoming), [4]);
});

const cards = Array.from({ length: 10 }, (_, i) => ({
  id: String(i),
  skills: i === 9 ? [] : [{ id: "a" }, { id: "b" }],
}));

test("restore removes invalid entries in place and falls back only for missing skills", () => {
  const saved = {
    cards: ["1", "2", "gone", "1", "9", "", "7", "8", "3"],
    skills: { 1: "b", 2: "gone", 9: "a", gone: "a" },
  };
  const deck = restoreDeck({ cards }, saved);
  assert.deepEqual(deck.cards, ["1", "2", "", "", "9", "", "7", "8"]);
  assert.deepEqual(deck.skills, { 1: "b", 2: "a", 7: "a", 8: "a" });
  assert.equal(saved.cards.length, 9);
});

test("editing and dragging keep choices on the card and leave previous decks intact", () => {
  const first = replaceCard(blankDeck(), 0, cards[1], "b");
  assert.equal(replaceCard(first, 1, cards[1]), undefined);
  const moved = swapCards(first, 0, 4);
  assert.equal(first.cards[0], "1");
  assert.equal(moved.cards[4], "1");
  assert.equal(moved.skills["1"], "b");
  const next = replaceCard(moved, 4, cards[2]);
  assert.deepEqual(next.skills, { 2: "a" });
  assert.deepEqual(replaceCard(next, 4), blankDeck());
});

test("random selection is without replacement and rolls skills only for active slots", () => {
  const prefs = Object.fromEntries(cards.map((card) => [card.id, "b"]));
  const deck = randomDeck(cards, prefs, () => 0);
  assert.equal(activeSlots, 2);
  assert.equal(deckSize, 8);
  assert.equal(new Set(deck.cards).size, deckSize);
  assert.deepEqual(
    deck.cards.map((id) => deck.skills[id]),
    ["a", "a", "b", "b", "b", "b", "b", "b"],
  );
  assert.deepEqual(randomDeck([], prefs), blankDeck());
});

test("audio and effects include both a card and its spawned members once", () => {
  const kinds = card => cardSources(card).map(s => s.kind);
  assert.deepEqual(kinds("ashe"), ["ashe"]);
  assert.deepEqual(kinds("minion_squad"), ["minion_squad", "melee_minion", "ranged_minion"]);
  assert.deepEqual(kinds("airdrop_bear"), ["airdrop_bear", "tibbers"]);
  const squad = "heavy_minion_squad.hand-of-baron";
  assert.deepEqual(cardSources("heavy_minion_squad", squad).map(s => s.skill), [squad, squad, squad]);
  assert.equal(cardSources("ivern", "ivern.daisy")[1].skill, undefined);
  assert.equal(cardSources("kayle", "kayle.celestial-blessing")[1].skill, "kayle.celestial-blessing");
});

test("fractional poses, live clocks and elapsed media retain their own rounding", () => {
  assert.equal(ticksAt(secondsAt(11.5)), 11.5);
  assert.equal(battleTime(1199, "live"), "1:00");
  assert.equal(battleTime(1199), "0:59");
  assert.equal(battleTime(1200), "1:00");
  assert.equal(formatTime(61.9), "1:01");
});

test("impact triggers distinguish a defended flight, a burst and an actual recipient", () => {
  const shot = { projectile: 8, target: 5, position: { x: 4, y: 9 }, path: "first", source_kind: "corki" };
  const burst = { ...shot, splash: [shot.position, 35, false] };
  assert.equal(firstContactBlast({ ...shot, trigger: "firstContact" }), true);
  assert.equal(firstContactBlast({ ...burst, trigger: "recipient" }), false);
  assert.equal(firstContactBlast(burst), true);
  assert.equal(firstContactBlast({ ...burst, source_kind: "jinx" }), false);
  for (const path of ["homing", "first", "pierce", "return", "ground"]) {
    const hit = { ...shot, defense: "shield", path };
    const cue = { fact: { kind: "projectileDefended", data: hit } };
    assert.equal(flightContact(cue), hit);
    assert.equal(endsFlight(hit), path === "homing" || path === "first");
  }
  assert.equal(flightContact({ fact: { kind: "projectileLost", data: 8 } }), undefined);
  assert.equal(attackImpact("aatrox", { passive: true }, 0), "aatrox/passive_hit");
  assert.equal(attackImpact("jayce", { first: true, form: true }, 0), "jayce/first_hit_m");
  assert.equal(attackImpact("jayce", { first: true, form: false }, 0), "jayce/first_hit_r");
  // Damage at F18 must not duplicate the caster's F20 fist slam on the target.
  assert.equal(attackImpact("daisy", { cycle: 3 }, 0), undefined);
  assert.deepEqual(animationClipEffects("daisy", "Attack3"), {
    fps: 30, events: [{system: "ivern/slam", frame: 20, bone: "BuffBone_Cstm_Attack", finish: true}],
  });
  assert.equal(attackImpact("hecarim", {}, 0), "hecarim/qtar");
  for (const kind of ["soul_tentacle", "thorn_spitter", "vine_lasher"]) {
    assert.equal(attackImpact(kind, {}, 0), undefined);
    assert.equal(attackImpact(kind, { empowered: true }, 0), undefined);
    assert.equal(attackImpact(kind, { buff: true }, 0), kind + "/hit");
  }
  const first = { segment: 2, cycle: 3 };
  assert.equal(attackImpact("masteryi", first, 0), attackImpact("masteryi", { ...first, hitIndex: 1 }, 0));
});
