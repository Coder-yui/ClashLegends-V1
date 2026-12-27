import type { Point } from "../battle/presentation";
import type { Unit } from "../battle/frame";
import styles from "../unit-bar-styles.json" with { type: "json" };
import { attackSlowDrop, controlRow, rainCount, bodyHudVisible, showUntargetable, untargetableOpacity } from "../battle/status-effects";
import { drawSkillMark, type SkillMark } from "./skill-mark";
import { estimatedBodyHeight, flightElevation } from "../geometry/model-height";
import { profileFor } from "../motion/index";

const native: Record<
  string,
  { radius: number; alternate?: number; fullColor?: string }
> = styles;
function barStyle(u: Unit) {
  return native[u.kind === "training_dummy" || u.kind === "training_unit_dummy" ? "target_dummy" : u.kind];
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

export const healthColors = [
  { normal: "#3994ef", ghost: "#8fc3f5", overflow: "#59e3ec" },
  { normal: "#f24742", ghost: "#e79a98", overflow: "#ffab54" },
];

let crestImage: HTMLImageElement | undefined;
export function loadDiscCrest() {
  if (!crestImage) {
    crestImage = new Image();
    crestImage.src = "/play/media/battle/sun-disc-crest.svg";
  }
  return crestImage;
}
const reducedMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");

function objectiveBar(
  ctx: CanvasRenderingContext2D, u: Unit, friendly: boolean,
  x: number, center: number, w: number,
) {
  const y = center - 9;
  const shield = u.shield ?? 0;
  const shieldCapacity = shield > 0 ? (u.bar?.shieldCapacity ?? shield) : 0;
  const perHp = w / (Math.max(u.hp, u.maxHp) + shieldCapacity);
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(x, y, w, 18);
  const colors = healthColors[friendly ? 0 : 1];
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
  const labelX = x + w / 2;
  ctx.fillText(text, labelX + 1, y + 15);
  ctx.fillStyle = "white";
  ctx.fillText(text, labelX, y + 14);
}

const towerWidth = 120;
const crestWidth = 36;
// Fractions of the actual deployment, normally 10, 20 and 52 of 60 ticks.
const sunEnd = 1 / 6, wingsEnd = 1 / 3, revealEnd = 13 / 15;

function drawDiscCrest(ctx: CanvasRenderingContext2D, left: number, center: number, phase: number) {
  const crest = loadDiscCrest();
  if (!crest.naturalWidth || phase <= 0) return;
  // Keep the sun at (80, 24) in the 160 × 100 SVG fixed as it grows and settles.
  const unit = crestWidth / 160;
  const x = left + crestWidth / 2, y = center - 26 * unit;
  const top = center - 50 * unit;
  ctx.save();
  if (phase < wingsEnd) {
    let radius = 25 * unit;
    if (phase < sunEnd) {
      const t = phase / sunEnd;
      // Peak at 125% halfway through, then settle at 100% with zero velocity.
      const scale = 1 + (4 * t - 1) * (1 - t) ** 2;
      ctx.translate(x, y);
      ctx.scale(scale, scale);
      ctx.translate(-x, -y);
    } else {
      const t = (phase - sunEnd) / (wingsEnd - sunEnd);
      radius += 17 * (1 - (1 - t) ** 2);
    }
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.clip();
  }
  ctx.shadowColor = "#251205";
  ctx.shadowBlur = 2;
  ctx.drawImage(crest, left, top, crestWidth, 100 * unit);
  if (phase > revealEnd && phase < 1) {
    const light = Math.sin(Math.PI * (phase - revealEnd) / (1 - revealEnd)) ** 2;
    ctx.globalCompositeOperation = "lighter";
    ctx.shadowColor = "#ffbf43";
    ctx.shadowBlur = 9;
    ctx.globalAlpha *= .65 * light;
    ctx.drawImage(crest, left, top, crestWidth, 100 * unit);
  }
  ctx.restore();
}

// The right wing overlaps the sloped end of the meter inside the tower's footprint.
function discObjective(ctx: CanvasRenderingContext2D, u: Unit, friendly: boolean,
  center: number, tick: number, mark?: SkillMark) {
  const left = -towerWidth / 2;
  const inset = crestWidth - 10;
  const x = left + inset;
  const width = towerWidth - inset;
  // Follow Spawn even on pause, reconnect and replay seeks.
  const { deployStart, readyTick } = u;
  const phase = reducedMotion?.matches || deployStart == null || readyTick == null || readyTick <= deployStart
    ? 1 : Math.min(1, (tick - deployStart) / (readyTick - deployStart));
  if (phase > wingsEnd) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x + 8, center - 9);
    ctx.lineTo(-left, center - 9);
    ctx.lineTo(-left, center + 9);
    ctx.lineTo(x, center + 9);
    ctx.closePath();
    ctx.clip();
    // Damage always uses the full meter. Only the right edge of the mask moves.
    if (phase < revealEnd) {
      const t = (phase - wingsEnd) / (revealEnd - wingsEnd);
      ctx.beginPath();
      ctx.rect(x, center - 9, width * t, 18);
      ctx.clip();
    }
    objectiveBar(ctx, u, friendly, x, center, width);
    ctx.restore();
  }
  drawDiscCrest(ctx, left, center, phase);
  if (mark) {
    ctx.translate(0, center - 3);
    drawSkillMark(ctx, towerWidth / 2, mark);
  }
}

let shell: HTMLImageElement | undefined;
function statuses(
  ctx: CanvasRenderingContext2D,
  u: Unit,
  left: number,
) {
  if (u.bar?.rounds != null && u.kind === "graves") {
    if (!shell) {
      shell = new Image();
      shell.src = "/play/media/battle/graves-shell.png";
    }
    if (shell.naturalWidth) {
      for (let i = 0; i < 2; i++) {
        ctx.filter = i < u.bar.rounds ? "none" : "brightness(.32)";
        ctx.drawImage(shell, left + i * 10, showUntargetable(u) ? -30 : -12, 10, 10);
      }
      ctx.filter = "none";
    }
  }
  if (u.bar?.wounds) {
    ctx.save();
    // The permanent hammer keeps its place when wounds come and go.
    ctx.translate(left - (u.bar.forged ? 29 : 11), 3);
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
  const silence = u.controls.includes("Silence") && points?.fallbackSeat !== undefined;
  const { blind } = u.visual ?? {};
  const attackSlow = u.visual?.attackSlow && points?.fallbackSeat !== undefined;
  if (!(stunned || taunted || blind || attackSlow || silence)) return;
  ctx.save();
  ctx.translate(x, feet);
  ctx.scale(1, 1 / projection);
  const top = -head * projection;
  const row = controlRow(u);
  const controlY = top - row.lift;
  ctx.lineCap = "round";
  if (stunned) {
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const t = i / 40, a = tick * 0.22 + t * 3.1 * Math.PI;
      const r = 2 + t * 11, px = row.stunX + Math.cos(a) * r, py = controlY + Math.sin(a) * r * 0.42;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = "#422454"; ctx.lineWidth = 4; ctx.stroke();
    ctx.strokeStyle = "#d19aff"; ctx.lineWidth = 2; ctx.stroke();
  }
  if (blind) {
    ctx.save();
    const headPoint = points?.head;
    ctx.translate(headPoint ? headPoint.x - x : 0, headPoint ? (headPoint.y - feet) * projection : top * 0.85);
    // Fixed HUD size for every wearer. A dark keyline separates the eye and
    // the cut from each other, even on very light helmets or a frozen pose.
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(-12, 0);
    ctx.bezierCurveTo(-5, -9.6, 5, -9.6, 12, 0);
    ctx.bezierCurveTo(5, 9.6, -5, 9.6, -12, 0);
    ctx.closePath();
    ctx.fillStyle = "#fff2d9"; ctx.fill();
    ctx.strokeStyle = "#211333"; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, 5.2, 0, 2 * Math.PI);
    ctx.fillStyle = "#8349b8"; ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 0, 2.5, 4.4, 0, 0, 2 * Math.PI);
    ctx.fillStyle = "#211333"; ctx.fill();
    ctx.beginPath(); ctx.arc(-2.7, -2.2, 1.35, 0, 2 * Math.PI);
    ctx.fillStyle = "#fff"; ctx.fill();
    ctx.beginPath(); ctx.moveTo(-9, 8); ctx.lineTo(9, -8);
    ctx.lineWidth = 5.1; ctx.strokeStyle = "#211333"; ctx.stroke();
    ctx.lineWidth = 2.5; ctx.strokeStyle = "#ff687f"; ctx.stroke();
    ctx.restore();
  }
  if (attackSlow) {
    ctx.save();
    const height = estimatedBodyHeight(u.radius), vertical = Math.sqrt(1 - projection ** 2);
    const base = u.air ? flightElevation(height / 2, 0, 1, profileFor(u)?.asset) : 0;
    ctx.translate(0, -(base + height / 2) * vertical);
    const opacity = ctx.globalAlpha;
    const radius = height / 2, count = rainCount(radius);
    for (let i = 0; i < count; i++) {
      const {x, z, tip, length} = attackSlowDrop(tick, u.id, i);
      const bottom = z * radius * projection - Math.max(-.5, tip) * height * vertical;
      const top = z * radius * projection - Math.min(.5, tip + length) * height * vertical;
      const width = Math.max(.9, radius * .029);
      ctx.globalAlpha = opacity * Math.min(1, (.5 - tip) / length, (tip + length + .5) / length);
      const ink = ctx.createLinearGradient(0, top, 0, bottom);
      ink.addColorStop(0, "rgba(45,49,56,0)");
      ink.addColorStop(.72, "#373e47");
      ink.addColorStop(1, "rgba(23,25,32,0)");
      ctx.fillStyle = ink;
      ctx.fillRect(x * radius - width, top, 2 * width, bottom - top);
    }
    ctx.restore();
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (taunted) {
    ctx.fillStyle = "#ff9c69"; ctx.font = "bold 15px system-ui";
    ctx.fillText("!", row.tauntX, controlY);
  }
  if (silence) {
    ctx.font = "bold 13px system-ui";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#241831";
    ctx.fillStyle = "#f1d5ff";
    ctx.strokeText("沉默", row.silenceX, controlY);
    ctx.fillText("沉默", row.silenceX, controlY);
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
  skillMark?: SkillMark,
) {
  const state = u.bar;
  if (
    !bodyHudVisible(u, tick) ||
    u.maxHp <= 0 ||
    (u.hp <= 0 && !state?.recoveryTicks)
  )
    return;
  if (u.hp > 0) drawControlMarks(ctx, u, x, y, head ?? visualRadius(u), projection, tick, points);
  const rebuilt = u.kind === "sun_disc" && state?.ruinFoundation;
  if (u.kind === "nexus" || u.kind === "princess_tower" || rebuilt) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, 1 / projection);
    if (u.kind === "nexus") {
      objectiveBar(ctx, u, friendly, -80, friendly ? 84 : -80, 160);
    } else {
      const center = friendly ? -40 : -76;
      if (rebuilt) discObjective(ctx, u, friendly, center, tick, friendly ? skillMark : undefined);
      else objectiveBar(ctx, u, friendly, -towerWidth / 2, center, towerWidth);
    }
    ctx.restore();
    return;
  }
  const ghost = showUntargetable(u);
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
  const mark = friendly && u.hp > 0 ? skillMark : undefined;
  if (!showBar && !bleed && !mark) return;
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
  if (mark) drawSkillMark(ctx, left + layout.background, mark);
  const resourceY = 8.25, resourceHeight = 3;
  if (bleed > 0) {
    // Leave a narrow gap below the resource bar without moving standalone dots.
    const dot = 2.5;
    const center = state?.resource ? Math.max(14, resourceY + resourceHeight + 1.25 + dot) : 14;
    ctx.fillStyle = "#f21f2e";
    for (let i = 0; i < bleed; i++) {
      ctx.beginPath();
      ctx.arc((i - (bleed - 1) / 2) * 7, center, dot, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (!showBar) {
    ctx.restore();
    return;
  }
  if (ghost) {
    ctx.save();
    ctx.globalAlpha *= untargetableOpacity;
  }
  ctx.fillStyle = "#262626";
  ctx.fillRect(left, 0, layout.background, 6);
  const colors = healthColors[friendly ? 0 : 1];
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
    ctx.restore();
    ctx.font = "bold 13px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#0a1a1f";
    ctx.strokeText("不可选中", 0, -5);
    ctx.fillStyle = "#c2f5ff";
    ctx.fillText("不可选中", 0, -5);
  }
  statuses(ctx, u, left);
  if (state?.resource) {
    const [snapshotValue, max] = state.resource;
    const end = u.kind === "aatrox" ? u.visual?.worldEnder?.[1] : undefined;
    const value = end === undefined
      ? snapshotValue
      : Math.max(0, Math.min(max, end - tick));
    const income = u.kind === "gold_ward";
    const count = !income && Number.isInteger(max) && max >= 2 && max <= 10 ? max : 1;
    const gap = 1.6875,
      width = (w - (count - 1) * gap) / count;
    const color = income ? (value >= max ? "#fff4b3" : "#ffcb47")
      : end !== undefined ? "#ff8440"
      : value >= max ? (native[u.kind]?.fullColor ?? "#f5f5fff5") : "#f5f5fff5";
    for (let i = 0; i < count; i++) {
      const start = left + i * (width + gap);
      ctx.fillStyle = "#1a1a1fe6";
      ctx.fillRect(start, resourceY, width, resourceHeight);
      ctx.fillStyle = color;
      ctx.fillRect(
        start,
        resourceY,
        width *
          (count === 1
            ? Math.min(1, value / max)
            : Number(i < Math.round(value))),
        resourceHeight,
      );
    }
  }
  ctx.restore();
}
