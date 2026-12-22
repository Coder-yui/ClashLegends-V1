import rules from "../../../../content/battle_rules.json" with { type: "json" };
import art from "../../model-art-scales.json" with { type: "json" };
import { ticksAt } from "../../battle/time.ts";
import { Vector3 } from "three";
import type { BattleEvent, Point } from "../../battle/presentation";
import type { Frame } from "../../battle/frame";
import type { EffectScene } from "../scene";

const skill = rules.pantheon.active_skills[0];
export const tapHits = {
  "spear_tap:hit": "pantheon/tap_hit",
  "spear_tap_empowered:hit": "pantheon/tap_hit_empowered",
};

// Older recordings carry the shared aim on the thrust alone. Off-axis
// recipients must not fan out or turn with the caster during a seek.
export function recordedTapDirection(frame: Frame, caster: number, tick: number) {
  const matches = (e: BattleEvent) => {
    if (e.tick !== tick || e.fact.kind !== "skillImpact") return false;
    const d = e.fact.data as { skill: string; caster: number };
    return d.skill === "pantheon.comet-spear" && d.caster === caster;
  };
  const event = frame.cues?.find(matches) ?? frame.impactTails?.find(matches);
  return (event?.fact.data as { direction: Point } | undefined)?.direction;
}

// Scale the entire ground plane from the original 120-wide strip for both
// casts. Only height follows the model, keeping the flash on the spear.
const tapScale = {
  scale: skill.near_width / 120,
  scaleY: art.pantheon * 40,
};
export const tapRange: Readonly<Partial<Record<string, typeof tapScale>>> = {
  "pantheon/tap": tapScale,
  "pantheon/tap_empowered": tapScale,
};

// Keep the anticipation at its authored speed. Align the main flash with
// the damage tick, then let the detached sparks and dust fade at native speed.
export function tapAge(age: number) {
  const impact = skill.impact_delay;
  const anticipation = Math.min(.2, .8 * impact);
  const advance = 23 / 60 - impact;
  return age + advance * Math.max(0, Math.min(1, (age - anticipation) / (impact - anticipation)));
}

export function placeTap(scene: EffectScene, frame: Frame, caster: number, impact: number,
  enhanced: boolean, center: Point, direction: Point, windup = false) {
  const key = "tap/" + caster + "/" + impact;
  // The unit owns anticipation until SkillImpact commits the world position.
  // A retained impact may arrive without any of the preceding windup frames.
  if (scene.instances.get(key)?.persistent === false) return;
  const system = enhanced ? "pantheon/tap_empowered" : "pantheon/tap";
  const strike = scene.place(key, system, impact - ticksAt(skill.impact_delay),
    tapScale.scale, center, direction, frame, 0, windup);
  if (strike) (strike.axes ??= new Vector3()).set(tapScale.scale, tapScale.scaleY, tapScale.scale);
}
