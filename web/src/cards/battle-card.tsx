import type { CSSProperties } from "react";
import type { Card } from "../platform/api";
import { cardArt } from "./card-art";
import metadata from "../preparation-data.json" with { type: "json" };

export const artwork: Record<
  string,
  { color: string; portrait?: string; resourceColor?: string }
> = metadata;
export function BattleCardFace({
  card,
  source,
  cost,
  preview,
}: {
  card: Card;
  source?: Card;
  cost?: number;
  preview?: string;
}) {
  const portrait = source ?? card;
  const title = source ? "镜·" + source.name : card.name;
  return (
    <>
      <img src={preview || cardArt(portrait, true)} alt="" />
      <span className="card-title">{title}</span>
      {cost !== undefined && (
        <small
          className="coin-cost"
          aria-label={cost === 99 ? "费用待定" : cost + " 金币"}
        >
          {cost === 99 ? "?" : cost}
        </small>
      )}
    </>
  );
}
export function cardBorder(id: string): CSSProperties {
  return { "--card-edge": artwork[id]?.color } as CSSProperties;
}
