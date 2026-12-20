import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Choice } from "../controls";
import { Battlefield } from "../field/battle-field";
import type { DeploymentAudio } from "../audio/player";
import type { TestFrame } from "./use-laboratory";
import type { Card } from "../platform/api";

export function Stage({
  cards,
  deploymentAudio,
  children,
  frame,
  point,
  zoom,
  setZoom,
  reset,
}: {
  children: ReactNode;
  cards: readonly Card[];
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
          cards={cards}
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
