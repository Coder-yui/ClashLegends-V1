import memberKinds from "./model-members.json";
import {
  frameLayerSounds,
  nexusFragmentSounds,
  type FragmentPosition,
  type LayerSound,
} from "./battle-audio-layers";
import { visibleSkill } from "./battle-loadout";
import { getMixer } from "./audio";
import {
  audioCatalog,
  clipSlice,
  profileForSound,
  profileBanks,
  soundEvents,
  type ClipEvent,
  type Selection,
} from "./reference-audio";
import type { Frame } from "./battle-field";
import { preferences } from "./preferences";
import {
  contactKey,
  mixOneShots,
  simultaneousVoices,
  soundFamily,
  type PendingSound,
} from "./battle-audio-mix";
import type { BattleEvent, BattleSound, Point } from "./presentation";

export interface DeploymentAudio {
  kind: string;
  team: number;
  skill: string | null;
}

function canCatchUp({ kind, phase }: BattleSound) {
  // Join the obelisk build (including its delayed rise) or destruction at the current pose.
  if (kind === "sun_disc" && (phase === "spawn" || phase === "death")) return true;
  // A credited kill reuses World Ender's two-second transformation clip.
  if (kind === "aatrox" && phase === "form:refresh") return true;
  return phase === "transform_active:start" || phase === "transform:start" || phase === "revert:start";
}

interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  sound: BattleSound;
  priority: number;
  slot: number;
  ended: boolean;
  owned: boolean;
  family?: string;
  tick: number;
  pan: StereoPannerNode;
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
  if (name === "death" || name === "death:voice" || name.startsWith("spell:"))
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
  private mixer?: ReturnType<typeof getMixer>;
  private buffers = new Map<number, AudioBuffer>();
  private loading = new Set<number>();
  private wantedBanks = new Set<number>();
  private decodedBytes = 0;
  private retryAfter = new Map<number, number>();
  private familyBuses = new Map<string, { node: GainNode; count: number; born: number }>();
  private voices = new Set<Voice>();
  private layers = new Map<string, { voice: Voice; spec: ClipEvent }>();
  private tails = new Set<Voice>();
  // Keep independent Wwise random and shuffle containers and remember actual starts
  // across pause/seek so a restored event keeps its selected WEM.
  private shuffledClips = new Map<string, number>();
  private shuffleHistory = new Map<string, { bag: number[]; recent: number[] }>();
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
  private disposed = false;
  private abort = new AbortController();

  get preparing() {
    return this.loading.size > 0;
  }

  constructor(
    private me: number,
    private trace?: (event: SoundTrace) => void,
  ) {
    try {
      this.mixer = getMixer();
      for (const team of [0, 1])
        for (const kind of [
          "melee_minion",
          "ranged_minion",
          "siege_minion",
          "princess_tower",
          "nexus",
          "match",
        ])
          this.warm(kind, team);
    } catch {
      // The match clock and renderer also run on devices without Web Audio.
    }
  }
  private load(key: number) {
    if (
      !this.mixer ||
      this.disposed ||
      this.buffers.has(key) ||
      this.loading.has(key) ||
      performance.now() < (this.retryAfter.get(key) ?? 0)
    )
      return;
    const { context } = this.mixer;
    this.loading.add(key);
    void fetch("/play/media/audio/" + audioCatalog.files[key], {
      signal: this.abort.signal,
    })
      .then((r) => {
        if (!r.ok) throw new Error("Audio bank " + r.status);
        return r.arrayBuffer();
      })
      .then((bytes) => context.decodeAudioData(bytes))
      .then((buffer) => {
        if (!this.disposed) {
          this.buffers.set(key, buffer);
          this.decodedBytes += buffer.length * buffer.numberOfChannels * 4;
          this.trim();
        }
      })
      .catch(() => {
        this.retryAfter.set(key, performance.now() + 5000);
      })
      .finally(() => this.loading.delete(key));
  }
  private trim() {
    if (this.decodedBytes <= 96 * 1024 * 1024) return;
    for (const [key, buffer] of this.buffers) {
      if (this.wantedBanks.has(key)) continue;
      this.buffers.delete(key);
      this.decodedBytes -= buffer.length * buffer.numberOfChannels * 4;
      if (this.decodedBytes <= 96 * 1024 * 1024) break;
    }
  }
  private warmBank(key: number) {
    this.wantedBanks.add(key);
    this.load(key);
  }
  private warm(kind: string, team: number, form = false, skill?: string | null) {
    // Deployed members keep the squad's skill ID but use the individual cannon's bank.
    if (kind === "siege_minion" && skill?.endsWith(".hand-of-baron"))
      skill = "siege_minion.hand-of-baron";
    for (const key of profileBanks(profileForSound(kind, team, form))) {
      const required = audioCatalog.skillBanks[key];
      if (!required || required === skill) this.warmBank(key);
    }
  }
  prepare(
    frame: Frame,
    deck?: readonly string[],
    activeSkills?: Readonly<Record<string, string>>,
    deployment?: DeploymentAudio,
  ) {
    this.wantedBanks.clear();
    for (const e of frame.cues ?? []) {
      if (e.seq <= this.cursor) continue;
      for (const sound of e.sounds ?? []) {
        for (const { spec } of soundEvents(sound)) {
          for (const clip of spec.pool) this.warmBank(audioCatalog.clips[clip][0]);
        }
      }
    }
    this.warm("match", 0);
    const warmCard = (id: string, team: number, skill?: string | null) => {
      this.warm(id, team, false, skill);
      for (const child of (memberKinds as Record<string, string[]>)[id] ?? [])
        if (child !== id) this.warm(child, team, false, skill);
    };
    if (deployment) warmCard(deployment.kind, deployment.team, deployment.skill);
    for (const id of deck ?? frame.hand) warmCard(id, this.me, activeSkills?.[id]);
    for (const u of frame.units)
      this.warm(u.audioKind ?? u.kind, u.team, u.alternateForm, visibleSkill(u));
    for (const l of frame.soundLayers ?? []) this.warm(l.kind, l.team, l.form);
    for (const spell of frame.spells) warmCard(spell.key, spell.team);
    for (const shot of frame.shots)
      this.warm(shot.sourceKind, shot.team, shot.form);
    this.trim();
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
    if (curve === "exp1") {
      // The original Wwise Exp1 fade uses (t + 1) * t / 2 in linear amplitude.
      for (let i = 1; i <= 16; i++) {
        const t = i / 16;
        gain.linearRampToValueAtTime(
          initial * (1 - ((t + 1) * t) / 2),
          now + fade * t,
        );
      }
    } else gain.linearRampToValueAtTime(0, now + fade);
    voice.source.stop(now + fade);
  }
  reset(cursor: number) {
    this.cursor = cursor;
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
      if (matches(voice.sound, voice.owned)) this.stop(voice);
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
      for (const voice of this.voices) voice.source.playbackRate.value = rate;
      for (const voice of this.tails) voice.source.playbackRate.value = rate;
    }
    const requested = frameLayerSounds(frame, shown, fragmentPosition);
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
        // Veigar W hit carries Stop 656630649 for its falling sound, without a fade.
        if (sound.kind === "event_horizon" && sound.phase === "spell:impact") {
          for (const voice of this.voices)
            if (voice.sound.kind === sound.kind && voice.sound.owner === sound.owner &&
                voice.sound.phase === "spell:meteor") this.stop(voice, 0);
        }
        const profile = profileForSound(sound.kind, sound.team, sound.form);
        const lead =
          sound.phase === "windup" ? profile.attack_swing_lead_time : undefined;
        const due =
          lead === undefined || sound.release === undefined
            ? e.tick
            : Math.max(e.tick, sound.release - lead * 20);
        for (const selection of soundEvents(sound)) {
          const grouped = profile.attack_hit_once_by_segment;
          const group =
            selection.spec.scope === "deployment_group"
              ? ["deploy", sound.kind, sound.team, sound.group ?? sound.owner, selection.name]
              : sound.phase === "hit" &&
                  grouped?.length &&
                  grouped[((sound.cycle ?? 1) - 1) % grouped.length]
                ? ["hit", sound.owner, sound.form, sound.cycle, selection.name]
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
            tick: due,
            sound: impact ? { ...sound, position: impact } : sound,
            deadline: Infinity,
          });
        }
      }
    }
    for (const [id, tick] of this.playedGroups)
      if (tick + 200 < shown) this.playedGroups.delete(id);
    if (!this.pending.length) return;
    const ready: PendingSound[] = [];
    this.pending = this.pending.filter((item) => {
      if (item.tick > shown) return true;
      // Allow one extra tick for these scene changes without clipping speech or the cast.
      const { kind, phase } = item.sound;
      const extraTick = (kind === "sun_disc" && phase === "shield:cast") ||
        (kind === "aatrox" && (phase === "spawn" || phase === "death"));
      const windowMs = canCatchUp(item.sound) ? 750 : extraTick ? 100 : 50;
      if (((shown - item.tick) * 50) / rate > windowMs || now > item.deadline) {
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
    const clip = this.clip(sound, spec, item.seq);
    if (!clip) return false;
    // Join a delayed deployment or transformation at its current pose. On-time cues
    // keep the full original attack transient, including at fractional ticks.
    const elapsed = (shown - item.tick) / 20;
    const offset = canCatchUp(sound) && elapsed > 0.05 * rate ? elapsed * 2 ** (clip.detune / 1200) : 0;
    if (offset >= clip.duration) {
      this.trace?.({ action: "drop", ...item, shown, reason: "clip-ended" });
      return true;
    }
    const name = item.selection.name;
    const priority =
      spec.bus === "Voice" || name === "death"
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
    const voice = this.voice(sound, clip, width, rate, item.family);
    voice.tick = item.tick;
    voice.slot = slot;
    voice.priority = priority;
    voice.owned = unitOwns(item.selection.name, spec);
    this.voices.add(voice);
    if (item.contact) this.playedGroups.set(item.contact, item.tick);
    if (offset > 0) {
      const now = voice.source.context.currentTime;
      voice.gain.gain.setValueAtTime(0, now);
      voice.gain.gain.linearRampToValueAtTime(clip.gain, now + 0.005);
    }
    voice.source.start(0, clip.start + offset, clip.duration - offset);
    clip.remember?.();
    this.trace?.({ action: "play", ...item, shown, offset, clip: clip.id, audioTime: voice.source.context.currentTime, pan: voice.pan.pan.value });
    return true;
  }
  private clip(sound: BattleSound, spec: ClipEvent, seq = 0) {
    const hit = sound.kind === "tidal_wave" && sound.phase === "spell:hit";
    const seed =
      (Math.imul(sound.owner, 2654435761) ^
        Math.imul(sound.key, 2246822519) ^ (hit ? Math.imul(seq, 3266489917) : 0)) >>>
      0;
    // Salt independent random containers so simultaneous layers do not pick in lockstep.
    const separate = sound.kind === "sun_disc" && sound.phase === "spawn";
    const mixed = spec.random_avoid === undefined && !separate ? seed : seed ^ Math.imul(spec.pool[0], 3266489917);
    const variant = (mixed ^ (mixed >>> 16)) >>> 0;
    const avoid = spec.random_avoid ?? spec.shuffle_avoid;
    const container = avoid === undefined ? undefined :
      sound.kind + "/" + sound.phase + (separate ? "/" + spec.pool[0] : "");
    const identity = container && [container, sound.owner, sound.key, seq].join("/");
    const previous = identity && this.shuffledClips.get(identity);
    const history = container ? this.shuffleHistory.get(container) : undefined;
    const choices = history ? spec.pool.filter(id => !history.bag.includes(id) && !history.recent.includes(id)) : spec.pool;
    const clip = typeof previous === "number" ? previous : choices[variant % choices.length];
    const slice = clipSlice(clip, spec);
    const key = slice.bank;
    const buffer = this.buffers.get(key);
    if (!buffer) {
      this.wantedBanks.add(key);
      this.load(key);
      return undefined;
    }
    // Use different bits for pitch so every hit variant can span the whole range.
    const detune = (spec.pitch_cents ?? 0) +
      (spec.pitch_range_cents ?? 0) * (2 * (variant >>> 8) / 0xffffff - 1);
    const remember = container && identity && previous === undefined ? () => {
      this.shuffledClips.set(identity, clip);
      // Finish a full shuffle before reusing a clip. The repeat window crosses that boundary.
      const bag = [...(history?.bag ?? []), clip];
      const recent = avoid ? [...(history?.recent ?? []), clip].slice(-avoid) : [];
      this.shuffleHistory.set(container, {
        bag: spec.shuffle_avoid === undefined || bag.length === spec.pool.length ? [] : bag, recent,
      });
    } : undefined;
    const seek = spec.random_seek ? variant / 0x100000000 * slice.duration : 0;
    return { id: clip, buffer, detune, remember, seek, highpassHz: spec.highpass_hz, ...slice };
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
  ): Voice {
    const { context, effects } = this.mixer!;
    const source = context.createBufferSource(),
      gain = context.createGain(),
      pan = context.createStereoPanner();
    source.buffer = clip.buffer;
    source.playbackRate.value = rate;
    source.detune.value = clip.detune;
    pan.pan.value = this.stereo(sound, width);
    gain.gain.value = clip.gain;
    const filter = clip.highpassHz ? context.createBiquadFilter() : undefined;
    if (filter && clip.highpassHz) {
      filter.type = "highpass";
      filter.frequency.value = clip.highpassHz;
      // Web Audio expresses high-pass Q in dB. Wwise uses Q = 1 / sqrt(2).
      filter.Q.value = 20 * Math.log10(Math.SQRT1_2);
      source.connect(filter);
    }
    (filter ?? source).connect(gain).connect(pan);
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
      const selection = soundEvents(sound)[0];
      if (!selection) continue;
      const spec = selection.spec;
      const peak = spec.release_peak;
      const start = peak === undefined || sound.release === undefined ? sound.key : sound.release - peak * 20;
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
      if (peak !== undefined && shown < start) continue;
      starts.push({ id, sound, selection, start });
    }
    for (const { id, sound, selection, start } of starts) {
      if (active >= 24) break;
      const spec = selection.spec;
      const elapsed = Math.max(0, (shown - start) / 20);
      const clip = this.clip(sound, spec);
      // A missing bank is retried only if the next snapshot still owns this layer.
      if (!clip) continue;
      const loop = sound.loop && !spec.natural_tail;
      if (!loop && elapsed >= clip.duration) continue;
      const loopStart = spec.loop_samples ? spec.loop_samples[0] / 44100 : 0;
      const loopEnd = spec.loop_samples ? spec.loop_samples[1] / 44100 : clip.duration;
      const head = elapsed + clip.seek;
      const offset = loop && head >= loopEnd
        ? loopStart + (head - loopStart) % (loopEnd - loopStart) : head;
      const voice = this.voice(sound, clip, frame.map.width, rate, soundFamily(selection));
      voice.tick = start;
      this.layers.set(id, { voice, spec });
      active++;
      if (spec.fade_in && elapsed < spec.fade_in) {
        const now = voice.source.context.currentTime;
        voice.gain.gain.setValueAtTime(
          (clip.gain * elapsed) / spec.fade_in,
          now,
        );
        voice.gain.gain.linearRampToValueAtTime(
          clip.gain,
          now + (spec.fade_in - elapsed) / rate,
        );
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
      const selection = soundEvents(s)[0];
      if (!selection) return;
      const clip = this.clip(s, selection.spec);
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
      end.due = now + 5;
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
    this.disposed = true;
    this.abort.abort();
    this.reset(0);
    this.buffers.clear();
  }
}
