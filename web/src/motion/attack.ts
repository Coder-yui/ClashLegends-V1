import { ticksPerSecond } from "../battle-time.ts";
import { rigFor } from "./rig.ts";
import type { Unit } from "../battle-frame.ts";
import { type ModelProfile, nativeAttacks } from "./profiles.ts";
import { type Motion, recoveryProgress } from "./timing.ts";

// One uninterrupted source clip. The release fixes the pose, and each change
// in attack speed advances from the elapsed attack time in the host snapshot.
export function releasedSwing(
  profile: ModelProfile,
  clock: NonNullable<NonNullable<Unit["visual"]>["swingPlayback"]>,
): Motion {
  const nodes = nativeAttacks[profile.asset].attack;
  const segment = clock.segment % nodes.length;
  const { clip, markerUs } = nodes[segment];
  const marker = markerUs / 1e6;
  return {
    clip, segment, marker, key: "swing:" + clock.start + ":attack",
    start: clock.start, release: clock.release, released: true,
    playback: {
      tick: clock.tick,
      seconds: marker * (1 + clock.elapsed / clock.windup),
      secondsPerTick: marker * clock.rate / clock.windup,
    },
  };
}

export function attackMotion(u: Unit, profile: ModelProfile, tick: number): Motion | undefined {
  // A wait uses the current idle stance, including on a reconstructed frame.
  if (u.activity === "WaitingToAttack") return;
  const roles = profile.roles!;
  const state = u.visual;
  if (state?.swingPlayback && tick >= state.swingPlayback.release) {
    if (u.knockedBack || u.controls.includes("Stun"))
      return { clip: profile.idle, key: "controlled-idle", start: u.since };
    return releasedSwing(profile, state.swingPlayback);
  }
  const atk = u.attack;
  if (atk && (u.activity === "Windup" || u.activity === "Recover") && tick < atk.end) {
    let attackRole = atk.role ?? "attack";
    // Hyper Charge owns the accelerated clock. When the same shot consumes
    // the stance passive, sample its first-strike pose at that release tick.
    attackRole = rigFor(profile.asset).attackRole?.(attackRole, atk) ?? attackRole;
    const starts = roles[attackRole];
    if (starts?.length) {
      let i = (atk.segment ?? atk.cycle - 1) % starts.length;
      if (atk.segment === undefined && u.kind === "samira")
        i = ((atk.cycle - 1) % 2) + (atk.close ? 2 : 0);
      const prefix =
        attackRole === "empowered_attack" && roles.empowered_attack_hit
          ? "empowered_attack"
          : "attack";
      // Keep the authoritative segment and time window. Select the pictured slash
      // independently and use its own contact marker and native trail.
      if (profile.asset === "aatrox" && i < 3 && state?.swordSwing)
        i = state.swordSwing - 1;
      const hit = roles[prefix + "_hit"]?.[i];
      const key = "swing:" + atk.start + ":" + attackRole;
      const segment = { segment: i, empowered: atk.empowered, released: atk.released };
      const node = nativeAttacks[profile.asset]?.[attackRole]?.[i];
      const marker = node ? node.markerUs / 1e6 : undefined;
      const range = profile.timing?.attack_clip_ranges?.[i];
      const phase = { phaseTick: atk.phaseTick, progress: atk.progress, recovery: atk.recovery };
      if (!hit)
        return {
          ...segment,
          clip: starts[i],
          key,
          start: atk.start,
          end: atk.end,
          release: atk.release,
          marker,
          clipStart: range?.[0],
          clipEnd: range?.[1],
          ...phase,
        };
      if (tick < atk.release)
        return {
          ...segment,
          clip: starts[i],
          key,
          start: atk.start,
          end: atk.release,
          clipStart: range?.[0],
          clipEnd: range?.[1],
          marker,
          ...phase,
          release: atk.release,
        };
      const tail = roles.attack_recover?.[i];
      const delay = profile.timing?.attack_hit_duration;
      // Keep a split hit and its follow-through on one recovery timeline.
      // A slower deadline must never re-enter the hit from the tail.
      const span = atk.recovery?.span ?? atk.end - atk.release;
      const split = Math.min(span, ticksPerSecond * (Array.isArray(delay) ? delay[i] : (delay ?? 0.3)));
      const elapsed = span * recoveryProgress(atk, tick);
      const recoveryClip = { release: atk.release, end: atk.end };
      const recover = atk.release + split;
      if (tail && elapsed >= split)
        return {
          ...segment,
          clip: tail,
          key: key + ":recover",
          start: recover,
          end: atk.end,
          recovery: atk.recovery,
          recoveryClip: { ...recoveryClip, from: split / span, to: 1 },
        };
      const hitRange = profile.timing?.attack_hit_clip_ranges?.[i];
      return {
        ...segment,
        clip: hit,
        key: key + ":hit",
        start: atk.release,
        end: tail ? recover : atk.end,
        recovery: atk.recovery,
        recoveryClip: { ...recoveryClip, from: 0, to: tail ? split / span : 1 },
        clipStart: hitRange?.[0],
        clipEnd: hitRange?.[1],
        release: atk.release,
        marker: hitRange?.[0] ?? 0,
        blend: 0,
      };
    }
    if (roles.attack_loop)
      return { clip: roles.attack_loop[0], key: "attack-loop", start: u.since };
  }
}
