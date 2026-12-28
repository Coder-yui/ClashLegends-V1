import artScales from "../model-art-scales.json" with { type: "json" };
import type { Unit } from "../battle/frame";
import { ticksPerSecond } from "../battle/time";

// E_tar Weapon drops from +2000 at 4000 units/s. The deploy:release cue agrees.
export const standardLandingSeconds = 0.5;
export const standardLanding = (u: Pick<Unit, "deployStart">) =>
  (u.deployStart ?? 0) + ticksPerSecond * standardLandingSeconds;

export const standardFlagScale = artScales.demacian_standard * 40;

// Ally and enemy, relative to the viewing seat.
export const standardTeamGlow = ["demacian_standard/buf_green", "demacian_standard/buf_red"];
export const standardAuraSystem = "demacian_standard/haste_aura";
