import members from "../model-members.json" with { type: "json" };
import { revealedSkill } from "../motion/rig.ts";
import type { Unit } from "../battle/frame";

// A workbench transformation or an already visible form can reveal its resources
// even when the viewer doesn't own that unit's deck.
export function visibleSkill(u: Unit) {
  return revealedSkill(u) ?? u.equippedSkill ?? u.skill;
}

// The card itself may own effects and voices in addition to its spawned members.
export const cardMembers: Readonly<Record<string, string[] | undefined>> = members;

export function cardSources(card: string) {
  return [card, ...(cardMembers[card] ?? []).filter((member) => member !== card)];
}
