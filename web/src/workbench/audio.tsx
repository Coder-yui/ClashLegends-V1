import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { cuePeakGain, getMixer, playCue, type Cue } from "../platform/mixer";
import sourceData from "../workbench-audio-sources.json" with { type: "json" };
import {
  audioCatalog,
  clipGainDb,
  clipSlice,
  profileForSound,
  profileSelections,
  type Selection,
  type ClipEvent,
} from "../audio/catalog";

type Bank = { bank: number; buffer: AudioBuffer };
type Slice = ReturnType<typeof clipSlice>;
const evolutionLabels: Record<string, string> = {
  "fold:sustain": "进入休眠 · 收起",
  "wake:sustain": "正在唤醒 · 展开",
  "engine:sustain": "运转 · 引擎循环",
  "active:cast": "海克斯修复",
};
const mirrorLabels: Record<string, string> = {
  "mirror:mark": "普通 Q · 成镜",
  "mirror:burst": "普通 Q · 引爆",
  "mirror:mark_enhanced": "强化 RQ · 成镜",
  "mirror:burst_enhanced": "强化 RQ · 引爆",
};
const standardLabels: Record<string, string> = {
  "haste_aura:sustain": "攻速光环 · 军旗循环",
};
const voidSpawnLabels: Record<string, string> = {
  "deploy:start": "出生 · 吐出",
  "deploy:land": "出生 · 落地",
  "active:cast": "虚空强化",
};
const interfaceCues: Record<Cue, string> = {
  click: "点击",
  select: "选择",
  confirm: "确认",
  back: "返回",
};

const eventColors = [
  "#95d4da",
  "#e8c487",
  "#b3c7fa",
  "#edaeab",
  "#afd6a3",
  "#d5b5e7",
];

type ClipSource = {
  file: string;
  external?: string;
  edit?: string;
  wwise?: string;
  productionDb?: number;
  native: {
    stage: string;
    db?: number[];
    appliedDb?: number;
    fileDb?: number;
    events?: number[];
  };
  layers?: string;
};
const sources: ClipSource[] = sourceData;
const signed = (db: number) => (db > 0 ? "+" : "") + Number(db.toFixed(2));
const decibels = (db: number) => signed(db) + " dB";

// QSpawn and Shutdown Off share media, but have different original gains.
// Attribute the -6 dB correction to the wake event in both the picker and details.
function nativeGain(id: number, spec: ClipEvent): ClipSource["native"] {
  if (spec.container === 1012314737)
    return { stage: "split", fileDb: -9, appliedDb: -6, db: [-15], events: [2328798914] };
  return sources[id].native;
}

function gainLabels(id: number, spec: ClipEvent) {
  const { productionDb = 0 } = sources[id];
  const { stage, db, appliedDb = 0 } = nativeGain(id, spec);
  const runtimeDb = clipGainDb(id, spec);
  const playbackDb = runtimeDb - appliedDb;
  let original = "待核实";
  if (stage === "external") original = "不适用（外来音效）";
  else if (stage === "client") original = "原文件基准（客户端）";
  else if (db?.length) {
    original =
      (db.length > 1 ? "分层 " : "") + db.map(signed).join(" / ") + " dB";
  }
  const project = decibels(productionDb + playbackDb);
  return { original, project, playbackDb, runtimeDb };
}

function SourceDetails({ id, spec }: { id: number; spec: ClipEvent }) {
  const {
    external,
    file,
    edit,
    wwise,
    layers,
    productionDb = 0,
  } = sources[id];
  const native = nativeGain(id, spec);
  const { original, project, playbackDb, runtimeDb } = gainLabels(id, spec);
  const placement: Record<string, string> = {
    file: "随事件写入文件",
    client: "以客户端发布文件为基准",
    playback: `播放时施加 ${decibels(native.appliedDb ?? 0)}`,
    split: `文件已含 ${decibels(native.fileDb ?? 0)}，播放时补齐 ${decibels(native.appliedDb ?? 0)}`,
  };
  const allocation = placement[native.stage];
  const playback = [`播放节点总增益 ${decibels(runtimeDb)}`];
  if (spec.pitch_range_cents)
    playback.push(`对局音高 ${spec.pitch_cents ? "+" + spec.pitch_cents + " " : ""}±${spec.pitch_range_cents} 音分，试听使用原音高`);
  else if (spec.pitch_cents)
    playback.push(`对局音高 ${spec.pitch_cents > 0 ? "+" : ""}${spec.pitch_cents} 音分，试听使用原音高`);
  if (spec.highpass_hz) playback.push(`对局高通滤波 ${spec.highpass_hz} Hz，试听保留原声`);
  if (spec.loop_samples) {
    const [start, end] = spec.loop_samples.map(frame => (frame / 44100).toFixed(3));
    playback.push(`对局${spec.random_seek ? "随机起播，" : ""}循环区间 ${start}–${end} 秒`);
  }
  if (spec.container) playback.push(`Wwise 容器 ${spec.container}`);
  if (spec.delay) playback.push(`起音延迟 ${spec.delay * 1000} 毫秒`);
  if (spec.fade_in) playback.push(`进入时${spec.fade_in_curve === "sine_recip" ? "按 SineRecip 曲线" : "线性"}淡入 ${spec.fade_in} 秒`);
  if (spec.initial_seconds && spec.initial_gain_db !== undefined)
    playback.push(`前 ${spec.initial_seconds} 秒叠加 ${signed(spec.initial_gain_db)} dB`);
  if (spec.stop_delay) playback.push(`退出后 ${spec.stop_delay} 秒停止`);
  if (spec.fade_out && !spec.natural_tail) {
    const curve = spec.fade_out_curve === "exp1" ? "Exp1 曲线" : spec.fade_out_curve === "log3" ? "Log3 曲线" :
      spec.fade_out_curve === "sine_recip" ? "SineRecip 曲线" : "线性";
    playback.push(`退出时${curve}淡出 ${spec.fade_out} 秒`);
  }
  return (
    <dl className="wb-source-details" aria-label="当前变体的音频来源与处理">
      <dt>素材来源</dt>
      <dd>
        {external ?? "英雄联盟"} <code>{file}</code>
      </dd>
      <dt>素材加工</dt>
      <dd>{edit ?? "未加工，保留原声"}</dd>
      <dt>原版增益</dt>
      <dd>
        {original}
        {allocation && " · " + allocation}
        {wwise && " · " + wwise}
        {!wwise &&
          !layers &&
          native.events &&
          ` · 事件 ${native.events.join("、")}`}
        {layers && <small className="wb-layer-gains">{layers}</small>}
      </dd>
      <dt>项目增益</dt>
      <dd>
        {project}（ 制作 {decibels(productionDb)}，额外播放{" "}
        {decibels(playbackDb)}）
      </dd>
      <dt>对局播放</dt>
      <dd>{playback.join(" · ")}</dd>
    </dl>
  );
}

const ClipCatalog = memo(function ClipCatalog({
  events,
  event,
  variant,
  choose,
}: {
  events: Selection[];
  event: number;
  variant: number;
  choose: (event: number, variant: number) => void;
}) {
  return (
    <div className="wb-clip-catalog" aria-label="事件与音源变体">
      {events.map(({ name, spec }, e) => (
        <section
          key={name}
          style={
            {
              "--event-color": eventColors[e % eventColors.length],
            } as CSSProperties
          }
        >
          <h3>{name}</h3>
          <div>
            {spec.pool.map((id, i) => {
              const { original, project } = gainLabels(id, spec);
              return (
                <button
                  key={i}
                  data-silent
                  aria-label={name + " 变体 " + (i + 1)}
                  aria-description={`原版增益 ${original}，项目增益 ${project}`}
                  aria-pressed={event === e && variant === i}
                  onClick={() => choose(e, i)}
                >
                  <span aria-hidden="true">▸</span> {i + 1}{" "}
                  <small>{clipSlice(id, spec).duration.toFixed(2)}s</small>
                  {sources[id].edit && <small> · 已加工</small>}
                  <small className="wb-source-label">原版增益 {original}</small>
                  <small className="wb-project-gain">项目增益 {project}</small>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
});

function ClipBrowser({
  events,
  cache,
}: {
  events: Selection[];
  cache: RefObject<Bank | null>;
}) {
  const [event, setEvent] = useState(0),
    [variant, setVariant] = useState(0);
  const selected = events[event];
  const id = selected.spec.pool[variant];
  const slice = clipSlice(id, selected.spec);
  const [position, setPosition] = useState(0);
  const [state, setState] = useState<
    "idle" | "loading" | "playing" | "paused" | "error" | "ended"
  >("idle");
  const request = useRef<AbortController | null>(null);
  const voice = useRef<{
    node: AudioBufferSourceNode;
    origin: number;
    duration: number;
  } | null>(null);
  const frame = useRef(0);

  function halt() {
    request.current?.abort();
    request.current = null;
    const active = voice.current;
    voice.current = null;
    active?.node.stop();
    cancelAnimationFrame(frame.current);
  }
  function pause() {
    const active = voice.current;
    if (active)
      setPosition(
        Math.min(
          active.duration,
          active.node.context.currentTime - active.origin,
        ),
      );
    halt();
    setState("paused");
  }
  useEffect(() => {
    function hide() {
      if (document.hidden && (voice.current || request.current)) pause();
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      halt();
    };
  }, []);

  const play = useCallback(
    async (offset: number, clip: Slice) => {
      halt();
      setPosition(offset);
      if (offset >= clip.duration) {
        setState("ended");
        return;
      }
      const controller = new AbortController();
      request.current = controller;
      setState("loading");
      try {
        const { context, effects } = getMixer();
        if (context.state !== "running") await context.resume();
        let buffer =
          cache.current?.bank === clip.bank ? cache.current.buffer : undefined;
        if (!buffer) {
          const response = await fetch(
            "/play/media/audio/" + audioCatalog.files[clip.bank],
            { signal: controller.signal },
          );
          if (!response.ok) throw Error();
          buffer = await context.decodeAudioData(await response.arrayBuffer());
        }
        if (controller.signal.aborted) return;
        cache.current = { bank: clip.bank, buffer };
        const node = context.createBufferSource(),
          gain = context.createGain();
        node.buffer = buffer;
        gain.gain.value = clip.gain;
        node.connect(gain).connect(effects);
        const origin = context.currentTime - offset;
        node.onended = () => {
          node.disconnect();
          gain.disconnect();
          if (voice.current?.node !== node) return;
          voice.current = null;
          cancelAnimationFrame(frame.current);
          setPosition(clip.duration);
          setState("ended");
        };
        node.start(0, clip.start + offset, clip.duration - offset);
        voice.current = { node, origin, duration: clip.duration };
        setState("playing");
        function progress() {
          setPosition(Math.min(clip.duration, context.currentTime - origin));
          frame.current = requestAnimationFrame(progress);
        }
        frame.current = requestAnimationFrame(progress);
      } catch {
        if (!controller.signal.aborted) setState("error");
      } finally {
        if (request.current === controller) request.current = null;
      }
    },
    [cache],
  );
  const active = state === "loading" || state === "playing";
  function seek(offset: number) {
    if (active) void play(offset, slice);
    else {
      setPosition(offset);
      setState(offset >= slice.duration ? "ended" : "paused");
    }
  }
  const choose = useCallback(
    (e: number, i: number) => {
      const spec = events[e].spec;
      setEvent(e);
      setVariant(i);
      void play(0, clipSlice(spec.pool[i], spec));
    },
    [events, play],
  );
  return (
    <>
      <ClipCatalog
        events={events}
        event={event}
        variant={variant}
        choose={choose}
      />
      <div className="wb-player">
        <SourceDetails id={id} spec={selected.spec} />
        <strong>
          {selected.name} · 变体 {variant + 1}
        </strong>
        <label htmlFor="wb-clip-time">
          片段进度{" "}
          <output>
            {position.toFixed(2)} / {slice.duration.toFixed(2)} 秒
          </output>
        </label>
        <input
          id="wb-clip-time"
          aria-label="音频时间轴"
          type="range"
          min={0}
          max={slice.duration}
          step="any"
          value={position}
          onChange={(e) => seek(Number(e.target.value))}
          onKeyDown={(e) => {
            const delta = Math.min(0.1, slice.duration / 20);
            const next: Record<string, number> = {
              ArrowRight: position + delta,
              ArrowLeft: position - delta,
              Home: 0,
              End: slice.duration,
            };
            if (e.key in next) {
              e.preventDefault();
              seek(Math.min(slice.duration, Math.max(0, next[e.key])));
            }
          }}
        />
        <div className="wb-row">
          <button
            data-silent
            onClick={() =>
              active
                ? pause()
                : void play(state === "ended" ? 0 : position, slice)
            }
          >
            {active ? "暂停" : state === "paused" ? "继续播放" : "播放片段"}
          </button>
          <button
            data-silent
            disabled={state === "idle"}
            onClick={() => {
              halt();
              setPosition(0);
              setState("idle");
            }}
          >
            停止
          </button>
          <output role="status">
            {
              {
                idle: "",
                playing: "播放中",
                loading: "载入中",
                paused: "已暂停",
                ended: "播放完毕",
                error: "音频载入失败，可重试",
              }[state]
            }
          </output>
        </div>
      </div>
    </>
  );
}

export default function AudioPreview({
  kind,
  name,
}: {
  kind: string;
  name: string;
}) {
  const [team, setTeam] = useState("0"),
    [form, setForm] = useState("0");
  const cache = useRef<Bank | null>(null);
  const hasAlternate = audioCatalog.variants[kind + "/1/0"] !== undefined;
  const profile = profileForSound(
    kind,
    Number(team),
    hasAlternate && form === "1",
  );
  const events = useMemo(() => profileSelections(profile).map(({ name, spec }) => ({
    name: (kind === "void_spawn" || kind === "void_spawn_single" ? voidSpawnLabels :
      kind === "evolution_turret" ? evolutionLabels :
      kind === "demacian_standard" ? standardLabels : mirrorLabels)[name] ?? name, spec,
  })), [kind, profile]);
  if (kind === "interface_audio") {
    return (
      <section className="wb-audio-panel">
        <h2>{name}</h2>
        <p>项目合成音。浏览器用正弦波生成这四种提示音。</p>
        <dl className="wb-source-details">
          <dt>原版增益</dt>
          <dd>不适用（项目合成音）</dd>
          <dt>项目增益</dt>
          <dd>
            每个音符的包络峰值 {decibels(20 * Math.log10(cuePeakGain))}（振幅{" "}
            {cuePeakGain}）
          </dd>
        </dl>
        <div className="wb-row">
          {(Object.keys(interfaceCues) as Cue[]).map((cue) => (
            <button key={cue} data-silent onClick={() => void playCue(cue)}>
              {interfaceCues[cue]}
            </button>
          ))}
        </div>
      </section>
    );
  }
  return (
    <section className="wb-audio-panel">
      <header className="wb-title">
        <h2>{name} · 音效</h2>
        <div className="wb-row">
          <div className="wb-segments" role="group" aria-label="音效阵营">
            {["蓝方", "红方"].map((v, i) => (
              <button
                key={v}
                aria-pressed={team === String(i)}
                onClick={() => setTeam(String(i))}
              >
                {v}
              </button>
            ))}
          </div>
          {hasAlternate && (
            <div className="wb-segments" role="group" aria-label="音效形态">
              {["基础形态", "变身形态"].map((v, i) => (
                <button
                  key={v}
                  aria-pressed={form === String(i)}
                  onClick={() => setForm(String(i))}
                >
                  {v}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>
      {events.length ? (
        <ClipBrowser key={team + "/" + form} events={events} cache={cache} />
      ) : (
        <p>{name}暂无已接入的音效。</p>
      )}
    </section>
  );
}
