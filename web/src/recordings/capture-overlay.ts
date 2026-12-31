import type { Frame } from "../battle/frame";
import { battleTime, nexusResultDelay, tickMs } from "../battle/time";
import { casterSkill, formSkill, kaynFace, kaynForms, kaynImages, kaynNotice, kaynProgress } from "../cards/kayn";
import { cardArt } from "../cards/card-art";
import { activeSlots, handSkill } from "../cards/deck";
import { dealDuration, goldSteps, handChange } from "../match/hand-motion";
import type { Card, Match, Result } from "../platform/api";

const coinURL = "/play/media/battle/coin.svg";
const progress = (elapsed: number, duration: number) => Math.max(0, Math.min(1, elapsed / duration));

function drawResult(ctx: CanvasRenderingContext2D, result: Result, me: number, elapsed: number) {
  const draw = result.winner === null, win = result.winner === me;
  const tint = draw ? "#b8dbe2" : win ? "#ffdd83" : "#f0aa94";
  const reveal = 1 - (1 - progress(elapsed, 620)) ** 3;
  const length = 132 * (1 - (1 - progress(elapsed - 80, 540)) ** 2);
  ctx.globalAlpha = reveal;
  const shade = ctx.createLinearGradient(-350, 0, 350, 0);
  shade.addColorStop(0, "#06182600");
  shade.addColorStop(.3, "#061826ed");
  shade.addColorStop(.7, "#061826ed");
  shade.addColorStop(1, "#06182600");
  ctx.fillStyle = shade;
  ctx.fillRect(-350, -57, 700, 114);
  ctx.fillStyle = tint;
  ctx.shadowColor = tint;
  ctx.shadowBlur = 9 * (1 - reveal);
  for (const sign of [-1, 1]) {
    ctx.fillRect(82 * sign, -1, sign * length, 2);
    ctx.save();
    ctx.translate(sign * (82 + length), 0);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-3, -3, 6, 6);
    ctx.restore();
  }
  ctx.font = 'bold 54px "Songti SC", serif';
  ctx.textBaseline = "middle";
  ctx.fillText(draw ? "平局" : win ? "胜利" : "战败", 0, (1 - reveal) * (draw ? 0 : win ? 22 : -18));
}

// Video has its own canvas rather than the interactive DOM. Keep a separate
// history for each recording and move only with the sampled battle clock.
export function createCaptureOverlay(
  ctx: CanvasRenderingContext2D,
  match: Match,
  cards: Map<string, Card>,
  image: (src: string) => HTMLImageElement | undefined,
  hud: boolean,
) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const arrivals: number[] = [];
  const cells: { start: number; duration: number }[] = [];
  let previous: Frame | undefined;
  let now = 0, dealt = -Infinity, paid = -Infinity, ended = -Infinity, gain = false;
  if (hud) image(coinURL);
  if (hud && match.deck.cards.includes("kayn")) kaynImages.forEach(image);

  function advance(frame: Frame, visualTick: number) {
    const change = previous ? handChange(previous, frame) : "reset";
    const reset = change === "reset" || document.hidden;
    // Pausing the final destruction sequence returns the clock to the last
    // authority tick. Hold the visible reveal until playback or a seek.
    now = Math.max(!reset && previous?.result && frame.result ? now : 0, visualTick * tickMs);
    if (reset || !previous) ended = -Infinity;
    else if (frame.result && !previous.result)
      ended = (frame.result.tick + (frame.result.reason === "Nexus" ? nexusResultDelay : 0)) * tickMs;
    if (reset || !previous || reduced.matches) {
      arrivals.length = cells.length = 0;
      dealt = paid = -Infinity;
    } else {
      if (typeof change === "number") arrivals[change] = dealt = now;
      if (frame.gold !== previous.gold) {
        paid = now;
        gain = frame.gold > previous.gold;
        for (const { index, delay, duration } of goldSteps(previous.gold, frame.gold))
          cells[index] = { start: now + delay, duration };
      }
    }
    previous = frame;
  }

  function face(frame: Frame, id: string, cost: number | undefined, x: number, y: number, size: number, angle = 0, slot?: number) {
    const mirror = id === "mirror" && frame.lastCard;
    const card = cards.get(mirror || id);
    if (!card) return;
    const w = 66 + 58 * size, h = 72 + 36 * size, badge = 24 + 8 * size;
    const form = slot === undefined ? frame.nextForm : frame.handForms?.[slot];
    const variant = card.id === "kayn" ? kaynFace(form) : undefined;
    const portrait = image(variant?.image ?? cardArt(card, true)), coin = image(coinURL);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.translate(-w / 2, -h / 2);
    ctx.fillStyle = "#06141d";
    ctx.fillRect(0, 0, w, h);
    if (portrait) {
      const scale = Math.max(w / portrait.naturalWidth, h / portrait.naturalHeight);
      const sw = w / scale, sh = h / scale;
      ctx.save();
      if (size === 1 && frame.gold < (cost ?? 0)) ctx.globalAlpha *= .55;
      ctx.drawImage(portrait, (portrait.naturalWidth - sw) / 2, (portrait.naturalHeight - sh) / 2, sw, sh, 0, 0, w, h);
      ctx.restore();
    }
    ctx.fillStyle = "#06141def";
    ctx.fillRect(0, h - 21 - 5 * size, w, 21 + 5 * size);
    ctx.strokeStyle = "#dbbd85";
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, w, h);
    ctx.fillStyle = "#fff5dc";
    ctx.font = "bold " + (13 + size * 4) + "px sans-serif";
    ctx.fillText((mirror ? "镜·" : "") + (variant ?? card).name, w / 2, h - 7, w - 6);
    if (coin) ctx.drawImage(coin, 1, 1, badge, badge);
    if (size > 0) {
      const skill = formSkill(handSkill(match.deck, id, card), form);
      const icon = skill?.image && image(skill.image);
      const side = 30 * size;
      if (icon) skillIcon(icon, w - 3 - side / 2, 3 + side / 2, side);
      const progress = kaynProgress(frame, id);
      if (progress) {
        ctx.save();
        const alpha = ctx.globalAlpha * size;
        for (const [i, f] of kaynForms.entries()) {
          const x = i ? w - 16 : 3, top = badge + 2, bottom = h - 27;
          const step = (bottom - top - 4) / f.limit;
          ctx.globalAlpha = alpha;
          ctx.fillStyle = "#07111b";
          ctx.fillRect(x, top, 13, bottom - top);
          ctx.fillStyle = f.color;
          for (let j = 0; j < f.limit; j++) {
            ctx.globalAlpha = alpha * (j < progress[f.count] ? 1 : .26);
            ctx.fillRect(x + 3, bottom - 2 - (j + 1) * step, 7, Math.max(1, step - 1.75));
          }
        }
        ctx.restore();
      }
    }
    ctx.fillStyle = coin ? "#382514" : "#fff5dc";
    ctx.fillText(cost === undefined || cost === 99 ? "?" : String(cost), 1 + badge / 2, badge * .72);
    ctx.restore();
  }

  function skillIcon(icon: HTMLImageElement, x: number, y: number, side: number) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, side / 2, 0, 2 * Math.PI);
    ctx.clip();
    ctx.drawImage(icon, x - side / 2, y - side / 2, side, side);
    ctx.restore();
  }

  function drawTray(frame: Frame) {
    ctx.fillStyle = "#0b2028f5";
    ctx.fillRect(0, 0, 720, 160);
    ctx.fillStyle = "#e0bd83";
    ctx.fillRect(0, 0, 720, 3);
    ctx.font = "bold 13px sans-serif";
    ctx.fillText("下一张", 88, 25);
    ctx.save();
    ctx.globalAlpha = progress(now - dealt - 55, 150);
    face(frame, frame.next, frame.nextCost, 88, 71, 0);
    ctx.restore();
    for (const [slot, id] of match.deck.cards.slice(0, activeSlots).entries()) {
      const c = cards.get(frame.activeCards?.[slot] ?? id);
      const skill = casterSkill(frame, slot, c?.skills.find(s => s.id === match.deck.skills[c.id]));
      const icon = skill?.image && image(skill.image);
      const x = slot ? 694 : 26;
      if (!icon && !frame.active[slot]?.uses) {
        ctx.save();
        ctx.translate(x, 65);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-4, -4, 8, 8);
        ctx.strokeStyle = "#a68450";
        ctx.strokeRect(-9, -9, 18, 18);
        ctx.restore();
        continue;
      }
      if (icon) skillIcon(icon, x, 51, 40);
      ctx.font = "bold 18px sans-serif";
      ctx.fillText(String(frame.active[slot]?.uses ?? 0), x, 92);
    }
    // Draw flying cards last so they pass over neighbouring slots.
    const slots = frame.hand.map((id, i) => {
      const distance = 117 + i * 134;
      const t = progress(now - (arrivals[i] ?? -Infinity), dealDuration(distance, 124));
      const arc = Math.sin(Math.PI * t) * Math.min(48, distance * .24);
      return { id, i, t, x: 88 + distance * (1 - (1 - t) ** 1.4), y: 71 - 6 * t - arc };
    });
    for (const { id, i, t, x, y } of slots.sort((a, b) => b.t - a.t))
      face(frame, id, frame.costs[i], x, y, t, -.1 * Math.sin(2 * Math.PI * t), i);

    const notice = kaynNotice(frame, now / tickMs);
    if (notice) {
      ctx.fillStyle = "#051621ee";
      ctx.fillRect(226, -89, 268, 34);
      ctx.fillStyle = notice.color;
      ctx.font = "bold 19px sans-serif";
      ctx.fillText(notice.text, 360, -65);
    }

    const coin = image(coinURL);
    const flip = gain ? progress(now - paid, 370) : 1;
    const width = 26 * Math.max(.12, Math.abs(Math.cos(2 * Math.PI * flip)));
    if (coin) ctx.drawImage(coin, 68 - width / 2, 122 - 5 * Math.sin(Math.PI * flip), width, 26);
    ctx.fillStyle = "#ffedb7";
    const pulse = Math.sin(Math.PI * progress(now - paid, 270));
    ctx.font = "bold " + (18 + pulse * (gain ? 4 : -2)) + "px sans-serif";
    ctx.fillText(frame.gold + " / 10", 115, 142, 64);
    for (let i = 0; i < 10; i++) {
      const cell = cells[i], x = 154 + i * 51;
      const t = cell ? progress(now - cell.start, cell.duration) : 1;
      const lit = i < frame.gold;
      ctx.fillStyle = "#213b42";
      ctx.fillRect(x, 127, 48, 14);
      if ((!lit && t === 1) || (lit && cell && cell.start > now)) continue;
      const h = lit ? 14 + 6 * Math.sin(Math.PI * t) : 14 * (1 - t);
      ctx.fillStyle = !lit ? "#c98c46" : t < 1 ? "#fff1a4" : "#e9b65d";
      ctx.fillRect(x, 134 - h / 2, 48, h);
    }
  }

  return (frame: Frame, visualTick: number, unit: number, cy: number) => {
    advance(frame, visualTick);
    const { width, height } = ctx.canvas;
    ctx.save();
    ctx.textAlign = "center";
    if (hud) {
      ctx.save();
      ctx.translate(width / 2 - 360 * unit, height - 160 * unit);
      ctx.scale(unit, unit);
      drawTray(frame);
      ctx.restore();
      const clockX = frame.map.id === "lowtide-dock" ? width - 64 * unit : width / 2;
      ctx.fillStyle = "#10212bdd";
      ctx.fillRect(clockX - 54 * unit, 8 * unit, 108 * unit, 42 * unit);
      ctx.font = "bold " + Math.max(15, 30 * unit) + "px monospace";
      ctx.fillStyle = "white";
      ctx.fillText(battleTime(frame.remaining), clockX, 39 * unit);
    }
    if (frame.result && now >= ended) {
      ctx.translate(width / 2, cy);
      ctx.scale(unit, unit);
      drawResult(ctx, frame.result, match.me, reduced.matches ? Infinity : now - ended);
    }
    ctx.restore();
  };
}
