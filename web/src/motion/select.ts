import { ticksPerSecond } from "../battle/time.ts";
import type { Unit } from "../battle/frame.ts";
import { type ModelProfile, attackClipMarker, nativeAttacks } from "./profiles.ts";
import { type Motion } from "./timing.ts";
import { walking, aatroxSwordMotion } from "./locomotion.ts";
import { releasedSwing, attackMotion } from "./attack.ts";
import { castMotion, showsCast } from "./cast.ts";

export function motionFor(
  u: Unit,
  profile: ModelProfile,
  tick: number,
  endedAt?: number,
): Motion {
  const goal = selectMotion(u, profile, tick, endedAt);
  if (u.rateSince !== undefined && goal.rate !== undefined) goal.rateSince = u.rateSince;
  if (u.bodyAction) goal.bodyAction = u.bodyAction;
  return goal;
}

function selectMotion(u: Unit, profile: ModelProfile, tick: number, endedAt?: number): Motion {
  if (endedAt !== undefined && u.kind === "aatrox")
    return aatroxSwordMotion(u, endedAt, true);
  if (endedAt !== undefined && profile.asset === "pantheon") {
    // Let a committed strike settle after the final tick, never finish a cancelled windup.
    if (u.visual?.swingPlayback) return releasedSwing(profile, u.visual.swingPlayback);
    return { clip: profile.idle, key: "idle", start: endedAt };
  }
  if (profile.surfaceMode === "tower") {
    // Protocol 4 captures made before towerStage only carry the health bar.
    const stage = u.visual?.towerStage ??
      (u.hp * 3 <= u.maxHp ? 2 : u.hp * 3 <= 2 * u.maxHp ? 1 : 0);
    const clip = [profile.idle, "State2", "State3"][stage];
    return { clip, key: clip, start: u.since };
  }
  if (profile.intro && tick < profile.intro.ticks)
    return tick <= 0
      ? { clip: profile.intro.hold, key: "hold", start: 0, end: 1, blend: 0 }
      : {
          clip: profile.intro.clip,
          key: "intro",
          start: 0,
          end: profile.intro.ticks,
          blend: 0,
        };
  if (profile.roles) {
    const native = rosterMotion(u, profile, tick);
    if (native) return native;
  }
  if (profile.channel && u.activity === "Channeling")
    return { clip: profile.channel, key: "channel:" + u.since, start: u.since };
  if (
    profile.deploy &&
    (u.deployStart ?? u.since) > (u.visual?.poseStop ?? -1) &&
    (u.activity === "Deploying" || tick < (u.readyTick ?? 0))
  )
    return {
      clip: profile.deploy,
      key: "deploy",
      start: u.kind === "sun_disc" ? u.deployStart ?? u.since : u.since,
      end: profile.deploy === profile.idle && !profile.deployTail ? undefined : u.readyTick,
      tail: profile.deployTail,
      // The preview GLB samples the native particle's rise in real seconds.
      playback: u.kind === "pillar_of_ice"
        ? { tick: u.deployStart ?? u.since, seconds: 0, secondsPerTick: 1 / ticksPerSecond }
        : undefined,
    };
  if (profile.sleep && (u.activity === "Folding" || u.activity === "Dormant" || u.activity === "Waking")) {
    const { clip, ticks } = profile.sleep[u.activity];
    return { clip, key: u.activity + ":" + u.since, start: u.since,
      end: ticks === undefined ? undefined : u.since + ticks };
  }
  const cast = u.skill && profile.casts?.[u.skill];
  if (cast && showsCast(u, tick)) {
    return {
      clip: cast.clip,
      key: "cast:" + u.castStart,
      start: u.castStart,
      end: u.castEnd,
      release: u.impactTick,
      marker: cast.marker,
      blend: cast.blend,
    };
  }
  const attack = u.attack;
  if (
    attack &&
    profile.attacks.length &&
    (u.activity === "Windup" || u.activity === "Recover") &&
    tick < attack.end
  ) {
    const beam = attack.empowered ? profile.empoweredAttack : undefined;
    const clip = beam ?? profile.attacks[(attack.cycle - 1) % profile.attacks.length];
    return {
      ...clip,
      marker: beam?.marker ?? attackClipMarker(profile, clip.clip),
      phaseTick: attack.phaseTick,
      progress: attack.progress,
      recovery: attack.recovery,
      blend: profile.blends?.attack,
      key: "swing:" + attack.start,
      start: attack.start,
      release: attack.release,
      end: attack.end,
    };
  }
  if (u.knockedBack || u.controls.includes("Stun"))
    return { clip: profile.idle, key: "controlled-idle", start: u.since };
  if (
    profile.run !== profile.idle &&
    walking(u)
  ) {
    return {
      clip: profile.run,
      key: "run",
      stance: u.visual?.stance,
      start: u.since,
      rate: u.movementRate / 1000,
    };
  }
  return {
    clip: profile.idle,
    key: "idle",
    stance: u.visual?.stance,
    // The opening sequencer enters the idle clip at its own frame zero.
    start: profile.asset === "sun_disc" ? u.readyTick ?? u.since :
      profile.intro?.ticks ?? Math.max(u.since, u.visual?.controlStarts?.Root ?? 0),
    blend: profile.intro ? 0 : profile.blends?.idle,
  };
}

function rosterMotion(
  u: Unit,
  profile: ModelProfile,
  tick: number,
): Motion | undefined {
  const roles = profile.roles!;
  const state = u.visual;
  // Gnar's fourth hit and reversion can commit together. Sample the old
  // contact once, then use the unchanged host transition origin next tick.
  if (profile.asset === "gnar-alt" && state?.formContact && state.formStart !== undefined) {
    const [start, index, structure] = state.formContact;
    const role = structure ? "attack_structure" : "attack";
    const nodes = nativeAttacks[profile.asset][role];
    const segment = index % nodes.length;
    const { clip, markerUs } = nodes[segment];
    const marker = markerUs / 1e6;
    return { clip, key: "swing:" + start + ":" + role, segment, start, released: true,
      release: state.formStart, end: state.formStart + 1, marker, clipEnd: marker };
  }
  const primary = castMotion(u, profile, tick) ?? attackMotion(u, profile, tick);
  if (primary) return primary;
  if (u.activity === "Channeling" && profile.channel)
    return {
      clip: profile.channel,
      key: "channel:" + u.target,
      start: u.since,
    };
  if (u.activity === "Channeling" && profile.actions?.channel)
    return {
      clip: profile.actions.channel.clips[0],
      key: "channel",
      start: u.since,
    };
  const move = walking(u);
  if (profile.asset !== "aatrox" && (u.knockedBack || u.controls.includes("Stun")))
    return { clip: profile.idle, key: "controlled-idle", start: u.since };
  if (profile.asset === "aatrox")
    return aatroxSwordMotion(u, tick);
  const mode = move ? "move" : "idle";
  const role = [
    state?.reload && (move ? "reload_move" : "reload"),
    state?.charge && move && "charge_move",
    state?.terrain && move && "terrain_move",
    u.hidden && "stealth_" + mode,
    state?.empowered && "empowered_" + mode,
    state?.buff && "active_buff_" + mode,
    state?.full && move && "full_resource_move",
    u.movementRate > 1000 && move && "haste_move",
  ].find((key): key is string => typeof key === "string" && !!roles[key]);
  if (role)
    return {
      clip: roles[role][0],
      key: role,
      start: u.since,
      rate: move ? u.movementRate / 1000 : 1,
    };
}
