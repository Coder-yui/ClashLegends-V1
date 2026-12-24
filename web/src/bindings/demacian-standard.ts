import type { Unit } from "../battle/frame";
import { ticksPerSecond } from "../battle/time";

// E_tar Weapon drops from +2000 at 4000 units/s. The deploy:release cue agrees.
export const standardLanding = (u: Pick<Unit, "deployStart">) =>
  (u.deployStart ?? 0) + ticksPerSecond * 0.5;
