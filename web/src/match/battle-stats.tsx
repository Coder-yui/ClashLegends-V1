import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { battleTime } from "../battle/time";
import { cardArt } from "../cards/card-art";
import { Modal } from "../controls";
import { GameIcon } from "../game-icon";
import { api, type BattleStats, type CardStats, type Catalog, type Match, type Result } from "../platform/api";
import { outcomeFor } from "./outcome";
import "./battle-stats.css";

const number = new Intl.NumberFormat("zh-CN").format;
type Metric = Exclude<keyof CardStats, "key">;
const sum = (cards: CardStats[], metric: Metric) =>
  cards.reduce((total, row) => total + row[metric], 0);
const stagger = (index: number) => ({ "--index": index } as CSSProperties);

type Report = { match: Match; result: Result };
type Source = Report | { matchId: string };

// The library only requests a single result when the player opens its report.
export function StatsButton({ catalog, source }: { catalog: Catalog; source: Source }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="stats-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <GameIcon name="stats" />战后数据
      </button>
      {open && createPortal(
        <Modal title="战后数据" onClose={() => setOpen(false)}>
          {"matchId" in source
            ? <SavedReport catalog={catalog} matchId={source.matchId} />
            : <Scoreboard catalog={catalog} {...source} />}
        </Modal>,
        document.body,
      )}
    </>
  );
}

function SavedReport({ catalog, matchId }: { catalog: Catalog; matchId: string }) {
  const [match, setMatch] = useState<Match>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api<Match>("matches/" + matchId)
      .then((m) => { if (active) setMatch(m); })
      .catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [matchId]);
  if (!match?.result?.stats)
    return (
      <p className="stats-status" role="status" aria-busy={!error && !match}>
        {error || (match ? "这场对局没有战后数据" : "正在读取战后数据…")}
      </p>
    );
  return <Scoreboard catalog={catalog} match={match} result={match.result} />;
}

function Scoreboard({ catalog, match, result }: Report & { catalog: Catalog }) {
  const [detail, setDetail] = useState(false);
  const [selected, select] = useState(match.seat);
  const body = useRef<HTMLDivElement>(null);
  // Keep the focused player button mounted when drilling into its cards.
  useLayoutEffect(() => { body.current?.scrollTo(0, 0); }, [detail, selected]);
  const stats = result.stats;
  if (!stats) return <p role="status">这场对局没有战后数据</p>;
  const outcome = outcomeFor(result, match.me);
  const map = catalog.maps.find((m) => m.id === match.map);
  // Seats alternate by world team. In both modes we show the viewer's side on the left.
  const players = stats.seats.map(({ cards }, seat) => {
    const ally = seat % 2 === match.me;
    const role = seat === match.seat ? "自己" : ally ? "队友"
      : stats.seats.length === 2 ? "对手" : "对手 " + (1 + Math.floor(seat / 2));
    return { seat, cards, ally, role, name: match.seatNames?.[seat] || role };
  });
  const sides = [
    [players[match.seat], ...players.filter((p) => p.ally && p.seat !== match.seat)],
    players.filter((p) => !p.ally),
  ];
  return (
    <>
      <div className="stats-meta">
        {map && <img src={map.image} alt="" />}
        <strong data-outcome={outcome.kind}>{outcome.title}</strong>
        <span>{map?.name ?? match.map} · {battleTime(result.tick, "live")}</span>
      </div>
      <div className="stats-switch" role="group" aria-label="数据视图" data-detail={detail}>
        <button aria-pressed={!detail} onClick={() => setDetail(false)}>
          <GameIcon name="battle" />双方对比
        </button>
        <button aria-pressed={detail} onClick={() => setDetail(true)}>
          <GameIcon name="cards" />卡牌明细
        </button>
      </div>
      <div ref={body} className="stats-body" tabIndex={0} role="region"
        aria-label={detail ? "卡牌明细" : "双方对比"}>
        {!detail && <Comparison stats={stats} me={match.me} />}
        <div className="stats-players" role="group" aria-label="查看玩家卡牌" data-detail={detail}>
          {sides.map((side, index) => (
            <div key={index} data-side={index}>
              {side.map(({ seat, role, name, cards }) => (
                <button key={seat} aria-pressed={detail ? selected === seat : undefined}
                  onClick={() => { select(seat); setDetail(true); }}>
                  <span title={name}><b>{role}</b>{name !== role && <span>{name}</span>}</span>
                  {!detail && <small>卡牌伤害 <strong>{number(sum(cards, "damage"))}</strong></small>}
                  {!detail && <PlayedCards cards={cards} catalog={catalog} />}
                  {!detail && <GameIcon name="arrow" />}
                </button>
              ))}
            </div>
          ))}
        </div>
        {detail && <CardBreakdown catalog={catalog} cards={players[selected].cards} seat={selected}
          ally={players[selected].ally} />}
        <p className="stats-note">
          伤害按实际扣血计算，攻城只计对防御塔和水晶的伤害。
          {detail
            ? "受疗含自疗，召唤物计入来源卡，镜像单独统计。"
            : "金币只计成功出牌和施放技能的花费。"}
        </p>
      </div>
    </>
  );
}

function PlayedCards({ cards, catalog }: { cards: CardStats[]; catalog: Catalog }) {
  const top = [...cards].sort((a, b) => b.damage - a.damage).slice(0, 3);
  return (
    <span className="stats-fan" aria-hidden="true">
      {top.map(({ key }) => {
        const card = catalog.cards.find(c => c.id === key);
        return card && <img key={key} src={cardArt(card, true)} alt="" />;
      })}
    </span>
  );
}

function Meter({ value, max }: { value: number; max: number }) {
  return <span className="stats-meter" aria-hidden="true">
    <i style={{ width: (max > 0 ? 100 * value / max : 0) + "%" }} />
  </span>;
}

function Comparison({ stats, me }: { stats: BattleStats; me: number }) {
  const teams = [me, 1 - me].map((team) => {
    const cards = stats.seats.flatMap((p, seat) => seat % 2 === team ? p.cards : []);
    const totals = stats.teams[team];
    const cardDamage = sum(cards, "damage");
    return {
      ...totals, cardDamage, mapDamage: totals.damage - cardDamage,
      gold: sum(cards, "gold"), plays: sum(cards, "plays"),
      skills: sum(cards, "skills"), enhanced: sum(cards, "enhanced"),
    };
  });
  const rows = [
    ["damage", "总伤害"], ["cardDamage", "卡牌伤害"], ["mapDamage", "兵线与防御"],
    ["siege", "攻城伤害"], ["plays", "出牌次数"], ["gold", "花费金币"],
    ["skills", "主动技能"], ["enhanced", "强化法术"],
  ] as const;
  return (
    <>
      <div className="stats-score">
        {teams.map((team, i) => (
          <div key={i} data-side={i} data-destroyed={team.nexusHp === 0 || undefined}>
            <i className="stats-crystal" aria-hidden="true" />
            <strong>{i ? "敌方" : "我方"}</strong>
            <b aria-label={`摧毁 ${team.towers} 座防御塔`}>{team.towers}</b>
            <span>水晶 {number(team.nexusHp)}<span className="stats-cap"> / {number(team.nexusMaxHp)}</span></span>
            <Meter value={team.nexusHp} max={team.nexusMaxHp} />
          </div>
        ))}
        <div className="stats-objective">
          <svg viewBox="0 0 32 32" width="32" height="32" fill="currentColor" aria-hidden="true">
            <path d="M5 4h5v4h4V4h4v4h4V4h5v8l-4 4H9l-4-4zm5 14h12l2 9H8zm-4 11h20v2H6z" />
          </svg>
          摧毁防御塔
        </div>
      </div>
      <div className="stats-comparison">
        {rows.map(([key, label], index) => {
          const [a, b] = teams.map((t) => t[key]);
          const max = Math.max(a, b);
          return (
            <div className="stats-row" key={key} style={stagger(index)}>
              <span data-side="0"><b>{number(a)}</b><Meter value={a} max={max} /></span>
              <span>{label}</span>
              <span data-side="1"><b>{number(b)}</b><Meter value={b} max={max} /></span>
            </div>
          );
        })}
      </div>
    </>
  );
}

const columns = [
  ["plays", "出牌"], ["gold", "金币"], ["damage", "伤害"],
  ["siege", "攻城"], ["taken", "承伤"], ["healing", "受疗"],
] as const;
type SortKey = typeof columns[number][0];

function CardBreakdown({ catalog, cards, ally, seat }: {
  catalog: Catalog; cards: CardStats[]; ally: boolean; seat: number;
}) {
  const [sort, setSort] = useState<SortKey>("damage");
  const table = useRef<HTMLDivElement>(null);
  const previous = useRef(new Map<Element, number>());
  function orderBy(key: SortKey) {
    if (key === sort) return;
    // Capture the current visual position, including any unfinished sort.
    const positions = previous.current;
    positions.clear();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      table.current?.querySelectorAll(".stats-card:not(.stats-total)").forEach((row) => {
        positions.set(row, row.getBoundingClientRect().top);
      });
    }
    setSort(key);
  }
  useLayoutEffect(() => {
    const positions = previous.current;
    for (const row of positions.keys()) {
      for (const motion of row.getAnimations())
        if (motion.id === "stats-sort") motion.cancel();
    }
    // React already placed the rows in reading order. Only animate their paint.
    const moves = Array.from(positions, ([row, y]) => ({ row, dy: y - row.getBoundingClientRect().top }));
    positions.clear();
    for (const { row, dy } of moves) {
      if (Math.abs(dy) < 1) continue;
      row.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
        { id: "stats-sort", duration: 300, easing: "cubic-bezier(.22,.72,.22,1)" },
      );
    }
  }, [sort]);
  const rows = [...cards].sort((a, b) => b[sort] - a[sort]);
  if (!rows.length) return (
    <p className="stats-empty" role="status"><GameIcon name="cards" />这名玩家本局没有出牌</p>
  );
  return (
    <div className="stats-cards" key={seat} ref={table} data-side={ally ? 0 : 1} role="table" aria-label="已出卡牌">
      <div className="stats-sort" role="row">
        <span role="columnheader">卡牌</span>
        {columns.map(([key, label]) => (
          <div key={key} role="columnheader" aria-sort={key === sort ? "descending" : undefined}>
            <button aria-pressed={key === sort} onClick={() => orderBy(key)}>
              {label}{key === sort && <span aria-hidden="true">↓</span>}
            </button>
          </div>
        ))}
      </div>
      {rows.map((row, index) => {
        const card = catalog.cards.find((c) => c.id === row.key);
        return (
          <div className="stats-card" key={row.key} role="row" style={stagger(index)}
            data-leading={row[sort] > 0 && row[sort] === rows[0][sort] || undefined}>
            <div className="stats-face" role="rowheader">
              {card && <img src={cardArt(card, true)} alt="" />}
              <div>
                <strong>{card?.name ?? row.key}</strong>
                {row.skills > 0 && <small>主动 ×{row.skills}</small>}
                {row.enhanced > 0 && <small>强化 ×{row.enhanced}</small>}
              </div>
            </div>
            {columns.map(([key]) => (
              <span key={key} role="cell" data-sorted={sort === key} data-zero={!row[key] || undefined}>
                {number(row[key])}
                {sort === key && <Meter value={row[key]} max={rows[0][key]} />}
              </span>
            ))}
          </div>
        );
      })}
      <div className="stats-card stats-total" role="row">
        <strong role="rowheader">合计</strong>
        {columns.map(([key]) => <span key={key} role="cell">
          {number(sum(cards, key))}
        </span>)}
      </div>
    </div>
  );
}
