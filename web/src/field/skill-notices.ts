import type { Frame } from "../battle/frame";
import { viewTeam } from "../battle/projection";
import { ticksAt } from "../battle/time";
import { healthColors } from "../models/health-bars";
import type { Card, Skill } from "../platform/api";

// The host retains each confirmed use for 24 ticks. Sample only the battle
// clock, including during a pause, replay seek or restored snapshot.
const lifetime = ticksAt(1.2);
const radius = 28;
// The idle gem sits 29 HUD units above the ground. Keep the launch point
// fixed even while the model is spawning or hovering.
const crystalCenter = -29;
const riseDistance = [76, 9]; // Leave the far health bar (y = -89…-71) clear.
const tones = [
  { rim: healthColors[0].normal, light: "#9cf7ff" },
  { rim: healthColors[1].normal, light: "#ffcf94" },
];

function smooth(t: number) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function spark(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + .28 * r, y - .25 * r);
  ctx.lineTo(x + .8 * r, y);
  ctx.lineTo(x + .28 * r, y + .25 * r);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - .28 * r, y + .25 * r);
  ctx.lineTo(x - .8 * r, y);
  ctx.lineTo(x - .28 * r, y - .25 * r);
  ctx.fill();
}

// The light comes out of the gem and tapers off behind the rising badge.
function launch(ctx: CanvasRenderingContext2D, side: number, dx: number, lift: number, t: number) {
  const { light, rim } = tones[side];
  const fade = 1 - smooth(t / .7);
  const spread = smooth(t / .48);
  ctx.save();
  ctx.globalAlpha *= fade;
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 46);
  glow.addColorStop(0, "#fffde0");
  glow.addColorStop(.38, light + "b0");
  glow.addColorStop(1, rim + "00");
  ctx.fillStyle = glow;
  ctx.fillRect(-46, -46, 92, 92);
  ctx.fillStyle = "#fff9d7";
  ctx.shadowColor = light;
  ctx.shadowBlur = 4;
  for (const sign of [-1, 1])
    spark(ctx, dx + sign * (21 + 28 * spread), (15 - sign * 12) - 37 * spread, 4.5);
  if (lift > radius) {
    const beam = ctx.createLinearGradient(0, -lift, 0, 0);
    beam.addColorStop(0, rim + "00");
    beam.addColorStop(.46, light);
    beam.addColorStop(1, "#ffffff00");
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(dx - 15, -lift);
    ctx.quadraticCurveTo(dx * .4 - 2, -lift * .55, 0, 5);
    ctx.quadraticCurveTo(dx * .4 + 2, -lift * .55, dx + 15, -lift);
    ctx.fill();
  }
  ctx.restore();
}

function drawBadge(ctx: CanvasRenderingContext2D, skill: Skill, image: HTMLImageElement | undefined,
  side: number, progress: number, reduced: boolean, room: number) {
  const { rim, light } = tones[side];
  // One fine enamel rim around a full-bleed icon. The shadow separates the
  // image from bright terrain without eating into the skill artwork.
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, radius + 2, 0, 2 * Math.PI);
  ctx.fillStyle = "#081320";
  ctx.shadowColor = "#020b19d9";
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 3;
  ctx.fill();
  // Two short gold facets open under the rim. Retract them when another
  // icon is occupying the adjacent slot.
  const spread = room * (reduced ? 1 : smooth((progress - .05) / .18));
  const facets = ctx.createLinearGradient(0, -5, 0, 26);
  facets.addColorStop(0, "#fff7cf");
  facets.addColorStop(.42, "#c4974c");
  facets.addColorStop(.62, "#ffecab");
  facets.addColorStop(1, "#855528");
  ctx.fillStyle = facets;
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = "#271c19";
  ctx.beginPath();
  for (const sign of [-1, 1]) {
    ctx.moveTo(sign * 29, 3);
    ctx.lineTo(sign * (30 + 12 * spread), -5);
    ctx.quadraticCurveTo(sign * (30 + 7 * spread), 14, sign * 18, 24);
    ctx.quadraticCurveTo(sign * 28, 15, sign * 29, 3);
  }
  ctx.moveTo(-6, 29);
  ctx.lineTo(0, 36);
  ctx.lineTo(6, 29);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, 2 * Math.PI);
  ctx.clip();
  if (image?.naturalWidth) ctx.drawImage(image, -radius, -radius, 2 * radius, 2 * radius);
  else {
    ctx.fillStyle = "white";
    ctx.font = "bold 24px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(skill.name.slice(0, 1), 0, 0);
  }
  ctx.restore();

  const edge = ctx.createLinearGradient(-9, -radius, 9, radius);
  edge.addColorStop(0, light);
  edge.addColorStop(.38, rim);
  edge.addColorStop(.78, rim);
  edge.addColorStop(1, light);
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2;
  ctx.stroke();
  if (reduced) return;

  // A single reflected glint travels along the upper edge as the icon settles.
  const t = smooth((progress - .04) / .46);
  if (t > 0 && t < 1) {
    const angle = Math.PI * (1.13 + .68 * t);
    ctx.fillStyle = "#fffbe0";
    ctx.shadowColor = light;
    ctx.shadowBlur = 4;
    spark(ctx, Math.cos(angle) * radius, Math.sin(angle) * radius, 6 * Math.sin(Math.PI * t));
  }
}

export function skillNotices(cards: readonly Card[]) {
  const skills = new Map<string, Skill>();
  const images = new Map<string, HTMLImageElement>();
  for (const card of cards) for (const skill of card.skills) skills.set(skill.id, skill);

  // Only load icons the host has revealed. The opponent's deck stays private.
  function prepare(frame: Frame) {
    for (const [, , id] of frame.skillUses ?? []) {
      const url = skills.get(id)?.image;
      if (!url || images.has(url)) continue;
      const image = new Image();
      image.src = url;
      images.set(url, image);
    }
  }

  function draw(ctx: CanvasRenderingContext2D, frame: Frame, viewer: number, tick: number, reduced = false) {
    if (!frame.skillUses?.length) return;
    const { width, height, projection } = frame.map;
    for (const nexus of frame.units) {
      if (nexus.kind !== "nexus") continue;
      const uses = frame.skillUses.filter(([start, team, id]) =>
        team === nexus.team && start <= tick && tick < start + lifetime && skills.has(id));
      if (!uses.length) continue;
      const side = viewTeam(nexus.team, viewer);
      const spacing = Math.min(74, (width - 72) / uses.length);
      const times = uses.map(([start]) => (tick - start) / lifetime);
      const weights = times.map(t => reduced ? 1 : smooth(t / .17) * smooth((1 - t) / .16));
      const total = weights.reduce((a, b) => a + b, 0);
      let left = -total / 2;
      ctx.save();
      ctx.translate(viewer ? width - nexus.x : nexus.x, viewer ? height - nexus.y : nexus.y);
      ctx.scale(1, 1 / projection);
      ctx.translate(0, crystalCenter);
      for (const [i, [, , id]] of uses.entries()) {
        const skill = skills.get(id)!;
        const image = skill.image ? images.get(skill.image) : undefined;
        const t = times[i];
        const rise = reduced ? 1 : 1 - (1 - t) ** 3;
        const lift = riseDistance[side] * rise;
        // Fan simultaneous uses out from one point. An expiring neighbour
        // releases its space gradually, so the remaining icon never jumps.
        const dx = (left + weights[i] / 2) * spacing * (reduced ? 1 : smooth(t / .14));
        left += weights[i];
        const pop = reduced ? 1 : .48 + .58 * smooth(t / .15) - .06 * smooth((t - .15) / .12);
        const size = Math.min(1, spacing / 74) * pop;
        ctx.save();
        ctx.globalAlpha *= smooth((1 - t) / .24);
        if (!reduced && t < .7) launch(ctx, side, dx, lift, t);
        ctx.translate(dx, -lift);
        ctx.scale(size, size);
        drawBadge(ctx, skill, image, side, t, reduced, 1 - Math.min(1, total - weights[i]));
        ctx.restore();
      }
      ctx.restore();
    }
  }
  return { prepare, draw };
}
