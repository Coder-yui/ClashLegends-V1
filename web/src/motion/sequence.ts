import { PhaseClock } from "./phase-clock.ts";
import { ticksPerSecond } from "../battle/time.ts";
import { type ActionClip, type ModelProfile } from "./profiles.ts";
import { type Motion } from "./timing.ts";
import { swordBridge, gnarGraph } from "./graph.ts";

// Every bridge and event action is interruptible by a new authority state.
// Durations are read from the loaded clip unless the card selected a shorter window.
export class MotionSequence {
  private goal?: string;
  private readonly cycleClock = new PhaseClock();
  private cycleKey?: string;
  private lastTick?: number;
  private locomotionStart = 0;
  private lastClip?: string;
  private bridge?: Motion;
  private event?: Motion;
  private lastEvent?: number;
  private outBlend?: number;

  private displayed?: Motion;
  private heldAt?: number;
  private lastSwing?: { index: number; at: number; empowered: boolean };
  private sheathed = false;
  private channelStart?: number;
  private channelRetarget = false;

  private profile: ModelProfile;
  private duration: (clip: string) => number;
  constructor(profile: ModelProfile, duration: (clip: string) => number) {
    this.profile = profile;
    this.duration = duration;
  }

  cycleAt(cycle: string[], elapsed: number) {
    const period = cycle.reduce((total, clip) => total + this.duration(clip) * ticksPerSecond, 0);
    if (period <= 0) return;
    let phase = Math.max(0, elapsed) % period;
    for (const clip of cycle) {
      const length = this.duration(clip) * ticksPerSecond;
      if (phase < length) return { clip, phase };
      phase -= length;
    }
  }

  trigger(action: ActionClip | undefined, tick: number, serial: number) {
    if (!action || serial === this.lastEvent) return;
    this.lastEvent = serial;
    this.event = this.once(action, tick, "event:" + serial);
    this.outBlend = action.outBlend;
  }

  private once(action: ActionClip, start: number, key: string): Motion {
    return {
      clip: action.clip,
      clipStart: action.clipStart,
      key,
      start,
      end: start + (action.ticks ?? this.duration(action.clip) * ticksPerSecond),
      transitionBlend: action.blend,
    };
  }

  // An uninterrupted strike or deployment can finish before its lock expires.
  private playUntilIdle(motion: Motion, tick: number): Motion {
    const clock = motion.playback!;
    const exact = clock.tick + (this.duration(motion.clip) - clock.seconds) / clock.secondsPerTick;
    // Float32 clip keys can put an integral boundary just past its tick.
    const end = motion.key === "deploy" && Math.abs(exact - Math.round(exact)) < 1e-5
      ? Math.round(exact) : exact;
    if (tick < end) return { ...motion, end };
    return { clip: motion.idleAfter ?? this.profile.idle, key: "idle", start: end };
  }

  resolve(goal: Motion, tick: number, frozen = false): Motion {
    if (frozen && this.heldAt === tick && this.displayed) return this.displayed;
    if (goal.bodyAction) {
      const [kind, start, serial] = goal.bodyAction;
      if (start <= tick) this.trigger(this.profile.events?.[kind], start, serial);
    }
    const previous = this.displayed;
    const last = this.lastTick;
    const resume = this.heldAt !== undefined && !frozen;
    if (resume) this.cycleClock.shift(Math.max(0, Math.floor(tick) - this.heldAt! - 1));
    const boundary = (start: number) => {
      const end = previous?.end;
      if (end !== undefined && end <= tick && (last === undefined || end > last))
        start = Math.max(start, end);
      if (last !== undefined && start <= last && tick > last)
        return Math.max(last, Math.floor(tick));
      return Math.min(start, tick);
    };
    const selected = this.select(goal, tick, frozen, boundary(goal.start));
    if (selected.cyclePhase === undefined && !frozen) this.cycleKey = undefined;
    const changed = previous?.key !== selected.key || previous.clip !== selected.clip;
    this.lastTick = tick;
    // A consecutive phase owns its internal blend. Only leaving the entire
    // action (including an interruption) consumes the sequence exit setting.
    this.displayed = {
      ...selected, entered: changed ? boundary(selected.start) : previous?.entered,
      previousExit: changed && previous?.sequence !== selected.sequence ? previous?.exitBlend : undefined,
    };
    return this.displayed;
  }

  private select(goal: Motion, tick: number, frozen: boolean, startAt: number): Motion {
    if (frozen) {
      if (this.heldAt === tick && this.displayed) return this.displayed;
      const held = this.select(goal, tick, false, startAt);
      this.heldAt = tick;
      this.event = undefined;
      this.outBlend = undefined;
      this.bridge = undefined;
      // A stable gait is paused in place. Dropping the goal would replay
      // move_enter on thaw even though neither the form nor the gait changed.
      if (held.end !== undefined || held.playback || (goal.key !== "run" && goal.key !== "idle")) {
        this.lastSwing = undefined;
        this.goal = undefined;
      }
      this.displayed = held;
      return held;
    }
    this.heldAt = undefined;
    if (goal.key === "controlled-idle") {
      this.event = undefined;
      this.outBlend = undefined;
      this.bridge = undefined;
      this.lastSwing = undefined;
      this.displayed = goal;
      this.goal = undefined;
      return goal;
    }
    const profile = this.profile;
    if (goal.playback) {
      this.goal = goal.key;
      this.bridge = undefined;
      this.outBlend = undefined;
      this.displayed = this.playUntilIdle(goal, tick);
      this.lastClip = this.displayed.clip;
      return this.displayed;
    }
    const graph = gnarGraph(profile.asset);
    if (graph) {
      if (goal.key !== this.goal) {
        this.locomotionStart = Math.max(goal.start, Math.min(tick, this.displayed?.end ?? goal.start));
        this.goal = goal.key;
      }
      let next = goal;
      if (goal.key === "idle" || goal.key === "run") {
        const entry = goal.key === "run" && graph.run.length > 1 ? graph.run[0] : undefined;
        const start = goal.key === "idle" ? goal.start : this.locomotionStart;
        const baseStart = entry ? start + this.duration(entry) * ticksPerSecond : start;
        next = entry && tick < baseStart
          ? { clip: entry, key: goal.key + ":entry", start, end: baseStart }
          : { ...goal, start: baseStart };
      }
      this.displayed = next;
      return next;
    }
    if (profile.asset === "aatrox") {
      const heldRun = goal.key.startsWith("sword:") && (goal.clip === "Run_Base" || goal.clip === "Passive_Run");
      if (this.goal !== goal.key) {
        const from = this.bridge && tick < this.bridge.end! ? this.bridge.clip : this.lastClip;
        // Drawing and folding are snapshot poses. Only insert a graph bridge
        // for entering a held run. Stops and new attacks can interrupt any clip.
        const clip = heldRun && swordBridge[from + ">" + goal.clip];
        this.bridge = clip ? this.once({ clip }, startAt, "bridge:" + clip + ":" + startAt) : undefined;
        // A completed draw can end in the same chase that started it.
        const drawEnd = this.displayed?.key.startsWith("draw:") ? this.displayed.end : undefined;
        this.locomotionStart = this.bridge?.end ??
          (drawEnd !== undefined && tick >= drawEnd ? Math.max(drawEnd, goal.start) : goal.start);
        this.goal = goal.key;
        this.lastClip = goal.clip;
      }
      this.displayed = this.bridge && tick < this.bridge.end! ? this.bridge :
        heldRun ? { ...goal, start: this.locomotionStart } : goal;
      return this.displayed;
    }
    const roles = profile.roles;
    if (goal.segment !== undefined && goal.released !== false) {
      this.lastSwing = {
        index: goal.segment,
        at: goal.release ?? tick,
        empowered: !!goal.empowered,
      };
      this.sheathed = false;
    }
    const move = goal.key === "run";
    const locomotion = move || goal.key === "idle";
    let entry: string | undefined;
    let entryStart = startAt;
    if (roles && locomotion) {
      // The release can predate the oldest retained history key or a skipped frame.
      if (goal.stance) {
        const [segment, at] = goal.stance;
        const index = segment % (roles.attack?.length || 1);
        if (this.lastSwing?.at !== at || this.lastSwing.index !== index) {
          this.lastSwing = { index, at, empowered: false };
          this.sheathed = false;
        }
      }
      const swing = this.lastSwing;
      if (move && !swing && roles.initial_move)
        goal = { ...goal, clip: roles.initial_move[0] };
      if (move && this.goal !== "run" && !this.displayed?.gait) entry = roles.move_enter?.[0];
      // The stationary and running sheaths share the same source time.
      // Change variants only while the original transition is still live.
      const stance = profile.timing?.attack_stance_duration;
      const switching = swing && stance && this.sheathed && goal.key !== this.goal &&
        this.bridge?.start === swing.at + stance * ticksPerSecond && tick < this.bridge.end!;
      if (swing && (!this.sheathed || switching)) {
        const previousAttack = this.goal?.startsWith("swing:");
        const index = swing.index;
        if (stance && tick >= swing.at + stance * ticksPerSecond) {
          entry =
            roles[move ? "attack_sheath_move" : "attack_sheath_idle"]?.[index];
          entryStart = swing.at + stance * ticksPerSecond;
          this.sheathed = true;
        } else {
          if (previousAttack && move && this.displayed?.released !== false) {
            const role = swing.empowered && roles.empowered_attack_to_move
              ? "empowered_attack_to_move" : "attack_to_move";
            entry = roles[role]?.[index] ?? entry;
          }
          const loop = roles[move ? "attack_move" : "attack_idle"]?.[index];
          if (loop) goal = { ...goal, clip: loop };
        }
      }
    }
    let next = goal;
    if (goal.key !== this.goal || (entry && this.sheathed && !this.bridge)) {
      if (goal.key.startsWith("channel:")) {
        this.channelRetarget = !!this.goal?.startsWith("channel:");
        this.channelStart = this.channelRetarget ? tick : goal.start;
      }
      const edges = profile.transitions;
      const cancelledWindup = this.displayed?.released === false;
      const edge =
        !cancelledWindup &&
        this.goal &&
        edges &&
        (edges[this.lastClip + ">" + goal.key] ??
          edges["*>" + goal.key] ??
          edges[this.lastClip + ">*"]);
      const bridge = edge || (entry && { clip: entry });
      this.bridge = bridge
        ? this.once(bridge, entryStart, "bridge:" + entryStart)
        : undefined;
      // A one-shot entrance consumes movement time, not loop time. Keep its
      // exact end so a sample between ticks advances only by the overshoot.
      this.locomotionStart = this.bridge?.end ?? goal.start;
      // An interrupted bridge must not donate its exit blend to a new action.
      if (!this.event) this.outBlend = edge ? edge.outBlend : undefined;
      this.goal = goal.key;
    }
    if (this.event && tick < this.event.end!) {
      next = this.event;
    } else if (this.bridge && tick < this.bridge.end! && tick < (goal.release ?? Infinity)) {
      // An accelerated first shot can finish winding up before Activate ends.
      next = this.bridge;
    } else {
      this.event = this.bridge = undefined;
      if (goal.end === undefined && (move || goal.key.endsWith("_move") || profile.asset === "pantheon"))
        next = { ...goal, start: this.locomotionStart };
      if (goal.clip === profile.channel && profile.channelEnter) {
        const sequence = (this.channelRetarget &&
          roles?.attack_retarget_enter) ||
          roles?.attack_enter || [profile.channelEnter];
        let start = this.channelStart ?? goal.start;
        for (const clip of sequence) {
          const enter = this.once(
            { clip },
            start,
            "enter:" + clip + ":" + start,
          );
          if (tick < enter.end!) {
            next = enter;
            break;
          }
          start = enter.end!;
          next = { ...goal, start };
        }
      } else if (
        (goal.key === "idle" && profile.idleCycle) ||
        (move && roles?.move_cycle && goal.clip === profile.run)
      ) {
        const cycle = move ? roles!.move_cycle : profile.idleCycle!;
        const rate = goal.rate || 1;
        if (this.cycleKey !== goal.key) {
          this.cycleClock.reset(next.start, rate);
          this.cycleKey = goal.key;
        }
        const elapsed = this.cycleClock.sample(tick, rate, goal.rateSince);
        const part = this.cycleAt(cycle, elapsed);
        if (part) {
          next = {
            ...goal,
            clip: part.clip,
            start: tick - part.phase / rate,
            cyclePhase: part.phase,
            key: "cycle:" + part.clip,
          };
        }
      }
      if (this.outBlend !== undefined) {
        next = { ...next, transitionBlend: this.outBlend };
        this.outBlend = undefined;
      }
    }
    this.lastClip = next.clip;
    this.displayed = next;
    return next;
  }
}
