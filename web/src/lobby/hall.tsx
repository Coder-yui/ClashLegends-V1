import { useState, type CSSProperties } from "react";
import { CardDetails, Face, SlotSkill, cardStyle } from "../cards/card-info";
import { activeSlots, deckSize } from "../cards/deck";
import { href, type Card, type Catalog, type Room, type Session } from "../platform/api";
import { activeSlot, saveField, selectSlot, slotFor, slotKeys } from "../platform/player-data";
import type { RoomSetup } from "./room-dialog";
import { GameIcon } from "../game-icon";
import "./hall.css";

const modes = [
  ["ai", "单人训练", "对战电脑玩家"],
  ["friend", "好友对战", "创建房间"],
  ["2v2", "2v2 组队战", "创建组队房"],
] as const;

function Arena() {
  return (
    <div className="hall-arena" aria-hidden="true">
      <div className="arena-art">
        <div className="arena-light" />
        <div className="arena-embers">
          {Array.from({ length: 24 }, (_, i) => (
            <i
              key={i}
              style={{
                left: ((i * 37) % 100) + "%",
                top: ((i * 13) % 90) + 10 + "%",
                animationDelay: -(i * 1.37) + "s",
                animationDuration: 3.5 + (i % 6) * 0.6 + "s",
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

type HallDeckProps = { session: Session; catalog: Catalog; reloadFields: () => Promise<void> };

function HallDeck({ session, catalog, reloadFields }: HallDeckProps) {
  const [index, setIndex] = useState(() => activeSlot(session));
  const [detail, setDetail] = useState<{ card: Card; skill: string }>();
  const { deck, name } = slotFor(session, catalog, index);
  const cards = deck.cards.map((id) => catalog.cards.find((card) => card.id === id));
  const count = cards.filter(Boolean).length;
  async function chooseSkill(id: string, skill: string) {
    await saveField(session, slotKeys[index], {
      name,
      deck: { ...deck, skills: { ...deck.skills, [id]: skill } },
    });
    await reloadFields();
  }
  return (
    <section className="hall-deck" aria-label="备战卡组">
      <div className="hall-deck-inner">
        <div className="hall-kit">
          <div className="kit-name">
            <GameIcon name="cards" />
            <h2 title={name}>{name}</h2>
            {count < deckSize && (
              <small>
                {count} / {deckSize}
              </small>
            )}
          </div>
          <div className="kit-switch" role="group" aria-label="切换卡组">
            {slotKeys.map((key, i) => (
              <button
                key={key}
                data-cue="select"
                aria-label={"卡组 " + (i + 1)}
                aria-pressed={index === i}
                onClick={() => {
                  selectSlot(session, i);
                  setIndex(activeSlot(session));
                }}
              >
                {i + 1}
              </button>
            ))}
          </div>
          <a className="kit-edit" href={href("decks")}>
            管理卡组 <GameIcon name="arrow" />
          </a>
          {session.presets.length > 0 && (
            <a className="kit-legacy" href={href("decks/collection")}>
              管理旧版预设
            </a>
          )}
        </div>
        <div key={index} className="hall-cards">
          {cards.map((card, i) => {
            const active = i < activeSlots;
            const skill = card && deck.skills[card.id];
            const skillName = card?.skills.find((s) => s.id === skill)?.name;
            const label = (active ? "主动槽 " : "卡位 ") + (i + 1);
            return (
              <div
                key={i}
                className={active ? "hall-slot runic" : "hall-slot"}
                style={{ "--slot": i } as CSSProperties}
              >
                {card ? (
                  <button
                    className="prep-card"
                    style={cardStyle(card)}
                    aria-label={[label, card.name, skillName].filter(Boolean).join(" · ")}
                    title={skillName ? card.name + " · " + skillName : card.name}
                    onClick={() => setDetail({ card, skill: skill ?? "" })}
                  >
                    <Face card={card} />
                  </button>
                ) : (
                  <a className="empty-card" href={href("decks")} aria-label={label + " · 添加卡牌"}>
                    +
                  </a>
                )}
                {active && card && (
                  <SlotSkill key={card.id} card={card} selected={skill}
                    choose={id => chooseSkill(card.id, id)} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {detail && (
        <CardDetails
          card={detail.card}
          selected={detail.skill}
          choose={(skill) => setDetail({ ...detail, skill })}
          close={() => setDetail(undefined)}
          backLabel="返回大厅"
        />
      )}
    </section>
  );
}

export function Hall({
  catalog,
  room,
  session,
  reloadFields,
  setup,
}: HallDeckProps & {
  room?: Room;
  setup: (kind: RoomSetup) => void;
}) {
  const map = room && catalog.maps.find((item) => item.id === room.map);
  return (
    <div className="hall">
      <Arena />
      <div className="hall-stage">
        <div className="hall-menu">
          <div className="hall-banner">
            <div aria-hidden="true">BATTLE LOBBY</div>
            <h1>对战大厅</h1>
          </div>
          {room && session.roomId ? (
            <a
              className="hall-resume"
              style={map && { "--room-image": `url("${map.image}")` } as CSSProperties}
              href={href(room.matchId ? "matches/" + room.matchId : "rooms/" + room.id)}
            >
              <small>{room.matchId ? "你有一场待继续的对局" : "你有一个活动房间"}</small>
              <strong>
                {room.matchId ? "进入战场" : "返回房间"} <GameIcon name="arrow" />
              </strong>
            </a>
          ) : (
            <div className="hall-modes" role="group" aria-label="选择对战">
              {modes.map(([kind, title, action]) => (
                <button
                  key={kind}
                  data-mode={kind}
                  className="hall-mode"
                  data-cue="confirm"
                  aria-label={action + " →"}
                  aria-description={title}
                  disabled={!!session.roomId}
                  onClick={() => setup(kind)}
                >
                  <span className="mode-paint" />
                  <strong>{title}</strong>
                  <span className="mode-action">
                    {action} <GameIcon name="arrow" />
                  </span>
                </button>
              ))}
            </div>
          )}
          <button className="hall-join" onClick={() => setup("join")}>
            <GameIcon name="invite" /> 输入邀请码
          </button>
        </div>
      </div>
      <HallDeck key={session.name} session={session} catalog={catalog} reloadFields={reloadFields} />
    </div>
  );
}
