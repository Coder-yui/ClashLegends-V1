import rules from "../../../content/battle_rules.json" with { type: "json" };
import source from "../../../content/pantheon_arrival.json" with { type: "json" };
import { secondsAt, ticksAt } from "../battle/time.ts";

const entry = rules.pantheon;
// Scale the entire landing once. The live hero keeps its own art scale.
export const sweepDistance = entry.pre_deploy_sweep_distance;
export const arrivalScale = sweepDistance / source.sweepRange;
export const spearDistance = source.spearRange * arrivalScale;
export const diveDistance = source.diveRange * arrivalScale;

function trajectory(range: number, speed: number, brake: number, gravity: number, fall = 0, base = 0) {
  const duration = 2 * range / (speed + Math.sqrt(speed * speed - 2 * brake * range));
  const clamp = (t: number) => Math.min(duration, Math.max(0, t));
  const distance = (age: number) => {
    const t = clamp(age);
    return t >= duration ? range : t * (speed - brake * t / 2);
  };
  const height = (age: number) => {
    const u = distance(age) / range;
    const time = range / (speed - brake * clamp(age) + 1e-5);
    return base + (1 - u) * (fall + gravity * time * time * u / 2);
  };
  const slope = (age: number) => {
    const t = clamp(age), a = clamp(t - 1 / 120), b = clamp(t + 1 / 120);
    return (height(b) - height(a)) / (distance(b) - distance(a));
  };
  return { range, duration, distance, height, slope };
}

// The spell timing gives the spear 0.20 s, but 3350 / 14000 takes 0.239 s.
// Sample the full arc, including its original gravity and terminal tangent,
// in the shorter window shared by the visible spear and its moving sound.
const spearArc = trajectory(source.spearRange, source.spearSpeed, 0, 50, source.spearRange * .24);
export const spearSeconds = source.spearFlightSeconds;
const spearTime = (age: number) => Math.min(1, age / spearSeconds) * spearArc.duration;
export const spear = {
  range: spearArc.range, duration: spearSeconds,
  distance: (age: number) => spearArc.distance(spearTime(age)),
  height: (age: number) => spearArc.height(spearTime(age)),
  slope: (age: number) => spearArc.slope(spearTime(age)),
};
export const dive = trajectory(source.diveRange, source.diveSpeed, 0, 100, source.diveRange * .24, 50);
export const sweep = trajectory(source.sweepRange, source.sweepSpeed, source.sweepDeceleration, 100);
// All start ticks are relative to creation of the enemy indicator.
export const spearLaunchTick = ticksAt(source.spearLaunchSeconds);
export const spearTick = ticksAt(entry.deploy_sweep_delay);
export const spearHold = entry.pre_deploy_time - secondsAt(spearTick);
export const diveSeconds = dive.duration;
export const sweepTick = ticksAt(entry.pre_deploy_sweep_start);
export const diveTick = sweepTick - ticksAt(diveSeconds);
// Damage_Mis is destroyed on movement completion. The demo's shock sound
// follows impact by .740 s, including a .100 s Wwise delay. The parent's
// .700 s particle lifetime is an upper bound, not the handoff clock.
export const { sweepReleaseSeconds } = source;
export const arrivalIndicators = ["pantheon/indicator_blue", "pantheon/indicator_red"];
export const arrivalSystems = [
  ...arrivalIndicators,
  "pantheon/spear_flight", "pantheon/spear_impact", "pantheon/comet", "pantheon/slide",
  "pantheon/landing", "pantheon/damage", "pantheon/aftershock",
];
export const indicatorRadius = source.sweepRadius;
export const shockTick = sweepTick + ticksAt(sweepReleaseSeconds);
export const indicatorSeconds = secondsAt(shockTick);
export const shockSoundTick = shockTick + ticksAt(source.shockDelaySeconds);
// Damage_Mis / Temp_Mesh1 dies at local Y = -450. Project the same
// offset onto the ground for audio that the visual handoff uses in 3D.
export const shockOffset = -450 * arrivalScale;
export const shockBehind = -shockOffset / Math.hypot(1, sweep.slope(sweep.duration));

// MakerTrench needs speed in native units. Integrate the short arc in 60 Hz
// chords so consecutive distances include the change in height.
const arc = [0];
for (let i = 1; i <= Math.ceil(sweep.duration * 60); i++) {
  const a = (i - 1) / 60, b = i / 60;
  arc.push(arc[i - 1] + Math.hypot(sweep.distance(b) - sweep.distance(a), sweep.height(b) - sweep.height(a)));
}
export function trenchDistance(age: number) {
  const i = Math.min(arc.length - 1, Math.max(0, age * 60));
  const a = Math.floor(i);
  return arc[a] + (arc[Math.ceil(i)] - arc[a]) * (i - a);
}
