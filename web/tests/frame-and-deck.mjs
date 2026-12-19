import assert from "node:assert/strict";
import test from "node:test";
import { battleTime, formatTime, secondsAt, ticksAt } from "../src/battle/time.ts";
import { FrameStream } from "../src/battle/presentation.ts";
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

function packet(tick, after, cursor, baseline = false) {
  const events = Array.from({ length: cursor - after }, (_, i) => ({ seq: i + after + 1, tick }));
  return { tick, presentation: { after, cursor, baseline, events, motion: { tick } } };
}
const sequences = (events) => events.map((e) => e.seq);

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
  assert.deepEqual(cardSources("ashe"), ["ashe"]);
  assert.deepEqual(cardSources("minion_squad"), ["minion_squad", "melee_minion", "ranged_minion"]);
  assert.deepEqual(cardSources("airdrop_bear"), ["airdrop_bear", "tibbers"]);
});

test("fractional poses, live clocks and elapsed media retain their own rounding", () => {
  assert.equal(ticksAt(secondsAt(11.5)), 11.5);
  assert.equal(battleTime(1199, "live"), "1:00");
  assert.equal(battleTime(1199), "0:59");
  assert.equal(battleTime(1200), "1:00");
  assert.equal(formatTime(61.9), "1:01");
});
