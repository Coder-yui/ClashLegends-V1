import { ticksPerSecond } from "../battle/time.ts";
import type { Unit } from "../battle/frame.ts";
import { type ActionSequence } from "./profiles.ts";

export interface Motion {
  stance?: NonNullable<Unit["visual"]>["stance"];
  gait?: string;
  segment?: number;
  released?: boolean;
  playback?: { tick: number; seconds: number; secondsPerTick: number };
  travel?: [offset: number, fractionPerTick: number];
  idleAfter?: string;
  tail?: boolean;
  empowered?: boolean;
  recovery?: NonNullable<Unit["attack"]>["recovery"];
  phaseTick?: number;
  progress?: number;
  // The hit and follow-through each occupy part of one released swing.
  recoveryClip?: { release: number; end: number; from: number; to: number };
  clip: string;
  key: string;
  start: number;
  end?: number;
  release?: number;
  marker?: number;
  rate?: number;
  rateSince?: number;
  bodyAction?: Unit["bodyAction"];
  // Time the displayed clip became active, independent of its sample origin.
  entered?: number;
  cyclePhase?: number;
  clipEnd?: number;
  clipStart?: number;
  blend?: number;
  sequence?: string;
  exitBlend?: number;
  previousExit?: number;
  transitionBlend?: number;
}

export function phaseMotion(
  sequence: ActionSequence,
  key: string,
  start: number,
  end: number,
  tick: number,
): Motion {
  const lengths = sequence.clips.map((_, i) => sequence.durations?.[i] ?? 1);
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  let phaseStart = start, entry = 0;
  for (let i = 0; i < lengths.length; i++) {
    const phaseEnd = phaseStart + ((end - start) * lengths[i]) / total;
    const range = sequence.clip_ranges?.[i];
    // Adjacent cuts of the same take only change the sampling speed (Sett W).
    // A repeated clip starting over (Gwen Q) is a fresh entry and emitter.
    if (!range || sequence.clips[i - 1] !== sequence.clips[i] ||
        sequence.clip_ranges?.[i - 1]?.[1] !== range[0]) entry = i;
    if (tick < phaseEnd || i === lengths.length - 1) {
      return {
        clip: sequence.clips[i],
        sequence: key,
        exitBlend: sequence.blend_out === undefined ? undefined : sequence.blend_out * ticksPerSecond,
        key: key + ":" + entry,
        start: phaseStart,
        end: phaseEnd,
        clipStart: range?.[0],
        clipEnd: range?.[1],
        blend: i
          ? (sequence.sequence_blend ?? 0) * ticksPerSecond
          : sequence.blend_in === undefined ? undefined : sequence.blend_in * ticksPerSecond,
      };
    }
    phaseStart = phaseEnd;
  }
  return { clip: sequence.clips[0], key, start, end };
}

export function windupProgress(attack: Pick<Motion, "start" | "phaseTick" | "progress">, release: number, tick: number) {
  const anchor = attack.phaseTick ?? attack.start;
  const reached = (attack.progress ?? 0) / 1000;
  const fraction = Math.max(0, tick - anchor) / Math.max(1, release - anchor);
  return reached + (1 - reached) * fraction;
}

export function recoveryProgress(motion: Pick<Motion, "recovery" | "release" | "end">, tick: number) {
  const { release, end, recovery } = motion;
  if (release === undefined || end === undefined || tick <= release) return 0;
  const start = recovery?.tick ?? release;
  const reached = recovery?.progress ?? 0;
  const fraction = Math.max(0, tick - start) / Math.max(1, end - start);
  return Math.min(1, reached + (1 - reached) * fraction);
}

export function clipTime(motion: Motion, tick: number, duration: number) {
  duration = Math.min(duration, motion.clipEnd ?? duration);
  if (duration <= 0) return 0;
  if (motion.recoveryClip) {
    const { from, to, release, end } = motion.recoveryClip;
    const progress = recoveryProgress({ release, end, recovery: motion.recovery }, tick);
    const part = to > from ? Math.max(0, Math.min(1, (progress - from) / (to - from))) : 1;
    const start = Math.min(motion.clipStart ?? 0, duration);
    return start + (duration - start) * part;
  }
  if (motion.travel) {
    const [offset, rate] = motion.travel;
    return duration * Math.max(0, Math.min(1, offset + (tick - motion.start) * rate));
  }
  if (motion.playback) {
    // A delayed release cue can arrive with a newer speed anchor.
    if (tick === motion.release && motion.marker !== undefined) return motion.marker;
    const clock = motion.playback;
    return Math.min(duration, Math.max(0, clock.seconds + (tick - clock.tick) * clock.secondsPerTick));
  }
  const age = Math.max(0, tick - motion.start);
  if (motion.end === undefined)
    return ((age * (motion.rate ?? 1)) / ticksPerSecond) % duration;
  if (motion.marker !== undefined && motion.release !== undefined) {
    const marker = Math.min(motion.marker, duration);
    if (tick < motion.release) {
      const from = Math.min(motion.clipStart ?? 0, marker);
      return from + (marker - from) * windupProgress(motion, motion.release, tick);
    }
    const tail = recoveryProgress(motion, tick);
    return marker + tail * (duration - marker);
  }
  if (motion.tail) {
    // Count back from readiness at 1x. A short idle borrows the end of
    // the preceding cycle instead of stretching to fill the deployment.
    const left = (motion.end - Math.max(tick, motion.start)) / ticksPerSecond;
    if (left <= 0) return duration;
    return (duration - left % duration) % duration;
  }
  const from = Math.min(motion.clipStart ?? 0, duration);
  return (
    from +
    (duration - from) *
      Math.min(1, age / Math.max(1, motion.end - motion.start))
  );
}
