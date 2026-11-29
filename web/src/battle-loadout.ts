import type { Unit } from "./battle-field";

// A workbench transformation or an already visible form can reveal its resources
// even when the viewer doesn't own that unit's deck.
export function visibleSkill(u: Unit) {
  if (u.kind === "aatrox" &&
      (u.alternateForm || u.visual?.formStart !== undefined || u.visual?.swordLanding !== undefined))
    return "aatrox.world-ender";
  return u.equippedSkill ?? u.skill;
}
