// The first snapshot on each connection is the baseline for one-shot effects.
export const BATTLE_PROTOCOL = 4;
export type Point = { x: number; y: number };
export interface BattleSound {
  kind: string;
  team: number;
  owner: number;
  phase: string;
  form?: boolean;
  cycle?: number;
  projectile?: number;
  segment?: number;
  empowered?: boolean;
  baron?: boolean;
  buff?: boolean;
  immune?: boolean;
  first?: boolean;
  deploy?: boolean;
  timed?: boolean;
  released?: boolean;
  group?: number;
  release?: number;
  position: Point;
  key: number;
}
export interface BattleEvent {
  sounds?: BattleSound[];
  seq: number;
  tick: number;
  fact: { kind: string; data: unknown };
}
export interface EventWindow {
  motion?: import("./frame").MotionHistory;
  // On seek or reconnect only. Tick, visible projectile and visible target.
  shotPaths?: Record<number, [number, Point, Point][]>;
  baseline?: boolean;
  after: number;
  cursor: number;
  events: BattleEvent[];
}
// Keep enough new events for the render clock even if React batches snapshots.
// One reader per viewer. Reconnecting invalidates the cursor but keeps the
// baseline counter monotonic, even when returning to exactly the same tick.
const cueLifetime = 24;

export class FrameStream {
  private cursor?: number;
  private tick?: number;
  private epoch?: number;
  private baseline = 0;
  private cues: BattleEvent[] = [];

  reconnect() {
    this.cursor = undefined;
    this.cues = [];
  }

  read<T extends { tick: number; presentation: EventWindow }>(packet: T, epoch?: number) {
    const { tick, presentation: window } = packet;
    const previous = this.cursor;
    const reset =
      previous === undefined ||
      window.baseline ||
      this.epoch !== epoch ||
      (this.tick !== undefined && tick < this.tick) ||
      previous < window.after ||
      previous > window.cursor;
    const incoming = reset ? [] : window.events.filter((e) => e.seq > previous);
    if (reset) this.baseline++;
    this.cursor = window.cursor;
    this.epoch = epoch;
    this.tick = tick;
    this.cues = reset ? [] : [...this.cues.filter((e) => e.tick + cueLifetime >= tick), ...incoming];
    return {
      frame: { ...packet, baseline: this.baseline, cues: this.cues },
      incoming,
      reset,
    };
  }
}
