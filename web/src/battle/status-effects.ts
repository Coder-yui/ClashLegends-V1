import type { Frame, Unit } from "./frame";
import { walking } from "../motion/locomotion.ts";
import { ticksPerSecond } from "./time.ts";

export type MoveStatus = "haste" | "slow";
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
