import { useEffect, useRef, useState, type ReactNode } from "react";
import rules from "../../../content/battle_rules.json" with { type: "json" };
import { discShieldSeconds } from "../bindings/sun-disc";
import { flowSeconds, slowLifetime, slowSystem } from "../battle/status-effects";
import { Choice } from "../controls";
import { isCombatText, combatTextOptions, combatTextSeconds } from "../field/combat-text";
import type { Skill } from "../platform/api";
import { usesTeamDisk } from "../models/unit-ground-marks";
import { clipRoles, type ModelProfile } from "../motion/index";
import { receiverHitSystems, reservedHitSystems, controlEffects } from "../effects/bindings/units";
import { systems } from "../effects/particles/index";
import { sizeGroups } from "../effects/size/policy";
import { shieldFits, type ShieldFit } from "../models/model-body";
import { AnchorOverlay } from "./model-anchors";
import { mountIsStructure, mountScene, type MountOptions } from "./mount-scene";
import { receiverSocket } from "./effect-mount";
import { tentacleAmbient } from "../effects/bindings/tentacle";
import { nestTeamGlow } from "../bindings/reksai";

type MountSection = [string, [string, string][]];
const shields: MountSection = ["外加护盾", [["sun_disc/shield", "太阳圆盘"], ["demacian_standard/shield", "黄金圣盾"], ["pool_of_reflection/shield", "庇护清泉"], ["medium_lightning/shield", "中型雷电"],
    ["sun_disc/pop", "圆盘消散"], ["pool_of_reflection/break", "清泉破盾"]]];
const sections: MountSection[] = [
  ["血条与标记", [["bar", "血条"], ["forged", "奥恩的锤子"], ["wounds", "重伤"], ["bleed", "流血"], ["shieldBar", "护盾值"],
    ["skillReady", "技能就绪"], ["teamDisk", "阵营盘"]]],
  ["通用状态", [["stealth", "隐身"], ["untargetable", "不可选中"],
    ["heal", "回血"], ["Stun", "眩晕"], ["Taunt", "嘲讽"], ["blind", "致盲"],
    ["moveHaste", "移动加速"], ["moveSlow", "减移速"], ["attackSlow", "减攻速"],
    [controlEffects.Root, "禁锢"], [controlEffects.Silence, "沉默"]]],
  ["战斗提示", combatTextOptions],
  ["模型覆盖层", [["flash", "通用受击"], ["Freeze", "冰冻"], [controlEffects.Stasis, "凝滞"]]],
  ["其他附着", [["tidal_wave/haste", "浪潮加速"], ["solar_flare/mark", "日光标记"]]],
];
const labels = new Map<string, string>([shields, ...sections].flatMap(([, items]) => [...items]));
const aliases: Record<string, string> = {
  twistedfate: "崔斯特", xinzhao: "赵信", turret: "防御塔", baron: "男爵之力",
  xin_dash: "赵信", lightning_spells: "雷电法术", aurelionsol_q: "奥瑞利安·索尔",
};
const names: Record<string, {name?: string}> = rules;
const hitOptions = Array.from(receiverHitSystems)
  .filter(id => systems[id] && id !== "sivir/shield_impact")
  .map(id => {
    const family = id.split("/")[0];
    const socket = receiverSocket(family, id);
    const where = socket.ground ? "地面" : socket.anchor === "head" ? "头部" : "静态主体中心";
    const name = id === "yorick/ghoul_hit" ? names.imp.name : aliases[family] ?? names[family]?.name ?? family;
    const reserved = reservedHitSystems.has(id);
    return { id, name: name + " · " + id, sectionLabel: reserved ? "预留素材" : where };
  }).sort((a, b) => a.sectionLabel.localeCompare(b.sectionLabel, "zh") || a.name.localeCompare(b.name, "zh"));
const sharedHits = hitOptions.filter(h => h.id !== "yorick/ghoul_hit");

type Props = Pick<MountOptions, "kind" | "team" | "alternateForm"> & {
  skills: Skill[]; selectedSkill?: string;
  profile: ModelProfile; children: ReactNode; showAnchors: boolean; toggleAnchors: () => void;
};

export default function MountPreview({profile, kind, team, alternateForm, skills, selectedSkill, children, showAnchors, toggleAnchors}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null), hud = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<SVGSVGElement>(null);
  const reset = useRef<() => void>(undefined);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [clips, setClips] = useState<{name: string; duration: number}[]>([]);
  const [motion, setMotion] = useState("");
  const [previewSkill, setPreviewSkill] = useState<string>();
  const skill = skills.find(s => s.id === previewSkill) ?? skills.find(s => s.id === selectedSkill) ?? skills[0];
  const [enabled, setEnabled] = useState<string[]>(() => {
    const mount = new URLSearchParams(location.search).get("mount");
    return mount && labels.has(mount) ? [mount] : ["bar"];
  });
  const [hit, setHit] = useState("");
  const [filter, setFilter] = useState("");
  const [growth, setGrowth] = useState(1);
  const [bones, setBones] = useState<string[]>([]);
  const [trial, setTrial] = useState<ShieldFit>();
  const [guide, setGuide] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const clock = useRef(0);
  const moving = enabled.includes("moveHaste") || enabled.includes("moveSlow");
  const clip = clips.some(c => c.name === motion) ? motion : moving ? profile.run : profile.idle;
  // The caster's own W is previewed on the card's native effect stage.
  const eligible = (name: string) => {
    if (name === "teamDisk") return usesTeamDisk({kind, team, alternateForm});
    if (name === "skillReady") return !!skill && team === 0;
    if (name === "untargetable" || name === "stealth")
      return kind !== "princess_tower" && kind !== "nexus";
    return name !== "demacian_standard/shield" || !mountIsStructure(kind, alternateForm);
  };
  const hits = kind === "imp" ? hitOptions : sharedHits;
  const selected = hits.find(h => h.id === hit);
  const selectedEffects = (selected ? [...enabled, hit] : enabled).filter(eligible);
  const stasis = enabled.includes(controlEffects.Stasis);
  const active = enabled.includes("moveSlow") ? [...selectedEffects, slowSystem] : selectedEffects;
  const preset = shieldFits[profile.asset];
  const fit = trial ?? preset;
  const calibrating = fit && preset && selectedEffects.some(name => sizeGroups.bodyShield.includes(name));
  const effectSeconds = Math.max(0, ...active.map(id => {
    if (id === "sun_disc/shield") return discShieldSeconds;
    if (id === "demacian_standard/shield") return rules.demacian_standard.active_skills[0].shield_duration;
    if (id === "medium_lightning/shield") return rules.medium_lightning.active_skills[0].shield_duration;
    if (id === "heal" || id === "flash") return 1;
    if (isCombatText(id)) return combatTextSeconds + .5;
    if (id === "untargetable") return 2 * flowSeconds;
    if (id === "moveSlow") return 3 + slowLifetime;
    if (id === "moveHaste" || id === "attackSlow") return 2.4;
    return systems[id]?.duration ?? 0;
  }));
  const duration = Math.max(1, effectSeconds || clips.find(c => c.name === clip)?.duration || 0);
  const options = useRef<MountOptions>(null!);
  const mounted = new Set(active);
  if (kind === "soul_tentacle") for (const name of tentacleAmbient(team)) mounted.add(name);
  if (kind === "queen_nest") mounted.add(nestTeamGlow[team]);
  options.current = {kind, team, alternateForm, clip, growth, playing, speed, duration, enabled: mounted,
    combatText: active.find(isCombatText),
    skill: active.includes("skillReady") ? skill : undefined,
    shield: calibrating && (trial || guide) ? {...fit, guide} : undefined};
  const roles = clipRoles(profile);
  const start = () => { clock.current = 0; setTime(0); setPlaying(true); };
  function toggle(id: string) {
    const speeds = ["moveHaste", "moveSlow", "tidal_wave/haste"];
    const conflicts = (key: string) => isCombatText(id) ? isCombatText(key) :
      speeds.includes(id) && speeds.includes(key);
    setEnabled(old => old.includes(id) ? old.filter(key => key !== id) :
      [...old.filter(key => !conflicts(key)), id]);
    // Toggle the gold skin on the current frame without restarting the other mounts.
    if (id !== controlEffects.Stasis) start();
  }
  useEffect(() => {
    setReady(false);
    setTrial(undefined);
    setError("");
    setClips([]);
    const scene = mountScene(profile, canvas.current!, hud.current!, overlay.current!, options, clock, {
      ready: (names, joints) => {setClips(names); setBones(joints); setReady(true);},
      fail: setError, time: setTime,
    });
    reset.current = scene?.reset;
    return () => scene?.dispose();
  }, [profile]);

  const matches = hits.filter(h => h.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const index = matches.findIndex(h => h.id === hit);
  function step(dir: number) {
    const next = index < 0 ? (dir > 0 ? 0 : matches.length - 1) : (index + dir + matches.length) % matches.length;
    setHit(matches[next].id);
    start();
  }
  const section = ([title, buttons]: MountSection) => <section className="wb-mount-group" key={title}>
      <h2>{title}</h2>
      <div className="wb-row">{buttons.filter(([id]) => eligible(id)).map(([id, name]) =>
        <button key={id} type="button" aria-pressed={enabled.includes(id)} onClick={() => toggle(id)}>{name}</button>)}</div>
    </section>;
  return <div className="wb-layout wb-mounts">
    <aside className="wb-tools">
      {children}
      {section(shields)}
      {ready && calibrating && <section className="wb-shield-fit">
        <h2>外加护盾校准</h2>
        <Choice compact label="动态主体中心" value={fit.joint}
          items={[{id:"",name:"待机主体中点"}, ...bones.map(id => ({id, name:id}))]}
          onChange={joint => setTrial({...fit, joint})}/>
        <label className="wb-row">护盾半径
          <input aria-label="护盾半径" type="range" min="50" max="180" step="1"
            value={Math.round(100 * fit.radius / preset.radius)}
            onChange={e => setTrial({...fit, radius: preset.radius * Number(e.target.value) / 100})}/>
          <output>{Math.round(100 * fit.radius / preset.radius)}%</output>
        </label>
        <small>战场半径 {(fit.radius * profile.scale * growth).toFixed(2)} · 模型半径 {fit.radius.toFixed(6)}</small>
        <div className="wb-row">
          <button type="button" aria-pressed={guide} onClick={() => setGuide(v => !v)}>参考球</button>
          <button type="button" disabled={!trial} onClick={() => setTrial(undefined)}>恢复标定</button>
          <small>调整仅供预览</small>
        </div>
      </section>}
      <section className="wb-mount-hits">
        <div className="wb-row">
          <input aria-label="搜索受击特效" placeholder="搜索受击来源或特效名" value={filter}
            onChange={e => {setFilter(e.target.value); setHit(""); start();}}/>
          <small>{index < 0 ? "–" : index+1} / {matches.length}</small>
          <button aria-label="上一个受击特效" disabled={!matches.length} onClick={() => step(-1)}>‹</button>
          <button aria-label="下一个受击特效" disabled={!matches.length} onClick={() => step(1)}>›</button>
        </div>
        <Choice compact label="受击特效" value={selected?.id ?? ""} items={[{id:"",name:"不播放受击特效"}, ...matches]}
          onChange={id => {setHit(id); start();}} />
        {selected && <small>{selected.sectionLabel} · {systems[hit].layers} 层</small>}
      </section>
      {sections.map(section)}
    </aside>
    <section className="wb-display">
      <div className="wb-view">
        <canvas key={profile.asset} ref={canvas} aria-label="通用特效挂载预览" />
        <canvas ref={hud} className="wb-mount-hud" aria-hidden="true" />
        <AnchorOverlay overlay={overlay} visible={showAnchors && ready && !error && !stasis}/>
        <button type="button" className="wb-anchor-toggle" aria-pressed={showAnchors && !stasis}
          disabled={!ready || stasis} onClick={toggleAnchors}>特效挂点</button>
        {error ? <p role="alert">{error}</p> : !ready && <p>正在加载模型与特效…</p>}
      </div>
      <div className="wb-mount-player">
        <div className="wb-row">
          <button type="button" onClick={() => {setEnabled([]); setHit(""); setFilter(""); setTrial(undefined); setGuide(false); start();}}>清空挂载</button>
          <small>{stasis ? "凝滞期间只显示模型本体和金身" :
            selectedEffects.map(id => labels.get(id) ?? id).join(" · ") || "选择左侧特效，可同时挂载多项"}</small>
          {active.includes("skillReady") && skills.length > 1 &&
            <Choice compact label="就绪技能" value={skill.id} items={skills}
              onChange={id => {setPreviewSkill(id); start();}}/>}
        </div>
        <div className="wb-row">
          <Choice compact label="挂载动作" value={clip} items={clips.map(({name:id}) => ({id, name: (roles.get(id) ?? "原片") + " · " + id}))}
            onChange={id => {setMotion(id); start();}}/>
          <label>体型 <input type="range" aria-label="体型" min=".5" max="2" step=".05" value={growth}
            onChange={e => setGrowth(Number(e.target.value))}/><output>{Math.round(growth * 100)}%</output></label>
          <button onClick={() => {setGrowth(1); reset.current?.();}}>复位视角</button>
        </div>
        <div className="wb-row">
          <button onClick={() => setPlaying(v => !v)}>{playing ? "暂停" : "继续"}</button>
          <button onClick={start}>重播</button>
          <button onClick={() => setSpeed(speed === 1 ? .5 : speed === .5 ? .25 : 1)} aria-label="播放速度">{speed}×</button>
          <input type="range" aria-label="挂载时间轴" min="0" max={duration} step=".001" value={Math.min(time, duration)}
            onChange={e => {setPlaying(false); clock.current = Number(e.target.value); setTime(clock.current);}}/>
          <output>{Math.min(time, duration).toFixed(2)} / {duration.toFixed(2)} 秒</output>
        </div>
      </div>
    </section>
  </div>;
}
