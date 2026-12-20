import type { Frame } from "../battle/frame";

// A failed reservation also advances the version. Only a single replacement
// from the preceding preview is a real deal, both live and in recorded video.
export function handChange(old: Frame, frame: Frame): number | "same" | "reset" {
  if (frame.baseline !== old.baseline || frame.tick < old.tick || frame.tick - old.tick > 12)
    return "reset";
  const changed = frame.hand.findIndex((id, i) => id !== old.hand[i]);
  if (changed < 0) return frame.version === old.version ? "same" : "reset";
  return frame.version === old.version + 1 &&
    frame.hand[changed] === old.next &&
    frame.hand.every((id, i) => i === changed || id === old.hand[i])
    ? changed : "reset";
}

export function dealDuration(distance: number, width: number) {
  return 225 + Math.min(90, (distance / width) * 22);
}

export function goldSteps(from: number, to: number) {
  const gain = to > from;
  return Array.from({ length: Math.abs(to - from) }, (_, n) => ({
    index: gain ? from + n : from - n - 1,
    delay: n * (gain ? 45 : 12),
    duration: gain ? 350 : 150,
  }));
}
