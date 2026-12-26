// The first snapshot on each connection is the baseline for one-shot effects.
export const BATTLE_PROTOCOL = 4;
export type Point = { x: number; y: number };
// Selected when a swing is released. The source can change form or vanish
// before impact. Sound and particles consume the same recorded variant.
export interface AttackContext {
  form?: boolean;
  cycle?: number;
  segment?: number;
  hitIndex?: number;
  empowered?: boolean;
  passive?: boolean;
  baron?: boolean;
  buff?: boolean;
  immune?: boolean;
  first?: boolean;
}
export interface FlightContact {
  projectile: number;
  target: number;
  position: Point;
  path?: "homing" | "first" | "pierce" | "return" | "ground";
  defense?: "shield" | "dodge";
  form?: boolean;
}
export interface ProjectileImpact extends FlightContact, AttackContext {
  trigger?: "recipient" | "firstContact";
  source_kind: string;
  team?: "Blue" | "Red";
  volley?: boolean;
  direction?: Point;
  splash?: [center: Point, radius: number, air?: boolean];
}
export interface BattleSound extends AttackContext {
  kind: string;
  team: number;
  owner: number;
  phase: string;
  missed?: boolean;
  projectile?: number;
  deploy?: boolean;
  timed?: boolean;
  released?: boolean;
  group?: number;
  release?: number;
  position: Point;
  key: number;
}
export interface BattleEvent {
  receiver?: Point & { facing: Point; radius: number; air: boolean; structure: boolean };
  sounds?: BattleSound[];
  seq: number;
  tick: number;
  fact: { kind: string; data: unknown };
}
export type AttackFact =
  | { kind: "fired"; data: [owner: number, target: number, projectile: number] }
  | { kind: "attackReleased"; data: {
      source: number; target: number; missed?: boolean; attack?: AttackContext;
      skill?: string; position?: Point; direction?: Point;
  } }
  | { kind: "projectileLost"; data: number }
  | { kind: "projectileDefended"; data: FlightContact }
  | { kind: "projectileHit"; data: ProjectileImpact }
  | { kind: "damage"; data: {
      source: number; source_kind?: string; sourceTeam?: number; sourceFacing?: Point;
      secondary?: boolean; position?: Point; target: number; direction?: Point; contact?: AttackContext;
  } };

export function isAttackFact(fact: BattleEvent["fact"]): fact is AttackFact {
  return fact.kind === "attackReleased" || fact.kind === "fired" || fact.kind === "damage" ||
    fact.kind === "projectileLost" || fact.kind === "projectileDefended" || fact.kind === "projectileHit";
}

export function flightContact(event: BattleEvent): FlightContact | undefined {
  const fact = event.fact;
  if (isAttackFact(fact) && (fact.kind === "projectileDefended" || fact.kind === "projectileHit"))
    return fact.data;
}

export function endsFlight(hit: FlightContact) {
  return !hit.path || hit.path === "homing" || hit.path === "first";
}

export function firstContactBlast(hit: ProjectileImpact) {
  // Early protocol 4 recordings predate the trigger field.
  return hit.trigger === "firstContact" ||
    (hit.trigger === undefined && hit.source_kind === "corki" && !!hit.splash);
}

export interface EventWindow {
  // Silent, still active contacts on a seek or isolated workbench frame.
  contactTails?: BattleEvent[];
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

// A baseline can be followed by a delta before the renderer sees the new
// timeline. FrameStream has already excluded all facts at or before the seek.
export function baselineCursor(frame: { presentation: EventWindow; cues?: BattleEvent[] }) {
  const first = frame.cues?.[0];
  return first ? first.seq - 1 : frame.presentation.cursor;
}

export class FrameStream {
  private cursor?: number;
  private tick?: number;
  private epoch?: number;
  private baseline = 0;
  private cues: BattleEvent[] = [];
  private contacts?: BattleEvent[];

  reconnect() {
    this.cursor = undefined;
    this.cues = [];
    this.contacts = undefined;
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
    // A delta can replace a baseline before the first paint. Never turn the
    // silent contacts into incoming events. Forget them on a new timeline.
    if (reset || window.contactTails) this.contacts = window.contactTails;
    if (this.contacts && tick > (this.contacts.at(-1)?.tick ?? 0) + 100) this.contacts = undefined;
    this.cues = reset ? [] : [...this.cues.filter((e) => e.tick + cueLifetime >= tick), ...incoming];
    return {
      frame: { ...packet, baseline: this.baseline, cues: this.cues,
        presentation: this.contacts && !window.contactTails ? { ...window, contactTails: this.contacts } : window },
      incoming,
      reset,
    };
  }
}
