import type { Frame, MotionHistory, PoseInput, Unit } from "./frame";
import { advanceSlowStrips } from "./status-effects.ts";
import { walking } from "../motion/locomotion.ts";
import { ticksAt, ticksPerSecond } from "./time.ts";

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
interface ProjectileImpact extends FlightContact, AttackContext {
  trigger?: "recipient" | "firstContact";
  action?: string;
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
  effectSource?: Point & { id: number; kind: string; team: number; radius: number; facing: Point };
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
  motion?: MotionHistory;
  // On seek or reconnect only. Tick, visible projectile and visible target.
  shotPaths?: Record<number, [tick: number, position: Point, target: Point, release?: [Point, number | null]][]>;
  shotTails?: { stop: number; shot: Frame["shots"][number]; aim?: Point & {radius: number; air: boolean} }[];
  slowStrips?: { id: number; start: number; first: number; distance?: number; points: Point[] }[];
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

// Same inputs as presentation/motion.rs. Do not overwrite the live transform,
// rig or current unit data with an earlier frame during restoreMotion.
function bufferedPose(u: Unit): PoseInput {
  const { activity, since, movementRate, controls, attack, skill, castStart, castEnd, impactTick,
    inFlight, knockedBack, visual } = u.frozenPose ?? u;
  const { rateSince, bodyAction, dormant, hidden } = u;
  return { activity, since, movementRate, controls, attack, skill, castStart, castEnd, impactTick,
    inFlight, knockedBack, visual, rateSince, bodyAction, dormant, hidden, frozenAt: u.frozenPose?.tick,
    target: activity === "Channeling" ? u.target : null };
}

export class FrameStream {
  private cursor?: number;
  private tick?: number;
  private epoch?: number;
  private baseline = 0;
  private cues: BattleEvent[] = [];
  private contacts?: BattleEvent[];
  private seed?: Pick<EventWindow, "motion" | "shotPaths" | "shotTails" | "slowStrips"> & {
    tick: number; units?: readonly Unit[];
  };

  reconnect() {
    this.cursor = undefined;
    this.cues = [];
    this.contacts = undefined;
    this.seed = undefined;
  }

  read<T extends { tick: number; presentation: EventWindow; units?: readonly Unit[] }>(packet: T, epoch?: number) {
    const { tick } = packet;
    let window = packet.presentation;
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
    // Histories are sent only once per seek. Keep them through a short
    // render gap, without retaining events, changing the cursor or treating
    // a full workbench frame as a delta. WalkPath also breaks after 5 steps.
    if (reset) {
      const { motion, shotPaths, shotTails, slowStrips } = window;
      this.seed = { tick, units: packet.units, motion, shotPaths, shotTails, slowStrips };
    } else if (this.seed && (window.motion || tick > this.seed.tick + 5)) {
      this.seed = undefined;
    } else if (this.seed) {
      const seed = this.seed;
      // The new frame is sampled directly. Save the preceding intermediate
      // step for any transition that began before we first drew this frame.
      if (seed.motion && this.tick !== undefined && this.tick > seed.tick && tick > this.tick) {
        const motion = { ...seed.motion };
        const drained = new Set(seed.units?.flatMap(u => u.visual?.drainTargets ?? []));
        for (const u of seed.units ?? []) {
          const track = motion[u.id];
          if (!track || track.death || (track.keys.at(-1)?.[0] ?? -1) >= this.tick) continue;
          const next = motion[u.id] = { ...track, keys: [...track.keys, [this.tick, bufferedPose(u)]] };
          if (drained.has(u.id)) {
            const at = this.tick;
            next.drain = (track.drain ?? []).filter(([t]) => t < at && t + ticksAt(2) >= at);
            next.drain.push([at, { x: u.x, y: u.y }]);
          } else delete next.drain;
          const hasTrails = u.kind === "nocturne" || u.kind === "aurelionsol";
          if (u.kind === "fiddlesticks" || u.kind === "scarecrow" || hasTrails) {
            const at = this.tick;
            if (at - (track.hit ?? -Infinity) >= ticksAt(.18) && this.cues.some(e => {
              if (e.tick !== at || e.fact.kind !== "damage") return false;
              const hit = e.fact.data as { target: number; lost: number; killed: boolean };
              return hit.target === u.id && hit.lost > 0 && !hit.killed;
            })) next.hit = at;
            if (hasTrails) {
              if (!u.controls.includes("Stasis")) {
                next.idleTrail = (track.idleTrail ?? []).filter(([t]) => t < at && t + ticksPerSecond >= at);
                next.idleTrail.push([at, { x: u.x, y: u.y }, u.facing, u.radius, next.hit ?? null]);
              } else delete next.idleTrail;
              continue;
            }
            if (u.alternateForm && u.visual?.formStart !== undefined && !next.awaken)
              next.awaken = [at, { x: u.x, y: u.y }, u.facing, u.radius, next.hit ?? null];
            if (u.visual?.drainTargets?.length) {
              next.drainSource = (track.drainSource ?? []).filter(([t]) => t < at && t + ticksAt(2) >= at);
              next.drainSource.push([at, { x: u.x, y: u.y }, u.facing, u.radius, next.hit ?? null]);
            } else delete next.drainSource;
            if (u.kind === "fiddlesticks" && walking(u)) {
              next.scrape = (track.scrape ?? []).filter(([t]) => t < at && t + ticksPerSecond >= at);
              next.scrape.push([at, { x: u.x, y: u.y }, u.facing, u.radius, next.hit ?? null]);
            } else delete next.scrape;
          }
        }
        seed.motion = motion;
      }
      for (const e of incoming) {
        if (e.fact?.kind !== "died") continue;
        const id = Number(e.fact.data);
        const track = seed.motion?.[id];
        const body = track && seed.units?.find(u => u.id === id);
        if (!track || !body || track.death) continue;
        const { kind, team, alternateForm, x, y, facing, radius, deployStart, readyTick } = body;
        seed.motion = { ...seed.motion, [id]: { keys: track.keys, death: [e.tick,
          { kind, team, alternateForm, x, y, facing, radius, deployStart, readyTick }] } };
      }
      if (packet.units && this.tick !== undefined && tick > this.tick) {
        seed.slowStrips = advanceSlowStrips(seed.slowStrips ?? [], packet.units, tick, incoming);
      }
      seed.units = packet.units;
      window = { motion: seed.motion, shotPaths: seed.shotPaths, shotTails: seed.shotTails,
        slowStrips: seed.slowStrips, ...window };
    }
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
