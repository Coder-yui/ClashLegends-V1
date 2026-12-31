import type { Frame, Unit } from "./frame";
import { endsFlight, flightContact, type FlightContact, type Point } from "./presentation.ts";
import { groundWarningOpacity, spellsWithGroundWarnings } from "./deployment-preview.ts";

import { tickMs } from "./time.ts";

// A shield meets the missile on the near face. A dodge passes to one side.
// Clamp the backwards component for point-blank shots already inside the hull.
function contactOffset(hit: FlightContact, from: Point, radius: number): Point | undefined {
  if (hit.path !== "homing" || !hit.defense) return;
  const dx = hit.position.x - from.x, dy = hit.position.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.001) return;
  const side = hit.defense === "dodge" ? radius * (hit.projectile % 2 ? 1 : -1) : 0;
  const near = Math.min(length, side ? radius * .35 : radius);
  return { x: (-dx * near - dy * side) / length, y: (-dy * near + dx * side) / length };
}

// Discrete state belongs to the older snapshot until the next authoritative tick.
// The renderer can interpolate ground coordinates, never combat results.
export class BattleClock {
  private frames: Frame[] = [];
  private received = 0;
  private shown = 0;
  private cursor = 0;
  private sampledAt?: number;
  push(frame: Frame, now: number) {
    const last = this.frames.at(-1);
    const baseline =
      !last ||
      frame.baseline !== last.baseline ||
      frame.tick < last.tick;
    // Older streams drop lightning at its last strike. Carry only its visible tail.
    if (last && !baseline && (last.spells?.length || last.spellTails?.length)) {
      const carried = spellsWithGroundWarnings(last, last.tick).filter(s =>
        s.key === "lightning" && frame.tick >= s.end && groundWarningOpacity(s, frame.tick) > 0 &&
        !frame.spells?.some(active => active.id === s.id) && !frame.spellTails?.some(tail => tail.id === s.id));
      if (carried.length) frame = { ...frame, spellTails: [...(frame.spellTails ?? []), ...carried] };
    }
    if (baseline || frame.tick - last.tick > 12) {
      this.frames = [];
      this.shown = frame.tick;
      this.sampledAt = undefined;
    }
    if (!last || baseline || frame.tick > last.tick) {
      this.frames.push(frame);
      if (this.frames.length > 16) this.frames.shift();
      this.received = now;
    } else if (frame.tick === last.tick)
      this.frames[this.frames.length - 1] = frame;
    return baseline;
  }
  sample(now: number, rate = 1) {
    const latest = this.frames.at(-1)!;
    const target = latest.tick - 2 + ((now - this.received) * rate) / tickMs;
    if (rate === 0) this.cursor = latest.tick;
    else if (this.sampledAt === undefined) this.cursor = target;
    else {
      const advance = Math.max(0, now - this.sampledAt) * rate / tickMs;
      this.cursor += advance;
      // Delivery is observed on animation frames. Ignore sub-tick arrival jitter
      // and recover a sustained buffer drift gradually, even during fast replay.
      const drift = target - this.cursor;
      const correction = Math.max(0, Math.abs(drift) - 0.5);
      this.cursor += Math.sign(drift) * Math.min(correction, advance * 0.125);
    }
    this.sampledAt = now;
    this.cursor = Math.min(this.cursor, latest.tick);
    const tick = Math.max(this.shown, this.cursor, this.frames[0].tick);
    this.shown = tick;
    while (this.frames.length > 1 && this.frames[1].tick <= tick)
      this.frames.shift();
    const [a, b] = this.frames;
    if (!b || tick <= a.tick) return { frame: a, tick };
    const fraction = (tick - a.tick) / (b.tick - a.tick);
    const units = new Map(b.units.map((u) => [u.id, u]));
    const waves = new Map(b.waves?.map((w) => [w.caster + "/" + w.start, w]));
    const shots = new Map(b.shots.map((p) => [p.id, p]));
    const origins = a.shots.length ? new Map(a.units.map(u => [u.id, u])) : undefined;
    // The hit snapshot has retired the carrier. Its collision point finishes
    // the last segment without publishing damage or sound ahead of the tick.
    const impacts = new Map<number, FlightContact & { tick: number }>();
    if (a.shots.some(p => !shots.has(p.id))) {
      for (const e of b.cues ?? b.presentation?.events ?? []) {
        if (e.tick <= a.tick || e.tick > b.tick) continue;
        const hit = flightContact(e);
        if (hit?.position && endsFlight(hit))
          impacts.set(hit.projectile, { ...hit, tick: e.tick });
      }
    }
    const lerp = (x: number, y: number) => x + (y - x) * fraction;
    const blinked = new Set(
      (b.cues ?? [])
        .filter(
          (e) =>
            e.tick > a.tick &&
            e.fact.kind === "blinked" &&
            Array.isArray(e.fact.data),
        )
        .map((e) => (e.fact.data as number[])[0]),
    );
    const interpolate = (u: Unit) => {
      const v = units.get(u.id);
      if (!v || u.kind !== v.kind || blinked.has(u.id)) return u;
      const yaw = Math.atan2(u.facing.x, u.facing.y);
      const angle = Math.atan2(v.facing.x, v.facing.y) - yaw;
      const turn =
        yaw + Math.atan2(Math.sin(angle), Math.cos(angle)) * fraction;
      // Interpolate two confirmed samples of the same windup. A rate change
      // between snapshots must not rewind the sword to an earlier pose.
      const current = u.attack;
      const next = v.attack;
      let attack = current;
      if (
        current && next && !current.released &&
        current.start === next.start &&
        current.progress !== undefined && next.progress !== undefined &&
        (current.phaseTick !== next.phaseTick || current.progress !== next.progress)
      ) {
        attack = {
          ...current,
          phaseTick: tick,
          progress: lerp(current.progress, next.progress),
          release: next.release,
        };
      } else if (
        current?.released && next?.released && current.start === next.start &&
        (next.recovery?.tick === a.tick || current.release === a.tick)
      ) {
        // The next confirmed rate applies to the interval after this sample.
        attack = { ...current, end: next.end, recovery: next.recovery };
      }
      return {
        ...u,
        attack,
        // Any visible body can receive a socket-bound impact. Reference the
        // confirmed sample so the first paint never invents a birth pose.
        stepOrigin: u,
        ...(u.visual?.moveSlow && { slowSegment: [u, v] as const }),
        // The interpolated displacement was resolved on the destination step.
        // Keep all buffs and action transitions on their original clock.
        ...(u.visual?.walked !== undefined && u.visual.walked !== v.visual?.walked &&
          { visual: { ...u.visual, walked: v.visual?.walked ?? false } }),
        x: lerp(u.x, v.x),
        y: lerp(u.y, v.y),
        facing: { x: Math.sin(turn), y: Math.cos(turn) },
      };
    };
    return {
      tick,
      frame: {
        ...a,
        units: a.units.map(interpolate),
        waves: a.waves?.map((w) => {
          const next = waves.get(w.caster + "/" + w.start);
          return next
            ? {
                ...w,
                travel: lerp(w.travel, next.travel),
                width: lerp(w.width, next.width),
              }
            : w;
        }),
        shots: a.shots.map((p) => {
          const q = shots.get(p.id);
          const impact = impacts.get(p.id);
          const target = origins?.get(p.target);
          const stepOrigin: [number, Point, Point] = [a.tick, p.position,
            target ? { x: target.x, y: target.y } : p.origin];
          if (!q && impact && (!p.direction || impact.path === "first")) {
            const blend = Math.min(1, (tick - a.tick) / (impact.tick - a.tick));
            const last = origins?.get(impact.target);
            const radius = units.get(impact.target)?.radius ?? last?.radius ?? 0;
            const offset = contactOffset(impact, p.position, radius);
            return { ...p, stepOrigin, contact: { from: p.position, tick: a.tick, fraction: blend, ...(offset && { offset }) }, position: {
              x: p.position.x + (impact.position.x + (offset?.x ?? 0) - p.position.x) * blend,
              y: p.position.y + (impact.position.y + (offset?.y ?? 0) - p.position.y) * blend,
            } };
          }
          return q
            ? {
                ...p, stepOrigin,
                position: {
                  x: lerp(p.position.x, q.position.x),
                  y: lerp(p.position.y, q.position.y),
                },
              }
            : { ...p, stepOrigin, held: true };
        }),
      },
    };
  }
}
