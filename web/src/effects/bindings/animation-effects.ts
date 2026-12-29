import clips from "../../../../content/animation_effects.json" with { type: "json" };
import type { Unit } from "../../battle/frame";
import { ticksPerSecond } from "../../battle/time.ts";
import { clipTime, type Motion } from "../../motion/timing.ts";

type ParticleEvent = {
  system: string;
  frame?: number;
  endFrame?: number;
  bone?: string;
  scaleTime?: boolean;
  finish?: boolean;
  fullEmission?: boolean;
  loop?: boolean;
  detach?: { clipDuration: number; position: number[]; rotation: number[] };
};
type Clip = {
  fps: number; skill?: string; events: ParticleEvent[];
  also?: string[];
  // A SequencerClipData event belongs to both parts of one swing.
  continuation?: { clip: string; frame: number };
};
const byRig: Record<string, Record<string, Clip>> = clips;
const nodes: Record<string, Record<string, Clip>> = {};
for (const [rig, definitions] of Object.entries(byRig)) {
  const index = nodes[rig] = { ...definitions };
  for (const rule of Object.values(definitions)) {
    for (const other of rule.also ?? []) index[other] = rule;
    if (rule.continuation) index[rule.continuation.clip] = rule;
  }
}

// Project cue on entry to the wall's Death clip. Skin0 has no ANM event
// for the W spell. Keep this separate from the imported clip declarations.
nodes.tombstone = { Death: { fps: 30, events: [{ system: "tombstone/death", finish: true }] } };

export function animationClipEffects(rig: string, clip: string) {
  return nodes[sharedRigs[rig] ?? rig]?.[clip];
}

export type ClipPose = {
  clip?: string; time?: number; cycle?: number; profileAsset?: string;
  motionKey?: string; motionStart?: number;
  motion?: Motion; clipDuration?: number;
};

export type ClipEmission = {
  mark: ParticleEvent; generation: string; elapsed: number; born: number; at: number;
  sampleRate?: number;
};

// A clip's local time can slow down across release or ramp up under haste.
// Its first crossing of the authored mark fixes the emitter's real-time clock.
export function clipEmissions(u: Unit, pose: ClipPose | undefined, tick: number) {
  if (!pose?.clip || pose.time === undefined) return;
  const clip = animationClipEffects(pose.profileAsset ?? u.kind, pose.clip);
  if (!clip) return;
  const swing = pose.motionKey?.startsWith("swing:") ? (u.frozenPose ?? u).attack : undefined;
  const motion = swing ? pose.motionKey?.replace(/:hit$/, "") : pose.motionKey;
  const deploying = motion === "deploy" || pose.motion?.sequence === "deploy";
  const time = pose.time + (clip.continuation?.clip === pose.clip ? clip.continuation.frame / clip.fps : 0);
  const sequence = clip.continuation?.clip ?? pose.clip;
  const entries: ClipEmission[] = [];
  for (const [index, mark] of clip.events.entries()) {
    if (mark.detach) continue; // Detached effects have their own recorded world transforms.
    // A non-looping star is started once per entry into the animation node.
    // Idle can inherit a much older pose clock when a channel is stunned.
    const star = mark.system === "aurelionsol/stars" && pose.motion?.end === undefined;
    const entered = star ? pose.motion?.entered : undefined;
    const local = entered === undefined ? time : (tick - entered) * (pose.motion?.rate ?? 1) / ticksPerSecond;
    const elapsed = local - (mark.frame ?? 0) / clip.fps;
    if (elapsed < 0 || (mark.endFrame !== undefined && time >= mark.endFrame / clip.fps)) continue;
    const cycle = mark.loop ? "/" + (pose.cycle ?? 0) : entered !== undefined ? "/" + entered : "";
    const generation = "/" + (motion ?? u.attack?.start ?? u.castStart) + "/" + sequence + cycle + "/" + index;
    const clipStart = !mark.frame && !mark.loop
      ? deploying ? pose.motionStart ?? u.deployStart : motion === "run" ? pose.motionStart : undefined
      : undefined;
    // A fitted entrance can first be observed after its event frame. Map
    // the local offset back to battle time for both the birth and the tail.
    const sampleRate = deploying && mark.finish && mark.scaleTime && pose.clipDuration &&
      pose.motion?.end !== undefined && pose.motion.end > pose.motion.start
      ? pose.clipDuration * ticksPerSecond / (pose.motion.end - pose.motion.start) : undefined;
    let crossed = tick - elapsed * ticksPerSecond / (sampleRate ?? (star ? pose.motion?.rate || 1 : 1));
    if (mark.frame && !mark.scaleTime && pose.motion?.end !== undefined && pose.clipDuration) {
      // The local ANM clock can advance several frames per game tick.
      // Interpolate the crossing inside that step, then keep wall time.
      const previous = Math.max(tick - 1, pose.motion.start);
      const delta = pose.time - clipTime(pose.motion, previous, pose.clipDuration);
      if (delta > 0 && elapsed <= delta) crossed = tick - (tick - previous) * elapsed / delta;
    }
    const born = clipStart ?? (swing && (!mark.frame || mark.scaleTime) && !mark.loop ? swing.start : crossed);
    entries.push({ mark, generation, elapsed, born, at: tick, sampleRate });
  }
  return entries;
}

const sharedRigs: Record<string, string> = {
  fiddlesticks: "scarecrow",
  "jayce-alt": "jayce",
  nest_reksai: "reksai",
  olaf_single: "olaf",
  shurima_guard: "sand_soldier",
};
export function animationEffectSystems(
  kind: string,
  skills: readonly string[],
) {
  return [...new Set(Object.entries(byRig[sharedRigs[kind] ?? kind] ?? {})
    .filter(([name, clip]) => {
      if (kind === "fiddlesticks" && name === "fiddlesticks_respawn") return false;
      if (kind === "scarecrow" && name === "fiddlesticks_run") return skills.includes("scarecrow.dread-effigy");
      return !clip.skill || skills.includes(clip.skill);
    })
    .flatMap(([, clip]) => clip.events.map((event) => event.system)))];
}

// Inspect one authored clip at a time. Simultaneous sockets in that clip share a pose.
export function animationMount(rig: string, system: string) {
  for (const [clip, rule] of Object.entries(byRig[sharedRigs[rig] ?? rig] ?? {})) {
    const events = rule.events.filter(e => e.system === system && !e.detach);
    if (events.length) {
      const frame = events[0].frame ?? 0;
      const follow = rule.continuation;
      return { clip, skill: rule.skill, start: frame / rule.fps, sockets: events.filter(e => (e.frame ?? 0) === frame),
        continuation: follow && { clip: follow.clip, at: follow.frame / rule.fps } };
    }
  }
}
