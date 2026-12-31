import type { Frame } from "./frame";
import { airborneCenterHeight } from "./projection";
import { ticksAt } from "./time";

// The forge hammer is a gameplay marker, like the one beside the health bar.
// The committed origin stays fixed. The other endpoint follows the recipient.
export function drawForgeFlights(
  ctx: CanvasRenderingContext2D, frame: Frame, tick: number,
  x: (v: number) => number, y: (v: number) => number,
) {
  const { projection } = frame.map;
  for (const flight of frame.effectPaths ?? []) {
    if (flight.kind !== "forge" || tick < flight.start || tick >= flight.impact) continue;
    const from = flight.path[0], target = frame.units.find(u => u.id === flight.target);
    if (!from || !target || target.hp <= 0) continue;
    const duration = flight.impact - flight.start;
    const progress = (tick - flight.start) / duration;
    const dx = x(target.x) - x(from.x);
    const dy = (y(target.y) - y(from.y)) * projection -
      (target.air ? airborneCenterHeight * Math.sqrt(1 - projection ** 2) : 0);
    const arc = Math.min(100, 28 + .2 * Math.hypot(dx, dy));
    const tail = Math.min(.32, ticksAt(.24) / duration);
    const height = (t: number) => dy * t - Math.sin(t * Math.PI) * arc;
    ctx.save();
    ctx.translate(x(from.x), y(from.y));
    ctx.scale(1, 1 / projection);
    ctx.lineCap = "round";
    let last = Math.max(0, progress - tail);
    for (let i = 1; i <= 18; i++) {
      const fade = i / 18;
      const t = Math.max(0, progress - tail * (1 - fade));
      ctx.beginPath();
      ctx.moveTo(dx * last, height(last));
      ctx.lineTo(dx * t, height(t));
      ctx.strokeStyle = `rgba(255,61,4,${.22 * fade})`;
      ctx.lineWidth = 10 * fade;
      ctx.stroke();
      ctx.strokeStyle = `rgba(255,143,15,${.85 * fade})`;
      ctx.lineWidth = 4 * fade;
      ctx.stroke();
      if (i % 3 === 0) {
        const spread = (1 - fade) * 12;
        ctx.fillStyle = `rgba(255,173,33,${.7 * fade})`;
        ctx.beginPath();
        ctx.arc(dx * t + Math.sin(t * 41 + i) * spread,
          height(t) + Math.cos(t * 29 + i) * spread, 1 + fade, 0, 2 * Math.PI);
        ctx.fill();
      }
      last = t;
    }
    ctx.translate(dx * progress, height(progress));
    ctx.rotate(Math.PI * (.5 + progress * 3));
    ctx.scale(1.5, 1.5);
    ctx.fillStyle = "#4d2109";
    ctx.fillRect(-2.25, -1, 4.5, 10);
    ctx.beginPath();
    ctx.roundRect(-6, -7, 13, 9, 2);
    ctx.fill();
    ctx.fillStyle = "#ff820f";
    ctx.fillRect(-1.25, 2, 2.5, 6);
    ctx.fillRect(-4, -5, 9, 5);
    ctx.fillStyle = "#ffe066";
    ctx.fillRect(-4, -6, 9, 1.8);
    ctx.restore();
  }
}
