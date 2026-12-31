import type { CSSProperties } from "react";
import type { Card } from "../platform/api";
import { cardArt } from "./card-art";
import { kaynFace } from "./kayn";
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
  form,
}: {
  card: Card;
  source?: Card;
  cost?: number;
  preview?: string;
  form?: string | null;
}) {
  const portrait = source ?? card;
  const variant = portrait.id === "kayn" ? kaynFace(form) : undefined;
  const title = (source ? "镜·" : "") + (variant ?? portrait).name;
  return (
    <>
      <img src={preview || variant?.image || cardArt(portrait, true)} alt="" />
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
