import assert from "node:assert/strict";
import test from "node:test";
import { battleTime, formatTime, secondsAt, ticksAt } from "../src/battle/time.ts";
import { attackImpact } from "../src/effects/bindings/attack-impact.ts";
import { baselineCursor, endsFlight, firstContactBlast, flightContact, FrameStream } from "../src/battle/presentation.ts";
import { BattleClock } from "../src/battle/clock.ts";
import { entranceShake } from "../src/field/entrance-shake.ts";
import { drawCombatNotices } from "../src/field/combat-text.ts";
import { bodyOpacity, controlRow, WalkPath, moveStatus, rewindHidesBody, showUntargetable, slowLifetime } from "../src/battle/status-effects.ts";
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
import { activeSkillState } from "../src/match/active-skill.ts";
import { readySkillMarks } from "../src/models/skill-mark.ts";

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
  assert.equal(attackImpact("daisy", { cycle: 3 }, 0), "ivern/slam");
  assert.equal(attackImpact("hecarim", {}, 0), "hecarim/qtar");
  const first = { segment: 2, cycle: 3 };
  assert.equal(attackImpact("masteryi", first, 0), attackImpact("masteryi", { ...first, hitIndex: 1 }, 0));
});
