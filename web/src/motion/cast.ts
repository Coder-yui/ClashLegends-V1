import { rigFor } from "./rig.ts";
import { deploymentMotion } from "./deployment.ts";
import type { Unit } from "../battle/frame.ts";
import { type ModelProfile, aatroxExit } from "./profiles.ts";
import { type Motion, phaseMotion } from "./timing.ts";
import { walking } from "./locomotion.ts";
import { ticksAt, ticksPerSecond } from "../battle/time.ts";
import rules from "../../../content/battle_rules.json" with { type: "json" };

export const hookReleaseMarker = .25;

// Wild Cards has one stretched clip and no native release marker.
export function volleyReleaseTime(profile: ModelProfile, skill: string, duration: number) {
  if (skill !== "twisted_fate.wild-cards") return profile.casts?.[skill]?.marker;
  const spec = rules.twisted_fate.active_skills[0];
  return duration * Math.ceil(ticksAt(spec.impact_delay)) / Math.ceil(ticksAt(spec.cast_duration));
}

// Visual cues own no cast or movement lock. Use the published activity boundary
// so an interrupted cue cannot reappear on the next idle frame, seek or reconnect.
const presentationOnly = new Set(["effect_shield:start", "shield:explode", "attack:return"]);

function canShowCue(u: Unit, start: number, tick: number, ownCast = false) {
  // A slowed throw can retire at the catch, then wait for the attack
  // clock from the next step. There is no intervening action in this case.
  const catching = !ownCast && u.visual?.action?.[0] === "attack:return" && !u.attack;
  const waiting = catching && u.activity === "WaitingToAttack" && u.since === start + 1;
  if ((u.since > start && !waiting) || u.castStart > start || (!ownCast && u.castEnd > tick) ||
      (u.visual?.poseStop ?? -1) >= start || u.inFlight || u.knockedBack ||
      u.controls.some(c => c === "Stun" || c === "Freeze" || c === "Stasis"))
    return false;
  if (u.activity === "Idle" || u.activity === "WaitingToAttack") return true;
  // The release tick belongs to the weapon even for a one-step windup.
  if (u.activity !== "Recover") return false;
  return catching || (u.attack?.released && u.attack.release < start);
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
    if (name === "auto_pull" && u.kind === "blitzcrank") {
      // Spell1 retracts R_hand_grab below the floor at F6. Keep the
      // original 0.25 s cast at the end of the project's longer aim,
      // then fit the recovery to the outbound and return flights.
      const release = start + ticksAt(rules.blitzcrank.auto_pull_windup);
      const marker = hookReleaseMarker;
      const lift = Math.max(start, release - ticksAt(marker));
      if (tick < lift) return;
      return { ...phaseMotion(seq, name + ":" + start, lift, end, tick), marker, release };
    }
    if (u.skill === "kayn.reaping-slash" && seq.durations && u.impactTick > start &&
        (u.kind === "kayn" || u.kind === "kayn_assassin" || u.kind === "kayn_slayer")) {
      // Dash samples the distance actually traveled. The fixed stop and
      // circle start at the fractional landing time, including a zero dash.
      if (state?.slash) {
        const [offset, rate, landing] = state.slash;
        const stop = ticksAt(seq.durations[1]);
        const circle = ticksAt(seq.durations[2]);
        const motion = phaseMotion({ ...seq, durations: [landing, stop, circle] },
          name + ":" + start, start, start + landing + stop + circle, tick);
        if (motion.clip === seq.clips[0]) motion.travel = [offset, rate];
        return motion;
      }
      // Legacy snapshots only have whole-tick impact and cast deadlines.
      const skill = rules[u.kind].active_skills[0];
      const wait = Math.ceil(ticksAt(skill.spin_delay - skill.dash_duration));
      const dash = u.impactTick - start - wait;
      const stop = ticksAt(seq.durations[1]);
      const circle = end - start - dash - stop;
      if (dash > 0 && circle > 0)
        return phaseMotion({ ...seq, durations: [dash, stop, circle] }, name + ":" + start, start, end, tick);
    }
    if (name === "ornn_charge" && seq.durations) {
      // Windup and dash have their own clocks. The remaining cast lock
      // belongs to the hit/miss action, even after an early wall contact.
      const [prepare, travel] = seq.durations;
      const dash = start + Math.ceil(ticksAt(prepare));
      end = Math.min(end, dash + Math.ceil(ticksAt(travel)));
      if (tick >= end || (tick >= dash && !state?.charge))
        return { clip: profile.idle, key: "idle", start: u.since };
    }
    if (name === "charge_strike" || name === "rush_dash") {
      // The host takes the first stride on launch. The last stride is
      // end - 1, when the kick continues at Spell3's 0.4 s cut. A nearer
      // interceptor can still cut off the Herald's unused strides.
      const motion = phaseMotion(seq, name + ":" + start, start, end - 1, tick);
      // Xin can reach a point-blank target on the very first stride.
      if (end === start + 1) motion.travel = [1, 0];
      return motion;
    }
    const motion = phaseMotion(seq, name + ":" + start, start, end, tick);
    // A Herald impact gives the body to locomotion or a swing on the
    // following step. Sample just the opening of Hatch at native speed.
    if (name === "scatter_birth" && u.kind === "voidmite")
      return { ...motion, playback: { tick: start, seconds: 0, secondsPerTick: 1 / ticksPerSecond } };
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
  const deploy = deploymentMotion(u, profile, tick);
  if (deploy) return deploy;
  if (cast && showsCast(u, tick)) {
    const name = state?.castAction ?? cast.action;
    if (name) return action(name, u.castStart, u.castEnd);
  }
}
