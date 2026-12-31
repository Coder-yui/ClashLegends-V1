import type { AudioBanks } from "./banks";
import type { BattleSound } from "../battle/presentation";
import { clipSlice, type ClipEvent } from "./catalog";

function eventSeed(owner: number, key: number) {
  return Math.imul(owner, 2654435761) ^ Math.imul(key, 2246822519);
}

function fold(seed: number) {
  return (seed ^ (seed >>> 16)) >>> 0;
}

// A partial round is at most two public missile launches. Rebuild the
// choices locally, without playing, caching or reserving a voice for them.
function flightRound(pool: number[], prefix: NonNullable<BattleSound["flightPrefix"]>) {
  const bag: number[] = [];
  for (const [id, born] of prefix) {
    const choices = pool.filter(take => !bag.includes(take));
    bag.push(choices[fold(eventSeed(id, born)) % choices.length]);
  }
  return { bag, recent: [] };
}

export class ClipSelection {
  // Keep independent Wwise random and shuffle containers and remember actual starts
  // across pause/seek so a restored event keeps its selected WEM.
  private shuffledClips = new Map<string, number>();
  private shuffleHistory = new Map<string, { bag: number[]; recent: number[] }>();
  private flights = new Map<string, { bag: number[]; recent: number[] }>();

  constructor(private banks: AudioBanks) {}

  resetFlights() {
    this.flights.clear();
  }

  select(sound: BattleSound, spec: ClipEvent, seq = 0) {
    const hit = sound.kind === "tidal_wave" && sound.phase === "spell:hit";
    const seed = eventSeed(sound.owner, sound.key) ^ (hit ? Math.imul(seq, 3266489917) : 0);
    // Salt independent random containers so simultaneous layers do not pick in lockstep.
    const separate = sound.kind === "sun_disc" && sound.phase === "spawn";
    const mixed =
      spec.random_avoid === undefined && !separate ? seed : seed ^ Math.imul(spec.pool[0], 3266489917);
    const variant = fold(mixed);
    const avoid = spec.random_avoid ?? spec.shuffle_avoid;
    // Both dance pools avoid the preceding N-1 takes. With two or three
    // choices, a starting slot and direction encode every possible order.
    // Restore it directly even if another crab drew between two frames.
    const dance = sound.danceOrder;
    const container =
      dance || avoid === undefined
        ? undefined
        // Different swing segments can own distinct shuffle containers.
        // The second and fourth shield strike deliberately share one pool.
        : spec.container !== undefined
          ? "wwise/" + spec.container
          : sound.kind + "/" + sound.phase + "/" + spec.pool.join(",");
    const identity = container && [container, sound.owner, sound.key, seq].join("/");
    const previous = identity && this.shuffledClips.get(identity);
    const prefix = spec.shuffle_avoid === 0 && spec.pool.length === 3 ? sound.flightPrefix : undefined;
    const histories = prefix ? this.flights : this.shuffleHistory;
    const history = container ? histories.get(container) ?? (prefix && flightRound(spec.pool, prefix)) : undefined;
    // Deployment and repair can share a Wwise container but use different
    // edits of its WEMs. Avoid repeating the original take across both.
    const take = (id: number) => spec.source_pool?.[spec.pool.indexOf(id)] ?? id;
    const choices = history
      ? spec.pool.filter((id) => !history.bag.includes(take(id)) && !history.recent.includes(take(id)))
      : spec.pool;
    let clip = typeof previous === "number" ? previous : choices[variant % choices.length];
    if (dance) {
      const first = fold(eventSeed(dance[0], dance[1]));
      const stride = first & 0x100 ? 1 : spec.pool.length - 1;
      clip = spec.pool[(first + dance[2] * stride) % spec.pool.length];
    }
    const slice = clipSlice(clip, spec);
    const buffer = this.banks.get(slice.bank);
    if (!buffer) return undefined;
    // Use different bits for pitch so every hit variant can span the whole range.
    const detune =
      (spec.pitch_cents ?? 0) + (spec.pitch_range_cents ?? 0) * ((2 * (variant >>> 8)) / 0xffffff - 1);
    const remember =
      container && identity && (previous === undefined || prefix)
        ? () => {
            this.shuffledClips.set(identity, clip);
            // Finish a full shuffle before reusing a clip. The repeat window crosses that boundary.
            const bag = [...(history?.bag ?? []), take(clip)];
            const recent = avoid ? [...(history?.recent ?? []), take(clip)].slice(-avoid) : [];
            histories.set(container, {
              bag: spec.shuffle_avoid === undefined || bag.length === spec.pool.length ? [] : bag,
              recent,
            });
          }
        : undefined;
    const seek = spec.random_seek ? (variant / 0x100000000) * slice.duration : 0;
    return { id: clip, buffer, detune, remember, seek, highpassHz: spec.highpass_hz, ...slice };
  }
}
