import { rigFor } from "./rig.ts";
import { burrowEmergence } from "../bindings/reksai.ts";
import type { Unit } from "../battle/frame.ts";
import { type ModelProfile, aatroxExit } from "./profiles.ts";
import { type Motion, phaseMotion } from "./timing.ts";
import { walking } from "./locomotion.ts";

// Visual cues own no cast or movement lock. Use the published activity boundary
// so an interrupted cue cannot reappear on the next idle frame, seek or reconnect.
const presentationOnly = new Set(["effect_shield:start", "shield:explode"]);

function canShowCue(u: Unit, start: number, tick: number, ownCast = false) {
  if (u.since > start || u.castStart > start || (!ownCast && u.castEnd > tick) ||
      (u.visual?.poseStop ?? -1) >= start || u.inFlight || u.knockedBack ||
      u.controls.some(c => c === "Stun" || c === "Freeze" || c === "Stasis"))
    return false;
  if (u.activity === "Idle" || u.activity === "WaitingToAttack") return true;
  // The release tick belongs to the weapon even for a one-step windup.
  return u.activity === "Recover" && u.attack?.released && u.attack.release < start;
}

// A cosmetic cast can use an idle pose or a completed recovery. An
// overlapping windup, release or walk owns the body throughout the cue.
export function showsCast(u: Unit, tick: number) {
  return tick < u.castEnd && (!u.visual?.parallelCast || canShowCue(u, u.castStart, tick, true));
}

export function castMotion(u: Unit, profile: ModelProfile, tick: number): Motion | undefined {
  const roles = profile.roles!;
  const state = u.visual;
  const cast = u.skill && profile.casts?.[u.skill];
  const action = (name: string, start: number, end: number) => {
    const seq = profile.actions?.[name];
    if (!seq) return;
    const motion = phaseMotion(seq, name + ":" + start, start, end, tick);
    if (u.kind === "gnar" && (name === "active" || name === "transform_active"))
      return { ...motion, marker: profile.casts?.["gnar.rage-burst"]?.marker, release: u.impactTick };
    if (cast && cast.marker !== undefined && motion.clip === cast.clip &&
        u.impactTick >= motion.start && u.impactTick < (motion.end ?? end))
      return { ...motion, marker: cast.marker, release: u.impactTick };
    return motion;
  };
  if (state?.action) {
    const [name, start, end] = state.action;
    if (tick >= start && tick < end && (!presentationOnly.has(name) || canShowCue(u, start, tick))) {
      const cue = action(name, start, end);
      if (cue) return cue;
    }
  }
  const formStart = state?.formStart;
  const formEnd = formStart === undefined ? undefined : formStart + (state?.formTicks || 6);
  const mode = rigFor(profile.asset).mode;
  if (mode !== "merge-stances" && formStart !== undefined && formEnd !== undefined && tick < formEnd) {
    if (profile === aatroxExit) {
      return { clip: "ULT_out",
        key: "revert:" + formStart, start: formStart,
        end: formEnd, blend: 0 };
    }
    if (mode === "weapon-swap") {
      const swap = action("transform", formStart, formEnd);
      if (swap && walking(u))
        return { ...swap, key: swap.key + ":moving", gait: profile.run, rate: u.movementRate / 1000 };
      return swap;
    }
    const name = u.alternateForm
      ? state?.activeForm && profile.actions?.transform_active
        ? "transform_active"
        : "transform"
      : "revert";
    const motion = action(name, formStart, formEnd);
    if (motion && name === "transform" && roles.transform_stopped && !walking(u))
      return { ...motion, clip: roles.transform_stopped[0] };
    if (motion) return motion;
  }
  if ((u.deployStart ?? u.since) > (state?.poseStop ?? -1) && (u.activity === "Deploying" || tick < (u.readyTick ?? 0))) {
    const seq = roles.deploy;
    if (seq?.length && u.readyTick !== undefined) {
      const start = u.deployStart ?? u.since;
      if (u.kind === "reksai") return burrowEmergence(seq[0], start, u.readyTick);
      return {
        ...phaseMotion(
          { clips: seq, durations: profile.timing?.deploy_durations },
          "deploy",
          start,
          u.readyTick,
          tick,
        ),
        clipRatio: profile.timing?.deploy_clip_ratio,
      };
    }
  }
  if (cast && showsCast(u, tick)) {
    const name = state?.castAction ?? cast.action;
    if (name) return action(name, u.castStart, u.castEnd);
  }
}
