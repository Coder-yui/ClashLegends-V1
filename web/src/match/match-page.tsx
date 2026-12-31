import { formSkill, kaynForms, kaynNotice, kaynProgress } from "../cards/kayn";
import { activeSlots, handSkill } from "../cards/deck";
import { battleTime, ticksPerSecond } from "../battle/time.ts";
import { GameIcon } from "../game-icon";
import { bookmarkReplay } from "../platform/player-data";
import { BattleCardFace, cardBorder, artwork } from "../cards/battle-card";
import { FullscreenButton } from "../platform/fullscreen";
import { useLiveMatch } from "./use-live-match";
import { StatsButton } from "./battle-stats";
import { useHandMotion } from "./use-hand-motion";
import { useEffect, useRef, useState } from "react";
import { BattlePhase, outcomeFor, ResultTitle, useFinale } from "./outcome";
import { MatchLoading } from "./match-loading";
import { battleStageStyle } from "../battle/map";
import { api, href, go } from "../platform/api";
import { Modal } from "../controls";
import { RecordingSettings } from "../recordings/recording-options";
import { useVideo, videoSupported } from "../recordings/video-recording";
import type { Catalog, Match, Session } from "../platform/api";
import { deploymentCard, playCost } from "../battle/deployment-preview";
import { ActiveSkillButton, SpellSkillButton } from "./active-skill-button";
import { activeSkillState } from "./active-skill";
import { useDeploymentInput } from "../field/use-deployment-input";
import { Battlefield } from "../field/battle-field";
import { actions, boundAction, keyLabel, usePreferences } from "../platform/preferences";
import "../field/battle.css";

function ConnectionNotice({ connected }: { connected: boolean }) {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!connected) return setLost(true);
    if (!lost) return;
    const timer = window.setTimeout(() => setLost(false), 1450);
    return () => clearTimeout(timer);
  }, [connected, lost]);
  if (connected && !lost) return null;
  return (
    <span key={String(connected)} className="connection-notice" role="status"
      data-restored={connected || undefined}>
      {connected ? "战场连接已恢复" : "正在重新连接战场…"}
    </span>
  );
}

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
  const finale = useFinale(result, frame, !!entered, video.paint);
  const [recordMenu, showRecordMenu] = useState(false);
  const [highlightedSkill, highlightSkill] = useState<number>();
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
  const tray = useHandMotion(ready ? frame : undefined, selected);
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
    <a className="outline" href={href("rooms/" + match.roomId)} aria-label="返回房间" title="返回房间">
      <span>返回房间</span>
    </a>
  );
  const stageStyle = battleStageStyle(frame?.map);
  const ended = !!result || !live;
  if (ended && !finale.waiting) {
    const outcome = result && outcomeFor(result, match.me);
    const title = outcome ? outcome.title
      : match.status === "withdrawn"
        ? "本次备战已结束"
        : match.status === "claimed"
          ? "等待原版本对局恢复"
          : "旧版备战记录";
    return (
      <section className="battle-layout battle-ended" style={stageStyle}
        data-instant={finale.instant || undefined}>
        <div key="battlefield" className="battle-stage" aria-hidden="true">
          {frame && (
            <Battlefield
              cards={catalog.cards}
              resources={resources}
              frame={frame}
              me={match.me}
              onPaint={video.paint}
              onPrepared={scenePrepared}
              play={() => {}}
            />
          )}
        </div>
        <FullscreenButton className="result-fullscreen" />
        <div className="battle-result" data-outcome={outcome?.kind}>
          <ResultTitle title={title} outcome={outcome?.kind} />
          <div className="result-details">
            <span className="eyebrow">
              第 {match.round} 轮 ·{" "}
              {catalog.maps.find((m) => m.id === match.map)?.name}
            </span>
            {result && (
              <p>
                {
                  {
                    Nexus: outcome?.kind === "draw" ? "双方水晶同时被摧毁" : outcome?.kind === "win" ? "敌方水晶被摧毁" : "我方水晶被摧毁",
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
          </div>
          <div className="footer-actions">
            {result?.stats && <StatsButton catalog={catalog} source={{ match, result }} />}
            <a className="gold" href={href()}>
              返回大厅
            </a>
            {roomLink}
            {match.playable && result && (
              <button onClick={() => void saveReplay(true)}>观看回放</button>
            )}
            <a className="outline" href={href("recordings")}>
              我的录制
            </a>
          </div>
        </div>
      </section>
    );
  }
  const growthNotice = frame && kaynNotice(frame);
  const nextCard = frame && card(frame.next);
  const mirrorSource = frame?.lastCard ? card(frame.lastCard) : undefined;
  const placement = frame && selected !== undefined && deploymentCard(frame, selected);
  const payment = frame && selected !== undefined ? playCost(frame, selected, armedSkill) : 0;
  const clock = battleTime(frame?.remaining ?? 3700, "live");
  const message = ready && (hint || (armedSkill
    ? "已选技能 · 共 " + payment + " 金币 · 再按取消"
    : placement ? "点击战场，或拖牌到落点松手" : ""));
  const lastSeconds = frame && frame.remaining <= 10 * ticksPerSecond;
  const slots = frame && match.deck.cards.slice(0, activeSlots).map((id, i) => {
    const c = card(frame.activeCards?.[i] ?? id)!;
    const skill = c.skills.find(s => s.id === match.deck.skills[c.id]);
    return activeSkillState(frame, i, c, skill, !!ready && !ended, pendingSlot);
  });
  return (
    <section className={ended ? "battle-layout battle-ended" : "battle-layout"}
      data-map={match.map} data-finishing={finale.waiting || undefined} style={stageStyle}>
      {finale.waiting && (
        <button className="skip-finale outline" onClick={finale.skip}>跳过动画</button>
      )}
      {entered && frame && !ended && (
        <>
          <link rel="preload" as="image" href="/play/media/outcome.webp" fetchPriority="low" />
          <BattlePhase frame={frame} />
          <ConnectionNotice connected={connected} />
        </>
      )}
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
      {recordMenu && !ended && (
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
      <div className="battle-top" inert={!entered || ended}>
        <div className="battle-tools">
          {roomLink}
          <button aria-label="游戏设置" onClick={settings}>
            <GameIcon name="settings" />
          </button>
          <FullscreenButton />
          <button className="record-trigger" aria-label="对局录制" title={video.recording ? "录像中" : "对局录制"}
            data-recording={video.recording || undefined} onClick={() => showRecordMenu(true)}>
            <GameIcon name="video" />
            <span>{video.recording ? "录像中" : "录制"}</span>
          </button>
        </div>
        <div className="battle-title">
          <h1>
            {catalog.maps.find((m) => m.id === match.map)?.name ?? match.map}
          </h1>
          <small>
            蓝方
            {match.teammate && ` · 队友 ${match.teammate}`} · 对手{" "}
            {match.opponent}
          </small>
        </div>
        <strong className="battle-time" data-urgent={lastSeconds || undefined} data-overtime={frame?.overtime || undefined}>
          {frame?.overtime ? "加时 " : ""}
          <span key={lastSeconds ? clock : undefined}>{clock}</span>
        </strong>
      </div>
      <div key="battlefield" className="battle-stage" inert={!entered || ended}>
        {frame && resources && (
          <Battlefield
            cards={catalog.cards}
            resources={resources}
            frame={frame}
            me={match.me}
            connected={ended || (connected && frame.started)}
            deck={match.deck.cards}
            activeSkills={match.activeSkills}
            readySkills={slots?.flatMap(({ mark }) =>
              mark ? [{ ...mark, highlighted: mark.slot === highlightedSkill }] : [])}
            onPaint={finale.onPaint}
            onPrepared={scenePrepared}
            deployment={ended ? undefined : input.board}
          />
        )}
      </div>
      <aside ref={tray} className="battle-controls" inert={!entered || ended}>
        {frame && (
          <>
            <div className="battle-next">
              <small>下一张</small>
              {nextCard && (
                <div className="battle-card" style={cardBorder(nextCard.id)}>
                  <BattleCardFace
                    card={nextCard}
                    source={nextCard.id === "mirror" ? mirrorSource : undefined}
                    form={frame.nextForm}
                    cost={frame.nextCost}
                  />
                </div>
              )}
            </div>
            <div className="battle-hand">
              {frame.hand.map((id, i) => {
                const c = card(id)!;
                const form = frame.handForms?.[i];
                const skill = formSkill(handSkill(match.deck, id, id === "mirror" ? mirrorSource : c), form);
                const progress = kaynProgress(frame, id);
                const cost = playCost(frame, i, selected === i ? armedSkill : undefined);
                return (
                  <button
                    key={i}
                    data-card={id}
                    data-enhanced={selected === i && !!armedSkill || undefined}
                    aria-pressed={selected === i}
                    disabled={!ready}
                    style={cardBorder(id)}
                    className={frame.gold < cost ? "unaffordable" : ""}
                    {...input.hand(i)}
                  >
                    <div className="battle-card">
                      <BattleCardFace
                        card={c}
                        source={id === "mirror" ? mirrorSource : undefined}
                        form={form}
                        cost={cost}
                      />
                      {progress && (
                        <span className="kayn-progress" role="img"
                          aria-label={kaynForms.map(f => f.label + " " + progress[f.count] + "/" + f.limit).join("，")}>
                          {kaynForms.map(f => (
                            <span key={f.id} style={{ color: f.color }}>
                              {Array.from({ length: f.limit }, (_, index) =>
                                <i key={index} data-lit={index < progress[f.count] || undefined} />)}
                            </span>
                          ))}
                        </span>
                      )}
                      <kbd>{keyLabel(bindings[actions[i][0]])}</kbd>
                      {skill?.image && (
                        <img className="hand-skill" src={skill.image} alt={skill.name} />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="battle-gold">
              <img src="/play/media/battle/coin.svg" alt="" />
              <b aria-hidden="true"><strong>{frame.gold}</strong> / 10</b>
              <div
                className="gold-track"
                role="meter"
                aria-label="金币"
                aria-valuemin={0}
                aria-valuemax={10}
                aria-valuenow={frame.gold}
              >
                {Array.from({ length: 10 }, (_, i) => (
                  <i key={i} data-filled={i < frame.gold || undefined}
                    data-spend={i < frame.gold && payment <= frame.gold && i >= frame.gold - payment || undefined}
                  />
                ))}
              </div>
            </div>
            <div className="battle-skills">
              {slots?.map((state, i) => {
                const hand = frame.spellOptions?.findIndex(o => o?.slot === i) ?? -1;
                const option = frame.spellOptions?.[hand];
                const source = option && deploymentCard(frame, hand);
                const spell = source && card(source.key);
                const spellSkill = spell?.skills.find(s => s.id === option?.skill);
                return (
                  <div className="skill-slot" key={match.deck.cards[i]}>
                  {option && spell && spellSkill && (
                    <SpellSkillButton card={spell} skill={spellSkill} slot={hand}
                      cost={option.cost} total={playCost(frame, hand, option.skill)}
                      gold={frame.gold} ready={!!ready} onToggle={() => toggleSpell(hand)}
                      armed={selected === hand && armedSkill === option.skill} />
                  )}
                  {(!option || !!frame.active[i]?.uses) && <ActiveSkillButton
                    state={state}
                    onHighlight={on => highlightSkill(current => on ? i : current === i ? undefined : current)}
                    onCast={() => cast(i, true)}
                    fullColor={artwork[state.card.id]?.resourceColor}
                  />}
                  </div>
                );
              })}
            </div>
          </>
        )}
        {growthNotice && (
          <p className="kayn-notice" role="status" style={{ color: growthNotice.color }}>{growthNotice.text}</p>
        )}
        <p className="battle-hint" role="status">
          {message && <span key={message}>{message}</span>}
        </p>
      </aside>
    </section>
  );
}
