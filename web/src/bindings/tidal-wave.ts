import battleRules from "../../../content/battle_rules.json" with { type: "json" };

const { tidal_wave: defaults } = battleRules;

type Travel = { range?: number; speed?: number };
const startLifetime = 0.1;

function travelTime(spell: Travel) {
  return (spell.range ?? defaults.range) / (spell.speed || defaults.speed);
}

// The native missile travels 2750 at 850/s. The end emitter fires at 3.15 s,
// just before movement completes. Transfer the fraction of the actual path,
// not the rounded-up host tick or the parent particle's local displacement.
export function tidalEndAge(spell: Travel) {
  return travelTime(spell) * (3.15 * 850 / 2750);
}

export function tidalDistance(spell: Travel, age: number) {
  return Math.min(spell.range ?? defaults.range, (spell.speed || defaults.speed) * Math.max(0, age));
}

export function tidalTravelSeconds(spell: Travel, system: string) {
  if (system === "tidal_wave/splash") return startLifetime;
  return travelTime(spell) - (system === "tidal_wave/splash_end" ? tidalEndAge(spell) : 0);
}

export function tidalLayerDistance(spell: Travel, system: string, age: number) {
  // The start child's carrier dies after 0.1 s. Its already emitted particles
  // remain at that last transform, with individual bind weights still applied.
  const time = system === "tidal_wave/splash" ? Math.min(age, startLifetime)
    : system === "tidal_wave/splash_end" ? tidalEndAge(spell) + age : age;
  return tidalDistance(spell, time);
}
