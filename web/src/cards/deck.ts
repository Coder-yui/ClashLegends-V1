import type { Card, Catalog, Deck } from "../platform/api";

// The catalog owns the available cards. These are the classic deck layout rules.
export const deckSize = 8;
export const activeSlots = 2;
export const blankDeck = (): Deck => ({ cards: Array(deckSize).fill(""), skills: {} });

export function skillFor(card: Card, preferred?: string) {
  return card.skills.find((s) => s.id === preferred) ?? card.skills[0];
}

// Mirror uses its own slot and the copied card's chosen skill.
export function handSkill(deck: Deck, id: string, source?: Card) {
  if (!source || !deck.cards.slice(0, activeSlots).includes(id)) return;
  return skillFor(source, deck.skills[source.id]);
}

// Preserve positions when a saved card or skill disappears from this catalog.
export function restoreDeck(catalog: Catalog, saved: Deck): Deck {
  const deck = blankDeck();
  saved.cards.slice(0, deckSize).forEach((id, i) => {
    const card = catalog.cards.find((c) => c.id === id);
    if (!card || deck.cards.includes(id)) return;
    deck.cards[i] = id;
    const skill = skillFor(card, saved.skills?.[id]);
    if (skill) deck.skills[id] = skill.id;
  });
  return deck;
}

export function replaceCard(deck: Deck, index: number, card?: Card, preferred?: string) {
  if (index < 0 || index >= deck.cards.length || (card && deck.cards.includes(card.id))) return;
  const cards = [...deck.cards],
    skills = { ...deck.skills };
  delete skills[cards[index]];
  cards[index] = card?.id ?? "";
  if (card) {
    const skill = skillFor(card, preferred);
    if (skill) skills[card.id] = skill.id;
  }
  return { cards, skills };
}

export function swapCards(deck: Deck, from: number, to: number): Deck {
  const cards = [...deck.cards];
  [cards[from], cards[to]] = [cards[to], cards[from]];
  return { cards, skills: deck.skills };
}

// Only active slots roll a new skill. Unused slots keep the player's choices.
export function randomDeck(pool: readonly Card[], preferences: Deck["skills"], random = Math.random): Deck {
  const choices = [...pool];
  const deck = blankDeck();
  for (let i = 0; i < Math.min(deckSize, choices.length); i++) {
    const j = i + Math.floor(random() * (choices.length - i));
    [choices[i], choices[j]] = [choices[j], choices[i]];
    const card = choices[i];
    deck.cards[i] = card.id;
    if (!card.skills.length) continue;
    deck.skills[card.id] =
      i < activeSlots
        ? card.skills[Math.floor(random() * card.skills.length)].id
        : skillFor(card, preferences[card.id]).id;
  }
  return deck;
}
