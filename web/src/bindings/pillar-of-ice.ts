import type { Unit } from "../battle/frame";
import { secondsAt } from "../battle/time";
import rules from "../../../content/battle_rules.json" with { type: "json" };

const pillar = rules.pillar_of_ice;
const base = pillar.debuff_aura_radius;
export const pillarFadeSeconds = .4;
export const pillarSkillSeconds = pillar.active_skills[0].duration;

function ease(elapsed: number, duration: number) {
  const t = Math.min(1, Math.max(0, elapsed / duration));
  return t * t * (3 - 2 * t);
}

// Rebuild both edges of the animation from the cast clock on every seek.
// Only the painted field travels. The simulation switches radii immediately.
export function pillarCastRadius(peak: number, elapsed: number) {
  const fraction = elapsed < pillarSkillSeconds
    ? ease(elapsed, .3)
    : 1 - ease(elapsed - pillarSkillSeconds, .5);
  return base + (peak - base) * fraction;
}

export function pillarFieldRadius(unit: Unit, tick: number) {
  const target = unit.visual?.slowFieldRadius ?? base;
  // skillBuffStart clears at expiry. castStart survives it and is zero before the first cast.
  const start = unit.visual?.skillBuffStart ?? unit.castStart;
  if (!start) return target;
  const elapsed = secondsAt(tick - start);
  if (target !== base) return pillarCastRadius(target, elapsed);
  return elapsed < pillarSkillSeconds ? base : pillarCastRadius(pillar.debuff_aura_active_radius, elapsed);
}

export function pillarRingFade(elapsed: number) {
  return ease(elapsed, pillarFadeSeconds);
}

export function pillarRingOpacity(unit: Unit, tick: number) {
  if (unit.kind !== "pillar_of_ice" || unit.visual?.slowFieldRadius === undefined ||
      unit.hp <= 0 || unit.controls.includes("Stasis")) return 0;
  const since = Math.max(unit.readyTick ?? 0, unit.visual.stasisExit ?? 0);
  return pillarRingFade(secondsAt(tick - since));
}
