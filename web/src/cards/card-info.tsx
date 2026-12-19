import type { CSSProperties, ReactNode } from "react";
import type { Card } from "../platform/api";
import { Choice, Modal } from "../controls";
import { cardArt } from "./card-art";
import metadata from "../preparation-data.json" with { type: "json" };

type Section = { title: string; attributes: { name: string; value: string }[] };
interface CardInfo {
  color: string;
  type: string;
  air: boolean;
  brief: string;
  portrait?: string;
  activeDescription?: string;
  sections: Section[];
  passives: { name: string; description: string; attackTiming?: string }[];
  skills: {
    id: string;
    cost: number;
    costByUse: number[];
    group: boolean;
    cooldown: number;
    uses: number;
    unlimited: boolean;
    description: string;
    attackTiming?: string;
  }[];
}
const info: Record<string, CardInfo> = metadata;
export const cardFilters = [
  ["all", "全部"],
  ["ground", "地面"],
  ["air", "空军"],
  ["building", "建筑"],
  ["spell", "法术"],
] as const;
export function cardCategory(card: Pick<Card, "id" | "type">) {
  if (card.type === "unit") return info[card.id]?.air ? "air" : "ground";
  return card.type;
}
export function Face({
  card,
  rune = false,
  empty,
  preview,
}: {
  card?: Card;
  rune?: boolean;
  empty?: number;
  preview?: string;
}) {
  return card ? (
    <>
      <img
        className="prep-art"
        src={preview || cardArt(card, true) || undefined}
        loading="lazy"
        alt=""
      />
      <span className="prep-coin">
        {card.id === "mirror" ? "?" : card.cost}
      </span>
      {rune && (
        <img className="prep-rune" src="/play/media/battle/rune.webp" alt="" />
      )}
      <b className="prep-card-name">{card.name}</b>
    </>
  ) : (
    <span className="prep-empty">
      {empty}
      <small>选择卡牌</small>
    </span>
  );
}
export function cardStyle(card?: Card): CSSProperties {
  return { "--edge": card ? info[card.id]?.color : undefined } as CSSProperties;
}
export function CardDetails({
  card,
  selected,
  choose,
  close,
  backLabel = "返回备战",
}: {
  card: Card;
  selected: string;
  choose: (s: string) => void;
  close: () => void;
  backLabel?: string;
}) {
  return (
    <Modal title={card.name} onClose={close}>
      <CardInformation card={card} selected={selected} choose={choose}>
        <button className="prep-tool" onClick={close}>
          {backLabel}
        </button>
      </CardInformation>
    </Modal>
  );
}

export function CardInformation({
  card,
  selected,
  choose,
  children,
}: {
  card: Card;
  selected: string;
  choose: (s: string) => void;
  children?: ReactNode;
}) {
  const data = info[card.id];
  const sections = data?.sections ?? [];
  const index = Math.max(
    0,
    card.skills.findIndex((s) => s.id === selected),
  );
  const skill = card.skills[index],
    rule = data?.skills.find((s) => s.id === skill?.id);
  return (
    <div className="prep-detail">
      <div className="prep-identity">
        <div className="prep-card" style={cardStyle(card)}>
          <Face card={card} />
        </div>
        <div>
          <h3>{card.name}</h3>
          <span>
            {data?.type ?? card.type}　·　
            {card.costLabel ?? card.cost + " 费"}
          </span>
        </div>
        <button className="prep-skin" disabled aria-label="皮肤：原皮">
          原皮
        </button>
      </div>
      <p>{data?.brief || card.description}</p>
      {sections.map((s, i) => (
        <section key={i}>
          <h4>{s.title}</h4>
          <dl>
            {s.attributes.map((a, j) => (
              <div
                key={j}
                className={
                  a.name === "前摇 / 后摇" ? "prep-attack-timing" : undefined
                }
              >
                <dt>{a.name}</dt>
                <dd>{a.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {sections.some((s) =>
        s.attributes.some((a) => a.name === "前摇 / 后摇"),
      ) && (
        <p className="prep-timing-note">
          前摇从起手算到近战命中或远程发弹，后摇从出手算到下一击起手。表中为基础攻速下连续攻击的估算值，实战按
          0.05 秒一步结算。
        </p>
      )}
      {!!data?.passives.length && (
        <section>
          <h4>被动</h4>
          {data.passives.map((p, i) => (
            <p key={i}>
              <b>{p.name}</b>　{p.description}
              {p.attackTiming && (
                <span className="prep-skill-timing">{p.attackTiming}</span>
              )}
            </p>
          ))}
        </section>
      )}
      <section>
        <h4>主动</h4>
        {skill ? (
          <>
            <div className="prep-options">
              {skill.image && <img src={skill.image} alt="" />}
              <Choice
                label="主动技能"
                items={card.skills}
                value={skill.id}
                onChange={choose}
                compact
              />
            </div>
            {card.type === "spell" ? (
              <small>
                主动槽法术可直接使用。先选技能再出牌，额外消耗 {rule?.cost ?? skill.cost ?? 0} 金币。
              </small>
            ) : rule && (
              <small>
                金币消耗{" "}
                {rule.costByUse.length
                  ? rule.costByUse.join(" → ") +
                    (rule.unlimited ? "（封顶）" : "")
                  : rule.cost}
                　·　
                {rule.group ? "本次编队" : "单个单位"}
                {rule.unlimited ? "次数不限" : "最多 " + rule.uses + " 次"}
                　·　冷却 {rule.cooldown} 秒
              </small>
            )}
            <p>{rule?.description || skill.description}</p>
            {rule?.attackTiming && (
              <p className="prep-skill-timing">{rule.attackTiming}</p>
            )}
          </>
        ) : (
          <p>{data?.activeDescription ?? "无主动技能"}</p>
        )}
      </section>
      {children}
    </div>
  );
}
