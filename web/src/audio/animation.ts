import type { Unit } from "../battle/frame";
import type { BattleSound } from "../battle/presentation";
import { windupProgress } from "../motion/timing.ts";

export type SoundPose = { clip?: string; time?: number; cycle?: number; motionStart?: number };
export type SoundPoses = (id: number) => SoundPose | undefined;

// SoundEventData.mIsKillEvent holds a handle until the event is cleared.
// Each of these clips has at most one such marker. Footfalls can ring out.
type Mark = [second: number, phase: string, stopOnExit?: true];
// Exported clip ranges are rounded to microseconds. At half of Herald's
// Dash, F89 is 2.9666665 s and can be the last pose before a collision.
const markerTolerance = 1e-6;
const marks: Record<string, Record<string, Mark[]>> = {
  ivern: { Idle1_Base: [[210 / 30, "idle:flourish", true]] },
  samira: {
    Sheath_Gun_Idle_anm: [[0, "sheath:gun", true]], Sheath_Gun_Run_anm: [[0, "sheath:gun", true]],
    Sheath_Sword_Idle_anm: [[0, "sheath:sword", true]], Sheath_Sword_Run_anm: [[0, "sheath:sword", true]],
  },
  daisy: { Run: [[12 / 32, "footstep"], [32 / 32, "footstep"]] },
  rift_herald: {
    Run: [[2 / 30, "footstep"], [21 / 30, "footstep"]],
    Idle_Base: [[23 / 30, "idle:roar", true]],
    Dash_Windup: [[5 / 30, "rush:ground", true], [74 / 30, "rush:step"], [82 / 30, "rush:step"],
      [89 / 30, "rush:step"], [96 / 30, "rush:step"]],
    Dash_Hit: [[0, "rush:roar"]],
  },
};

// Footfalls and gestures do not have simulation events. Read the actual
// sampled clip, including its transitions, speed changes and freeze clock.
// The first pose after a seek, unpause or loss of sight is silent.
export class AnimationSounds {
  private previous = new Map<number, SoundPose & { shown: number; held?: BattleSound }>();

  reset() { this.previous.clear(); }

  sample(
    units: readonly Unit[], shown: number, pose: SoundPoses,
    emit: (sound: BattleSound) => void, stop?: (sound: BattleSound) => void,
  ) {
    for (const [id, prior] of this.previous) {
      if (units.some(u => u.id === id)) continue;
      if (prior.held) stop?.(prior.held);
      this.previous.delete(id);
    }
    for (const u of units) {
      const clips = marks[u.kind];
      if (!clips) continue;
      const prior = this.previous.get(u.id);
      const current = pose(u.id);
      if (!current?.clip || current.time === undefined || u.hp <= 0) {
        if (prior?.held) stop?.(prior.held);
        this.previous.delete(u.id);
        continue;
      }
      // Dash continues the very same ANM at frame 75. An early collision
      // cuts off all the later footsteps in that clip.
      const continuing = u.kind === "rift_herald" && current.clip === "Dash";
      const events = clips[continuing ? "Dash_Windup" : current.clip];
      const same = prior?.clip === current.clip && prior.cycle === current.cycle &&
        prior.motionStart === current.motionStart;
      const dash = continuing && prior?.clip === "Dash_Windup";
      const sheath = u.kind === "samira" && prior?.held && events?.[0][1] === prior.held.phase &&
        prior.motionStart === current.motionStart;
      const next = { ...current, shown, held: prior?.held };
      if (next.held && (u.frozenPose || !(same || dash || sheath))) {
        stop?.(next.held);
        next.held = undefined;
      }
      this.previous.set(u.id, next);
      if (!prior || u.frozenPose || !events) continue;
      // Ivern's Idle1_Base marks F210 once per entry (mIsLoop=false).
      // A clip wrap advances the pose cycle without re-arming that event.
      if (u.kind === "ivern" && (current.cycle ?? 0) !== 0) continue;
      // F0 belongs to the sheath itself. A resumed sheath or its other
      // locomotion variant can first appear halfway through the clip.
      if (u.kind === "samira" && current.motionStart !== undefined) {
        if (current.motionStart <= prior.shown) continue;
        // A freeze skipped between paints shifts the nominal start forward.
        if (prior.clip && clips[prior.clip]?.[0][1] === events[0][1] &&
            current.time >= (prior.time ?? 0)) continue;
      }
      const last = same || dash ? prior.time ?? 0 : -1;
      // A slow paint can cross two footfalls. They would have the same
      // owner, selection key and start sample. Play the current step once,
      // without suppressing other gestures or another unit's footsteps.
      let emitted: string | undefined;
      for (const [time, phase, stopOnExit] of events) {
        if (last + markerTolerance >= time || current.time + markerTolerance < time || emitted === phase) continue;
        emitted = phase;
        const sound = { kind: u.kind, owner: u.id, team: u.team, phase, key: Math.floor(shown),
          position: { x: u.x, y: u.y } };
        if (stopOnExit) next.held = sound;
        emit(sound);
      }
    }
  }
}

// Daisy Attack1/2 call attack_into at F13, five frames before the
// F18 contact. Use the authoritative windup, even when haste changes.
export function waitingForFist(attack: Unit["attack"], shown: number) {
  return !!attack && !attack.released && windupProgress(attack, attack.release, shown) < 13 / 18;
}
