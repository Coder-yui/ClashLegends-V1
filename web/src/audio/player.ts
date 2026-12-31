import { AudioBanks, type DeploymentAudio } from "./banks";
import deployments from "../../../content/deployment_frames.json" with { type: "json" };
import { deploymentContinues, interruptibleDeployments } from "../motion/deployment";
import { AnimationSounds, type SoundPoses, waitingForFist } from "./animation";
import { ClipSelection } from "./clip-selection";
import { nexusResultDelay, secondsAt, tickMs, ticksPerSecond } from "../battle/time";
export type { DeploymentAudio } from "./banks";
import {
  frameLayerSounds,
  nexusFragmentSounds,
  type FragmentPosition,
  type LayerSound,
} from "./layers";
import { getMixer } from "../platform/mixer";
import {
  profileForSound,
  soundEvents,
  type ClipEvent,
  type Selection,
} from "./catalog";
import type { Frame } from "../battle/frame";
import { preferences } from "../platform/preferences";
import {
  contactKey,
  mixOneShots,
  simultaneousVoices,
  soundFamily,
  type PendingSound,
} from "./mix";
import type { BattleEvent, BattleSound, Point } from "../battle/presentation";

const deploymentFade = .15;

function deploymentAction({ sound, selection }: PendingSound) {
  return sound.phase === "spawn" && ["deploy:start", "deploy:roar", "deploy:echo"].includes(selection.name);
}

function entranceSound(item: PendingSound) {
  return deploymentAction(item) && interruptibleDeployments.has(item.sound.kind);
}

function entranceInterrupted(frame: Frame, owner: number, shown: number) {
  const u = frame.units.find(unit => unit.id === owner);
  return u && u.deployStart !== undefined && shown >= u.deployStart &&
    !deploymentContinues(u, shown);
}

function hasLongCatchUpWindow(item: PendingSound) {
  const { sound: { kind, phase }, selection } = item;
  // Gate starts before Twisted Fate appears and covers the full marker.
  if (kind === "twisted_fate" && selection.name === "pre_deploy:start") return true;
  // Keep the longer recovery window for individually reviewed entrances.
  if (deploymentAction(item) && (Object.hasOwn(deployments.approved, kind) ||
      Object.hasOwn(deployments.cuts, kind) || interruptibleDeployments.has(kind))) return true;
  // Join the obelisk build (including its delayed rise) or destruction at the current pose.
  if (kind === "sun_disc" && (phase === "spawn" || phase === "death")) return true;
  // A credited kill reuses World Ender's two-second transformation clip.
  if (kind === "aatrox" && phase === "form:refresh") return true;
  return phase === "transform_active:start" || phase === "transform:start" || phase === "revert:start";
}

// A stereo panner folds the far channel into the near one. A full-scale
// stereo take can overload even at the default volume. Keep its near channel
// unchanged and use the panner's L/R ratio for a centred test signal.
function balanceStereo(input: GainNode, output: AudioNode, position: number) {
  const { context } = input;
  const split = context.createChannelSplitter(2), join = context.createChannelMerger(2);
  const far = context.createGain();
  const angle = Math.abs(position) * Math.PI / 2;
  far.gain.value = Math.cos(angle) / (1 + Math.sin(angle));
  const near = position < 0 ? 0 : 1;
  input.connect(split);
  split.connect(join, near, near);
  split.connect(far, 1 - near);
  far.connect(join, 0, 1 - near);
  join.connect(output);
  return () => { split.disconnect(); far.disconnect(); join.disconnect(); };
}

interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  sound: BattleSound;
  priority: number;
  slot: number;
  ended: boolean;
  owned: boolean;
  interruptibleEntrance?: boolean;
  family?: string;
  tick: number;
  pan: StereoPannerNode;
  entrance?: { spec: ClipEvent; level: number; start: number };
}

// Use the same envelope for new cues and restored layers. AudioParam uses
// wall time, so reschedule unfinished ramps when the replay speed changes.
function entrance(voice: Voice, shown: number, rate: number) {
  if (!voice.entrance) return;
  const { spec, level, start } = voice.entrance;
  const now = voice.source.context.currentTime;
  const gain = voice.gain.gain;
  const elapsed = Math.max(0, (shown - start) / ticksPerSecond);
  gain.cancelScheduledValues(now);
  if (spec.initial_seconds && elapsed < spec.initial_seconds && spec.initial_gain_db !== undefined) {
    gain.setValueAtTime(level * 10 ** (spec.initial_gain_db / 20), now);
    gain.setValueAtTime(level, now + (spec.initial_seconds - elapsed) / rate);
  } else if (spec.fade_in && elapsed < spec.fade_in) {
    const duration = spec.fade_in;
    const curve = spec.fade_in_curve === "sine_recip";
    const value = (t: number) => level * (curve ? 1 - Math.cos(t * Math.PI / 2) : t);
    const progress = elapsed / duration;
    gain.setValueAtTime(value(progress), now);
    const steps = curve ? 16 : 1;
    for (let i = Math.floor(progress * steps) + 1; i <= steps; i++) {
      const t = i / steps;
      gain.linearRampToValueAtTime(value(t), now + (duration * t - elapsed) / rate);
    }
  } else {
    gain.setValueAtTime(level, now);
    voice.entrance = undefined;
  }
}
type SoundTrace = {
  action:
    | "play"
    | "cancel"
    | "baseline"
    | "drop"
    | "layerStart"
    | "layerEnd"
    | "terminal";
  audioTime?: number;
  clip?: number;
  offset?: number;
  seq: number;
  tick: number;
  shown: number;
  sound?: BattleSound;
  pan?: number;
  reason?: string;
  cue?: string;
};

function unitOwns(name: string, spec: ClipEvent) {
  if (spec.owner) return spec.owner === "unit";
  if (name === "death" || name.startsWith("death:") || name.startsWith("spell:"))
    return false;
  const [family, phase] = name.split(":");
  if (
    [
      "active_buff",
      "control_immunity",
      "empowered_buff",
      "revival",
      "rebirth",
      "sanctuary",
      "blood_rage",
      "effect_shield",
      "pool_shield",
      "solar_aegis",
      "golden_aegis",
      "explosive_shield",
    ].includes(family)
  )
    return false;
  return (
    ["start", "voice", "sustain", "release", "end"].includes(phase) ||
    [
      "empowered_swing",
      "attack_swing",
      "active:cast",
      "active:spin",
      "charge:step",
      "first_strike:cast",
    ].includes(name) ||
    name.endsWith(":attack_swing")
  );
}

// Fetch/decode may fill the cache, but only the
// presentation clock can start a voice, including after reconnect or suspension.
export class BattleAudio {
  private readonly animation = new AnimationSounds();
  private mixer?: ReturnType<typeof getMixer>;
  private readonly banks: AudioBanks;
  private readonly clips: ClipSelection;
  private familyBuses = new Map<string, { node: GainNode; count: number; born: number }>();
  private voices = new Set<Voice>();
  private layers = new Map<string, { voice: Voice; spec: ClipEvent }>();
  private tails = new Set<Voice>();
  private heardLive = false;
  private terminal?: {
    destroyed: BattleSound[];
    due: number;
    announcement?: BattleSound;
    explosions: Voice[];
    done: boolean;
  };
  private playedGroups = new Map<string, number>();
  private pending: PendingSound[] = [];
  private cursor = 0;
  private enabled = false;
  private rate = 1;

  get preparing() {
    return this.banks.preparing;
  }

  constructor(
    private me: number,
    private trace?: (event: SoundTrace) => void,
  ) {
    try {
      this.mixer = getMixer();
    } catch {
      // The match clock and renderer also run on devices without Web Audio.
    }
    this.banks = new AudioBanks(this.mixer?.context);
    this.clips = new ClipSelection(this.banks);
    if (this.mixer) {
      for (const team of [0, 1])
        for (const kind of ["melee_minion", "ranged_minion", "siege_minion", "princess_tower", "nexus", "match"])
          this.banks.warm(kind, team);
    }
  }
  prepare(
    frame: Frame,
    deck?: readonly string[],
    activeSkills?: Readonly<Record<string, string>>,
    deployment?: DeploymentAudio,
  ) {
    this.banks.prepare(frame, this.me, this.cursor, deck, activeSkills, deployment);
  }
  private stop(voice: Voice, fade = 0.01, curve = "linear") {
    this.voices.delete(voice);
    if (voice.ended) return;
    const { context } = voice.source;
    if (context.state !== "running") {
      voice.source.disconnect();
      voice.source.stop();
      return;
    }
    const now = context.currentTime;
    const gain = voice.gain.gain;
    const initial = gain.value;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(initial, now);
    if (curve === "exp1" || curve === "log3" || curve === "sine_recip") {
      // Sample Wwise-style fades in linear amplitude. Approximate Log3 with cubic ease-out.
      for (let i = 1; i <= 16; i++) {
        const t = i / 16;
        gain.linearRampToValueAtTime(
          initial * (curve === "sine_recip" ? 1 - Math.sin(t * Math.PI / 2) :
            curve === "log3" ? (1 - t) ** 3 : 1 - ((t + 1) * t) / 2),
          now + fade * t,
        );
      }
    } else gain.linearRampToValueAtTime(0, now + fade);
    voice.source.stop(now + fade);
  }
  reset(cursor: number) {
    this.cursor = cursor;
    this.clips.resetFlights();
    this.animation.reset();
    this.playedGroups.clear();
    this.familyBuses.clear();
    this.heardLive = false;
    this.terminal = undefined;
    this.pending = [];
    for (const { voice } of this.layers.values()) this.stop(voice);
    this.layers.clear();
    for (const voice of this.tails) this.stop(voice);
    this.tails.clear();
    for (const voice of this.voices) this.stop(voice);
  }
  private cancel(event: BattleEvent, shown: number) {
    const { kind, data } = event.fact;
    let matches: (s: BattleSound, owned: boolean) => boolean;
    if (kind === "attackCancelled") {
      const { id, start } = data as { id: number; start: number };
      matches = (s) =>
        s.owner === id &&
        s.key === start &&
        (s.phase === "windup" || s.phase === "windup2");
    } else if (kind === "castInterrupted") {
      const { id, start, action } = data as { id: number; start: number; action: string };
      matches = (s, owned) => owned && s.owner === id && s.key === start &&
        (s.phase.startsWith(action + ":") || s.phase === "active:cast" || s.phase === "volleyStart");
    } else if (kind === "died") {
      matches = (s, owned) => s.owner === data && owned;
    } else if (
      kind === "controlled" &&
      Array.isArray(data) &&
      ["Freeze", "Stasis"].includes(data[1])
    ) {
      matches = (s, owned) => s.owner === data[0] && owned;
    } else return;
    this.pending = this.pending.filter(
      (item) =>
        !matches(
          item.sound,
          unitOwns(item.selection.name, item.selection.spec),
        ),
    );
    for (const voice of this.voices)
      if (matches(voice.sound, voice.owned))
        this.stop(voice, voice.interruptibleEntrance ? deploymentFade / this.rate : undefined);
    if (kind === "attackCancelled")
      this.trace?.({
        action: "cancel",
        seq: event.seq,
        tick: event.tick,
        shown,
      });
  }
  render(
    frame: Frame,
    shown: number,
    rate: number,
    live: boolean,
    latestCursor: number,
    visualTick = shown,
    fragmentPosition?: FragmentPosition,
    soundPoses?: SoundPoses,
  ) {
    const enabled =
      live &&
      !document.hidden &&
      rate > 0 &&
      this.mixer?.context.state === "running" &&
      preferences().master > 0 &&
      preferences().effects > 0;
    if (!enabled || !this.enabled) {
      this.reset(latestCursor);
      if (enabled)
        this.trace?.({
          action: "baseline",
          seq: this.cursor,
          tick: frame.tick,
          shown,
        });
      this.enabled = !!enabled;
      if (!enabled) return;
    }
    if (frame.result) {
      this.finish(frame, shown);
      if (this.terminal) this.syncLayers(nexusFragmentSounds(frame, visualTick, fragmentPosition), frame, visualTick, 1);
      return;
    }
    this.heardLive = true;
    if (this.rate !== rate) {
      this.rate = rate;
      for (const voice of this.voices) {
        voice.source.playbackRate.value = rate;
        entrance(voice, shown, rate);
      }
      for (const { voice } of this.layers.values()) if (!voice.ended) entrance(voice, shown, rate);
      for (const voice of this.tails) voice.source.playbackRate.value = rate;
    }
    const requested = frameLayerSounds(frame, shown, fragmentPosition, this.me);
    this.syncLayers(requested, frame, shown, rate);
    const now = performance.now();
    const impacts = new Map<string, Point>();
    for (const e of frame.cues ?? []) {
      if (e.seq <= this.cursor) continue;
      if (e.tick > shown) break;
      this.cursor = e.seq;
      this.cancel(e, shown);
      if (e.fact.kind === "spellImpact") {
        const { id, position } = e.fact.data as { id: number; position: Point };
        impacts.set(e.tick + "/" + id, position);
      }
      for (const sound of e.sounds ?? []) {
        // The opening snapshot carries this sound as a recoverable layer.
        if (e.tick === 0 && sound.kind === "nexus" && sound.phase === "spawn") continue;
        // Stop only the matching emitter and attack, even when processing
        // several combat steps in one render frame.
        // Nocturne's two hit events play the same container. Only the
        // first also stops the caster's swing (1052), with no transition.
        const firstBlade = sound.kind === "nocturne" &&
          (sound.segment ?? ((sound.cycle ?? 1) - 1)) % 2 === 0;
        const basicHit = (firstBlade || sound.kind === "reksai" || sound.kind === "nest_reksai") &&
          sound.phase === "hit" && !sound.empowered;
        const endClaws = sound.kind === "reksai" &&
          (sound.phase === "empowered_buff:end" || sound.phase === "death");
        const endBreath = sound.kind === "aurelionsol" && sound.phase === "continuous_attack:end";
        const starImpact = sound.kind === "aurelionsol" && sound.phase === "active_strong:impact";
        const stopPhase = basicHit ? "windup" : endClaws ? "empowered_buff:start" :
          endBreath ? "continuous_attack:release" : starImpact ? "active_strong:start" :
          sound.kind === "event_horizon" && sound.phase === "spell:impact" ? "spell:meteor" :
          sound.kind === "powder_keg" && sound.phase === "death" ? "hurt" : undefined;
        if (stopPhase) {
          const ends = (s: BattleSound) => s.kind === sound.kind && s.owner === sound.owner &&
            s.phase === stopPhase && (!endBreath || s.key === sound.key) &&
            (!basicHit || (!s.empowered && s.cycle === sound.cycle));
          this.pending = this.pending.filter(item => !ends(item.sound));
          const fade = (basicHit && !firstBlade ? 0.05 : endClaws ? 0.5 : 0) / rate;
          for (const voice of this.voices) if (ends(voice.sound)) this.stop(voice, fade);
        }
        const profile = profileForSound(sound.kind, sound.team, sound.form, this.me);
        const lead =
          sound.phase === "windup" ? profile.attack_swing_lead_time : undefined;
        const leadTicks = lead === undefined ? undefined : lead * ticksPerSecond;
        const due =
          leadTicks === undefined || sound.release === undefined
            ? e.tick
            : Math.max(e.tick, sound.release - leadTicks);
        for (const selection of soundEvents(sound, this.me)) {
          const grouped = profile.attack_hit_once_by_segment;
          const group =
            selection.spec.scope === "deployment_group"
              ? ["deploy", sound.kind, sound.team, sound.group ?? sound.owner, selection.name]
              : sound.phase === "hit" &&
                  grouped?.length &&
                  grouped[((sound.cycle ?? 1) - 1) % grouped.length]
                ? ["hit", sound.owner, sound.form, sound.cycle, sound.hitIndex, sound.projectile, e.tick, selection.name]
                : null;
          if (group) {
            const id = group.join("/");
            if (this.playedGroups.has(id)) continue;
            this.playedGroups.set(id, e.tick);
          }
          const impact = sound.phase === "spell:hit" && sound.kind !== "tidal_wave"
            ? impacts.get(e.tick + "/" + sound.owner)
            : undefined;
          const family = soundFamily(selection);
          this.pending.push({
            selection,
            family,
            contact: contactKey(sound, family, due),
            seq: e.seq,
            tick: due + (selection.spec.delay ?? 0) * ticksPerSecond,
            leadTicks,
            sound: impact ? { ...sound, position: impact } : sound,
            deadline: Infinity,
          });
        }
      }
    }
    if (soundPoses) this.animation.sample(frame.units, shown, soundPoses, sound => {
      for (const selection of soundEvents(sound, this.me))
        this.pending.push({ selection, sound, family: soundFamily(selection), seq: this.cursor,
          tick: shown, deadline: Infinity });
    }, retired => {
      // The exact marker may still be waiting for its bank. A new event
      // with the same owner and phase can already be active this frame.
      this.pending = this.pending.filter(item => item.sound !== retired);
      for (const voice of this.voices) if (voice.sound === retired) this.stop(voice);
    });
    for (const [id, tick] of this.playedGroups)
      if (tick + 200 < shown) this.playedGroups.delete(id);
    // Walking can take over without a sound cue. Fade only the playing
    // entrance, never a spoken line, pre-deploy marker or separate hit.
    for (const voice of this.voices) {
      if (voice.interruptibleEntrance && entranceInterrupted(frame, voice.sound.owner, shown))
        this.stop(voice, deploymentFade / rate);
    }
    if (!this.pending.length) return;
    const ready: PendingSound[] = [];
    this.pending = this.pending.filter((item) => {
      // A delayed marker (Yorick f131) must not fire after an interruption.
      if (entranceSound(item) && entranceInterrupted(frame, item.sound.owner, shown)) return false;
      // The start event carries only the first forecast. Follow the same
      // swing until its sound starts, including a zero lead and fractional ticks.
      if (item.leadTicks !== undefined) {
        const { owner, key, release } = item.sound;
        const attack = frame.units.find(u => u.id === owner)?.attack;
        if (attack?.start === key && attack.release !== release) {
          // A speedup can move the desired onset into the past. The first
          // snapshot reporting the change is then the earliest possible cue.
          item.tick = Math.max(key, attack.release - item.leadTicks, Math.min(frame.tick, attack.release));
          item.sound = { ...item.sound, release: attack.release };
          item.deadline = Infinity;
        }
      }
      // Keep the original Play delay, bounded by the actual release. A
      // shortened windup must not start its swing after the missile leaves.
      if (item.sound.phase === "windup" && item.selection.name === "attack_swing" &&
          item.selection.spec.delay && item.deadline === Infinity) {
        const { owner, key, release } = item.sound;
        const attack = frame.units.find(u => u.id === owner)?.attack;
        const end = attack?.start === key ? attack.release : release;
        if (end !== undefined)
          item.tick = Math.min(end, key + item.selection.spec.delay * ticksPerSecond);
      }
      if (item.sound.kind === "daisy" && item.selection.name === "attack_swing" &&
          (item.sound.segment ?? 0) % 3 !== 2 && item.deadline === Infinity) {
        const attack = frame.units.find(u => u.id === item.sound.owner)?.attack;
        if (!attack || attack.start !== item.sound.key) return false;
        if (waitingForFist(attack, shown)) return true;
        item.tick = Math.min(shown, attack.release);
      }
      if (item.tick > shown) return true;
      // Allow one extra tick for these scene changes without clipping speech or the cast.
      const { kind, phase } = item.sound;
      const extraTick = (kind === "sun_disc" && phase === "shield:cast") ||
        (kind === "aatrox" && phase === "death") ||
        deploymentAction(item) || (phase === "spawn" &&
          (item.selection.name === "deploy:voice" || item.selection.name === "spawn:start")) ||
        ((kind === "gold_ward" || kind === "powder_keg") && (phase === "death" || phase === "bounty:gain"));
      const windowMs = hasLongCatchUpWindow(item) ? 750 : extraTick ? 100 : 50;
      if (((shown - item.tick) * tickMs) / rate > windowMs || now > item.deadline) {
        const reason = item.deadline === Infinity ? "late" : "bank-timeout";
        this.trace?.({ action: "drop", ...item, shown, reason });
        return false;
      }
      if (item.deadline === Infinity) item.deadline = now + windowMs;
      ready.push(item);
      return false;
    });
    const audible = mixOneShots(ready, (item, reason) =>
      this.trace?.({ action: "drop", ...item, shown, reason }),
    );
    for (const item of audible)
      if (!this.play(item, frame.map.width, shown, rate)) this.pending.push(item);
  }
  // Retry a missing bank on the next paint, within the cue’s playback window.
  private play(item: PendingSound, width: number, shown: number, rate: number) {
    const { sound } = item;
    const { spec } = item.selection;
    if (item.contact && this.playedGroups.has(item.contact)) {
      this.trace?.({ action: "drop", ...item, shown, reason: "shared-impact" });
      return true;
    }
    const clip = this.clips.select(sound, spec, item.seq);
    if (!clip) return false;
    // A consumed shield may emit both the block and its ordinary end edge.
    // Compare the selected clip, not the sound family or other defenders.
    const shield = sound.phase === "effect_shield:block" || sound.phase === "effect_shield:end"
      ? ["shield", sound.team, sound.owner, item.tick, clip.id].join("/") : undefined;
    const otherEdge = sound.phase === "effect_shield:block" ? "effect_shield:end" : "effect_shield:block";
    if (shield && this.playedGroups.has(shield + "/" + otherEdge)) {
      this.trace?.({ action: "drop", ...item, shown, reason: "shared-impact" });
      return true;
    }
    // Join a delayed deployment or transformation at its current pose. On-time cues
    // keep the full original attack transient, including at fractional ticks.
    const elapsed = (shown - item.tick) / ticksPerSecond;
    const seek = deploymentAction(item) || hasLongCatchUpWindow(item);
    const offset = seek && elapsed > 0.05 * rate ? elapsed * 2 ** (clip.detune / 1200) : 0;
    if (offset >= clip.duration) {
      this.trace?.({ action: "drop", ...item, shown, reason: "clip-ended" });
      return true;
    }
    const name = item.selection.name;
    const priority =
      spec.bus === "Voice" || sound.phase === "death"
        ? 3
        : name.includes(":") && !name.startsWith("first_strike:")
          ? 2
          : name.includes("hit") || name.startsWith("empowered")
            ? 1
            : 0;
    const limit = priority >= 2 ? 24 : 20;
    // Later strokes can start on time while earlier samples still have tails.
    const siblings = [...this.voices].filter((voice) => voice.family === item.family);
    if (siblings.length >= simultaneousVoices) {
      const oldest = siblings.find((voice) => voice.tick < item.tick);
      if (!oldest) {
        this.trace?.({ action: "drop", ...item, shown, reason: "same-sound-limit" });
        return true;
      }
      this.stop(oldest);
    }
    const occupied = new Set<number>();
    let victim: Voice | undefined;
    for (const voice of this.voices) {
      if (voice.slot >= limit) continue;
      occupied.add(voice.slot);
      if (!victim || voice.priority < victim.priority) victim = voice;
    }
    let slot = 0;
    while (occupied.has(slot)) slot++;
    if (slot === limit) {
      if (!victim || victim.priority > priority) {
        this.trace?.({ action: "drop", ...item, shown, reason: "capacity" });
        return true;
      }
      slot = victim.slot;
      this.stop(victim);
    }
    const voice = this.voice(sound, clip, width, rate, item.family, spec.stereo_balance);
    voice.tick = item.tick;
    voice.slot = slot;
    voice.priority = priority;
    voice.owned = unitOwns(item.selection.name, spec);
    voice.interruptibleEntrance = entranceSound(item);
    this.voices.add(voice);
    if (item.contact) this.playedGroups.set(item.contact, item.tick);
    if (shield) this.playedGroups.set(shield + "/" + sound.phase, item.tick);
    if (spec.fade_in || spec.initial_seconds) {
      voice.entrance = { spec, level: clip.gain, start: shown - offset * ticksPerSecond };
      entrance(voice, shown, rate);
    } else if (offset > 0) {
      const now = voice.source.context.currentTime;
      voice.gain.gain.setValueAtTime(0, now);
      voice.gain.gain.linearRampToValueAtTime(clip.gain, now + 0.005);
    }
    voice.source.start(0, clip.start + offset, clip.duration - offset);
    clip.remember?.();
    this.trace?.({ action: "play", ...item, shown, offset, clip: clip.id, audioTime: voice.source.context.currentTime, pan: this.stereo(sound, width) });
    return true;
  }
  private stereo(sound: BattleSound, width: number) {
    return sound.kind === "match"
      ? 0
      : Math.max(-1, Math.min(1, (sound.position.x * 2) / width - 1)) *
          (this.me ? -0.65 : 0.65);
  }
  private voice(
    sound: BattleSound,
    clip: { buffer: AudioBuffer; gain: number; detune: number; highpassHz?: number },
    width: number,
    rate: number,
    family?: string,
    stereoBalance = false,
  ): Voice {
    const { context, effects } = this.mixer!;
    const source = context.createBufferSource(),
      gain = context.createGain(),
      pan = context.createStereoPanner();
    source.buffer = clip.buffer;
    source.playbackRate.value = rate;
    source.detune.value = clip.detune;
    const position = this.stereo(sound, width);
    gain.gain.value = clip.gain;
    const filter = clip.highpassHz ? context.createBiquadFilter() : undefined;
    if (filter && clip.highpassHz) {
      filter.type = "highpass";
      filter.frequency.value = clip.highpassHz;
      // Web Audio expresses high-pass Q in dB. Wwise uses Q = 1 / sqrt(2).
      filter.Q.value = 20 * Math.log10(Math.SQRT1_2);
      source.connect(filter);
    }
    (filter ?? source).connect(gain);
    let disconnectBalance: (() => void) | undefined;
    if (stereoBalance && clip.buffer.numberOfChannels === 2 && position !== 0) {
      disconnectBalance = balanceStereo(gain, pan, position);
    } else {
      pan.pan.value = position;
      gain.connect(pan);
    }
    const releaseBus = family ? this.connectFamily(pan, family) : undefined;
    if (!family) pan.connect(effects);
    const voice = {
      source,
      filter,
      gain,
      pan,
      sound,
      family,
      ended: false,
      owned: false,
      priority: 0,
      slot: -1,
      tick: -1,
    };
    source.onended = () => {
      voice.ended = true;
      this.voices.delete(voice);
      this.tails.delete(voice);
      source.disconnect();
      filter?.disconnect();
      gain.disconnect();
      disconnectBalance?.();
      pan.disconnect();
      releaseBus?.();
    };
    return voice;
  }
  // Mix after the individual envelopes and stereo panners. Coincident copies
  // of the same waveform can add in phase, so share amplitude linearly.
  private connectFamily(pan: StereoPannerNode, family: string) {
    const { context, effects } = this.mixer!;
    const now = context.currentTime;
    let bus = this.familyBuses.get(family);
    if (!bus) {
      bus = { node: context.createGain(), count: 0, born: now };
      bus.node.connect(effects);
      this.familyBuses.set(family, bus);
    }
    const group = bus;
    pan.connect(group.node);
    const gain = group.node.gain;
    const level = 1 / ++group.count;
    if (now === group.born) gain.setValueAtTime(level, now);
    else gain.setTargetAtTime(level, now, 0.004);
    return () => {
      if (--group.count > 0) {
        gain.setTargetAtTime(1 / group.count, context.currentTime, 0.015);
      } else {
        group.node.disconnect();
        if (this.familyBuses.get(family) === group) this.familyBuses.delete(family);
      }
    };
  }
  private syncLayers(requested: LayerSound[], frame: Frame, shown: number, rate: number) {
    const wanted = new Set<string>();
    const starts: { id: string; sound: LayerSound; selection: Selection; start: number }[] = [];
    let active = 0;
    for (const sound of requested) {
      const selection = soundEvents(sound, this.me)[0];
      if (!selection) continue;
      const spec = selection.spec;
      const peak = spec.release_peak;
      const start = peak === undefined || sound.release === undefined
        ? sound.key + (spec.delay ?? 0) * ticksPerSecond
        : sound.release - peak * ticksPerSecond;
      const id = [
        sound.owner,
        sound.kind,
        // Both stances inherit these exact clips. A running skill keeps its
        // playback head when Jayce changes weapon.
        sound.kind === "jayce" && (sound.phase === "persistent_area:sustain" || sound.phase === "active_buff:sustain")
          ? "skill" : Number(!!sound.form),
        sound.phase,
        sound.key,
      ].join("/");
      if (wanted.has(id)) continue;
      wanted.add(id);
      const current = this.layers.get(id);
      if (current && current.voice.tick !== start) {
        // A refresh can arrive at or beyond the old expiry. Retire the old
        // swell even then; only the uninterrupted onset belongs to both spans.
        this.layers.delete(id);
        this.stop(current.voice);
        this.trace?.({ action: "layerEnd", seq: this.cursor, tick: frame.tick, shown,
          sound: current.voice.sound, reason: "rescheduled" });
      } else if (current) {
        // Retain a finished one-shot until its status expires to prevent replays,
        // but only audible, continuing voices occupy slots in this frame.
        if (current.voice.ended) continue;
        active++;
        current.voice.sound = sound;
        current.voice.pan.pan.value = this.stereo(sound, frame.map.width);
        current.voice.source.playbackRate.value = rate;
        continue;
      }
      if (shown < start) continue;
      starts.push({ id, sound, selection, start });
    }
    for (const { id, sound, selection, start } of starts) {
      if (active >= 24) break;
      const spec = selection.spec;
      const elapsed = Math.max(0, (shown - start) / ticksPerSecond);
      const clip = this.clips.select(sound, spec);
      // A missing bank is retried only if the next snapshot still owns this layer.
      if (!clip) continue;
      const loop = sound.loop && !spec.natural_tail;
      // Web Audio advances by rate * 2^(detune/1200). The presentation
      // clock already includes playback rate. Convert age to source seconds
      // before testing the end or taking the remainder of the loop.
      const head = elapsed * 2 ** (clip.detune / 1200) + clip.seek;
      if (!loop && head >= clip.duration) continue;
      const loopStart = spec.loop_samples ? spec.loop_samples[0] / 44100 : 0;
      const loopEnd = spec.loop_samples ? spec.loop_samples[1] / 44100 : clip.duration;
      const offset = loop && head >= loopEnd
        ? loopStart + (head - loopStart) % (loopEnd - loopStart) : head;
      const voice = this.voice(sound, clip, frame.map.width, rate, soundFamily(selection));
      voice.tick = start;
      this.layers.set(id, { voice, spec });
      active++;
      if (spec.fade_in || spec.initial_seconds) {
        voice.entrance = { spec, level: clip.gain, start };
        entrance(voice, shown, rate);
      }
      if (loop) {
        voice.source.loopStart = clip.start + loopStart;
        voice.source.loopEnd = clip.start + loopEnd;
        voice.source.loop = true;
        voice.source.start(0, clip.start + offset);
      } else voice.source.start(0, clip.start + offset, clip.duration - offset);
      clip.remember?.();
      this.trace?.({
        action: "layerStart",
        clip: clip.id,
        audioTime: voice.source.context.currentTime,
        cue: selection.name,
        seq: this.cursor,
        tick: Math.max(start, sound.key),
        shown,
        sound,
        offset,
      });
    }
    for (const [id, { voice, spec }] of this.layers)
      if (!wanted.has(id)) {
        this.layers.delete(id);
        if (!voice.ended) this.tails.add(voice);
        if (spec.stop_delay !== undefined && !voice.ended) {
          voice.source.stop(voice.source.context.currentTime + spec.stop_delay / rate);
        } else if (!spec.natural_tail || shown < (voice.sound.release ??
          (voice.sound.kind === "stasis" ? voice.sound.key + 50 : 0)))
          this.stop(
            voice,
            Math.max(0.01, (spec.fade_out ?? 0) / rate),
            spec.fade_out_curve,
          );
        this.trace?.({
          action: "layerEnd",
          seq: this.cursor,
          tick: frame.tick,
          shown,
          sound: voice.sound,
        });
      }
  }
  private finish(frame: Frame, shown: number) {
    const now = this.mixer!.context.currentTime;
    if (!this.terminal) {
      if (!this.heardLive) return;
      const destroyed = (frame.cues ?? [])
        .filter((e) => e.seq > this.cursor && e.tick <= shown)
        .flatMap((e) => e.sounds ?? [])
        .filter((s) => s.kind === "nexus" && s.phase === "death");
      this.reset(frame.presentation.cursor);
      const winner = frame.result!.winner;
      const announcement =
        winner === null
          ? undefined
          : {
              kind: "match",
              phase: winner === this.me ? "victory" : "defeat",
              key: frame.tick,
              owner: 0,
              team: this.me,
              position: { x: 0, y: 0 },
            };
      this.terminal = {
        destroyed,
        announcement,
        explosions: [],
        due: now,
        done: false,
      };
    }
    const end = this.terminal;
    if (end.done) return;
    const play = (s: BattleSound) => {
      const selection = soundEvents(s, this.me)[0];
      if (!selection) return;
      const clip = this.clips.select(s, selection.spec);
      if (!clip) return;
      const v = this.voice(s, clip, frame.map.width, 1);
      this.tails.add(v);
      v.source.start(0, clip.start, clip.duration);
      this.trace?.({
        action: "terminal",
        cue: selection.name,
        audioTime: now,
        seq: frame.presentation.cursor,
        tick: frame.tick,
        shown,
        sound: s,
      });
      return v;
    };
    end.destroyed = end.destroyed.filter((s) => {
      const voice = play(s);
      if (!voice) return now < end.due + 1 && end.explosions.length === 0;
      end.explosions.push(voice);
      end.due = now + secondsAt(nexusResultDelay);
      return false;
    });
    if (end.destroyed.length || now < end.due) return;
    if (!end.announcement) {
      end.done = true;
      return;
    }
    const voice = play(end.announcement);
    if (!voice && now < end.due + 1) return;
    end.done = true;
    if (voice)
      voice.source.addEventListener(
        "ended",
        () => {
          for (const v of end.explosions) if (!v.ended) this.stop(v, 1);
        },
        { once: true },
      );
  }
  dispose() {
    this.reset(0);
    this.banks.dispose();
  }
}
