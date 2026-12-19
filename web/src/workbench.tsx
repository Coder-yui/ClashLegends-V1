/// <reference types="vite/client" />
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Card, Catalog } from "./platform/api";
import type { DeploymentAudio } from "./audio/player";
import { Battlefield, type Frame } from "./field/battle-field";
import membersData from "./model-members.json";
import { profileFor, alternateProfile, followupProfile } from "./motion/index";
import { BattleEvents, type BattleEvent } from "./battle/presentation";
import { cardCategory, CardDetails, cardFilters, CardInformation } from "./preparation/preparation";
import { cardArt } from "./cards/card-art";
import { Choice, Modal } from "./controls";
import "./field/battle.css";
import "./workbench/workbench.css";

const ModelComparison = lazy(() => import("./workbench/model-comparison"));
const PhotoStudio = lazy(() => import("./workbench/photo-studio"));
const EffectPreview = lazy(() => import("./workbench/effects"));
const AudioPreview = lazy(() => import("./workbench/audio"));
const MountPreview = lazy(() => import("./workbench/mounts"));
const ModelPreview = lazy(() => import("./workbench/model"));
type TestFrame = Frame & {
  lab: {
    epoch: number;
    paused: boolean;
    speed: number;
    selected: number | null;
    members: number[] | null;
    skill: string | null;
  };
};
const storage = "clash.workbench.slots.v1";
const defaults = ["ashe", "melee_minion"];
function savedSlots(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(storage) ?? "null");
    if (Array.isArray(raw))
      return [
        ...new Set(raw.filter((x): x is string => typeof x === "string")),
      ].slice(0, 8);
  } catch {}
  return defaults;
}
const objectFilters = [...cardFilters, ["system", "系统对象"]] as const;
const scenery = [
  { id: "princess_tower", name: "防御塔", type: "system", image: "" },
  { id: "nexus", name: "基地水晶", type: "system", image: "" },
  { id: "match", name: "对局播报", type: "system", image: "" },
  { id: "interface_audio", name: "界面提示音", type: "system", image: "" },
];
const portraits = import.meta.glob<string>("./workbench-portraits/*.webp", {
  eager: true,
  import: "default",
});
const toolGroups = ["部署与单位", "场景与事件"] as const;
const dummyLabels = {
  training_unit_dummy: "敌方单位木桩",
  training_dummy: "敌方建筑木桩",
};
type Dummy = keyof typeof dummyLabels;
function ShortcutButton({
  hotkey, children, ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { hotkey: string }) {
  return (
    <button type="button" {...props} aria-keyshortcuts={hotkey}>
      {children}
      <kbd aria-hidden="true">{hotkey}</kbd>
    </button>
  );
}
const facts: Record<string, string> = {
  spawned: "部署",
  actionChanged: "动作切换",
  attackStarted: "起手",
  attackReleased: "出手",
  attackCancelled: "取消出手",
  fired: "发射",
  projectileHit: "弹道命中",
  damage: "伤害",
  health: "生命变化",
  cast: "施法",
  died: "死亡",
  formChanged: "变形",
  controlled: "控制",
  spellImpact: "法术命中",
  spellPlayed: "释放法术",
};
const activities: Record<string, string> = {
  Idle: "待机",
  March: "行军",
  Chase: "追击",
  Windup: "前摇",
  Recover: "后摇",
  WaitingToAttack: "等待攻击",
  Channeling: "引导",
  Deploying: "部署",
  Transforming: "换形中",
  Displaced: "位移",
};
function useLaboratory(connection: number) {
  const ws = useRef<WebSocket | null>(null);
  const [frame, setFrame] = useState<TestFrame>(),
    [extras, setExtras] = useState<Card[]>([]),
    [events, setEvents] = useState<BattleEvent[]>([]);
  const [error, setError] = useState(""),
    [ended, setEnded] = useState(false);
  useEffect(() => {
    let history: BattleEvent[] = [];
    let active = true,
      epoch = -1,
      reader = new BattleEvents();
    const socket = new WebSocket(
      (location.protocol === "https:" ? "wss://" : "ws://") +
        location.host +
        "/api/workbench/live",
    );
    ws.current = socket;
    setFrame(undefined);
    setEvents([]);
    setError("");
    setEnded(false);
    socket.onmessage = (e) => {
      if (!active) return;
      const data = JSON.parse(e.data);
      if (data.type === "objects") {
        setExtras(data.cards);
        return;
      }
      if (data.type === "error") {
        setError(data.message);
        return;
      }
      if (data.type !== "frame") return;
      const f = data as TestFrame;
      if (epoch !== f.lab.epoch) {
        epoch = f.lab.epoch;
        reader = new BattleEvents();
        history = [];
        setEvents(f.presentation.events.slice(-80));
      }
      const incoming = reader.read(f.presentation);
      history = [...history.filter((e) => e.tick + 24 >= f.tick), ...incoming];
      f.cues = history;
      f.baseline = f.lab.epoch;
      if (incoming.length)
        setEvents((previous) => [...previous, ...incoming].slice(-80));
      setFrame(f);
    };
    socket.onclose = () => {
      if (active) {
        setEnded(true);
        setError("实验连接已断开，重新连接可打开新的实验场。");
      }
    };
    return () => {
      active = false;
      ws.current = null;
      socket.close();
    };
  }, [connection]);
  function send(command: object) {
    if (ws.current?.readyState === WebSocket.OPEN) {
      setError("");
      ws.current.send(JSON.stringify(command));
    }
  }
  return { frame, extras, events, error, ended, send };
}
function Stage({
  deploymentAudio,
  children,
  frame,
  point,
  zoom,
  setZoom,
  reset,
}: {
  children: ReactNode;
  deploymentAudio?: DeploymentAudio;
  frame: TestFrame;
  point: (x: number, y: number) => void;
  zoom: number;
  setZoom: (fn: (z: number) => number) => void;
  reset: number;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [quality, setQuality] = useState<"off" | "low" | "high">("high");
  const [geometry, showGeometry] = useState(false);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(
    null,
  );
  const [metrics, setMetrics] = useState("");
  const [action, setAction] = useState("");
  useEffect(() => {
    setPan({ x: 0, y: 0 });
  }, [reset]);
  useEffect(() => {
    const el = root.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      setZoom((v) =>
        Math.min(
          3,
          Math.max(1, Math.round((v - Math.sign(e.deltaY) * 0.1) * 10) / 10),
        ),
      );
    }
    el.addEventListener("wheel", wheel, { passive: false });
    let frames = 0,
      start = performance.now(),
      sum = 0;
    function sample(e: Event) {
      const d = (e as CustomEvent).detail;
      setAction(
        [d.action?.clip, ...(d.action?.layers ?? [])]
          .filter(Boolean)
          .join(" + "),
      );
      frames++;
      sum += d.ms;
      const now = performance.now();
      if (now - start < 650) return;
      setMetrics(
        Math.round((1000 * frames) / (now - start)) +
          " FPS · 绘制 " +
          (sum / frames).toFixed(1) +
          " ms · 模型 " +
          (d.actors ?? 0) +
          " · Draw " +
          (d.calls ?? 0) +
          " · 特效 " +
          (d.vfx?.instances ?? 0) +
          " · 粒子 " +
          (d.vfx?.particles ?? 0),
      );
      frames = 0;
      sum = 0;
      start = now;
    }
    el.addEventListener("battle-render", sample, true);
    return () => {
      el.removeEventListener("battle-render", sample, true);
      el.removeEventListener("wheel", wheel);
    };
  }, []);
  const m = frame.map;
  return (
    <div
      className="wb-arena"
      ref={root}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button === 1 || e.button === 2) {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
        }
      }}
      onPointerMove={(e) => {
        if (drag.current) {
          const d = drag.current;
          setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y });
        }
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    >
      <div
        className="battle-stage"
        style={
          {
            "--terrain": m.terrain ? 'url("' + m.terrain + '")' : "none",
            "--map-width": m.width,
            "--map-height": m.height,
            "--ground-depth": m.height + 2*m.backMargin,
            "--projection": m.projection,
            "--backdrop-width": m.backdropWidth,
            "--arena-pan-x": pan.x + "px",
            "--arena-pan-y": pan.y + "px",
            "--arena-zoom": zoom,
            transform:
              "translate(" + pan.x + "px," + pan.y + "px) scale(" + zoom + ")",
          } as CSSProperties
        }
      >
        <Battlefield
          deploymentAudio={deploymentAudio}
          frame={frame}
          me={0}
          playback={frame.lab.paused ? 0 : frame.lab.speed / 4}
          focusId={frame.lab.selected ?? undefined}
          diagnostics
          effectQuality={quality}
          geometry={geometry}
          play={point}
        />
      </div>
      <div className="wb-arena-toolbar">
        <div className="wb-arena-actions">{children}</div>
        <div className="wb-fx-options">
          <Choice
            label="特效画质"
            compact
            value={quality}
            items={[
              { id: "high", name: "画质 · 高" },
              { id: "low", name: "画质 · 低" },
              { id: "off", name: "画质 · 关" },
            ]}
            onChange={(v) => setQuality(v as typeof quality)}
          />
          <label title="在特效上显示法术和持续区域的判定边界，以及飞行中的弹体位置">
            <input
              type="checkbox"
              checked={geometry}
              onChange={(e) => showGeometry(e.target.checked)}
            />
            判定范围
          </label>
        </div>
      </div>
      <output className="wb-stats">
        Tick {frame.tick}　{frame.lab.paused ? "暂停" : "运行"}　{metrics}
        {action && " · " + action}
      </output>
    </div>
  );
}
export default function Workbench({ catalog }: { catalog: Catalog }) {
  const [session, setSession] = useState(0);
  return (
    <WorkbenchSession
      key={session}
      catalog={catalog}
      restarted={session > 0}
      restart={() => setSession(n => n + 1)}
    />
  );
}
function WorkbenchSession({ catalog, restarted, restart }: {
  catalog: Catalog;
  restarted: boolean;
  restart: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const [showAnchors, setShowAnchors] = useState(false);
  const [showRange, setShowRange] = useState(false);
  const [connection, reconnect] = useState(0);
  const { frame, extras, events, error, ended, send } =
    useLaboratory(connection);
  const cards = useMemo(
    () => [
      ...catalog.cards.map((c) => ({ ...c, image: cardArt(c) })),
      ...extras
        .filter((c) => !catalog.cards.some((p) => p.id === c.id))
        .map((c) => ({
          ...c,
          image:
            cardArt(c) || portraits[`./workbench-portraits/${c.id}.webp`] || "",
        })),
    ],
    [catalog, extras],
  );
  const objects = useMemo(() => [...cards, ...scenery.map(c => ({ ...c, image: cardArt(c) }))], [cards]);
  const [slots, setSlots] = useState(savedSlots),
    [id, setId] = useState(
      () =>
        new URLSearchParams(location.search).get("model") ??
        savedSlots()[0] ??
        "",
    );
  const [team, setTeam] = useState(0),
    [mode, setMode] = useState("place"),
    [dummy, setDummy] = useState<Dummy | null>(null);
  const [tab, setTab] = useState(() => {
      if (restarted) return "battle";
      const view = new URLSearchParams(location.search).get("view");
      if (view === "models") return "model";
      return view === "mounts" || view === "comparison" || view === "effects" || view === "photo" ? view : "battle";
    }),
    [alternateId, setAlternateId] = useState(""),
    [memberId, setMemberId] = useState(""),
    [deathId, setDeathId] = useState(""),
    [library, setLibrary] = useState(false),
    [detailsOpen, setDetailsOpen] = useState(false),
    [toolGroup, setToolGroup] =
      useState<(typeof toolGroups)[number]>("部署与单位");
  const [query, setQuery] = useState(""),
    [category, setCategory] = useState("all");
  const [paused, setPaused] = useState(false),
    [speed, setSpeed] = useState(4),
    [hidden, setHidden] = useState(document.hidden);
  const [skills, setSkills] = useState<Record<string, string>>({}),
    [spellSkill, setSpellSkill] = useState(false);
  const [scene, setScene] = useState("dummy"),
    [effect, setEffect] = useState("freeze"),
    [zoom, setZoom] = useState(1),
    [reset, setReset] = useState(0);
  const card = cards.find((c) => c.id === id),
    skill = card && (skills[id] ?? card.skills[0]?.id);
  const object = objects.find((c) => c.id === id);
  const members = membersData as Record<string, string[]>;
  const group = members[id];
  const kind = group ? (group.includes(memberId) ? memberId : group[0]) : id;
  const body = profileFor({ kind, team, alternateForm: alternateId === kind });
  const death = body && followupProfile(body);
  const profile = deathId === body?.asset && death ? death : body;
  const current = frame?.units.find((u) => u.id === frame.lab.selected);
  const focusedSkill = cards
    .flatMap((c) => c.skills)
    .find((s) => s.id === frame?.lab.skill);
  const blocked = tab !== "battle" || library || hidden;
  const ready = !!frame && !ended;
  const activeSkill =
    card?.type === "spell" && !spellSkill
      ? null
      : id === "mirror" && spellSkill
        ? "mirror"
        : skill || null;
  const deploymentKind = dummy ?? card?.id;
  const deploymentTeam = dummy ? 1 - team : team;
  const deploymentSkill = dummy ? null : activeSkill;
  const deploymentAudio = useMemo(
    () => deploymentKind ? { kind: deploymentKind, team: deploymentTeam, skill: deploymentSkill } : undefined,
    [deploymentKind, deploymentTeam, deploymentSkill],
  );
  useEffect(() => {
    try {
      localStorage.setItem(storage, JSON.stringify(slots));
    } catch {}
  }, [slots]);
  useEffect(() => {
    const change = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => {
    if (ready) send({ action: "clock", paused: paused || blocked, speed });
  }, [ready, paused, blocked, speed]);
  function pick(key: string) {
    setId(key);
    setDummy(null);
    setSpellSkill(false);
  }
  function toggleDummy(kind: Dummy) {
    setDummy(previous => previous === kind ? null : kind);
    setMode("place");
  }
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (
        (tab !== "battle" && tab !== "model" && tab !== "mounts") || hidden || library ||
        e.defaultPrevented || e.isComposing || e.shiftKey ||
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector('dialog[open],.wb [role="combobox"][aria-expanded="true"]') ||
        (e.target instanceof Element && e.target.closest(
          'textarea,input:not([type="range"]):not([type="checkbox"]),[contenteditable="true"],[role="listbox"]',
        ))
      )
        return;
      if (tab === "battle" && /^[1-8]$/.test(e.key)) {
        const key = slots[Number(e.key) - 1];
        if (key) pick(key);
      } else if (/^[qwerasdf]$/i.test(e.key)) {
        const button = root.current?.querySelector<HTMLButtonElement>(
          `button[aria-keyshortcuts="${e.key.toUpperCase()}"]`,
        );
        if (button && !button.disabled) {
          e.preventDefault();
          button.click();
        }
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [slots, tab, hidden, library]);
  function removeSlot(key: string) {
    const next = slots.filter((s) => s !== key);
    setSlots(next);
    if (id === key) pick(next[0] ?? "");
  }
  function selectObject(key: string) {
    if (
      tab === "battle" &&
      cards.some((c) => c.id === key) &&
      !slots.includes(key) &&
      slots.length < 8
    )
      setSlots([...slots, key]);
    pick(key);
  }
  function point(x: number, y: number) {
    if (!ready || blocked || !frame) return;
    if (mode === "select") {
      const near = frame.units
        .map((u) => ({ u, d: Math.hypot(u.x - x, u.y - y) }))
        .filter(({ u, d }) => d <= Math.max(23, u.radius + 8))
        .sort((a, b) => a.d - b.d)[0];
      send({ action: "select", id: near?.u.id ?? null });
    } else if (dummy || card) {
      send({
        action: "deploy",
        team: dummy ? 1 - team : team,
        card: dummy ?? id,
        skill: dummy ? null : activeSkill,
        x,
        y,
      });
    }
  }
  const matches = library
    ? objects.filter(
        (c) =>
          (tab !== "mounts" || profileFor({ kind: members[c.id]?.[0] ?? c.id, team })) &&
          (category === "all" || cardCategory(c) === category) &&
          (c.name + " " + c.id)
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      )
    : [];
  const panel = (
    <ShortcutButton hotkey="Q" title="切换红蓝阵营" onClick={() => setTeam(t => 1 - t)}>
      {team === 0 ? "蓝方" : "红方"}
    </ShortcutButton>
  );
  const modelOptions = (
    <section>
      <h2>{object?.name} · 模型</h2>
      {group && group.length > 1 && (
        <Choice
          label="编队成员"
          value={kind}
          items={group.map((id) => ({
            id,
            name: cards.find((c) => c.id === id)?.name ?? id,
          }))}
          onChange={setMemberId}
        />
      )}
      {body && death && (
        <Choice
          label="模型阶段"
          value={deathId === body.asset ? "death" : "body"}
          items={[
            { id: "body", name: "本体" },
            { id: "death", name: "死亡后续模型" },
          ]}
          onChange={(v) => setDeathId(v === "death" ? body.asset : "")}
        />
      )}
      {alternateProfile(kind) && (
        <Choice
          label="形态"
          value={alternateId === kind ? "alternate" : "base"}
          items={[
            { id: "base", name: "基础形态" },
            { id: "alternate", name: "变身形态" },
          ]}
          onChange={(v) =>
            setAlternateId(v === "alternate" ? kind : "")
          }
        />
      )}
      {panel}
    </section>
  );
  return (
    <section className="wb" ref={root}>
      <div className="wb-head">
        <h1>卡牌开发工作台</h1>
        {tab !== "comparison" && <button
          className="wb-object"
          aria-label="选择对象"
          onClick={() => {
            setQuery("");
            setCategory("all");
            setLibrary(true);
          }}
        >
          {object?.image && <img src={object.image} alt="" />}
          <span>选择对象</span>
          <b>{object?.name ?? "未选择"}</b>
          <span aria-hidden="true">▾</span>
        </button>}
        <div className="wb-row">
          <button
            aria-pressed={tab === "battle"}
            onClick={() => setTab("battle")}
          >
            实战观察
          </button>
          <button
            aria-pressed={tab === "model"}
            onClick={() => setTab("model")}
          >
            模型与动作
          </button>
          <button aria-pressed={tab === "comparison"} onClick={() => setTab("comparison")}>
            模型对比
          </button>
          <button aria-pressed={tab === "photo"} onClick={() => setTab("photo")}>
            卡面摄影
          </button>
          <button
            aria-pressed={tab === "audio"}
            onClick={() => setTab("audio")}
          >
            音效试听
          </button>
          <button
            aria-pressed={tab === "effects"}
            onClick={() => setTab("effects")}
          >
            特效预览
          </button>
          <button aria-pressed={tab === "mounts"} onClick={() => {
            if (!profile) pick("ashe");
            setTab("mounts");
          }}>通用特效挂载</button>
          <button aria-pressed={tab === "info"} onClick={() => setTab("info")}>
            卡牌资料
          </button>
        </div>
      </div>
      {error && tab === "battle" && (
        <p role="alert" className="error">
          {error}{" "}
          {ended && (
            <button onClick={() => reconnect((v) => v + 1)}>重新连接</button>
          )}
        </p>
      )}
      {tab === "battle" ? (
        <div className="wb-layout">
          <aside className="wb-tools wb-battle-tools">
            <div className="wb-tool-tabs">
              {toolGroups.map((g) => (
                <button
                  key={g}
                  aria-pressed={toolGroup === g}
                  onClick={() => setToolGroup(g)}
                >
                  {g}
                </button>
              ))}
            </div>
            <section className="wb-deploy" hidden={toolGroup !== "部署与单位"}>
              <h2>实验快捷槽</h2>
              <div className="wb-slots">
                {slots.map((key, i) => {
                  const c = cards.find((v) => v.id === key);
                  return (
                    <button
                      key={key}
                      aria-pressed={id === key && !dummy}
                      onClick={() => pick(key)}
                      title={c?.name ?? key}
                    >
                      <small>{i + 1}</small>
                      {c?.name ?? key}
                    </button>
                  );
                })}
              </div>
              {!slots.length && <p>使用「选择对象」添加快捷槽。</p>}
              <div className="wb-title">
                <strong>
                  待放置 ·{" "}
                  {dummy ? dummyLabels[dummy] : (card?.name ?? "未选可部署对象")}
                </strong>
              </div>
              {card &&
                !dummy &&
                (card.skills.length > 0 || id === "mirror") && (
                  <div className="wb-row">
                    {card.type === "spell" && (
                      <label>
                        <input
                          type="checkbox"
                          checked={spellSkill}
                          onChange={(e) => setSpellSkill(e.target.checked)}
                        />
                        启用法术技能
                      </label>
                    )}
                    {!!card.skills.length && (
                      <Choice
                        compact
                        label="预选技能"
                        value={skill ?? ""}
                        items={
                          card.type === "spell"
                            ? card.skills
                            : [{ id: "", name: "无主动技能" }, ...card.skills]
                        }
                        onChange={(v) => setSkills({ ...skills, [id]: v })}
                      />
                    )}
                  </div>
                )}
              {object && !card && !dummy && (
                <p>
                  {id === "match" || id === "interface_audio"
                    ? `${object.name}可在音效页试听。`
                    : "此建筑已在场上，使用「选择单位」查看。"}
                </p>
              )}
              <div className="wb-row wb-placement">
                {panel}
                <ShortcutButton
                  hotkey="W" title="切换放置或选择单位"
                  onClick={() => setMode(m => m === "place" ? "select" : "place")}
                >
                  {mode === "place" ? "放置" : "选择单位"}
                </ShortcutButton>
                <ShortcutButton
                  hotkey="A" aria-pressed={dummy === "training_unit_dummy"}
                  onClick={() => toggleDummy("training_unit_dummy")}
                >
                  {dummyLabels.training_unit_dummy}
                </ShortcutButton>
                <ShortcutButton
                  hotkey="S" aria-pressed={dummy === "training_dummy"}
                  onClick={() => toggleDummy("training_dummy")}
                >
                  {dummyLabels.training_dummy}
                </ShortcutButton>
              </div>
            </section>
            <section className="wb-scene" hidden={toolGroup !== "场景与事件"}>
              <h2>实验场景</h2>
              <div className="wb-row">
                <Choice
                  compact
                  label="实验场景"
                  value={scene}
                  items={Object.entries({
                    dummy: "木桩练习",
                    duel: "单体对战",
                    surround: "敌人包围",
                    bridge: "拥挤过桥",
                    pincer: "远近夹击",
                  }).map(([id, name]) => ({ id, name }))}
                  onChange={setScene}
                />
                <button
                  disabled={!ready || !card}
                  onClick={() =>
                    send({
                      action: "scene",
                      scene,
                      card: id,
                      skill: activeSkill,
                      team,
                    })
                  }
                >
                  重建场景
                </button>
              </div>
              <div className="wb-row">
                <button
                  disabled={!ready || !frame?.lab.paused}
                  onClick={() => send({ action: "step" })}
                >
                  单步 1 Tick
                </button>
                <Choice
                  compact
                  label="战斗速度"
                  value={String(speed)}
                  items={[1, 2, 4].map((n) => ({
                    id: String(n),
                    name: String(n / 4) + "×",
                  }))}
                  onChange={(v) => setSpeed(Number(v))}
                />
              </div>
            </section>
            <section className="wb-unit" hidden={toolGroup !== "部署与单位"}>
              <h2>操作单位</h2>
              {current ? (
                <>
                  <strong>
                    {current.name ??
                      cards.find((c) => c.id === current.kind)?.name ??
                      current.kind}{" "}
                    #{current.id}
                  </strong>
                  <p>
                    {current.team ? "红方" : "蓝方"} · 生命 {current.hp}/
                    {current.maxHp} ·{" "}
                    {current.activity !== "Transforming" &&
                      (current.visual?.formTicks ?? 0) > 0 &&
                      "换形中 · "}
                    {activities[current.activity] ?? current.activity}
                  </p>
                  {current.attack && (
                    <p>
                      起手 {current.attack.start} · 出手{" "}
                      {current.attack.release} · 收招 {current.attack.end}
                    </p>
                  )}
                  <p>
                    编队{" "}
                    {frame!.lab.members?.map((v) => "#" + v).join("、") ??
                      "独立单位"}
                    {current.controls.length > 0 &&
                      " · " + current.controls.join(" · ")}
                  </p>
                  <div className="wb-row">
                    <ShortcutButton hotkey="D"
                      disabled={!frame?.lab.skill || !ready}
                      onClick={() => send({ action: "cast" })}
                    >
                      {focusedSkill?.name ?? frame?.lab.skill ?? "无主动技能"}
                    </ShortcutButton>
                    {["gnar", "aatrox"].includes(current.kind) && (
                      <button
                        disabled={!ready}
                        onClick={() => send({ action: "transform" })}
                      >
                        切换形态
                      </button>
                    )}
                    <Choice
                      compact
                      label="控制效果"
                      value={effect}
                      items={Object.entries({
                        freeze: "冻结",
                        stun: "眩晕",
                        root: "禁锢",
                        silence: "沉默",
                        stasis: "凝滞",
                        blind: "致盲",
                        moveSlow: "移动减速",
                        attackSlow: "攻击减速",
                      }).map(([id, name]) => ({ id, name }))}
                      onChange={setEffect}
                    />
                    <button
                      disabled={!ready}
                      onClick={() => send({ action: "control", kind: effect })}
                    >
                      {effect === "blind" ? "施加 1 次" : "施加 1 秒"}
                    </button>
                  </div>
                </>
              ) : (
                <p>部署一个单位，或在选择模式下点击场上单位。</p>
              )}
            </section>
            <section className="wb-events" hidden={toolGroup !== "场景与事件"}>
              <h2>
                战斗事件 <small>最近 {events.length} 条</small>
              </h2>
              <ol className="wb-log">
                {events
                  .slice()
                  .reverse()
                  .map((e) => (
                    <li key={e.seq}>
                      <b>
                        {e.tick}　{facts[e.fact.kind] ?? e.fact.kind}
                      </b>{" "}
                      <code>{JSON.stringify(e.fact.data)}</code>
                    </li>
                  ))}
              </ol>
            </section>
          </aside>
          <section className="wb-display">
            {frame ? (
              <Stage
                deploymentAudio={deploymentAudio}
                frame={frame}
                point={point}
                zoom={zoom}
                setZoom={setZoom}
                reset={reset}
              >
                <button disabled={!ready} onClick={() => setPaused((v) => !v)}>
                  {paused ? "继续战斗" : "暂停战斗"}
                </button>
                <ShortcutButton hotkey="E" disabled={!ready} onClick={() => send({ action: "clear" })}>
                  清场
                </ShortcutButton>
                <ShortcutButton hotkey="F"
                  disabled={!ready || !current}
                  title="让选中的单位死亡"
                  onClick={() => current && send({ action: "kill", id: current.id })}
                >
                  死亡
                </ShortcutButton>
                <ShortcutButton hotkey="R" title="重新开启实战观察" onClick={restart}>重置</ShortcutButton>
              </Stage>
            ) : (
              <p>正在连接实验场…</p>
            )}
            <div className="wb-row wb-zoom">
              <label>
                战场缩放{" "}
                <input
                  aria-label="战场缩放"
                  type="range"
                  min="1"
                  max="3"
                  step=".1"
                  value={zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                />
              </label>
              <button
                onClick={() => {
                  setZoom(1);
                  setReset((v) => v + 1);
                }}
              >
                复位视角
              </button>
            </div>
          </section>
        </div>
      ) : tab === "comparison" ? (
        <Suspense fallback={<p>加载模型对比…</p>}><ModelComparison /></Suspense>
      ) : tab === "photo" ? (
        <Suspense fallback={<p>载入摄影棚…</p>}>
          <PhotoStudio
            key={id}
            id={id}
            card={card}
            objects={objects}
            team={team}
            alternate={alternateId === kind ? kind : ""}
          />
        </Suspense>
      ) : tab === "mounts" && profile ? (
        <Suspense fallback={<p>载入通用特效挂载…</p>}>
          <MountPreview profile={profile} kind={kind} team={team} alternateForm={alternateId === kind}
            showAnchors={showAnchors} toggleAnchors={() => setShowAnchors(v => !v)}>
            {modelOptions}
          </MountPreview>
        </Suspense>
      ) : tab === "effects" ? (
        <Suspense fallback={<p>载入原生特效…</p>}>
          <EffectPreview
            team={team}
            showRange={showRange}
            onToggleRange={() => setShowRange(v => !v)}
            key={id}
            kind={id}
            skills={card?.skills ?? []}
            members={group ?? []}
          />
        </Suspense>
      ) : tab === "audio" ? (
        <Suspense fallback={<p>载入音效目录…</p>}>
          <AudioPreview key={id} kind={id} name={object?.name ?? "未选对象"} />
        </Suspense>
      ) : tab === "info" ? (
        <section className="wb-info" aria-label="卡牌资料正文" tabIndex={0}>
          {card ? (
            <>
              <button
                className="wb-info-open"
                onClick={() => setDetailsOpen(true)}
              >
                查看大厅信息面板
              </button>
              <CardInformation
                key={id}
                card={card}
                selected={skills[id] ?? ""}
                choose={(s) => setSkills({ ...skills, [id]: s })}
              />
            </>
          ) : (
            <p>{object?.name ?? "当前对象"}暂无卡牌资料。</p>
          )}
        </section>
      ) : profile ? (
        <Suspense fallback={<p>正在加载模型…</p>}>
          <ModelPreview key={id + "/" + profile.asset} profile={profile}
            showAnchors={showAnchors} toggleAnchors={() => setShowAnchors(v => !v)}>
            {modelOptions}
          </ModelPreview>
        </Suspense>
      ) : (
        <p className="wb-empty">
          {object?.name ?? "当前对象"}暂无可预览的模型。
        </p>
      )}
      {library && (
        <Modal title="选择对象" closeOnCancel={false} onClose={() => setLibrary(false)}>
          <div className="wb-picker">
            <div className="wb-picker-filters">
              <input
                autoFocus
                aria-label="搜索卡牌"
                title="按名称或 ID 搜索"
                placeholder="搜索"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="wb-categories" role="group" aria-label="卡牌分类">
                {objectFilters.map(([key, title]) => (
                  <button
                    key={key}
                    aria-pressed={category === key}
                    onClick={() => setCategory(key)}
                  >
                    <img
                      src={"/play/media/preparation/" + key + ".svg"}
                      alt=""
                    />
                    {title}
                  </button>
                ))}
              </div>
            </div>
            <div className="wb-grid">
              {!matches.length && <p>没有匹配的对象。</p>}
              {matches.map((c) => (
                <button
                  key={c.id}
                  data-value={c.id}
                  aria-pressed={id === c.id}
                  onClick={() => selectObject(c.id)}
                >
                  {c.image ? (
                    <img loading="lazy" src={c.image} alt="" />
                  ) : (
                    <span className="wb-placeholder" aria-hidden="true">
                      {c.name}
                    </span>
                  )}
                  <span>{c.name}</span>
                </button>
              ))}
            </div>
            {tab === "battle" && (
              <div className="wb-slots">
                <strong>快捷槽 {slots.length}/8</strong>
                {slots.map((s, i) => (
                  <button
                    key={s}
                    onClick={() => removeSlot(s)}
                    aria-label={"移除 " + s}
                  >
                    {i + 1} · {cards.find((c) => c.id === s)?.name ?? s} ×
                  </button>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}
      {card &&
        detailsOpen &&
        createPortal(
          <CardDetails
            card={card}
            selected={skills[id] ?? ""}
            choose={(s) => setSkills({ ...skills, [id]: s })}
            close={() => setDetailsOpen(false)}
            backLabel="返回工作台"
          />,
          document.body,
        )}
    </section>
  );
}
