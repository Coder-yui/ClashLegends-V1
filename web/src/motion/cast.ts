import { unitPresentation } from "../unit-presentation.ts";
import type { Unit } from "../battle-frame.ts";
import { type ModelProfile, aatroxExit } from "./profiles.ts";
import { type Motion, phaseMotion } from "./timing.ts";
import { walking } from "./locomotion.ts";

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
    const cue = action(name, start, end);
    if (cue && tick >= start && tick < end) return cue;
  }
  const formStart = state?.formStart;
  const formEnd = formStart === undefined ? undefined : formStart + (state?.formTicks || 6);
  if (!unitPresentation[u.kind]?.weaponForms?.mergeStanceClips && formStart !== undefined && formEnd !== undefined && tick < formEnd) {
    if (profile === aatroxExit) {
      return { clip: "ULT_out",
        key: "revert:" + formStart, start: formStart,
        end: formEnd, blend: 0 };
    }
    if (unitPresentation[u.kind]?.weaponForms?.swapDuringGait) {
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
    if (seq?.length && u.readyTick !== undefined)
      return {
        ...phaseMotion(
          { clips: seq, durations: profile.timing?.deploy_durations },
          "deploy",
          u.deployStart ?? u.since,
          u.readyTick,
          tick,
        ),
        clipRatio: profile.timing?.deploy_clip_ratio,
      };
  }
  if (cast && tick < u.castEnd) {
    const name = state?.castAction ?? cast.action;
    if (name) return action(name, u.castStart, u.castEnd);
  }
}
