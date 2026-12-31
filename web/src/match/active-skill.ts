import { casterSkill } from "../cards/kayn.ts";
import type { Frame } from "../battle/frame";
import type { Card, Skill } from "../platform/api";

// The button and the field use the same private seat snapshot, even while
// the renderer is interpolating the positions of slightly older units.
export function activeSkillState(
  frame: Frame, slot: number, card: Card, skill: Skill | undefined,
  ready: boolean, pendingSlot: number | null,
) {
  const active = frame.active[slot];
  skill = casterSkill(frame, slot, skill);
  const button = frame.buttons?.[slot];
  const cost = frame.activeCost?.[slot] ?? skill?.cost ?? card.skillCost ?? 0;
  const energy = frame.skillResource?.[slot];
  const charging = Boolean(energy?.[2] && energy[0] < energy[1]);
  const wait = frame.activeWait[slot];
  const locked = charging || (button?.locked ?? wait > 0);
  const remaining = button?.cooldownLeft ?? wait;
  const poor = frame.gold < cost;
  const pending = pendingSlot === slot || frame.pending.some(([, , n]) => n === slot);
  const disabled = !ready || !active?.uses || locked || wait > 0 || poor || pending;
  const mark = !disabled && skill && card.type !== "spell"
    ? { caster: active.caster, skill, slot } : undefined;
  return { card, skill, active, button, cost, energy, charging, locked, remaining,
    poor, pending, disabled, mark };
}
