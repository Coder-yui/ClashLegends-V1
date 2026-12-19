import { activeSlots } from "../cards/deck";
import { battleTime } from "../battle/time.ts";
import { bookmarkReplay } from "../platform/player-data";
import { BattleCardFace, cardBorder, artwork } from "../cards/battle-card";
import { FullscreenButton } from "../platform/fullscreen";
import { useLiveMatch } from "./use-live-match";
import { useEffect, useRef, useState } from "react";
import { MatchLoading } from "./match-loading";
import { battleStageStyle } from "../battle/map";
import { api, href, go } from "../platform/api";
import { Modal } from "../controls";
import { RecordingSettings } from "../recordings/recording-options";
import { useVideo, videoSupported } from "../recordings/video-recording";
import type { Catalog, Match, Session } from "../platform/api";
import { playCost } from "../battle/deployment-preview";
import { ActiveSkillButton, SpellSkillButton } from "./active-skill-button";
import { useDeploymentInput } from "../field/use-deployment-input";
import { Battlefield } from "../field/battle-field";
import { actions, boundAction, keyLabel, usePreferences } from "../platform/preferences";
import "../field/battle.css";

export function MatchPage({
  catalog,
  match,
  session,
  settings,
}: {
  catalog: Catalog;
  match: Match;
  session: Session;
  settings: () => void;
}) {
  const {
    frame, result, live, connected, online, protocolError, entered, ready,
    resources, prepared, scenePrepared, failed, completed, total, retryAssets,
    selection, select, pendingSlot, hint, setHint, send, canPlay,
  } = useLiveMatch(match, catalog);
  const { bindings, recording: recordOptions } = usePreferences();
  const video = useVideo(match, catalog);
  const [recordMenu, showRecordMenu] = useState(false);
  const [saved, setSaved] = useState(false),
    [recordError, setRecordError] = useState("");
  const startedRecording = useRef(false);
  async function saveReplay(open = false) {
    try {
      if (session.role) await api("recordings/" + match.id, {});
      else bookmarkReplay(match.id);
      setSaved(true);
      setRecordError("");
      if (open) go("recordings/" + match.id);
    } catch (e) {
      setRecordError((e as Error).message);
    }
  }
  const card = (id: string) => catalog.cards.find((c) => c.id === id);
  const selected =
    selection?.version === frame?.version ? selection?.slot : undefined;
  const armedSkill = selected === undefined ? undefined : selection?.skill;
  useEffect(() => {
    if (!entered || startedRecording.current || result) return;
    startedRecording.current = true;
    if (recordOptions.mode === "both" || recordOptions.mode === "replay")
      void saveReplay();
    if (recordOptions.mode === "both" || recordOptions.mode === "video")
      video.start();
  }, [entered, result, recordOptions.mode]);
  useEffect(() => {
    if (!result || !video.recording) return;
    const timer = window.setTimeout(video.stop, 8000);
    return () => clearTimeout(timer);
  }, [!!result, video.recording]);
  function selectSlot(slot?: number) {
    if (!frame) return;
    select(slot === undefined ? null : {
      slot, version: frame.version, skill: slot === selected ? armedSkill : undefined,
    });
    setHint("");
  }
  function pick(slot: number) {
    if (canPlay())
      selectSlot(selected === slot ? undefined : slot);
  }
  function toggleSpell(hand: number) {
    const option = frame?.spellOptions?.[hand];
    if (!frame || !option || !canPlay()) return;
    const cancel = selected === hand && armedSkill === option.skill;
    select({ slot: hand, version: frame.version, skill: cancel ? undefined : option.skill });
    setHint("");
  }
  const input = useDeploymentInput({
    frame,
    me: match.me,
    selected: ready ? selected : undefined,
    select: selectSlot,
    blocked: setHint,
    canPlay,
    armedSkill,
    play(slot, { x, y }) {
      if (frame) send({ action: "play", slot, version: frame.version, enhanced: selected === slot && !!armedSkill, x, y });
    },
  });
  function cast(slot: number, unitOnly = false) {
    if (!canPlay() || !frame) return;
    const hand = frame.spellOptions?.findIndex(o => o?.slot === slot) ?? -1;
    if (!unitOnly && hand >= 0) return toggleSpell(hand);
    const c = card(frame.activeCards?.[slot] ?? match.deck.cards[slot])!;
    const skill = c.skills.find((s) => s.id === match.deck.skills[c.id]);
    if (skill && c.type === "spell") {
      setHint("法术进入手牌后可选择技能");
      return;
    }
    if (frame.pending.some(([, , n]) => n === slot)) return;
    if (!frame.active[slot]?.uses) {
      setHint(
        c.skills.length
          ? "先部署对应主动槽卡牌，或重新部署以补充次数"
          : "此卡没有已接入的主动技能",
      );
      return;
    }
    const energy = frame.skillResource?.[slot];
    if (energy?.[2] && energy[0] < energy[1]) {
      setHint("技能资源尚未蓄满");
      return;
    }
    if (frame.activeWait[slot]) {
      setHint("单位部署或技能冷却中");
      return;
    }
    if (
      frame.gold < (frame.activeCost?.[slot] ?? skill?.cost ?? c.skillCost ?? 0)
    ) {
      setHint("金币不足");
      return;
    }
    if (frame.buttons?.[slot]?.locked) {
      setHint("单位当前无法起手");
      return;
    }
    send({ action: "activate", slot });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        !ready ||
        document.querySelector("dialog[open]") ||
        (e.target instanceof Element &&
          e.target.closest(
            "input,textarea,[role=combobox],[role=listbox],[contenteditable=true]",
          ))
      )
        return;
      if (e.key === "Escape" && selected !== undefined) {
        e.preventDefault();
        pick(selected);
        return;
      }
      const action = boundAction(e.code);
      if (!action) return;
      e.preventDefault();
      const slot = Number(action.slice(-1)) - 1;
      if (action.startsWith("hand")) {
        if (selected !== slot || !armedSkill) pick(slot);
      }
      else cast(slot);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const roomLink = session.roomId === match.roomId && (
    <a className="outline" href={href("rooms/" + match.roomId)}>
      返回房间
    </a>
  );
  const stageStyle = battleStageStyle(frame?.map);
  if (result || !live) {
    const title = result
      ? result.winner === null
        ? "平局"
        : result.winner === match.me
          ? "胜利"
          : "战败"
      : match.status === "withdrawn"
        ? "本次备战已结束"
        : match.status === "claimed"
          ? "等待原版本对局恢复"
          : "旧版备战记录";
    return (
      <section className="battle-layout battle-ended" style={stageStyle}>
        <div key="battlefield" className="battle-stage" aria-hidden="true">
          {frame && (
            <Battlefield
              resources={resources}
              frame={frame}
              me={match.me}
              onPaint={video.paint}
              onPrepared={scenePrepared}
              play={() => {}}
            />
          )}
        </div>
        <div className="panel battle-result">
          <span className="eyebrow">
            第 {match.round} 轮 ·{" "}
            {catalog.maps.find((m) => m.id === match.map)?.name}
          </span>
          <h1>{title}</h1>
          {result && (
            <p>
              {
                {
                  Nexus: "水晶被摧毁",
                  Towers: "防御塔数量决胜",
                  Draw: "加时结束，双方平手",
                }[result.reason]
              }{" "}
              · 用时 {battleTime(result.tick, "live")}
            </p>
          )}
          {match.teammate && <p>队友 · {match.teammate}</p>}
          <p>对手 · {match.opponent}</p>
          {(recordError || video.message) && (
            <p role="status">{recordError || video.message}</p>
          )}
          <div className="footer-actions">
            <a className="outline" href={href()}>
              返回大厅
            </a>
            {roomLink}
            {match.playable && result && (
              <button onClick={() => void saveReplay(true)}>观看回放</button>
            )}
            <a className="outline" href={href("recordings")}>
              我的录制
            </a>
            <FullscreenButton className="outline" showText />
          </div>
        </div>
      </section>
    );
  }
  const nextCard = frame && card(frame.next);
  const mirrorSource = frame?.lastCard ? card(frame.lastCard) : undefined;
  const selectedCard =
    frame && selected !== undefined ? card(frame.hand[selected]) : undefined;
  const placement = selectedCard?.id === "mirror" ? mirrorSource : selectedCard;
  return (
    <section className="battle-layout" data-map={match.map} style={stageStyle}>
      {!entered && (
        <MatchLoading
          back={roomLink}
          error={protocolError || (failed ? "本局资源加载失败" : "")}
          status={
            !resources
              ? "正在准备模型、动作和战场图片"
              : !online
                ? "正在连接战场…"
                : !frame
                  ? "正在同步战场…"
                  : !prepared
                    ? "正在准备战场画面、音效和特效…"
                    : "等待其他玩家进入战场"
          }
          progress={!resources && total ? { completed, total } : undefined}
        >
          {failed && !protocolError && (
            <button onClick={retryAssets}>重新加载资源</button>
          )}
          {protocolError && (
            <button onClick={() => location.reload()}>刷新页面</button>
          )}
        </MatchLoading>
      )}
      {recordMenu && (
        <Modal title="对局录制" onClose={() => showRecordMenu(false)}>
          <div className="footer-actions">
            <button disabled={saved} onClick={() => void saveReplay()}>
              {saved ? "回放已保存" : "保存对局回放"}
            </button>
            <button
              disabled={!videoSupported()}
              onClick={video.recording ? video.stop : video.start}
            >
              {video.recording ? "停止录制" : "录制视频"}
            </button>
          </div>
          {(video.message || recordError) && (
            <p role="status">{recordError || video.message}</p>
          )}
          <RecordingSettings />
        </Modal>
      )}
      <div className="battle-top" inert={!entered}>
        <div className="battle-tools">
          {roomLink}
          <button aria-label="游戏设置" onClick={settings}>
            ⚙
          </button>
          <FullscreenButton />
          <button aria-label="对局录制" onClick={() => showRecordMenu(true)}>
            {video.recording ? "● 录像中" : "录制"}
          </button>
        </div>
        <div className="battle-title">
          <h1>
            {catalog.maps.find((m) => m.id === match.map)?.name ?? match.map}
          </h1>
          <small>
            {match.me === 0 ? "蓝方" : "红方"}
            {match.teammate && ` · 队友 ${match.teammate}`} · 对手{" "}
            {match.opponent}
          </small>
        </div>
        <strong className="battle-time">
          {frame?.overtime ? "加时 " : ""}
          {battleTime(frame?.remaining ?? 3700, "live")}
        </strong>
      </div>
      <div key="battlefield" className="battle-stage" inert={!entered}>
        {frame && resources && (
          <Battlefield
            resources={resources}
            frame={frame}
            me={match.me}
            connected={connected && frame.started}
            deck={match.deck.cards}
            activeSkills={match.activeSkills}
            onPaint={video.paint}
            onPrepared={scenePrepared}
            deployment={input.board}
          />
        )}
      </div>
      <aside className="battle-controls" inert={!entered}>
        {frame && (
          <>
            <div className="battle-next">
              <small>下一张</small>
              {nextCard && (
                <div className="battle-card" style={cardBorder(nextCard.id)}>
                  <BattleCardFace
                    card={nextCard}
                    source={nextCard.id === "mirror" ? mirrorSource : undefined}
                    cost={frame.nextCost}
                  />
                </div>
              )}
            </div>
            <div className="battle-hand">
              {frame.hand.map((id, i) => {
                const c = card(id)!;
                const cost = playCost(frame, i, selected === i ? armedSkill : undefined);
                return (
                  <button
                    key={i}
                    data-card={id}
                    data-enhanced={selected === i && !!armedSkill || undefined}
                    aria-pressed={selected === i}
                    disabled={!ready}
                    style={cardBorder(id)}
                    className={
                      "battle-card" + (frame.gold < cost ? " unaffordable" : "")
                    }
                    {...input.hand(i)}
                  >
                    <BattleCardFace
                      card={c}
                      source={id === "mirror" ? mirrorSource : undefined}
                      cost={cost}
                    />
                    <kbd>{keyLabel(bindings[actions[i][0]])}</kbd>
                    {match.deck.cards.slice(0, activeSlots).includes(id) && (
                      <i className="active-rune" title="主动槽卡牌" />
                    )}
                  </button>
                );
              })}
            </div>
            <div className="battle-gold">
              <img src="/play/media/battle/coin.svg" alt="" />
              <b aria-hidden="true">{frame.gold} / 10</b>
              <div
                className="gold-track"
                role="meter"
                aria-label="金币"
                aria-valuemin={0}
                aria-valuemax={10}
                aria-valuenow={frame.gold}
              >
                <i style={{ width: frame.gold * 10 + "%" }} />
              </div>
            </div>
            <div className="battle-skills">
              {match.deck.cards.slice(0, activeSlots).map((id, i) => {
                const c = card(frame.activeCards?.[i] ?? id)!,
                  skill = c.skills.find(
                    (s) => s.id === match.deck.skills[c.id],
                  );
                const hand = frame.spellOptions?.findIndex(o => o?.slot === i) ?? -1;
                const option = frame.spellOptions?.[hand];
                const spell = option && card(frame.handForms?.[hand] ?? frame.hand[hand]);
                const spellSkill = spell?.skills.find(s => s.id === option?.skill);
                return (
                  <div className="skill-slot" key={id}>
                  {option && spell && spellSkill && (
                    <SpellSkillButton card={spell} skill={spellSkill} slot={hand}
                      cost={option.cost} total={frame.costs[hand] + option.cost}
                      gold={frame.gold} ready={!!ready} onToggle={() => toggleSpell(hand)}
                      armed={selected === hand && armedSkill === option.skill} />
                  )}
                  {(!option || !!frame.active[i]?.uses) && <ActiveSkillButton
                    card={c}
                    skill={skill}
                    frame={frame}
                    slot={i}
                    ready={Boolean(ready)}
                    pending={
                      pendingSlot === i ||
                      frame.pending.some(([, , slot]) => slot === i)
                    }
                    onCast={() => cast(i, true)}
                    fullColor={artwork[c.id]?.resourceColor}
                  />}
                  </div>
                );
              })}
            </div>
          </>
        )}
        <p className="battle-hint" role="status">
          {!entered
            ? ""
            : !connected
              ? "正在重新连接战场…"
              : hint || (armedSkill && selected !== undefined && frame
              ? "已选技能 · 共 " + playCost(frame, selected, armedSkill) + " 金币 · 再按取消"
              : placement ? "点击战场，或拖牌到落点松手" : "")}
        </p>
      </aside>
    </section>
  );
}
