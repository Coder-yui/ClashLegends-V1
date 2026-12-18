import type { Unit } from "./battle-frame";
import { motionFor, type ModelProfile, type MotionSequence, type Motion } from "./battle-motion.ts";

type PoseInput = Pick<Unit, "activity" | "since" | "movementRate" | "controls" |
  "rateSince" | "bodyAction" | "castStart" | "castEnd" | "impactTick" | "visual"> &
  Partial<Pick<Unit, "hidden" | "inFlight" | "knockedBack" | "target" | "attack" | "skill">> &
  { frozenAt?: number };
type LastBody = Pick<Unit, "kind" | "team" | "alternateForm" | "x" | "y" | "facing" |
  "radius" | "deployStart" | "readyTick">;
export interface MotionTrack {
  keys: [number, PoseInput][];
  death?: [number, LastBody];
}
export type MotionHistory = Record<number, MotionTrack>;

// Consume only animation inputs. No damage, projectile, sound or other event
// is re-dispatched. Keep the live unit's position and the selected rig.
export function restoreMotion(
  track: MotionTrack, unit: Unit, until: number,
  profile: ModelProfile, sequence: MotionSequence,
  sample: (u: Unit, motion: Motion, tick: number, frozen: boolean) => void,
) {
  const keys = track.keys;
  let previous: Motion | undefined;
  for (let i = 0; i < keys.length; i++) {
    const [start, pose] = keys[i];
    if (start > until || (start === until && keys[i + 1]?.[0] !== until)) break;
    const stop = Math.min(until, keys[i + 1]?.[0] ?? until);
    const u = {
      ...unit, attack: null, skill: null, target: null, inFlight: false, knockedBack: false,
      hidden: false, frozenPose: undefined, bodyAction: undefined, rateSince: undefined, ...pose,
    };
    if (pose.frozenAt !== undefined) {
      const goal = motionFor(u, profile, pose.frozenAt);
      previous = sequence.resolve(goal, pose.frozenAt, true);
      sample(u, previous, pose.frozenAt, true);
      continue;
    }
    // Run the cheap selector across entrances, splits and stance deadlines.
    // Skip long stable loops and evaluate bones only at boundaries.
    const last = Math.max(start, stop - 1);
    for (let t = start; t <= last; t++) {
      if (t > start + 100 && t < last - 4) t = last - 4;
      const motion = sequence.resolve(motionFor(u, profile, t), t);
      if (t === start || t === last || t >= until - 4 ||
          previous?.key !== motion.key || previous.clip !== motion.clip)
        sample(u, motion, t, false);
      previous = motion;
    }
  }
}
