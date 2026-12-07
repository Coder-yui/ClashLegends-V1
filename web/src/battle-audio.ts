import { nexusFragmentEvents } from "./structure-effects";
import { visibleSkill } from "./battle-loadout";
import { getMixer } from "./audio";
import {
  audioCatalog,
  clipSlice,
  profileForSound,
  profileBanks,
  soundEvents,
  type ClipEvent,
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

function canCatchUp(phase: string) {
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
export type SoundTrace = {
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

type LayerSound = BattleSound & { loop: boolean };
type FragmentPosition = (owner: number, bone: string) => Point | undefined;

function nexusFragmentSounds(frame: Frame, shown: number, position?: FragmentPosition) {
  const sounds: LayerSound[] = [];
  for (const path of frame.effectPaths ?? []) {
    if (path.kind !== "nexus" || !path.path.length) continue;
    for (const [frame30, bone] of nexusFragmentEvents) {
      const start = path.start + frame30 * 20 / 30;
      // The three one-shot media all finish within the Troy's 2.29 s lifetime.
      if (shown < start || shown >= start + 2.29 * 20) continue;
      sounds.push({ kind: "nexus", phase: "fragment:trail", team: Number(path.team === "Red"),
        owner: path.owner, key: start, position: position?.(path.owner, bone) ?? path.path[0], loop: false });
    }
  }
  return sounds;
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
    if (deployment) this.warm(deployment.kind, deployment.team, false, deployment.skill);
    for (const id of deck ?? frame.hand) this.warm(id, this.me, false, activeSkills?.[id]);
    for (const u of frame.units)
      this.warm(u.audioKind ?? u.kind, u.team, u.alternateForm, visibleSkill(u));
    for (const l of frame.soundLayers ?? []) this.warm(l.kind, l.team, l.form);
    for (const spell of frame.spells) this.warm(spell.key, spell.team);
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
      return;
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
    this.updateLayers(frame, shown, rate, nexusFragmentSounds(frame, shown, fragmentPosition));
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
          const impact = sound.phase === "spell:hit"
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
      const windowMs = canCatchUp(item.sound.phase) ? 750 : 50;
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
    const clip = this.clip(sound, spec);
    if (!clip) return false;
    // Join a delayed transformation at the current pose. Normal on-time cues
    // keep the full original attack transient, including at fractional ticks.
    const elapsed = (shown - item.tick) / 20;
    const offset = canCatchUp(sound.phase) && elapsed > 0.05 * rate ? elapsed * 2 ** (clip.detune / 1200) : 0;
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
    this.trace?.({ action: "play", ...item, shown, offset, clip: clip.id, audioTime: voice.source.context.currentTime, pan: voice.pan.pan.value });
    return true;
  }
  private clip(sound: BattleSound, spec: ClipEvent) {
    const seed =
      (Math.imul(sound.owner, 2654435761) ^
        Math.imul(sound.key, 2246822519)) >>>
      0;
    const variant = (seed ^ (seed >>> 16)) >>> 0;
    const clip = spec.pool[variant % spec.pool.length];
    const slice = clipSlice(clip, spec);
    const key = slice.bank;
    const buffer = this.buffers.get(key);
    if (!buffer) {
      this.wantedBanks.add(key);
      this.load(key);
      return undefined;
    }
    // Use different bits for pitch so any of the three hit clips can span the whole range.
    const detune = spec.pitch_range_cents ? spec.pitch_range_cents * (2 * (variant >>> 8) / 0xffffff - 1) : 0;
    return { id: clip, buffer, detune, ...slice };
  }
  private stereo(sound: BattleSound, width: number) {
    return sound.kind === "match"
      ? 0
      : Math.max(-1, Math.min(1, (sound.position.x * 2) / width - 1)) *
          (this.me ? -0.65 : 0.65);
  }
  private voice(
    sound: BattleSound,
    clip: { buffer: AudioBuffer; gain: number; detune: number },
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
    source.connect(gain).connect(pan);
    const releaseBus = family ? this.connectFamily(pan, family) : undefined;
    if (!family) pan.connect(effects);
    const voice = {
      source,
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
  private updateLayers(frame: Frame, shown: number, rate: number, requested: LayerSound[]) {
    for (const path of frame.effectPaths ?? []) {
      if (path.kind === "inhibitor_reinforcements" && path.path.length && shown >= path.start && shown < path.end)
        requested.push({ kind: "inhibitor", team: Number(path.team === "Red"), owner: path.owner,
          phase: "activation", key: path.start, position: path.path[0], loop: false });
    }
    for (const sound of frame.soundLayers ?? []) {
      // The T0 event is already in the connection baseline. Recover the opening
      // audio at its current sample on start, unpause or seek, once per nexus.
      if (sound.kind === "nexus" && sound.phase === "idle:sustain" && sound.key === 0) {
        const opening = profileForSound("nexus", sound.team).events?.["spawn:start"];
        if (opening && shown < clipSlice(opening.pool[0], opening).duration * 20)
          requested.push({ ...sound, phase: "spawn", loop: false });
      }
      if (sound.kind === "stasis" && sound.phase === "stasis_target:sustain") {
        // Without a recorded expiry both stems start together as in the original event.
        const target = { ...sound, loop: false };
        requested.push(target, { ...target, phase: "stasis_target:resonance" });
      } else requested.push(sound);
    }
    for (const shot of frame.shots) {
      if (
        !shot.volley &&
        profileForSound(shot.sourceKind, shot.team, shot.form)
          .attack_launch_until_impact
      )
        requested.push({
          kind: shot.sourceKind,
          form: shot.form,
          cycle: shot.cycle,
          team: shot.team,
          owner: shot.id,
          phase: "projectileFlight",
          position: shot.position,
          key: shot.born,
          loop: false,
        });
    }
    for (const area of frame.areas) {
      if (!area.audio) continue;
      const [origin, phase, start] = area.audio;
      requested.push({
        kind: origin.kind,
        team: origin.team === "Blue" ? 0 : 1,
        form: origin.form,
        owner: area.id,
        phase,
        position: area.position,
        key: start,
        loop: true,
      });
    }
    for (const spell of frame.spells) {
      const flight = shown < spell.impact;
      if (!flight && shown >= spell.end) continue;
      if (spell.key === "heal") {
        // Redemption casts at a fixed ground point. Both lead-in layers can
        // resume mid-clip after a seek, then finish their tails over impact.
        const warning = { kind: spell.key, team: spell.team, owner: spell.id, position: spell.position,
          phase: "spell:warning", key: spell.born, loop: false, release: spell.impact };
        requested.push(warning);
        const descent = Math.max(spell.born, spell.impact - 6);
        if (shown >= descent) requested.push({ ...warning, phase: "spell:descent", key: descent });
        continue;
      }
      const phase = flight ? "spell:flight" : "spell:zone_sustain";
      // Tower disable hum belongs to each affected tower.
      if (spell.key === "medium_lightning") continue;
      const progress = flight
        ? Math.max(
            0,
            Math.min(
              1,
              (shown - spell.born) / Math.max(1, spell.impact - spell.born),
            ),
          )
        : 1;
      const pos = flight
        ? {
            x: spell.origin.x + (spell.position.x - spell.origin.x) * progress,
            y: spell.origin.y + (spell.position.y - spell.origin.y) * progress,
          }
        : spell.position;
      requested.push({
        kind: spell.key,
        team: spell.team,
        owner: spell.id,
        phase,
        position: pos,
        key: flight ? spell.born : spell.impact,
        loop: true,
      });
    }
    this.syncLayers(requested, frame, shown, rate);
  }
  private syncLayers(requested: LayerSound[], frame: Frame, shown: number, rate: number) {
    const wanted = new Set<string>();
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
        current.voice.sound = sound;
        current.voice.pan.pan.value = this.stereo(sound, frame.map.width);
        current.voice.source.playbackRate.value = rate;
        continue;
      }
      if (this.layers.size >= 24) continue;
      const clip = this.clip(sound, spec);
      if (!clip) continue;
      if (peak !== undefined && shown < start) continue;
      const elapsed = Math.max(0, (shown - start) / 20);
      const loop = sound.loop && !spec.natural_tail;
      if (!loop && elapsed >= clip.duration) continue;
      const offset = loop ? elapsed % clip.duration : elapsed;
      const voice = this.voice(sound, clip, frame.map.width, rate, soundFamily(selection));
      voice.tick = start;
      this.layers.set(id, { voice, spec });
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
        voice.source.loopStart = clip.start;
        voice.source.loopEnd = clip.start + clip.duration;
        voice.source.loop = true;
        voice.source.start(0, clip.start + offset);
      } else voice.source.start(0, clip.start + offset, clip.duration - offset);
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
