import type { Skill } from "../platform/api";

export type ReadySkill = { caster: number; skill: Skill; highlighted: boolean };
export type SkillMark = {
  skill: Skill; image?: HTMLImageElement; highlighted: boolean; progress: number;
};

export function skillIcons() {
  const images = new Map<string, HTMLImageElement>();
  return (skill?: Skill) => {
    const url = skill?.image;
    if (!url) return;
    let image = images.get(url);
    if (!image) {
      image = new Image();
      image.src = url;
      images.set(url, image);
    }
    return image;
  };
}

export const skillMarkProgress = (ms: number) => Math.min(1, ms / 320);

// Match the active button. Only a newly available skill (or a new wearer)
// plays the short glint. Hover and repeated snapshots keep its original time.
export function readySkillMarks(icon: (skill: Skill) => HTMLImageElement | undefined) {
  const marks = new Map<number, SkillMark & { start: number }>();
  return (ready: readonly ReadySkill[] | undefined, now: number, reduced: boolean) => {
    for (const id of marks.keys())
      if (!ready?.some(mark => mark.caster === id)) marks.delete(id);
    for (const { caster, skill, highlighted } of ready ?? []) {
      let mark = marks.get(caster);
      if (mark?.skill.id !== skill.id) {
        mark = { skill, image: icon(skill), start: now, highlighted, progress: 0 };
        marks.set(caster, mark);
      }
      mark.highlighted = highlighted;
      mark.progress = reduced ? 1 : skillMarkProgress(now - mark.start);
    }
    return marks;
  };
}

export function drawSkillMark(ctx: CanvasRenderingContext2D, right: number, mark: SkillMark) {
  const { image, skill, highlighted, progress } = mark;
  const shine = progress < 1 ? Math.sin(Math.PI * progress) : 0;
  const scale = 1 + .14 * shine - .14 * (1 - progress) ** 4;
  const rim = highlighted ? "#9ee6ff" : "#ffda7b";
  ctx.save();
  ctx.translate(right + 14, 3);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.arc(0, 0, 11, 0, Math.PI * 2);
  ctx.fillStyle = "#18171c";
  ctx.shadowColor = highlighted ? "#7beaff" : "#ffc34f";
  ctx.shadowBlur = highlighted ? 9 : 3 + 6 * shine;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.beginPath();
  ctx.arc(0, 0, 9.6, 0, Math.PI * 2);
  ctx.strokeStyle = rim;
  ctx.lineWidth = highlighted ? 2.1 : 1.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 8.4, 0, Math.PI * 2);
  ctx.clip();
  if (image?.naturalWidth) ctx.drawImage(image, -8.5, -8.5, 17, 17);
  else {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "white";
    ctx.font = "bold 12px system-ui";
    ctx.fillText(skill.name.slice(0, 1), 0, 0);
  }
  if (highlighted || shine) {
    ctx.fillStyle = highlighted ? "#cefbff" : "#fff6ce";
    ctx.globalAlpha *= highlighted ? .22 : .38 * shine;
    ctx.fillRect(-9, -9, 18, 18);
  }
  ctx.restore();
}
