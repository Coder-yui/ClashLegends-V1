import { cardSources, visibleSkill } from "../bindings/loadout";
import type { Frame } from "../battle/frame";
import { viewTeam } from "../battle/projection";
import { audioCatalog, profileBanks, profileForSound, soundEvents } from "./catalog";

export interface DeploymentAudio {
  kind: string;
  team: number;
  skill: string | null;
}

// One cache per battlefield. Decode can only populate buffers, never start playback.
const byteBudget = 96 * 1024 * 1024;
export class AudioBanks {
  private buffers = new Map<number, AudioBuffer>();
  private loading = new Set<number>();
  private wantedBanks = new Set<number>();
  private decodedBytes = 0;
  private retryAfter = new Map<number, number>();
  private abort = new AbortController();

  constructor(private context?: AudioContext) {}

  get preparing() {
    return this.loading.size > 0;
  }

  get(key: number) {
    const buffer = this.buffers.get(key);
    if (!buffer) this.warmBank(key);
    return buffer;
  }

  private load(key: number) {
    if (
      !this.context ||
      this.abort.signal.aborted ||
      this.buffers.has(key) ||
      this.loading.has(key) ||
      performance.now() < (this.retryAfter.get(key) ?? 0)
    )
      return;
    const context = this.context;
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
        if (!this.abort.signal.aborted) {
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
    if (this.decodedBytes <= byteBudget) return;
    for (const [key, buffer] of this.buffers) {
      if (this.wantedBanks.has(key)) continue;
      this.buffers.delete(key);
      this.decodedBytes -= buffer.length * buffer.numberOfChannels * 4;
      if (this.decodedBytes <= byteBudget) break;
    }
  }
  private warmBank(key: number) {
    this.wantedBanks.add(key);
    this.load(key);
  }
  warm(kind: string, team: number, form = false, skill?: string | null) {
    if (skill === "nocturne.shroud-of-darkness") {
      const block = profileForSound("sivir", team).events?.["effect_shield:block"];
      for (const clip of block?.pool ?? []) this.warmBank(audioCatalog.clips[clip][0]);
    }
    // Deployed members keep the squad's skill ID but use the individual cannon's bank.
    if (kind === "siege_minion" && skill?.endsWith(".hand-of-baron")) skill = "siege_minion.hand-of-baron";
    for (const key of profileBanks(profileForSound(kind, team, form))) {
      const required = audioCatalog.skillBanks[key];
      if (!required || required === skill) this.warmBank(key);
    }
  }
  prepare(
    frame: Frame,
    me: number,
    cursor: number,
    deck?: readonly string[],
    activeSkills?: Readonly<Record<string, string>>,
    deployment?: DeploymentAudio,
  ) {
    this.wantedBanks.clear();
    for (const e of frame.cues ?? []) {
      if (e.seq <= cursor) continue;
      for (const sound of e.sounds ?? []) {
        for (const { spec } of soundEvents(sound, me)) {
          for (const clip of spec.pool) this.warmBank(audioCatalog.clips[clip][0]);
        }
      }
    }
    this.warm("match", 0);
    const warmCard = (id: string, owner: number, skill?: string | null) => {
      const team = viewTeam(owner, me);
      for (const source of cardSources(id, skill)) {
        this.warm(source.kind, team, false, source.skill);
        if (audioCatalog.variants[source.kind + "/1/" + team] !== undefined)
          this.warm(source.kind, team, true, source.skill);
      }
    };
    if (deployment) warmCard(deployment.kind, deployment.team, deployment.skill);
    for (const id of deck ?? frame.hand) warmCard(id, me, activeSkills?.[id]);
    for (const u of frame.units) {
      warmCard(u.kind, u.team, visibleSkill(u));
      if (u.audioKind && u.audioKind !== u.kind)
        this.warm(u.audioKind, viewTeam(u.team, me), u.alternateForm, visibleSkill(u));
    }
    for (const path of frame.effectPaths ?? [])
      if (path.kind === "mirror") this.warm("mirror", viewTeam(Number(path.team === "Red"), me));
    for (const l of frame.soundLayers ?? []) this.warm(l.kind, viewTeam(l.team, me), l.form);
    for (const spell of frame.spells) warmCard(spell.key, spell.team);
    for (const shot of frame.shots) this.warm(shot.sourceKind, viewTeam(shot.team, me), shot.form);
    this.trim();
  }

  dispose() {
    this.abort.abort();
    this.buffers.clear();
    this.wantedBanks.clear();
    this.decodedBytes = 0;
  }
}
