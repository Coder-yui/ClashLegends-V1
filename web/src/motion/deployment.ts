import placements from "./idle-placements.json" with { type: "json" };
import deployments from "../../../content/deployment_frames.json" with { type: "json" };
import type { Unit } from "../battle/frame.ts";
import { ticksAt, ticksPerSecond } from "../battle/time.ts";
import type { ModelProfile } from "./profiles.ts";
import { type Motion, phaseMotion } from "./timing.ts";

// Only these bodies use the placement fallback. Birth effects on
// minions, ranged voidfish, boxes and standards already own their entrance.
export const idlePlacements: ReadonlySet<string> = new Set(placements);
export const interruptibleDeployments: ReadonlySet<string> = new Set(Object.keys(deployments.interruptible));

// Readiness alone does not take the body away from an entrance. A later idle
// is a new activity and must never restart an interrupted take, even on seek.
export function deploymentContinues(u: Unit, tick: number) {
  const { deployStart, readyTick } = u;
  if (deployStart === undefined || readyTick === undefined || readyTick <= deployStart ||
      (u.visual?.poseStop ?? -1) >= deployStart || tick < deployStart) return false;
  if (tick < readyTick) return true;
  return u.since <= readyTick && (u.activity === "Idle" || u.activity === "WaitingToAttack" ||
    u.activity === "Deploying") && !u.knockedBack && !u.inFlight && !u.attack &&
    !(u.castStart >= readyTick && u.castStart <= tick) && !u.controls.includes("Stun");
}

const loweringTicks = ticksAt(.3);
const placementHeight = 80; // Two tiles above the normal ground or flight pose.

// Anivia's in-place transformation has a one-step lock. Only a separately
// placed egg has a deployment window. Lulu's arriving companions have none.
function usesPlacement(u: Pick<Unit, "kind" | "deployStart" | "readyTick">) {
  return idlePlacements.has(u.kind) && u.deployStart !== undefined && u.readyTick !== undefined &&
    u.readyTick > u.deployStart + (u.kind === "anivia_egg" ? 1 : 0);
}

export function placementLift(u: Pick<Unit, "kind" | "deployStart" | "readyTick">, tick: number) {
  const { deployStart, readyTick } = u;
  if (deployStart === undefined || readyTick === undefined || tick < deployStart ||
      tick >= readyTick || tick >= deployStart + loweringTicks || !usesPlacement(u)) return 0;
  const t = (tick - deployStart) / loweringTicks;
  // Lower the whole rig, coming to rest without bouncing or scaling the body.
  return placementHeight * (1 - t * t * (3 - 2 * t));
}

// These one-shots play in full at 1x. MotionSequence fills the remainder
// of the host's deployment window with the model's normal idle.
const idleFill = new Set([
  "gold_ward", "queen_nest", "ekko", "garen", "thorn_spitter", "void_gate",
  "reksai", "pillar_of_ice",
]);

export function nativeDeployment(clip: string, start: number, end?: number): Motion {
  return { clip, key: "deploy", start, end,
    playback: { tick: start, seconds: 0, secondsPerTick: 1 / ticksPerSecond } };
}

export function deploymentMotion(u: Unit, profile: ModelProfile, tick: number): Motion | undefined {
  const start = u.deployStart ?? u.since;
  if ((u.readyTick !== undefined && u.readyTick <= start) || start <= (u.visual?.poseStop ?? -1) ||
      (u.activity !== "Deploying" && tick >= (u.readyTick ?? 0))) return;
  if (usesPlacement(u))
    return { clip: profile.idle, key: "deploy", start, end: u.readyTick, tail: true };
  const seq = profile.roles?.deploy;
  const clip = seq?.[0] ?? profile.deploy;
  if (!clip) return;
  if (idleFill.has(u.kind) || interruptibleDeployments.has(u.kind))
    return nativeDeployment(clip, start, u.readyTick);
  if (seq?.length && u.readyTick !== undefined) {
    return phaseMotion({
      clips: seq,
      durations: profile.timing?.deploy_durations,
      clip_ranges: profile.timing?.deploy_clip_ranges,
    }, "deploy", start, u.readyTick, tick);
  }
  return {
    // Entering Deploying can update since one step after placement.
    clip, key: "deploy", start,
    end: clip === profile.idle ? undefined : u.readyTick,
  };
}
