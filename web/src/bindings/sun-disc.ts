import { ticksPerSecond } from "../battle/time.ts";
import rules from "../../../content/battle_rules.json" with { type: "json" };
import timing from "../../../content/sun_disc_timing.json" with { type: "json" };

const { deployment, death } = timing;

// Both the building and SpawnIn advance on the original Spawn timeline.
export const discSpawnSeconds = deployment.endFrame / deployment.fps;

// Let detached debris finish on the same clock after the model leaves.
export const discDeath = {
  clip: "Death", ticks: death.modelSeconds * ticksPerSecond, blend: 0, clipEnd: death.sourceSeconds,
};
export const discDeathRate = death.sourceSeconds / death.modelSeconds;

// Keep the 3190 ShieldDuration envelope intact for the full grant.
export const discShieldSeconds = rules.sun_disc.active_skills[0].shield_duration;
export const discShieldRate = 2.5 / discShieldSeconds;
