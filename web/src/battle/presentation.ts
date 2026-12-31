import type { Frame, MotionHistory, PoseInput, Unit } from "./frame";
import { advanceShotHistory } from "./shot-history.ts";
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
  flightPrefix?: Frame["shots"][number]["flightPrefix"];
  danceOrder?: [firstOwner: number, firstTick: number, draw: number];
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
  effectSource?: Point & { id: number; kind: string; team: number; radius: number; facing: Point; form?: boolean; segment?: number };
  receiver?: Point & {
    facing: Point; radius: number; air: boolean; structure: boolean;
    through?: number; closed?: boolean; path?: [tick: number, x: number, y: number, radius: number][];
  };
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

// This hit emits on a moving head for one step. Its smoke can outlive
// the blind charges. Both live and silent contacts describe the same hit.
export function headHits(tick: number, cues?: readonly BattleEvent[], tails?: readonly BattleEvent[]) {
  let targets: Map<number, number> | undefined;
  for (const events of [tails, cues]) {
    if (!events) continue;
    for (const { tick: at, fact } of events) {
      if (at > tick || tick - at > ticksPerSecond || fact.kind !== "projectileHit") continue;
      const hit = fact.data as ProjectileImpact;
      if (hit.source_kind === "teemo" && hit.empowered)
        (targets ??= new Map()).set(hit.target, at);
    }
  }
  return targets;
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
  shotTails?: { stop: number; shot: Frame["shots"][number]; aim?: Point & {radius: number; air: boolean};
    defended?: Point }[];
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

// A delta already carries the public unit positions. Keep only the
// short interval requested by the contact, including intermediate packets
// that arrive before the next paint. Earlier frames must stay immutable.
function extendHit(event: BattleEvent, tick: number, units: readonly Unit[]) {
  const r = event.receiver;
  if (!r?.through || r.closed || tick <= event.tick || tick > r.through || r.path?.at(-1)?.[0] === tick) return event;
  const id = (event.fact.data as { target: number }).target;
  const u = units.find(u => u.id === id);
  if (!u) return { ...event, receiver: { ...r, closed: true } };
  const sample: [number, number, number, number] = [tick, u.x, u.y, u.radius];
  return { ...event, receiver: { ...r, path: [...(r.path ?? []), sample] } };
}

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
    ...((u.kind === "jinx" || u.kind === "sion") && { alternateForm: u.alternateForm }),
    ...(u.kind === "sion" && { readyTick: u.readyTick }),
    inFlight, knockedBack, visual, rateSince, bodyAction, dormant, hidden, frozenAt: u.frozenPose?.tick,
    target: activity === "Channeling" ? u.target : null };
}

// A first paint between steps still needs each trail's authoritative socket.
export function samplesSocketPath(u: Unit, tick: number) {
  if (u.controls.includes("Root")) return true;
  switch (u.kind) {
    case "blitzcrank": case "ornn": case "ziggs": case "jinx": return true;
    case "sion": case "tristana": case "rift_herald": case "yorick": case "twitch":
    case "missfortune": case "samira": case "ivern": case "daisy": case "kassadin": return true;
    case "sun_disc": return !!u.attack;
    case "malphite": return !!u.visual?.deploymentShield;
    case "graves": return u.skill === "graves.quickdraw";
    case "lulu": return u.skill === "lulu.wild-growth";
    case "xin": return u.skill === "xin.crescent-guard";
    case "tryndamere": return true;
    case "ekko": return !!u.visual?.rewindReady || u.skill === "ekko.chronobreak";
    case "gwen": return !!u.attack || !!u.skill;
    case "jax": case "hecarim": return true;
    case "sett": return (u.frozenPose ?? u).skill === "sett.haymaker";
    case "kayn": case "kayn_assassin": case "kayn_slayer": return u.skill === "kayn.reaping-slash";
    case "scuttle_crab": case "void_scuttle_crab":
      // The host reports Idle under freeze even when the feet still hold a stride.
      return walking(u.frozenPose ? { ...u, ...u.frozenPose } : u);
    case "olaf": case "olaf_single": return !!u.visual?.immune || !!u.visual?.buff;
    case "voidmite": return tick < (u.deployStart ?? 0) + 2 * ticksPerSecond;
    default: return false;
  }
}

// Match the host's path window, including the first step out of stasis
// when the preceding baseline can legitimately have no trail at all.
function socketHistoryTicks(u: Unit, tick: number) {
  return Math.max(unitSocketTicks(u, tick), u.controls.includes("Root") ? 1.5 * ticksPerSecond + 1 : 0);
}

// Match Track::trail_start when a reconnect buffers several packets before
// the first paint. The held pose may already have ended in the latest one.
function socketFrom(u: Unit, keys: MotionHistory[number]["keys"], window: number) {
  if (u.kind !== "daisy" && u.kind !== "samira" && u.kind !== "tryndamere") return window;
  let from = window;
  for (let i = keys.length - 1; i >= 0; i--) {
    const [tick, pose] = keys[i];
    if (pose.frozenAt !== undefined) {
      const start = u.kind === "daisy"
        ? pose.activity === "Deploying" ? u.deployStart : undefined
        : pose.attack?.start;
      if (start !== undefined) from = Math.min(from, start);
    }
    if (tick <= window) break;
  }
  return from;
}

function unitSocketTicks(u: Unit, tick: number) {
  switch (u.kind) {
    case "ekko": return u.visual?.rewindReady || u.skill === "ekko.chronobreak"
      ? Math.max(ticksPerSecond, tick - (u.deployStart ?? 0)) : ticksPerSecond;
    case "jax": return Math.max(ticksPerSecond, tick - (u.deployStart ?? 0));
    case "sett": case "gwen": {
      const pose = u.frozenPose ?? u;
      return pose.skill === "sett.haymaker" || pose.skill === "gwen.snip-snip"
        ? Math.max(ticksPerSecond, tick - pose.castStart) : ticksPerSecond;
    }
    case "hecarim": case "garen": return ticksAt(2);
    case "ornn": return ticksAt(2) + 1;
    case "ziggs": return ticksAt(1.5);
    case "jinx": return ticksPerSecond + 1;
    case "sun_disc": return u.attack ? ticksAt(.5) + 1 : 0;
    case "malphite": return u.visual?.deploymentShield ? ticksPerSecond + 1 : 0;
    case "graves": return u.skill === "graves.quickdraw" ? ticksPerSecond : 0;
    case "lulu": return u.skill === "lulu.wild-growth" ? ticksPerSecond : 0;
    case "xin": return u.skill === "xin.crescent-guard" ? ticksPerSecond : 0;
    case "twisted_fate": return ticksAt(.3);
    case "olaf": case "olaf_single": return u.visual?.immune
      ? Math.max(ticksPerSecond, tick - (u.visual.skillBuffStart ?? tick))
      : u.visual?.buff ? ((u.shield ?? 0) > 0 ? ticksAt(3) : ticksAt(.5)) : 0;
    case "missfortune": return u.visual?.buff
      ? Math.max(ticksPerSecond, tick - (u.visual.skillBuffStart ?? tick)) : ticksAt(1.5);
    case "kayn": case "kayn_assassin": case "kayn_slayer": return u.skill ? ticksPerSecond : 0;
    case "voidmite": {
      const start = u.deployStart ?? 0, ready = u.readyTick ?? 0;
      if (ready <= start) return tick <= start + ticksAt(2) ? ticksAt(2) : 0;
      return tick <= ready ? ticksPerSecond : 0;
    }
    case "sion": case "tristana": case "rift_herald": case "yorick": return ticksAt(2) + 1;
    case "samira": return u.visual?.full ? ticksAt(1.2) + 1 : ticksPerSecond;
    case "twitch": return 6;
    case "tryndamere": case "ivern": return ticksAt(3);
    case "nocturne": case "aurelionsol": case "scuttle_crab":
    case "void_scuttle_crab": case "blitzcrank": case "daisy": case "kassadin": return ticksPerSecond;
    default: return 0;
  }
}

export class FrameStream {
  private cursor?: number;
  private tick?: number;
  private epoch?: number;
  private baseline = 0;
  private cues: BattleEvent[] = [];
  private contacts?: BattleEvent[];
  private slowStrips?: EventWindow["slowStrips"];
  private seed?: Pick<EventWindow, "motion" | "shotPaths" | "shotTails"> & {
    tick: number; units?: readonly Unit[]; shots?: Frame["shots"];
  };

  reconnect() {
    this.cursor = undefined;
    this.cues = [];
    this.contacts = undefined;
    this.slowStrips = undefined;
    this.seed = undefined;
  }

  read<T extends { tick: number; presentation: EventWindow; units?: readonly Unit[]; shots?: Frame["shots"] }>(packet: T, epoch?: number) {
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
    // A whole corner or stop can fall between two paints, even long after a
    // seek. Keep the same bounded walk history as a full host snapshot.
    if (reset || window.motion || window.slowStrips) {
      this.slowStrips = window.slowStrips;
    } else if (packet.units) {
      const strips = advanceSlowStrips(this.slowStrips ?? [], packet.units, tick, incoming);
      this.slowStrips = strips.length ? strips : undefined;
      if (this.slowStrips) window = { ...window, slowStrips: this.slowStrips };
    }
    // Pose and shot histories are sent only once per seek. Keep them through a short
    // render gap, without retaining events, changing the cursor or treating
    // a full workbench frame as a delta.
    if (reset) {
      const { motion, shotPaths, shotTails } = window;
      this.seed = { tick, units: packet.units, shots: packet.shots, motion, shotPaths, shotTails };
    } else if (this.seed && (window.motion || tick > this.seed.tick + 5)) {
      this.seed = undefined;
    } else if (this.seed) {
      const seed = this.seed;
      // The new frame is sampled directly. Save the preceding intermediate
      // step for any transition that began before we first drew this frame.
      if (seed.motion && this.tick !== undefined && this.tick > seed.tick && tick > this.tick) {
        const motion = { ...seed.motion };
        const heads = headHits(this.tick, this.cues, this.contacts);
        const drained = new Set(seed.units?.flatMap(u => u.visual?.drainTargets ?? []));
        for (const u of seed.units ?? []) {
          if (u.kind === "princess_tower" || u.kind === "nexus" || this.tick < (u.deployStart ?? 0)) continue;
          // The unit may itself have first appeared during the render gap.
          const track = motion[u.id] ?? { keys: [] };
          if (track.death || (track.keys.at(-1)?.[0] ?? -1) >= this.tick) continue;
          // Repeated packets in stasis all refer to one immutable pose.
          const held = u.frozenPose && track.keys.at(-1)?.[1].frozenAt === u.frozenPose.tick;
          const next = motion[u.id] = { ...track, keys: held ? track.keys : [...track.keys, [this.tick, bufferedPose(u)]] };
          if (drained.has(u.id)) {
            const at = this.tick;
            next.drain = (track.drain ?? []).filter(([t]) => t < at && t + ticksAt(2) >= at);
            next.drain.push([at, { x: u.x, y: u.y }]);
          } else delete next.drain;
          const at = this.tick;
          if (at - (track.hit ?? -Infinity) >= ticksAt(.18) && this.cues.some(e => {
            if (e.tick !== at || e.fact.kind !== "damage") return false;
            const hit = e.fact.data as { target: number; killed: boolean };
            return hit.target === u.id && !hit.killed;
          })) next.hit = at;
          if (u.kind === "jinx") {
            const haste = u.visual?.structureHaste;
            const path = track.streaks;
            // The native 0.3 s lifetime can double on the last birth.
            if (haste && at < haste[1] && !u.controls.includes("Stasis")) {
              const start = haste[0], from = Math.max(start, u.visual?.stasisExit ?? 0);
              const points = path?.from === from && path.start === start
                ? path.points.filter(([t]) => t < at && t + 12 >= at) : [];
              points.push([at, { x: u.x, y: u.y }, u.facing]);
              next.streaks = { start, from, points };
            } else if ((path?.points.at(-1)?.[0] ?? -Infinity) + 12 < tick) delete next.streaks;
          }
          const head = heads?.get(u.id);
          const sockets = socketHistoryTicks(u, at);
          const history = head === undefined ? sockets : Math.max(sockets, ticksPerSecond);
          const hasTrails = !!track.idleTrail || history > 0;
          if (hasTrails) {
            const held = u.controls.includes("Stasis");
            if (history && (!held || u.kind === "garen" || u.kind === "blitzcrank")) {
              const roots = track.idleTrail ?? [];
              const from = socketFrom(u, next.keys, at - history);
              next.idleTrail = roots.filter(([t]) => t < at && t >= from);
              // A seek can start inside a stationary span. Preserve its
              // value when the rolling window drops the previous change.
              if (u.kind !== "garen" && u.kind !== "blitzcrank" && next.idleTrail[0]?.[0] !== from) {
                for (let i = roots.length - 1; i >= 0; i--) {
                  const [t, ...pose] = roots[i];
                  if (t >= from) continue;
                  next.idleTrail.unshift([from, ...pose]);
                  break;
                }
              }
              if (!held && (sockets || (head !== undefined && at <= head + 1)))
                next.idleTrail.push([at, { x: u.x, y: u.y }, u.facing, u.radius, next.hit ?? null]);
            } else delete next.idleTrail;
          }
          if (u.kind === "fiddlesticks" || u.kind === "scarecrow") {
            if (u.alternateForm && u.visual?.formStart !== undefined && !next.awaken)
              next.awaken = [at, { x: u.x, y: u.y }, u.facing, u.radius, next.hit ?? null];
            if (u.visual?.drainTargets?.length) {
              next.drainSource = (track.drainSource ?? []).filter(([t]) => t < at && t + ticksAt(2) >= at);
              next.drainSource.push([at, { x: u.x, y: u.y }, u.facing, u.radius, next.hit ?? null]);
            } else if (u.activity !== "Channeling" || (track.drainSource?.at(-1)?.[0] ?? -Infinity) + 1 < at) {
              delete next.drainSource;
            }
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
        const keepRoots = headHits(e.tick, this.cues, this.contacts)?.has(id) || [
          "scuttle_crab", "void_scuttle_crab", "daisy", "garen", "twisted_fate", "jinx", "blitzcrank", "voidmite",
          "kassadin", "samira", "sion", "twitch", "tristana", "missfortune", "rift_herald", "tryndamere", "sett", "yorick", "ekko",
        ].includes(kind);
        seed.motion = { ...seed.motion, [id]: { keys: track.keys, idleTrail: keepRoots ? track.idleTrail : undefined, death: [e.tick,
          { kind, team, alternateForm, x, y, facing, radius, deployStart, readyTick }] } };
      }
      if (packet.units && this.tick !== undefined && tick > this.tick) {
        // On the exact stasis exit, restore the old loop clock up to
        // the first new public root. Never bridge the hidden path.
        for (const u of packet.units) {
          const track = seed.motion?.[u.id];
          if (track && u.visual?.stasisExit === tick && socketHistoryTicks(u, tick) > 0) {
            // The detached ground mark still needs its pre-stasis origin.
            const prior = u.kind === "garen" ? (track.idleTrail ?? []).filter(([t]) => t + socketHistoryTicks(u, tick) >= tick) : [];
            seed.motion = { ...seed.motion, [u.id]: { ...track,
              idleTrail: [...prior, [tick, { x: u.x, y: u.y }, u.facing, u.radius, track.hit ?? null]] } };
          }
        }
        if (packet.shots) advanceShotHistory(seed, packet.shots, packet.units, tick, incoming);
      }
      seed.units = packet.units;
      seed.shots = packet.shots;
      window = { motion: seed.motion, shotPaths: seed.shotPaths, shotTails: seed.shotTails, ...window };
    }
    this.cursor = window.cursor;
    this.epoch = epoch;
    this.tick = tick;
    // A delta can replace a baseline before the first paint. Never turn the
    // silent contacts into incoming events. Forget them on a new timeline.
    if (reset || window.contactTails) this.contacts = window.contactTails;
    if (this.contacts && tick > (this.contacts.at(-1)?.tick ?? 0) + 121) this.contacts = undefined;
    this.cues = reset ? [] : [...this.cues.filter((e) => e.tick + cueLifetime >= tick), ...incoming];
    const units = packet.units;
    if (units && !reset && !window.contactTails) {
      const extend = (event: BattleEvent) => extendHit(event, tick, units);
      this.cues = this.cues.map(extend);
      if (this.contacts?.some(e => (e.receiver?.through ?? -1) >= tick))
        this.contacts = this.contacts.map(extend);
    }
    return {
      frame: { ...packet, baseline: this.baseline, cues: this.cues,
        presentation: this.contacts && !window.contactTails ? { ...window, contactTails: this.contacts } : window },
      incoming,
      reset,
    };
  }
}
