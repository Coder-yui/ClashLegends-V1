import clips from "../../../../content/animation_effects.json" with { type: "json" };
import type { PhaseBoundary } from "../../motion/phase-clock.ts";
import type { TrailPose } from "../frame";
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
  selfOnly?: boolean;
  atBirth?: boolean;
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

// A live animation can leave particles on a socket after the death pose
// has finished. Only those rigs need a final socket sample on late seeks.
export function finishingSockets(rig: string, deathClip: string) {
  return Object.entries(byRig[sharedRigs[rig] ?? rig] ?? {})
    .flatMap(([name, rule]) => name === deathClip ? [] : rule.events)
    .filter(mark => mark.finish && mark.bone && !mark.detach);
}

export type ClipPose = {
  clip?: string; time?: number; cycle?: number; profileAsset?: string;
  motionKey?: string; motionStart?: number;
  motion?: Motion; clipDuration?: number;
  phaseChanges?: readonly PhaseBoundary[];
};

export type ClipEmission = {
  mark: ParticleEvent; generation: string; elapsed: number; born: number; at: number;
  sampleRate?: number; endAge?: number; endTick?: number; ended?: boolean;
  trail?: TrailPose[]; lastSocket?: TrailPose;
};

const hatchClip = "SRU_Horde_Mini_Hatch_anm";
const hatch = byRig.voidmite[hatchClip];
const scatterTrail = { ...hatch.events[0], finish: true };
export const hatchSeconds = 40 / hatch.fps;

// These ribbons use the previous socket positions for both shape and UVs.
export const socketRibbons = new Set([
  "blitzcrank/qmis",
  "voidmite/hatch", "gwen/anim_ba_weapontrail01", "gwen/anim_q_hand_trail",
  "gwen/anim_q_weapontrail_atk01", "gwen/anim_w_weapontrail_generic",
  "hecarim/idle_head_trail", "hecarim/cas", "hecarim/qcas", "hecarim/qbuf",
  "jax/idle_weapon_vfx", "ekko/r-TimeDevice_Active", "ekko/r-RewindIndicator", "ekko/r-RewindIndicator_Red",
  "olaf/r_buff_weap", "missfortune_w/trail", "kayn/dash", "kayn/assassin_dash",
  "sett/anim_w_max_swipe", "sett/anim_w_min_swipe",
]);

// Detached particles need the same whole-step poses as ribbons, but keep
// their own UV animation. These systems never consume a trail odometer.
export const socketHistorySystems = new Set([
  ...socketRibbons,
  "blitzcrank/idle_steam", "blitzcrank/qcas", "blitzcrank/qreturn",
  "ekko/anim_p_trail_1", "ekko/anim_p_trail_2", "ekko/anim_p_trail_3",
  "graves/dash", "gwen/snip", "hecarim/anim_hoof", "hecarim/anim_mouth", "hecarim/aoe",
  "hecarim/idle_legs_idle", "hecarim/idle_hoof_idle", "hecarim/idle_tail_trail",
  "olaf/buf_glow", "olaf/r_buf", "olaf/r_cas", "ivern/spawn", "ivern/anim_r_cas_highfive", "daisy/anim_ba",
  "kassadin/idle_lines", "kassadin/vanish", "kassadin/anim_ba_trail01", "kassadin/anim_ba_trail02",
  "lulu/growth",
  "missfortune/anim_ba_cas", "missfortune/anim_ba_cas_left", "missfortune_w/end_left", "missfortune_w/end_right",
  "ornn/anim_e_feet_spin", "ornn/forge_sparks", "sru_riftherald/swipe",
  "fiddlesticks/channel", "fiddlesticks/tendrils", "fiddlesticks/healing_sparks",
  "samira/anim_sword_1", "samira/anim_sword_2", "samira/cas", "samira/ready",
  "scuttle_crab/foot", "void_scuttle_crab/foot",
  "sion/anim_ba_trail4", "sion/anim_passive_ax", "tristana/anim_ba_cas",
  "tryndamere/anim_ba_1", "tryndamere/anim_ba_2", "tryndamere/anim_crit", "tryndamere/anim_run",
  "morgana/rooted", "twitch/anim_aa_cas", "twitch/anim_r_cas", "yorick/rites", "yorick/anim_q1_swipe", "yorick/idle_mist", "yorick/idle_fog",
  "jinx/passive_on_kill", "malphite/shield", "olaf/shield", "ornn/idle_horn_smoke",
  "sun_disc/cast", "tryndamere/rage", "xinzhao/guard", "ziggs/idle_bomb_smoke", "ziggs/idle_bomb_sparks", "ziggs/passive",
]);

// During playback the history for one display frame can start in the
// middle of the swing. Its first observed marker may have a different
// estimated start. Keep the original start of the live emitter.
export function clipTrail(sample: ClipEmission | undefined, start: number) {
  if (!sample?.trail || sample.mark.scaleTime || sample.born === start) return sample?.trail;
  const shift = (sample.born - start) / ticksPerSecond;
  return sample.trail.map(p => ({ ...p, age: p.age + shift }));
}

export type WindupHistory = Map<number, NonNullable<Unit["attack"]>>;

export function clipEmissions(u: Unit, pose: ClipPose | undefined, tick: number, windups?: WindupHistory) {
  // A progress anchor holds the pose steady when evaluated backwards.
  // Retain the preceding host value, never the interpolated progress.
  const current = u.stepOrigin?.attack ?? u.attack;
  const prior = windups?.get(u.id);
  if (current && !current.released) windups?.set(u.id, current);
  else windups?.delete(u.id);
  if (!pose?.clip || pose.time === undefined) return;
  // A summoned mite can move immediately. Give the frame-zero HEAD
  // emitter its own 40-frame Hatch clock across subsequent body poses.
  // A separately deployed mite follows the fitted clip as usual.
  const born = u.deployStart;
  if (u.kind === "voidmite" && born !== undefined && u.readyTick !== undefined && u.readyTick <= born) {
    const entries = pose.clip === hatchClip ? [] : poseEmissions(u, pose, tick, prior) ?? [];
    const elapsed = (tick - born) / ticksPerSecond;
    if (elapsed >= 0 && elapsed < hatchSeconds && (u.visual?.poseStop ?? -1) < born)
      entries.push({ mark: scatterTrail, generation: "/scatter/" + born, elapsed, born, at: tick });
    return entries;
  }
  return poseEmissions(u, pose, tick, prior);
}

// A clip's local time can slow down across release or ramp up under haste.
// Its first crossing of the authored mark fixes the emitter's real-time clock.
function poseEmissions(u: Unit, pose: ClipPose, tick: number, prior?: Unit["attack"]) {
  if (!pose.clip || pose.time === undefined) return;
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
    // The breath and stars start once on entry, even when a charge
    // borrows the old run clock or a stun returns to an older idle.
    const onEntry = (mark.system === "aurelionsol/stars" || mark.system === "hecarim/anim_mouth") &&
      pose.motion?.end === undefined;
    const entered = onEntry ? pose.motion?.entered : undefined;
    const local = entered === undefined ? time : (tick - entered) * (pose.motion?.rate ?? 1) / ticksPerSecond;
    const elapsed = local - (mark.frame ?? 0) / clip.fps;
    const ended = mark.endFrame !== undefined && time >= mark.endFrame / clip.fps;
    if (elapsed < 0 || (ended && (!mark.finish || mark.scaleTime || !pose.motion || !pose.clipDuration))) continue;
    const cycle = mark.loop ? "/" + pose.motionStart + "/" + (pose.cycle ?? 0) : entered !== undefined ? "/" + entered : "";
    const generation = "/" + (motion ?? u.attack?.start ?? u.castStart) + "/" + sequence + cycle + "/" + index;
    const clipStart = !mark.frame && !mark.loop
      ? deploying ? pose.motionStart ?? u.deployStart :
        motion === "run" || pose.motion?.sequence ? pose.motionStart : undefined
      : undefined;
    // A fitted entrance can first be observed after its event frame. Map
    // the local offset back to battle time for both the birth and the tail.
    const sampleRate = deploying && mark.finish && mark.scaleTime && pose.clipDuration &&
      pose.motion?.end !== undefined && pose.motion.end > pose.motion.start
      ? pose.clipDuration * ticksPerSecond / (pose.motion.end - pose.motion.start) : undefined;
    let crossed = tick - elapsed * ticksPerSecond / (sampleRate ?? (onEntry || mark.loop ? pose.motion?.rate || 1 : 1));
    // A rate change or a held pose can precede the first visible sample.
    // Locate the marker in the first interval that actually reached it.
    if (mark.loop && pose.phaseChanges && pose.clipDuration) {
      const marker = ((pose.cycle ?? 0) * pose.clipDuration + (mark.frame ?? 0) / clip.fps) * ticksPerSecond;
      for (const change of pose.phaseChanges) {
        if (change.tick > tick || change.phase + 1e-5 < marker || change.rate <= 0) continue;
        crossed = change.tick - Math.max(0, change.phase - marker) / change.rate;
        break;
      }
    }
    if (mark.frame && !mark.scaleTime && pose.motion && (pose.motion.end !== undefined || pose.motion.playback) && pose.clipDuration) {
      // The local ANM clock can advance several frames per game tick.
      // Interpolate the crossing inside that step, then keep wall time.
      const motion = pose.motion;
      const marker = pose.time - elapsed;
      // A fractional first paint can straddle a second interval. Replay
      // history ends just before the current whole step.
      let to = tick, end = pose.time;
      for (let i = 0; i < 2 && to > motion.start; i++) {
        const from = Math.max(Math.ceil(to) - 1, motion.start);
        const step = u.stepOrigin?.attack?.phaseTick === from ? u.stepOrigin.attack : prior;
        const anchor = step && step.start === motion.start && step.phaseTick === from &&
            step.progress !== undefined && motion.phaseTick !== undefined
          ? { ...motion, phaseTick: from, progress: step.progress }
          : motion;
        const start = clipTime(anchor, from, pose.clipDuration);
        if (start <= marker + 1e-9 && end > start) {
          crossed = to - (to - from) * (end - marker) / (end - start);
          break;
        }
        end = start;
        to = from;
      }
    }
    // The start also seeds the native emitter. Adjacent evaluations of the
    // same fractional ANM crossing must not produce different random streams.
    const born = (mark.frame ? undefined : entered) ?? clipStart ?? (swing && (!mark.frame || mark.scaleTime) && !mark.loop
      ? swing.start : Math.round(crossed * 1e9) / 1e9);
    // If the next step changes the pose, finish the outgoing clock at
    // that boundary. A fitted clip can run faster or slower than wall time.
    let endAge: number | undefined;
    if (mark.finish && mark.scaleTime) {
      const next = Math.floor(tick) + 1;
      const advance = pose.motion?.end !== undefined && pose.clipDuration
        ? clipTime(pose.motion, next, pose.clipDuration) - pose.time
        : (next - tick) * (sampleRate ?? 1) / ticksPerSecond;
      endAge = elapsed + Math.max(0, advance);
      if (mark.endFrame !== undefined)
        endAge = Math.min(endAge, (mark.endFrame - (mark.frame ?? 0)) / clip.fps);
    }
    // A loop boundary or a Stop frame can fall between snapshots.
    // Wall-clock tails keep aging after that substep, without new births.
    let endTick: number | undefined;
    if (mark.finish && !mark.scaleTime && pose.clipDuration) {
      if (mark.loop && (pose.motion?.rate ?? 1) > 0)
        endTick = tick + (pose.clipDuration - pose.time) * ticksPerSecond / (pose.motion?.rate ?? 1);
      else if (mark.endFrame !== undefined && pose.motion) {
        // The first recovery sample can correct the previous step's
        // predicted end. Keep the crossing once at that confirmed rate.
        const limit = mark.endFrame / clip.fps;
        const step = Math.floor(tick);
        const from = clipTime(pose.motion, step, pose.clipDuration) >= limit ? step - 1 : step;
        const before = clipTime(pose.motion, from, pose.clipDuration);
        const after = clipTime(pose.motion, from + 1, pose.clipDuration);
        if (before < limit && after >= limit) endTick = from + (limit - before) / (after - before);
        else if (ended) continue;
      }
    }
    entries.push({ mark, generation, elapsed, born, at: tick, sampleRate, endAge, endTick, ended });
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
