import type { Unit } from "./battle-field";

// A workbench transformation or an already visible form can reveal its resources
// even when the viewer doesn't own that unit's deck.
export function visibleSkill(u: Unit) {
  if (u.kind === "aatrox" &&
      (u.alternateForm || u.visual?.formStart !== undefined || u.visual?.swordLanding !== undefined))
    return "aatrox.world-ender";
  if (u.kind === "jinx" && (u.alternateForm || u.visual?.weaponSwapStart !== undefined || u.visual?.formStart !== undefined))
    return "jinx.switcheroo";
  if (u.kind === "gnar" && u.alternateForm && u.visual?.activeForm) return "gnar.rage-burst";
  return u.equippedSkill ?? u.skill;
}
