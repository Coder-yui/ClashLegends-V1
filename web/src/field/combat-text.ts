import type { Frame } from "../battle/frame";
import type { BattleEvent } from "../battle/presentation";
import { bodyHudVisible } from "../battle/status-effects.ts";
import { ticksAt } from "../battle/time.ts";
import type { BattleModels } from "../models";

const styles = {
  slowImmunity: { label: "减速免疫", ink: "#b0eeff" },
  controlImmunity: { label: "控制免疫", ink: "#ebd4ff" },
  dodge: { label: "闪避", ink: "#fffdf0" },
  unstoppable: { label: "不可阻挡", ink: "#ffe099" },
  missed: { label: "未命中", ink: "#ffbf9b" },
};
export type CombatTextKind = keyof typeof styles;
export const combatTextOptions = Object.entries(styles).map(
  ([key, style]): [string, string] => [key, style.label],
);

export function isCombatText(key: string): key is CombatTextKind {
  return Object.hasOwn(styles, key);
}

// Blind consumes one release on the attacker. Resistance belongs to the recipient.
// No lookup of current status: the last blind charge is already gone in this frame.
function combatTextFor({kind, data}: BattleEvent["fact"]) {
  if (kind === "missed") {
    const { source } = data as { source: number };
    return { owner: source, kind: "missed" as const };
  }
  if (kind === "resisted") {
    const { target, resistance } = data as { target: number; resistance: string };
    if (resistance !== "missed" && isCombatText(resistance)) {
      return { owner: target, kind: resistance };
    }
  }
}

// The host retains 16 ticks of text for a replay seek or a reconnect.
export const combatTextSeconds = .8;
const lifetime = ticksAt(combatTextSeconds);

export function drawCombatText(ctx: CanvasRenderingContext2D, kind: CombatTextKind,
  age: number, x: number, y: number, projection: number, reduced: boolean) {
  if (age < 0 || age >= lifetime) return;
  const scale = reduced ? 1 : 1 + .1 * Math.max(0, 1 - age / 3) ** 2;
  const fade = Math.min(1, (lifetime - age) / 6);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale / projection);
  ctx.globalAlpha *= fade * fade * (3 - 2 * fade);
  ctx.font = "bold 18px system-ui";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#10121e";
  const { label, ink } = styles[kind];
  ctx.fillStyle = ink;
  ctx.strokeText(label, 0, 0);
  ctx.fillText(label, 0, 0);
  ctx.restore();
}

export function drawCombatNotices(ctx: CanvasRenderingContext2D, frame: Frame, me: number,
  tick: number, reduced: boolean, models?: BattleModels) {
  if (!frame.impactTails) return;
  // Tails are in event order. One slot per body prevents overlapping labels
  // without losing individual dodge counts or applying a miss to every victim.
  let active: Map<number, { kind: CombatTextKind; age: number }> | undefined;
  for (const event of frame.impactTails) {
    const age = tick - event.tick;
    if (age < 0 || age >= lifetime) continue;
    const text = combatTextFor(event.fact);
    if (text) (active ??= new Map()).set(text.owner, { kind: text.kind, age });
  }
  if (!active) return;
  const { width, height, projection } = frame.map;
  for (const u of frame.units) {
    const notice = active.get(u.id);
    if (!notice || u.hp <= 0 || !bodyHudVisible(u, tick)) continue;
    const point = models?.bodyCenter(u.id, frame.map);
    if (!point && models?.bars.has(u.id)) continue; // Model intentionally hidden.
    drawCombatText(ctx, notice.kind, notice.age, point?.x ?? (me ? width - u.x : u.x),
      point?.y ?? (me ? height - u.y : u.y), projection, reduced);
  }
}
