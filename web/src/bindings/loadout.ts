import { revealedSkill } from "../motion/rig.ts";
import type { Unit } from "../battle/frame";

// A workbench transformation or an already visible form can reveal its resources
// even when the viewer doesn't own that unit's deck.
export function visibleSkill(u: Unit) {
  return revealedSkill(u) ?? u.equippedSkill ?? u.skill;
}
