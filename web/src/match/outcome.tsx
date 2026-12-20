import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { nexusResultDelay, tickMs, ticksPerSecond } from "../battle/time";
import type { Frame } from "../battle/frame";
import type { CaptureFrame } from "../field/battle-field";
import type { Result } from "../platform/api";
import "./outcome.css";

// A room notification can arrive before the final frame. Keep the field, its
// audio and the capture canvas mounted while waiting for the visual clock.
export function useFinale(
  result: Result | null | undefined,
  frame: Frame | undefined,
  playing: boolean,
  paint: CaptureFrame,
) {
  const [stage, setStage] = useState<"initial" | "playing" | "revealed" | "skipped">("initial");
  const hasFinalFrame = !!frame?.result;
  const waiting = stage === "playing" && result?.reason === "Nexus" && playing;
  const skip = () => setStage("skipped");
  useLayoutEffect(() => {
    if (!result && playing) setStage("playing");
    if (!waiting) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    if (document.hidden || motion.matches) return skip();
    // A reconnected socket can supply just the result. Never wait indefinitely
    // for a missing frame or a suspended renderer.
    const timer = window.setTimeout(() => setStage("revealed"),
      hasFinalFrame ? nexusResultDelay * tickMs + 850 : 750);
    document.addEventListener("visibilitychange", skip);
    motion.addEventListener("change", skip);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", skip);
      motion.removeEventListener("change", skip);
    };
  }, [waiting, playing, !!result, hasFinalFrame]);

  const onPaint: CaptureFrame = (shown, gl, hud, free, visualTick) => {
    paint(shown, gl, hud, free, visualTick);
    if (shown.result && visualTick - shown.result.tick >= nexusResultDelay)
      setStage("revealed");
  };
  return {
    waiting, skip,
    onPaint: waiting ? onPaint : paint,
    instant: stage === "initial" || stage === "skipped",
  };
}

export function outcomeFor(result: Result, me: number) {
  if (result.winner === null) return { kind: "draw", title: "平局" };
  return result.winner === me
    ? { kind: "win", title: "胜利" }
    : { kind: "loss", title: "战败" };
}

export function ResultTitle({ title, outcome }: { title: string; outcome?: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!document.querySelector("dialog[open]")) heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="result-title">
      {outcome && (
        <div className="result-crest" aria-hidden="true">
          <i />
          <span />
        </div>
      )}
      <h1 tabIndex={-1} ref={heading}>{title}</h1>
    </div>
  );
}

// Mount once on entry. A mid-match join or resumed connection shouldn't
// announce a new round, even when the first packet is already in overtime.
export function BattlePhase({ frame }: { frame: Frame }) {
  const overtime = !!frame.overtime;
  const [phase, setPhase] = useState<"start" | "overtime" | null>(() =>
    !overtime && frame.tick < ticksPerSecond && !document.hidden ? "start" : null);
  const previous = useRef({ overtime, baseline: frame.baseline });
  useLayoutEffect(() => {
    if (previous.current.baseline !== frame.baseline || document.hidden) setPhase(null);
    else if (!previous.current.overtime && overtime) setPhase("overtime");
    previous.current = { overtime, baseline: frame.baseline };
  }, [overtime, frame.baseline]);
  useEffect(() => {
    if (!phase) return;
    const timer = window.setTimeout(() => setPhase(null), 1480);
    return () => clearTimeout(timer);
  }, [phase]);
  return phase && (
    <div key={phase} className="battle-phase" data-phase={phase} role="status">
      <span>{phase === "start" ? "战斗开始" : "进入加时"}</span>
    </div>
  );
}
