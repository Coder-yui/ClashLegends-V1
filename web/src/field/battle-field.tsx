import { pillarRims, rimTile, rimDiameter } from "../effects/special/pillar-rim";
import { fallingStarWave } from "../effects/size/calibration";
import { pillarFieldRadius, pillarRingOpacity } from "../bindings/pillar-of-ice";
import { ticksPerSecond, tickMs } from "../battle/time.ts";
import { baselineCursor } from "../battle/presentation";
import {
  bearFallProgress,
  deploymentMask,
  drawBearClaws,
  drawPlacement,
  warningColors,
  freezeTicks,
  lightningPhase,
  lightningStrikes,
  groundWarningOpacity,
  spellRadii,
  spellsWithGroundWarnings,
  states,
} from "../battle/deployment-preview";
import type { DeploymentField } from "./use-deployment-input";
import type { Card } from "../platform/api";
import { entranceShake } from "./entrance-shake";
import { goldRewards } from "./gold-rewards";
import { drawCombatNotices } from "./combat-text";
import { skillNotices } from "./skill-notices";
import { fieldMargin, fieldPoint } from "../battle/projection";
import { drawForgeFlights } from "../battle/forge-flight";
import { drawSummonFlight } from "../battle/summon-flight";
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { drawHealthBar, loadDiscCrest } from "../models/health-bars";
import { readySkillMarks, type ReadySkill, type SkillMark } from "../models/skill-mark";
import { BattleAudio, type DeploymentAudio } from "../audio/player";
import { BattleClock } from "../battle/clock";
import {
  bodyOpacity, flowMaxOpacity, flowMinOpacity, flowPhase, hasteTrailTicks,
  moveStatus, bodyPresent, showUntargetable, slowLifetime, restoreSlowStrips, WalkPath,
} from "../battle/status-effects";
import type { ParticleQuality } from "../effects/particles/index";
import type { ModelResources, BattleModels } from "../models/index";
import type { Frame } from "../battle/frame";
export type { Frame, Unit, EffectPath } from "../battle/frame";

export type CaptureFrame = (
  frame: Frame,
  models: HTMLCanvasElement,
  overlay: HTMLCanvasElement,
  cinema: boolean,
  visualTick: number,
) => void;

const colors = ["#6cbfff", "#ff9588"];
const glyphs: Record<string, string> = {
  anivia_egg: "蛋",
  anivia: "凰",
  scuttle_crab: "蟹",
  aurelionsol: "龙",
  imp: "鬼",
};

type MovementPaths = {
  active: Map<number, WalkPath>;
  traces: Set<WalkPath["points"]>;
};

function draw(
  ctx: CanvasRenderingContext2D,
  frame: Frame,
  me: number,
  tick: number,
  paths: MovementPaths,
  skillMarks: ReadonlyMap<number, SkillMark>,
  regions?: Frame["deployment"][number] | Path2D,
  models?: BattleModels,
  focusId?: number,
  geometry = false,
) {
  const { width, height, tile } = frame.map;
  const x = (v: number) => (me ? width - v : v);
  const y = (v: number) => (me ? height - v : v);
  function rect(
    left: number,
    top: number,
    w: number,
    h: number,
    color: string,
  ) {
    ctx.fillStyle = color;
    ctx.fillRect(left, top, w, h);
  }
  if (!frame.map.terrain && !models)
    for (const [x0, y0, x1, y1] of frame.map.obstacles) {
      rect(
        Math.min(x(x0), x(x1)),
        Math.min(y(y0), y(y1)),
        x1 - x0,
        y1 - y0,
        "#44647a",
      );
    }
  if (regions) {
    const [ox, oy] = frame.map.tileOrigin ?? [0, 0];
    const dock = frame.map.id === "lowtide-dock";
    const zone = regions instanceof Path2D ? regions : new Path2D();
    if (Array.isArray(regions))
      for (const r of regions) {
        const left = ox + r.x * tile, top = oy + r.y * tile;
        const w = r.width * tile, h = r.height * tile;
        zone.rect(Math.min(x(left), x(left + w)), Math.min(y(top), y(top + h)), w, h);
      }
    ctx.save();
    ctx.fillStyle = dock ? "rgba(39,140,164,.17)" : "rgba(102,179,255,.15)";
    ctx.fill(zone);
    // On the dock the stone modules already mark the real cells. An active card
    // brings out the grid only inside its own deployment zone.
    if (dock) ctx.clip(zone);
    const line = dock ? "rgba(226,255,248,.44)" : "rgba(255,255,255,.14)";
    for (let i = ox; i <= width - ox; i += tile) rect(i, 0, 1, height, line);
    for (let i = oy; i <= height - oy; i += tile) rect(0, i, width, 1, line);
    ctx.restore();
  }
  for (const area of frame.areas) {
    if (!geometry && models?.effects.areas.has(area.id)) continue;
    const [kind, s] = Object.entries(area.shape)[0];
    ctx.save();
    ctx.translate(x(area.position.x), y(area.position.y));
    ctx.rotate(
      Math.atan2(area.direction.y, area.direction.x) + (me ? Math.PI : 0),
    );
    ctx.strokeStyle = "#9ed5ef";
    ctx.beginPath();
    if (kind === "Strip")
      ctx.rect(0, -s.half_width!, s.length!, s.half_width! * 2);
    else if (kind === "Fan") {
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, s.radius!, -s.half_angle!, s.half_angle!);
      ctx.closePath();
    } else {
      const radius = area.source_kind === "aurelionsol" && area.phase === "wave"
        ? fallingStarWave(s.radius!, area.next_tick ?? frame.tick + 1, tick).radius
        : s.outer ?? s.radius ?? 0;
      ctx.arc(0, 0, radius, 0, 2 * Math.PI);
      if (s.inner) {
        ctx.moveTo(s.inner, 0);
        ctx.arc(0, 0, s.inner, 0, 2 * Math.PI);
      }
    }
    ctx.stroke();
    ctx.restore();
  }
  for (const spell of (models ? frame.spells : spellsWithGroundWarnings(frame, tick))) {
    const freeze = spell.key === "freeze";
    const warning = groundWarningOpacity(spell, tick);
    if (models && warning && spell.key === "lightning") continue;
    if (!models && warning && spell.radius) {
      ctx.save();
      ctx.globalAlpha *= warning;
      const rgb = warningColors[Number(spell.team !== me)];
      if (spell.key === "lightning") {
        ctx.translate(x(spell.position.x), y(spell.position.y));
        const r = spell.radius, phase = lightningPhase(spell, tick);
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, 2 * Math.PI);
        ctx.fillStyle = "rgba(14,12,31,.2)";
        ctx.fill();
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = `rgba(${rgb},.94)`;
        ctx.stroke();
        const strikes = lightningStrikes(!!spell.enhanced);
        for (let i = 0; i < strikes; i++) {
          const angle = i * Math.PI * 2 / strikes;
          const flash = Math.max(0, 1 - Math.abs(phase - i) / .18);
          ctx.save();
          ctx.translate(.8*r*Math.sin(angle), -.8*r*Math.cos(angle));
          ctx.scale(r, r);
          ctx.fillStyle = `rgba(${rgb},${(phase < i ? .82 : .08) + flash})`;
          ctx.shadowColor = `rgb(${rgb})`;
          ctx.shadowBlur = flash * (spell.enhanced ? 6 + i*3 : 6);
          ctx.beginPath();
          ctx.moveTo(.052,-.157); ctx.lineTo(-.102,.018); ctx.lineTo(-.012,.018);
          ctx.lineTo(-.052,.157); ctx.lineTo(.102,-.018); ctx.lineTo(.012,-.018);
          ctx.fill();
          ctx.restore();
        }
        ctx.restore();
        continue;
      }
      ctx.fillStyle = `rgba(${rgb},.08)`;
      ctx.strokeStyle = `rgba(${rgb},.85)`;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(x(spell.position.x), y(spell.position.y), spell.radius, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
      if (spell.key === "airdrop_bear") {
        ctx.translate(x(spell.position.x), y(spell.position.y));
        ctx.scale(spell.radius, spell.radius);
        drawBearClaws(ctx, spell.team === me, bearFallProgress(spell, tick), !!spell.enhanced);
      }
      ctx.restore();
      continue;
    }
    if (
      (freeze ? models || tick < spell.impact || tick >= spell.end : !geometry) ||
      (spell.key === "medium_lightning" &&
        spell.team !== me &&
        tick < spell.impact - 20)
    )
      continue;
    ctx.save();
    ctx.strokeStyle = freeze ? `rgba(${warningColors[Number(spell.team !== me)]},.85)` : "#f6df99";
    if (freeze) ctx.lineWidth = 1.8;
    const sx = x(spell.position.x),
      sy = y(spell.position.y);
    if (spell.range && spell.waveWidth) {
      const forward = spell.team === me ? -1 : 1;
      ctx.strokeRect(
        sx - spell.waveWidth / 2,
        sy,
        spell.waveWidth,
        forward * spell.range,
      );
      if (spell.speed && tick >= spell.impact) {
        const travel = Math.min(
          spell.range,
          ((tick - spell.impact) * spell.speed) / ticksPerSecond,
        );
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fillRect(
          sx - spell.waveWidth / 2,
          sy + forward * travel,
          spell.waveWidth,
          2,
        );
      }
    } else if (spell.radius) {
      const { outer, inner } = spellRadii(spell);
      ctx.beginPath();
      ctx.arc(sx, sy, outer, 0, 2 * Math.PI);
      ctx.stroke();
      if (inner && (!freeze || tick < spell.impact + freezeTicks)) {
        ctx.beginPath();
        ctx.arc(sx, sy, inner, 0, 2 * Math.PI);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  if (!models) for (const u of frame.units) {
    const opacity = pillarRingOpacity(u, tick);
    if (!opacity) continue;
    const side = Number(u.team !== me);
    const half = pillarFieldRadius(u, tick) * rimTile / rimDiameter;
    ctx.save();
    ctx.globalAlpha *= opacity;
    ctx.drawImage(pillarRims(), side * rimTile, 0, rimTile, rimTile,
      x(u.x) - half, y(u.y) - half, 2 * half, 2 * half);
    ctx.restore();
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const u of frame.units) {
    if (!bodyPresent(u, tick)) continue;
    const cx = x(u.x),
      cy = y(u.y),
      r = u.radius;
    const opacity = bodyOpacity(u);
    ctx.globalAlpha = opacity;
    const color = colors[u.team === me ? 0 : 1];
    const stasis = u.controls.includes("Stasis");
    if (focusId === u.id && !stasis) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, r + 6, r + 4, 0, 0, 2 * Math.PI);
      ctx.strokeStyle = "#ffe189";
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    if (!models?.bars.has(u.id)) {
      if (stasis) ctx.fillStyle = "#edbb46";
      else if (showUntargetable(u)) {
        const veil = ctx.createLinearGradient(cx - r * .4, cy + r, cx + r * .4, cy - r);
        const phase = flowPhase(tick);
        for (let i = 0; i <= 12; i++) {
          const wave = .5 + .5 * Math.sin((i / 12 - phase) * Math.PI * 2);
          const strength = flowMinOpacity + (flowMaxOpacity - flowMinOpacity) * wave;
          veil.addColorStop(i / 12, "rgba(161,226,255," + strength + ")");
        }
        // The gradient already carries the full opacity range.
        ctx.globalAlpha = 1;
        ctx.fillStyle = veil;
      } else ctx.fillStyle = u.frozen ? "#c6f4ff" : color;
      ctx.beginPath();
      if (u.structure) ctx.rect(cx - r, cy - r, 2 * r, 2 * r);
      else ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = opacity;
      const cue = !stasis && frame.cues?.some(({ fact, tick: eventTick }) => {
        if (eventTick + 5 < frame.tick) return false;
        if (fact.kind === "attackStarted" || fact.kind === "fired")
          return Array.isArray(fact.data) && fact.data[0] === u.id;
        if (fact.kind === "formChanged" || fact.kind === "damage") {
          const data = fact.data as { id?: number; target?: number };
          return (data.id ?? data.target) === u.id;
        }
        return false;
      });
      ctx.lineWidth = 2;
      ctx.strokeStyle = cue
        ? "#fff3b0"
        : !stasis && u.castEnd > frame.tick
          ? "#c2a4ff"
          : "#132628";
      ctx.stroke();
      ctx.fillStyle = "#172728";
      ctx.font = "bold " + Math.max(16, Math.round(r * 1.05)) + "px sans-serif";
      const label = glyphs[u.kind] ?? u.name ?? u.kind;
      ctx.fillText(label, cx, cy + 1, Math.max(32, r * 2.8));
    }
  }
  ctx.globalAlpha = 1;
  // Debug view draws the movement layer over the team disks too. A stopped
  // path keeps its own points, so a new walk never joins the two ends.
  if (!models) {
    ctx.save();
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    const trace = (points: WalkPath["points"], r: number, duration: number) => {
      for (let i = 1; i < points.length; i++) {
        const a = points[i-1], b = points[i];
        const length = Math.hypot(b.x-a.x, b.y-a.y);
        if (!length || tick - b.tick >= duration) continue;
        ctx.globalAlpha = 1 - (tick - b.tick) / duration;
        for (const k of [-.62, .62]) {
          const dx = k*r*(b.y-a.y)/length, dy = k*r*(a.x-b.x)/length;
          ctx.beginPath();
          ctx.moveTo(x(a.x+dx), y(a.y+dy));
          ctx.lineTo(x(b.x+dx), y(b.y+dy));
          ctx.stroke();
        }
      }
    };
    for (const [id, path] of paths.active)
      if (!frame.units.some(u => u.id === id && moveStatus(u) === path.kind)) paths.active.delete(id);
    for (const u of frame.units) {
      const status = moveStatus(u);
      if (!status || !bodyPresent(u, tick)) continue;
      let path = paths.active.get(u.id);
      if (!path) paths.active.set(u.id, path = new WalkPath(status));
      path.sample(u, tick, frame.cues);
      if (status === "slow") {
        if (path.points.length >= 2) paths.traces.add(path.points);
      } else {
        ctx.globalAlpha = bodyOpacity(u);
        ctx.strokeStyle = "#7afbe3";
        ctx.beginPath();
        ctx.arc(x(u.x), y(u.y), u.radius + 4, tick*.22, tick*.22 + Math.PI*1.6);
        ctx.stroke();
        trace(path.points, u.radius, hasteTrailTicks(u.radius));
      }
    }
    const duration = slowLifetime * ticksPerSecond;
    ctx.strokeStyle = "#ffbd49";
    for (const points of paths.traces) {
      if (tick - points.at(-1)!.tick >= duration) paths.traces.delete(points);
      else trace(points, 24, duration); // Fixed footprint for the 2D debug view.
    }
    ctx.restore();
  } else if (paths.active.size || paths.traces.size) {
    paths.active.clear();
    paths.traces.clear();
  }
  for (const flight of frame.summons ?? []) {
    drawSummonFlight(ctx, flight, tick, frame.map.projection, x, y);
  }
  for (const shot of frame.shots) {
    if (!geometry && models?.effects.shots.has(shot.id)) continue;
    const { id, team, position, origin } = shot;
    const hand = models?.launches.get(id);
    const color = colors[team === me ? 0 : 1];
    const projected = models?.homingOverlay(shot, frame, tick);
    const t = hand ? Math.min(1, Math.max(0, (tick - hand.tick) / 2)) : 1;
    const px = projected?.x ?? ((hand?.x ?? 0) * (1 - t) + x(position.x) * t);
    const lift = models && shot.sourceKind === "ashe"
      ? 22 * Math.sqrt(1 - frame.map.projection ** 2) / frame.map.projection : 0;
    const py = projected?.y ?? ((hand?.y ?? 0) * (1 - t) + (y(position.y) - lift) * t);
    if (!models || shot.sourceKind !== "ashe") {
      rect(px - 3, py - 3, 6, 6, color);
      continue;
    }
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(
      Math.atan2(y(position.y) - y(origin.y), x(position.x) - x(origin.x)),
    );
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-9, 0);
    ctx.lineTo(0, 0);
    ctx.lineTo(-3, -2);
    ctx.moveTo(0, 0);
    ctx.lineTo(-3, 2);
    ctx.stroke();
    ctx.restore();
  }
  drawForgeFlights(ctx, frame, tick, x, y);
  for (const u of frame.units) {
    drawHealthBar(
      ctx,
      u,
      u.team === me,
      x(u.x),
      y(u.y),
      frame.map.projection,
      models?.bars.get(u.id),
      tick,
      models ? models.controlPoints.get(u.id) : { fallbackSeat: me },
      skillMarks.get(u.id),
    );
  }
}

export function Battlefield({
  frame,
  cards,
  me,
  deployment,
  focusId,
  playback = 1,
  diagnostics = false,
  effectQuality,
  geometry = false,
  connected = true,
  deck,
  activeSkills,
  readySkills,
  deploymentAudio,
  resources,
  onPrepared,
  onPaint,
  cinema = false,
  play,
}: {
  frame: Frame;
  cards: readonly Card[];
  me: number;
  deployment?: DeploymentField;
  focusId?: number;
  playback?: number;
  diagnostics?: boolean;
  effectQuality?: ParticleQuality;
  geometry?: boolean;
  connected?: boolean;
  deck?: readonly string[];
  activeSkills?: Record<string, string>;
  readySkills?: readonly ReadySkill[];
  deploymentAudio?: DeploymentAudio;
  resources?: ModelResources;
  onPrepared?: () => void;
  onPaint?: CaptureFrame;
  cinema?: boolean;
  play?: (x: number, y: number) => void;
}) {
  const { width, height } = frame.map;
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLCanvasElement>(null);
  const selection = deployment?.slot;
  const placement = deployment?.placement;
  const shot = useRef({ cinema, onPaint });
  useLayoutEffect(() => {
    shot.current = { cinema, onPaint };
  }, [cinema, onPaint]);
  const current = useRef({
    frame,
    selection,
    placement,
    focusId,
    geometry,
    effectQuality,
    playback,
    connected,
    deck, activeSkills, readySkills, deploymentAudio,
  });
  useLayoutEffect(() => {
    current.current = {
      frame,
      selection,
      placement,
      focusId,
      playback,
      connected,
      deck, activeSkills, readySkills, deploymentAudio,
      geometry,
      effectQuality,
    };
  }, [
    frame,
    selection,
    placement,
    focusId,
    playback,
    connected,
    deck, activeSkills, readySkills, deploymentAudio,
    geometry,
    effectQuality,
  ]);
  useLayoutEffect(() => {
    const surface = canvas.current!,
      gl = layer.current!;
    const ctx = surface.getContext("2d");
    if (!ctx) return;
    const params = new URLSearchParams(location.search);
    const trace = params.has("animationTrace");
    const collect = diagnostics || trace || params.has("battleMetrics");
    const audio = new BattleAudio(
      me,
      collect
        ? (detail) =>
            surface.dispatchEvent(new CustomEvent("battle-audio", { detail }))
        : undefined,
    );
    let models: BattleModels | undefined;
    const mask = deploymentMask();
    loadDiscCrest();
    const notices = skillNotices(cards);
    const skillMarks = readySkillMarks(notices.icon);
    const rewards = goldRewards();
    const shake = entranceShake(cards);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const paths: MovementPaths = {active: new Map(), traces: new Set()};
    let disposed = false,
      raf = 0,
      previous: Frame | undefined;
    let preparedDeployment: DeploymentAudio | undefined;
    let clock = new BattleClock();
    let endedAt = 0;
    let rendererReady = params.get("battleView") === "debug";
    let notifyPrepared = onPrepared;
    function load() {
      if (params.get("battleView") === "debug") return;
      void import("../models/index")
        .then(({ BattleModels }) => {
          if (!disposed && !models) {
            models = new BattleModels(gl, me, collect, resources, current.current.frame.map.id, surface);
            models.reset(current.current.frame.presentation.cursor, current.current.frame.presentation.motion);
            models.effects.prepare(current.current.frame, current.current.deck, current.current.activeSkills);
          }
        })
        .catch((error) => console.warn("战场使用几何视图", error))
        .finally(() => {
          rendererReady = true;
        });
    }
    function lost(e: Event) {
      e.preventDefault();
      models?.dispose();
      models = undefined;
    }
    function resume() {
      previous = undefined;
      audio.reset(current.current.frame.presentation.cursor);
      clock = new BattleClock();
      models?.reset();
    }
    document.addEventListener("visibilitychange", resume);
    gl.addEventListener("webglcontextlost", lost);
    gl.addEventListener("webglcontextrestored", load);
    load();
    function paint(now: number) {
      const {
        frame,
        selection,
        placement,
        focusId,
        playback,
        connected,
        deck,
        geometry,
        effectQuality,
      } = current.current;
      const start = collect ? performance.now() : 0;
      if (models && effectQuality) models.effects.quality = effectQuality;
      if (frame !== previous || current.current.deploymentAudio !== preparedDeployment) {
        preparedDeployment = current.current.deploymentAudio;
        audio.prepare(frame, deck, current.current.activeSkills, preparedDeployment);
      }
      if (frame !== previous) {
        notices.prepare(frame);
        models?.effects.prepare(frame, deck, current.current.activeSkills);
        if (clock.push(frame, now)) {
          const cursor = previous ? baselineCursor(frame) : frame.presentation.cursor;
          shake.reset(cursor);
          paths.active.clear();
          paths.traces.clear();
          if (geometry) restoreSlowStrips(frame, paths.active, (_, path) => paths.traces.add(path.points));
          models?.reset(cursor, frame.presentation.motion);
          audio.reset(cursor);
        }
        if (frame.result && !previous?.result) endedAt = now;
        previous = frame;
      }
      const { frame: shown, tick } = clock.sample(now, playback);
      // The last authority tick is final. Let the destruction clip finish locally.
      const visualTick =
        shown.result && playback > 0
          ? tick + Math.min(160, (now - endedAt) / tickMs)
          : tick;
      const free = !!models && shot.current.cinema;
      const offset = shake.sample(shown, tick,
        playback > 0 && !free && !placement && !reducedMotion.matches);
      models?.render(shown, tick, visualTick, free, placement, offset);
      audio.render(shown, tick, playback, connected, frame.presentation.cursor, visualTick,
        (owner, bone) => models?.fragmentPosition(owner, bone, shown.map),
        id => models?.soundPose(id));
      if (!free) {
        ctx!.resetTransform();
        ctx!.clearRect(0, 0, surface.width, surface.height);
        ctx!.translate(fieldMargin + offset.x, fieldMargin + offset.y);
        draw(
          ctx!,
          shown,
          me,
          tick,
          paths,
          skillMarks(current.current.readySkills, now, reducedMotion.matches),
          selection === undefined ? undefined : mask(frame, selection, me),
          models,
          focusId,
          geometry,
        );
        drawCombatNotices(ctx!, shown, me, visualTick, reducedMotion.matches, models);
        rewards(ctx!, shown, me, visualTick, reducedMotion.matches, models?.bars);
        if (placement) drawPlacement(ctx!, placement, frame, me);
        notices.draw(ctx!, shown, me, visualTick, reducedMotion.matches);
      }
      surface.style.visibility = free ? "hidden" : "";
      shot.current.onPaint?.(shown, gl, surface, free, visualTick);
      if (
        notifyPrepared &&
        rendererReady &&
        !models?.preparingTerrain &&
        (frame.started || (!audio.preparing && !models?.effects.preparing))
      ) {
        notifyPrepared();
        notifyPrepared = undefined;
      }
      if (collect)
        surface.dispatchEvent(
          new CustomEvent("battle-render", {
            detail: {
              tick,
              shakeX: offset.x,
              shakeY: offset.y,
              ms: performance.now() - start,
              ...models?.metrics,
              vfx: models?.effects.metrics,
              effects: trace ? models?.effects.trace() : undefined,
              action: models?.playing(focusId),
              actions: trace ? models?.traceActions() : undefined,
            },
          }),
        );
      raf = requestAnimationFrame(paint);
    }
    raf = requestAnimationFrame(paint);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      audio.dispose();
      document.removeEventListener("visibilitychange", resume);
      gl.removeEventListener("webglcontextlost", lost);
      gl.removeEventListener("webglcontextrestored", load);
      models?.dispose();
    };
  }, [me, cards, diagnostics, resources, onPrepared, frame.map.id]);
  return (
    <div
      className={"battle-input" + (cinema ? " cinema" : "")}
      style={{ "--field-margin": fieldMargin } as CSSProperties}
      aria-label="对战战场"
      data-tick={frame.tick}
      data-aiming={selection !== undefined || undefined}
      ref={deployment?.ref}
      {...deployment?.events}
      onClick={
        play &&
        ((e) => {
          const point = fieldPoint(
            e.currentTarget,
            frame.map,
            me,
            e.clientX,
            e.clientY,
          );
          if (point) play(point.x, point.y);
        })
      }
    >
      {placement && (
        <span
          className="placement-state"
          data-state={placement.state}
          style={{ color: states[placement.state].color }}
          role="status"
        >
          {placement.spell && placement.state === "legal"
            ? "可以施放"
            : states[placement.state].label}
        </span>
      )}
      <canvas ref={layer} className="battle-models" aria-hidden="true" />
      <canvas
        ref={canvas}
        className="battle-overlay"
        aria-hidden="true"
        width={width + 2 * fieldMargin}
        height={height + 2 * fieldMargin}
      />
    </div>
  );
}
