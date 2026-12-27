import type { Unit } from "../battle/frame";
import { motionFor, type ModelProfile, type MotionSequence, type Motion } from "./index.ts";
import type { MotionTrack } from "../battle/frame";
export type { MotionHistory } from "../battle/frame";

// Consume only animation inputs. No damage, projectile, sound or other event
// is re-dispatched. Keep the live unit's position and the selected rig.
export function restoreMotion(
  track: MotionTrack, unit: Unit, until: number,
  profile: ModelProfile, sequence: MotionSequence,
  sample: (u: Unit, motion: Motion, tick: number, frozen: boolean, heldUntil?: number) => void,
  observe?: (u: Unit, motion: Motion, tick: number) => void,
) {
  const keys = track.keys;
  const socketFrom = track.scrape?.[0]?.[0] ?? track.drainSource?.[0]?.[0] ?? track.idleTrail?.[0]?.[0] ?? Infinity;
  let previous: Motion | undefined;
  for (let i = 0; i < keys.length; i++) {
    const [start, pose] = keys[i];
    if (start > until || (start === until && keys[i + 1]?.[0] !== until)) break;
    const stop = Math.min(until, keys[i + 1]?.[0] ?? until);
    const u = {
      ...unit, attack: null, skill: null, target: null, inFlight: false, knockedBack: false,
      hidden: false, dormant: false, frozenPose: undefined, bodyAction: undefined, rateSince: undefined, ...pose,
    };
    if (pose.frozenAt !== undefined) {
      const goal = motionFor(u, profile, pose.frozenAt);
      previous = sequence.resolve(goal, pose.frozenAt, true);
      sample(u, previous, pose.frozenAt, true, stop);
      observe?.(u, previous, pose.frozenAt);
      continue;
    }
    // Run the cheap selector across entrances, splits and stance deadlines.
    // Skip long stable loops and evaluate bones only at boundaries.
    const last = Math.max(start, stop - 1);
    for (let t = start; t <= last; t++) {
      if (t > start + 100 && t < last - 4 && t < socketFrom) t = Math.min(last - 4, socketFrom);
      const motion = sequence.resolve(motionFor(u, profile, t), t);
      if (t < stop) observe?.(u, motion, t);
      if (t === start || t === last || t >= until - 4 || t >= socketFrom ||
          previous?.key !== motion.key || previous.clip !== motion.clip)
        sample(u, motion, t, false);
      previous = motion;
    }
  }
}
