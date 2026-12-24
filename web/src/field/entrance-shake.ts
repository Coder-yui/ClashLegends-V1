import type { Frame } from "../battle/frame";
import { ticksAt } from "../battle/time.ts";
import type { Card } from "../platform/api";

const duration = ticksAt(0.5);
const cooldown = ticksAt(1);
const rest = { x: 0, y: 0 };

// Time fraction and screen-space extrema. Vary the intervals and direction
// while reducing the distance from the centre with every kick.
const path = [
  [0, 0, 0],
  [0.064, 0.28, 0.96],
  [0.15, -0.5, -0.63],
  [0.254, -0.22, 0.63],
  [0.334, 0.5, -0.29],
  [0.464, -0.37, -0.17],
  [0.566, 0.13, 0.3],
  [0.704, -0.21, -0.085],
  [0.79, 0.115, -0.078],
  [0.91, 0.02, 0.07],
  [1, 0, 0],
] as const;

// Return the same offset in map units for the camera and world labels.
export function entranceShake(cards: readonly Card[]) {
  const heavy = new Set(cards.filter(c => c.type === "unit" && c.cost >= 8).map(c => c.id));
  let cursor = 0;
  let start = -Infinity;
  let angle = 0;

  function reset(baseline: number) {
    cursor = baseline;
    start = -Infinity;
  }

  function sample(frame: Frame, tick: number, enabled: boolean) {
    // A revival can restart the deploy animation without spawning a new unit.
    if (frame.presentation.cursor > cursor) {
      for (const event of frame.cues ?? []) {
        if (event.seq <= cursor || event.fact.kind !== "spawned" || event.tick < start + cooldown) continue;
        const unit = frame.units.find(u => u.id === event.fact.data);
        if (!unit || unit.structure || (unit.deployStart ?? 0) > event.tick || !heavy.has(unit.kind)) continue;
        start = event.tick;
        // Vary the direction between spawns, but keep both viewers and replays in sync.
        angle = 0.32 * Math.sin(start + unit.id * 2.4);
      }
      cursor = frame.presentation.cursor;
    }
    const t = (tick - start) / duration;
    if (!enabled || t <= 0 || t >= 1) return rest;
    const i = path.findIndex(([time]) => time >= t);
    const [a, ax, ay] = path[i - 1], [b, bx, by] = path[i];
    const u = (t - a) / (b - a);
    const blend = u * u * (3 - 2 * u);
    const x = ax + (bx - ax) * blend, y = ay + (by - ay) * blend;
    const scale = frame.map.height * 0.0045;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    return {
      x: (x * cos - y * sin) * scale * frame.map.projection,
      y: (x * sin + y * cos) * scale,
    };
  }

  return { reset, sample };
}
