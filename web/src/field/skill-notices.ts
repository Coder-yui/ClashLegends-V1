import type { Frame } from "../battle/frame";
import { viewTeam } from "../battle/projection";
import { ticksAt } from "../battle/time";
import { healthColors } from "../models/health-bars";
import type { Card, Skill } from "../platform/api";

// The host retains each confirmed use for 24 ticks. Sampling the same clock
// keeps a paused or restored frame at the correct point in the rise.
const lifetime = ticksAt(1.2);

export function skillNotices(cards: readonly Card[]) {
  const skills = new Map<string, Skill>();
  const images = new Map<string, HTMLImageElement>();
  for (const card of cards) for (const skill of card.skills) skills.set(skill.id, skill);

  // Start loading as soon as the server reveals a use, before the render
  // clock reaches that snapshot. No opponent loadout is needed.
  function prepare(frame: Frame) {
    for (const [, , id] of frame.skillUses ?? []) {
      const url = skills.get(id)?.image;
      if (!url || images.has(url)) continue;
      const image = new Image();
      image.src = url;
      images.set(url, image);
    }
  }

  function draw(ctx: CanvasRenderingContext2D, frame: Frame, viewer: number, tick: number) {
    if (!frame.skillUses?.length) return;
    const { width, height, projection } = frame.map;
    for (const nexus of frame.units) {
      if (nexus.kind !== "nexus") continue;
      const uses = frame.skillUses.filter(([start, team, id]) =>
        team === nexus.team && start <= tick && tick < start + lifetime && skills.has(id));
      if (!uses.length) continue;
      const side = viewTeam(nexus.team, viewer);
      const spacing = Math.min(72, (width - 80) / uses.length);
      ctx.save();
      ctx.translate(viewer ? width - nexus.x : nexus.x, viewer ? height - nexus.y : nexus.y);
      ctx.scale(1, 1 / projection);
      for (const [i, [start, , id]] of uses.entries()) {
        const skill = skills.get(id)!;
        const image = skill.image && images.get(skill.image);
        const progress = (tick - start) / lifetime;
        const rise = 1 - (1 - progress) ** 2;
        // The far crystal's health bar sits 80 HUD pixels above its origin.
        const y = 15 - (side === 0 ? 102 : 52) * rise;
        const size = Math.min(1, spacing / 72) * (.72 + .28 * Math.min(1, progress * 7));
        ctx.save();
        ctx.translate((i - (uses.length - 1) / 2) * spacing, y);
        ctx.scale(size, size);
        ctx.globalAlpha *= Math.min(1, (1 - progress) * 4);
        ctx.beginPath();
        ctx.arc(0, 0, 29, 0, 2 * Math.PI);
        ctx.fillStyle = "#0d1522";
        ctx.shadowColor = "#000b";
        ctx.shadowBlur = 6;
        ctx.shadowOffsetY = 3;
        ctx.fill();
        ctx.shadowColor = "transparent";
        ctx.strokeStyle = "#0d1522";
        ctx.lineWidth = 9;
        ctx.stroke();
        ctx.strokeStyle = healthColors[side].normal;
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, 25, 0, 2 * Math.PI);
        ctx.clip();
        if (image && image.naturalWidth) ctx.drawImage(image, -25, -25, 50, 50);
        else {
          ctx.fillStyle = "white";
          ctx.font = "bold 24px system-ui";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(skill.name.slice(0, 1), 0, 0);
        }
        ctx.restore();
      }
      ctx.restore();
    }
  }
  return { prepare, draw };
}
