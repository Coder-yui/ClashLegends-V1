import type { Frame, Unit } from "./frame";
import { walking } from "../motion/locomotion.ts";
import { ticksPerSecond } from "./time.ts";

export const untargetableOpacity = .58;
export const flowSeconds = 1.8;
export const flowMinOpacity = .4;
export const flowMaxOpacity = .84;

// One continuous cycle, including fractional battle ticks and replay seeks.
export function flowPhase(tick: number) {
  const period = flowSeconds * ticksPerSecond;
  return (tick % period) / period;
}

// Chronobreak has its own charge, disappearance and echoes. Keep the
// original body and its HUD out of the scene until the rewind lands.
export const rewindChargeTicks = 5;
export function rewindHidesBody(u: Unit, tick: number) {
  return u.skill === "ekko.chronobreak" &&
    tick >= u.castStart + rewindChargeTicks && tick < u.impactTick;
}

// Shared by health bars, ground marks and body-centred feedback. Death/revival
// and the special stasis skin have separate rendering rules.
export function bodyPresent(u: Unit, tick: number) {
  return (u.deployStart ?? 0) <= tick && !rewindHidesBody(u, tick);
}

export function bodyHudVisible(u: Unit, tick: number) {
  return bodyPresent(u, tick) && !u.controls.includes("Stasis");
}

export function showUntargetable(u: Unit) {
  return u.skill !== "ekko.chronobreak" && !!(u.bar?.untargetable || u.dormant);
}

// Center all active marks in one row. Slot widths include the spacing and
// stay fixed in HUD units, independent of the wearer's size and facing.
export function controlRow(u: Unit) {
  const rounds = u.kind === "graves" && u.bar?.rounds != null;
  const stun = u.controls.includes("Stun") ? 30 : 0;
  const taunt = u.controls.includes("Taunt") ? 12 : 0;
  const silence = u.controls.includes("Silence") ? 30 : 0;
  return {
    lift: (silence ? 26 : 23) + (rounds ? 12 : 0) + (showUntargetable(u) ? 18 : 0),
    stunX: -(taunt + silence) / 2,
    tauntX: (stun - silence) / 2,
    silenceX: (stun + taunt) / 2,
  };
}

// The seat already contains only public bodies and its own pending entrances.
// Stasis has its own gold skin. Never compound two fades on a single body.
export function bodyOpacity(u: Unit) {
  if (u.controls.includes("Stasis")) return 1;
  if (showUntargetable(u)) return untargetableOpacity;
  return u.hidden ? .46 : 1;
}

type MoveStatus = "haste" | "slow";
export const slowSystem = "status/move_slow";
export const slowLifetime = 2.4; // Stretch Global_Slow's original two-second decay by 20%.
const maxHasteSeconds = 1.65;
export function hasteTrailTicks(radius: number) {
  return Math.min(maxHasteSeconds, .46 + .03 * radius) * ticksPerSecond;
}

export function moveStatus(u: Unit): MoveStatus | undefined {
  if (u.structure || u.hp <= 0 || u.controls.includes("Stasis")) return;
  const v = u.visual;
  if (v?.moveSlow) return "slow";
  // Special haste takes precedence even if its decorative layer is hidden.
  if (v?.tidalHaste || v?.structureHaste || (u.kind === "aatrox" && v?.formHaste)) return;
  if (u.movementRate > 1000) return "haste";
}

type Step = { x: number; y: number; tick: number; distance: number };

// Sample the logical path, never a foot bone, hit shake or orientation. Keep
// one point per simulation step and a live endpoint for the interpolated pose.
export class WalkPath {
  points: Step[] = [];
  start = 0;
  readonly duration: number;
  readonly kind: MoveStatus;
  constructor(kind: MoveStatus) {
    this.kind = kind;
    this.duration = (kind === "slow" ? slowLifetime : maxHasteSeconds) * ticksPerSecond;
  }

  // Commit the whole step even if the first paint is fractional. The preview
  // must not replace a corner or leave a knot beyond the last slowed stride.
  slowPoints(u: Unit, tick: number, frame: Pick<Frame, "tick" | "cues">) {
    const [from, to] = u.slowSegment ?? [u];
    this.sample(from, frame.tick, frame.cues);
    if (!to || tick <= frame.tick || !this.points.length || moveStatus(to) !== "slow" ||
        !walking(to) || to.visual?.walked === false) return this.points;
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (length < .001 || length > 20) return this.points;
    const distance = this.points.at(-1)!.distance + Math.hypot(u.x - from.x, u.y - from.y);
    return [...this.points, { x: u.x, y: u.y, tick, distance }];
  }

  sample(u: Unit, tick: number, cues: Frame["cues"]) {
    const p = this.points;
    // Retired slow strips keep the old point array until their last particle dies.
    if (!walking(u) || u.visual?.walked === false) {
      if (p.length) this.points = [];
      return;
    }
    const { x, y } = u;
    const last = p.at(-1);
    if (last) {
      const dt = tick - last.tick;
      const moved = Math.hypot(x - last.x, y - last.y);
      if (dt === 0 && moved === 0) return;
      if (dt > 0 && dt <= 5 && moved >= .001 && moved <= Math.max(20, 16 * dt) &&
          !cues?.some(e => e.tick > last.tick && e.tick <= tick && e.fact.kind === "blinked" &&
            Array.isArray(e.fact.data) && e.fact.data[0] === u.id)) {
        if (p.length > 1 && Math.floor(last.tick) === Math.floor(tick)) p.pop();
        while (p.length > 1 && tick - p[1].tick >= this.duration) p.shift();
        p.push({ x, y, tick, distance: last.distance + moved });
        return;
      }
    }
    this.start = tick;
    this.points = [{ x, y, tick, distance: 0 }];
  }
}

type SlowStrips = NonNullable<Frame["presentation"]["slowStrips"]>;

function unpackStrip({ start, first, distance = 0, points }: SlowStrips[number]) {
  const path = new WalkPath("slow");
  path.start = start;
  for (const [i, { x, y }] of points.entries()) {
    if (i) distance += Math.hypot(x - points[i - 1].x, y - points[i - 1].y);
    path.points.push({ x, y, tick: first + i, distance });
  }
  return path;
}

// Only contiguous samples fit the wire format. A blink, stop or gap
// leaves the old strip fading. A replacement snapshot rewrites its own tip.
export function advanceSlowStrips(strips: SlowStrips, units: readonly Unit[], tick: number, cues: Frame["cues"]) {
  const result: SlowStrips = [];
  for (const strip of strips) {
    const last = strip.first + strip.points.length - 1;
    if (tick - last >= slowLifetime * ticksPerSecond) continue;
    if (last < tick) result.push(strip);
    else if (strip.first < tick) result.push({ ...strip, points: strip.points.slice(0, tick - strip.first) });
  }
  for (const u of units) {
    if (!u.visual?.moveSlow || moveStatus(u) !== "slow") continue;
    const i = result.findIndex(s => s.id === u.id && s.first + s.points.length === tick);
    const path = i < 0 ? new WalkPath("slow") : unpackStrip(result[i]);
    path.sample(u, tick, cues);
    if (!path.points.length) continue;
    const { tick: first, distance } = path.points[0];
    const strip = { id: u.id, start: path.start, first, distance, points: path.points.map(({ x, y }) => ({ x, y })) };
    if (path.points.length === 1) result.push(strip);
    else result[i] = strip;
  }
  return result;
}

// A seek may land after the last walked step. Such a strip keeps fading
// independently while only a strip ending now can accept a new sample.
export function restoreSlowStrips(frame: Frame, active: Map<number, WalkPath>,
  restore: (id: number, path: WalkPath, end: Step) => void) {
  for (const strip of frame.presentation.slowStrips ?? []) {
    const { id } = strip;
    const path = unpackStrip(strip);
    const end = path.points.at(-1);
    if (!end || frame.tick - end.tick >= path.duration) continue;
    if (end.tick === frame.tick) active.set(id, path);
    if (path.points.length > 1) restore(id, path, end);
  }
}

// Low-discrepancy samples fill the disk, including its centre. Each stroke
// keeps its XZ until the whole tail has gone past the bottom of the body.
export const rainCapacity = 52;
export function rainCount(radius: number) {
  return Math.min(rainCapacity, Math.max(18, Math.round(15 + radius * .56)));
}
const fraction = (n: number) => n - Math.floor(n);
export function attackSlowDrop(tick: number, id: number, index: number) {
  const time = tick / (14 + index % 7) + index * .61803399 + id * .173;
  const cycle = Math.floor(time);
  const angle = 2 * Math.PI * fraction(index * .75487767 + id * .372 + cycle * .061);
  const r = Math.sqrt(fraction(index * .56984029 + id * .172 + cycle * .083));
  const length = .25 + .29 * fraction(index * .41421 + cycle * .31);
  const tip = .5 - (1 + length) * (time - cycle);
  return { x: r * Math.cos(angle), z: r * Math.sin(angle), tip, length };
}
