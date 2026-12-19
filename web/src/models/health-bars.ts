import type { Point } from "../battle/presentation";
import type { Unit } from "../battle/frame";
import styles from "../unit-bar-styles.json";
import { sampleSlowRain, slowArrowHalfHeight, slowArrowHalfWidth, slowArrowStroke, slowRainColor } from "../effects/special/slow-rain";
import { flightElevation } from "../geometry/model-height";
import { profileFor, walking } from "../motion/index";
import { estimatedBodyHeight } from "../effects/size/dimensions";

const native: Record<
  string,
  { radius: number; alternate?: number; fullColor?: string; teamRing?: boolean }
> = styles;
function barStyle(u: Unit) {
  return native[u.kind === "training_dummy" || u.kind === "training_unit_dummy" ? "target_dummy" : u.kind];
}
export function showsTeamRing(u: Unit) {
  return barStyle(u)?.teamRing !== false;
}
export function visualRadius(u: Unit) {
  const style = barStyle(u);
  return (
    (u.alternateForm ? style?.alternate : undefined) ??
    style?.radius ??
    u.radius
  );
}

function barLayout(width: number, health: number, shield: number) {
  const scale = width / Math.max(1, (health + shield) / 1.5);
  return {
    normal: Math.min(health, 1) * scale,
    overflow: Math.max(0, health - 1) * scale,
    shieldStart: health * scale,
    shield: shield * scale,
    marker: scale,
    background: Math.max(1, health + shield) * scale,
  };
}

const healthColors = [
  { normal: "#3994ef", ghost: "#8fc3f5", overflow: "#59e3ec" },
  { normal: "#f24742", ghost: "#e79a98", overflow: "#ffab54" },
];

function objective(ctx: CanvasRenderingContext2D, u: Unit, friendly: boolean) {
  const nexus = u.kind === "nexus";
  const w = nexus ? 160 : 120;
  const center = nexus ? (friendly ? 84 : -80) : friendly ? -40 : -76;
  const x = -w / 2,
    y = center - 9;
  const shield = u.shield ?? 0;
  const shieldCapacity = shield > 0 ? (u.bar?.shieldCapacity ?? shield) : 0;
  const perHp = w / (Math.max(u.hp, u.maxHp) + shieldCapacity);
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(x, y, w, 18);
  const colors = healthColors[u.team];
  ctx.fillStyle = colors.normal;
  ctx.fillRect(x, y, Math.min(u.hp, u.maxHp) * perHp, 18);
  if (u.hp > u.maxHp) {
    ctx.fillStyle = colors.overflow;
    ctx.fillRect(x + u.maxHp * perHp, y, (u.hp - u.maxHp) * perHp, 18);
  }
  ctx.fillStyle = "white";
  if (shield > 0) ctx.fillRect(x + u.hp * perHp, y, shield * perHp, 18);
  const text = String(u.hp);
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.font = "13px system-ui";
  ctx.fillStyle = "rgba(0,0,0,.85)";
  ctx.fillText(text, 1, y + 15);
  ctx.fillStyle = "white";
  ctx.fillText(text, 0, y + 14);
}

let shell: HTMLImageElement | undefined;
function statuses(
  ctx: CanvasRenderingContext2D,
  u: Unit,
  left: number,
  right: number,
) {
  if (u.bar?.rounds != null && u.kind === "graves") {
    if (!shell) {
      shell = new Image();
      shell.src = "/play/media/battle/graves-shell.png";
    }
    if (shell.naturalWidth) {
      for (let i = 0; i < 2; i++) {
        ctx.filter = i < u.bar.rounds ? "none" : "brightness(.32)";
        ctx.drawImage(shell, left + i * 10, -12, 10, 10);
      }
      ctx.filter = "none";
    }
  }
  if (u.bar?.wounds) {
    ctx.save();
    ctx.translate(right + 10, 3);
    ctx.fillStyle = "#f22952";
    ctx.beginPath();
    ctx.moveTo(0, 7);
    ctx.bezierCurveTo(-12, -1, -5, -10, 0, -5);
    ctx.bezierCurveTo(5, -10, 12, -1, 0, 7);
    ctx.fill();
    ctx.fillStyle = "#292e30";
    for (const tilt of [-Math.PI / 4, Math.PI / 4]) {
      ctx.beginPath();
      ctx.ellipse(0, 0, 6.1, 1.65, tilt, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
  }
  if (u.bar?.forged) {
    ctx.save();
    ctx.translate(left - 11, 3);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = "#4d2109";
    ctx.fillRect(-3, -2, 6, 10);
    ctx.fillRect(-7, -6, 14, 7);
    ctx.fillStyle = "#ff820f";
    ctx.fillRect(-2, -2, 4, 9);
    ctx.fillRect(-6, -5, 12, 5);
    ctx.restore();
  }
}

export type ControlPoints = { head?: Point; fallbackSeat?: number };

// HUD marks use the model's projected head and the presentation tick on both seats.
export function drawControlMarks(
  ctx: CanvasRenderingContext2D, u: Unit, x: number, feet: number,
  head: number, projection: number, tick: number, points?: ControlPoints,
) {
  const stunned = u.controls.includes("Stun");
  const taunted = u.controls.includes("Taunt");
  const { blind, moveSlow } = u.visual ?? {};
  const attackSlow = u.visual?.attackSlow && points?.fallbackSeat !== undefined;
  if (!(stunned || taunted || blind || attackSlow || moveSlow)) return;
  ctx.save();
  ctx.translate(x, feet);
  ctx.scale(1, 1 / projection);
  const top = -head * projection;
  ctx.lineCap = "round";
  if (stunned) {
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const t = i / 40, a = tick * 0.22 + t * 3.1 * Math.PI;
      const r = 2 + t * 11, px = Math.cos(a) * r, py = top - 23 + Math.sin(a) * r * 0.42;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = "#422454"; ctx.lineWidth = 4; ctx.stroke();
    ctx.strokeStyle = "#d19aff"; ctx.lineWidth = 2; ctx.stroke();
  }
  if (blind) {
    ctx.save();
    const headPoint = points?.head;
    ctx.translate(headPoint ? headPoint.x - x : 0, headPoint ? (headPoint.y - feet) * projection : top * 0.85);
    ctx.beginPath(); ctx.moveTo(-9, 0);
    ctx.quadraticCurveTo(0, -10, 9, 0);
    ctx.quadraticCurveTo(0, 10, -9, 0);
    ctx.fillStyle = "#f0dfff"; ctx.fill();
    ctx.strokeStyle = "#36243e"; ctx.lineWidth = 1.8; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, 2.8, 0, 2 * Math.PI);
    ctx.fillStyle = "#3b2548"; ctx.fill();
    ctx.beginPath(); ctx.moveTo(-8, 7); ctx.lineTo(8, -7);
    ctx.lineWidth = 3; ctx.strokeStyle = "#7a3cab"; ctx.stroke();
    ctx.restore();
  }
  if (attackSlow) {
    ctx.save();
    const sign = points.fallbackSeat ? -1 : 1;
    const height = estimatedBodyHeight(u.radius), vertical = Math.sqrt(1 - projection ** 2);
    const base = u.air ? flightElevation(height / 2, 0, 1, profileFor(u)?.asset) : 0;
    ctx.translate(0, -(base + height / 2) * vertical);
    ctx.scale(height, height);
    ctx.lineJoin = "round";
    ctx.strokeStyle = slowRainColor;
    ctx.lineWidth = slowArrowStroke;
    const opacity = ctx.globalAlpha;
    sampleSlowRain(u.id, tick, (_i, dx, dy, dz, alpha) => {
      const cx = sign * dx, cy = sign * dz * projection - dy * vertical;
      ctx.globalAlpha = opacity * alpha;
      ctx.beginPath();
      ctx.moveTo(cx - slowArrowHalfWidth, cy - slowArrowHalfHeight);
      ctx.lineTo(cx, cy + slowArrowHalfHeight);
      ctx.lineTo(cx + slowArrowHalfWidth, cy - slowArrowHalfHeight);
      ctx.stroke();
    });
    ctx.restore();
  }
  if (moveSlow && walking(u)) {
    ctx.strokeStyle = "#f1d06d"; ctx.lineWidth = 2;
    for (const side of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(side * 6, -2); ctx.lineTo(side * 12, 2); ctx.stroke();
    }
  }
  if (taunted) {
    ctx.fillStyle = "#ff9c69"; ctx.font = "bold 15px system-ui";
    ctx.textAlign = "center"; ctx.fillText("!", stunned ? 19 : 0, top - 17);
  }
  ctx.restore();
}

export function drawHealthBar(
  ctx: CanvasRenderingContext2D,
  u: Unit,
  friendly: boolean,
  x: number,
  y: number,
  projection: number,
  head: number | undefined,
  tick: number,
  points?: ControlPoints,
) {
  const state = u.bar;
  if (
    u.controls.includes("Stasis") ||
    u.maxHp <= 0 ||
    (u.hp <= 0 && !state?.recoveryTicks)
  )
    return;
  if (u.hp > 0) drawControlMarks(ctx, u, x, y, head ?? visualRadius(u), projection, tick, points);
  if (u.kind === "nexus" || u.kind === "princess_tower") {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, 1 / projection);
    objective(ctx, u, friendly);
    ctx.restore();
    return;
  }
  const ghost = state?.untargetable || u.dormant;
  const showBar =
    u.hp !== u.maxHp ||
    !!(
      u.shield ||
      ghost ||
      state?.wounds ||
      state?.forged ||
      state?.rounds != null ||
      state?.resource ||
      state?.recoveryTicks
    );
  const bleed = state?.bleedStacks ?? 0;
  if (!showBar && !bleed) return;
  const radius = visualRadius(u);
  const w = radius * 2;
  const health = state?.recoveryTicks
    ? Math.max(
        0,
        Math.min(1, 1 - ((u.readyTick ?? tick) - tick) / state.recoveryTicks),
      )
    : Math.max(0, u.hp / u.maxHp);
  const layout = barLayout(
    w,
    health,
    state?.recoveryTicks ? 0 : (u.shield ?? 0) / u.maxHp,
  );
  const left = -radius;
  ctx.save();
  ctx.translate(x, y - (head ?? radius));
  ctx.scale(1, 1 / projection);
  ctx.translate(0, -10.5); // 4.5 head gap + 6 bar height, in undistorted HUD pixels.
  if (bleed > 0) {
    ctx.fillStyle = "#f21f2e";
    for (let i = 0; i < bleed; i++) {
      ctx.beginPath();
      ctx.arc((i - (bleed - 1) / 2) * 7, 14, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (!showBar) {
    ctx.restore();
    return;
  }
  if (ghost) ctx.globalAlpha *= 0.45 + 0.15 * Math.cos((tick * Math.PI) / 24);
  ctx.fillStyle = "#262626";
  ctx.fillRect(left, 0, layout.background, 6);
  const colors = healthColors[u.team];
  ctx.fillStyle = ghost ? colors.ghost : colors.normal;
  ctx.fillRect(left, 0, layout.normal, 6);
  if (layout.overflow > 0) {
    ctx.fillStyle = colors.overflow;
    ctx.fillRect(left + layout.marker, 0, layout.overflow, 6);
  }
  if (layout.shield > 0) {
    ctx.fillStyle = "white";
    ctx.fillRect(left + layout.shieldStart, 0, layout.shield, 6);
  }
  ctx.fillStyle = "#14141a";
  ctx.fillRect(left + layout.marker - 1.5, -1, 3, 8);
  ctx.fillStyle = "#f5f5ff";
  ctx.fillRect(left + layout.marker - 0.5, -1, 1, 8);
  if (ghost) {
    ctx.globalAlpha = 1;
    ctx.font = "12px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#0a1a1f";
    ctx.strokeText("不可选取", 0, -5);
    ctx.fillStyle = "#c2f5ff";
    ctx.fillText("不可选取", 0, -5);
  }
  statuses(ctx, u, left, left + layout.background);
  if (state?.resource) {
    const [snapshotValue, max] = state.resource;
    const end = u.kind === "aatrox" ? u.visual?.worldEnder?.[1] : undefined;
    const value = end === undefined
      ? snapshotValue
      : Math.max(0, Math.min(max, end - tick));
    const count = Number.isInteger(max) && max >= 2 && max <= 10 ? max : 1;
    const gap = 1.6875,
      width = (w - (count - 1) * gap) / count;
    const color = end !== undefined ? "#ff8440"
      : value >= max ? (native[u.kind]?.fullColor ?? "#f5f5fff5") : "#f5f5fff5";
    for (let i = 0; i < count; i++) {
      const start = left + i * (width + gap);
      ctx.fillStyle = "#1a1a1fe6";
      ctx.fillRect(start, 8.25, width, 3);
      ctx.fillStyle = color;
      ctx.fillRect(
        start,
        8.25,
        width *
          (count === 1
            ? Math.min(1, value / max)
            : Number(i < Math.round(value))),
        3,
      );
    }
  }
  ctx.restore();
}
