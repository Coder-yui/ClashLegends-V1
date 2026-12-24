import type { CSSProperties } from "react";
import type { Card, Skill } from "../platform/api";
import type { activeSkillState } from "./active-skill";

function resourceRing(value: number, max: number, fullColor: string) {
  const fill = value >= max ? fullColor : "#f5f5fff5";
  const dark = "#171c29";
  if (Number.isInteger(max) && max >= 2 && max <= 10) {
    const step = 360 / max,
      gap = Math.min((0.1 * 180) / Math.PI, step * 0.24) / 2;
    const stops = Array.from({ length: max }, (_, i) => {
      const color = i < Math.round(value) ? fill : dark;
      return `transparent ${i * step}deg ${i * step + gap}deg, ${color} ${i * step + gap}deg ${(i + 1) * step - gap}deg, transparent ${(i + 1) * step - gap}deg ${(i + 1) * step}deg`;
    });
    return `conic-gradient(${stops.join(",")})`;
  }
  const charge = Math.min(100, Math.max(0, (100 * value) / max));
  return `conic-gradient(${fill} ${charge}%, ${dark} ${charge}%)`;
}

export function ActiveSkillButton({
  state,
  onHighlight,
  onCast,
  fullColor = "#f5f5fff5",
}: {
  state: ReturnType<typeof activeSkillState>;
  onHighlight: (highlight: boolean) => void;
  onCast: () => void;
  fullColor?: string;
}) {
  const { active, button, card, skill, cost, energy, charging, locked,
    remaining, poor, pending, disabled } = state;
  const cooldown = (Math.ceil(remaining / 2) / 10).toFixed(1);
  const completed =
    1 - Math.min(1, remaining / Math.max(1, button?.cooldownTotal ?? 1));
  const uses =
    active?.uses === 255 ? "∞" : button?.freeRecast ? 1 : (active?.uses ?? 0);
  const name = skill?.name ?? card.name;
  const status = !active?.uses
    ? "待部署"
    : pending
      ? "等待确认"
      : charging
        ? "技能资源不足"
        : locked
          ? "当前无法起手"
          : remaining
            ? "冷却 " + cooldown + " 秒"
            : poor
              ? "金币不足"
              : "可用";
  return (
    <button
      className={!active?.uses ? "skill-dormant" : ""}
      data-caster={card.name}
      data-awaiting={!active}
      aria-label={name + " · " + status}
      title={[
        name,
        skill?.description,
        `消耗 ${cost} 金币 · 剩余 ${uses} 次`,
        status,
      ]
        .filter(Boolean)
        .join("\n")}
      disabled={disabled}
      onPointerEnter={e => { if (e.pointerType === "mouse") onHighlight(true); }}
      onPointerLeave={() => onHighlight(false)}
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) onHighlight(true); }}
      onBlur={() => onHighlight(false)}
      onClick={onCast}
    >
      <span
        className="skill-icon"
        data-tint={locked ? "locked" : poor ? "poor" : undefined}
      >
        {skill?.image ? (
          <img src={skill.image} alt="" />
        ) : !remaining && !pending ? (
          name.slice(0, 1)
        ) : (
          ""
        )}
        {button && remaining > 0 && (
          <i
            className="skill-sweep"
            style={{ "--complete": completed * 100 + "%" } as CSSProperties}
          />
        )}
      </span>
      {remaining > 0 && <strong className="skill-cooldown">{cooldown}</strong>}
      <small className={"coin-cost" + (poor ? " poor" : "")}>{cost}</small>
      <b className="skill-uses">{uses}</b>
      {locked && (
        <span className="skill-lock" aria-hidden="true">
          <i />
        </span>
      )}
      {pending && <span className="skill-pending">…</span>}
      {energy && energy[1] > 0 && (
        <span
          className="battle-resource"
          aria-label={`技能资源 ${energy[0]} / ${energy[1]}`}
          style={{ background: resourceRing(energy[0], energy[1], fullColor) }}
        />
      )}
    </button>
  );
}

// This button only changes a local selection. The play command buys both parts.
export function SpellSkillButton({
  card, skill, slot, cost, total, gold, ready, armed, onToggle,
}: {
  card: Card; skill: Skill; slot: number; cost: number; total: number;
  gold: number; ready: boolean; armed: boolean; onToggle: () => void;
}) {
  const title = card.name + " · " + skill.name;
  const status = armed ? "再按取消" : "选择技能";
  return (
    <button
      className="spell-skill"
      data-hand={slot}
      aria-pressed={armed}
      aria-label={title + " · " + status + " · 出牌共 " + total + " 金币"}
      title={[title, skill.description, "技能加 " + cost + " 金币，出牌共 " + total + " 金币", status].join("\n")}
      disabled={!ready}
      onClick={onToggle}
    >
      <span className="skill-icon" data-tint={gold < total ? "poor" : undefined}>
        {skill.image ? <img src={skill.image} alt="" /> : skill.name.slice(0, 1)}
      </span>
      <small className={"coin-cost" + (gold < total ? " poor" : "")}>+{cost}</small>
      <b className="skill-uses" aria-hidden="true">{armed ? "✓" : slot + 1}</b>
    </button>
  );
}
