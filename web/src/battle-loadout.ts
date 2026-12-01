import { unitPresentation } from "./unit-presentation";
import type { Unit } from "./battle-field";

// A workbench transformation or an already visible form can reveal its resources
// even when the viewer doesn't own that unit's deck.
export function visibleSkill(u: Unit) {
  return unitPresentation[u.kind]?.revealedSkill?.(u) ?? u.equippedSkill ?? u.skill;
}
