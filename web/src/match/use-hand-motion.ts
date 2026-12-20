import { useLayoutEffect, useRef, useState } from "react";
import type { Frame } from "../battle/frame";
import { dealDuration, goldSteps, handChange } from "./hand-motion";

function stopMotion(element: Element, subtree = false) {
  for (const animation of element.getAnimations({ subtree }))
    if (animation.id.startsWith("tray-")) animation.cancel();
}

function animate(element: Element, id: string, frames: Keyframe[], duration: number, delay = 0) {
  stopMotion(element);
  element.animate(frames, { id: "tray-" + id, duration, delay, fill: "backwards" });
}

function deal(tray: HTMLElement, slot: number) {
  const preview = tray.querySelector(".battle-next .battle-card")!;
  const button = tray.querySelectorAll(".battle-hand button")[slot];
  const face = button.querySelector(".battle-card")!;
  stopMotion(preview);
  // Finish the old card's lift before measuring. The slot keeps its hit area
  // and keyboard focus while only the incoming face moves across the hand.
  for (const motion of button.getAnimations())
    if (motion instanceof CSSTransition && motion.transitionProperty === "transform")
      motion.finish();
  const from = preview.getBoundingClientRect(),
    to = button.getBoundingClientRect();
  if (!to.width || !from.width) return;
  const dx = from.x + from.width / 2 - to.x - to.width / 2;
  const dy = from.y + from.height / 2 - to.y - to.height / 2;
  const arc = Math.min(to.height * 0.45, -dx * 0.24);
  const duration = dealDuration(-dx, to.width);
  animate(
    face,
    "deal",
    [
      {
        transform: `translate(${dx}px,${dy}px) scale(${from.width / to.width},${from.height / to.height})`,
        zIndex: 3,
      },
      {
        transform: `translate(${dx * 0.62}px,${-arc}px) rotate(-6deg) scale(.85)`,
        offset: 0.36,
        boxShadow: "0 4px 14px #000b, -3px 1px 9px #ffda8880",
        zIndex: 3,
      },
      {
        transform: `translate(${dx * 0.1}px,${-arc * 0.33}px) rotate(2deg) scale(1.02)`,
        offset: 0.72,
        zIndex: 3,
      },
      {
        transform: "translateY(2%) scale(1.035)",
        offset: 0.86,
        boxShadow: "0 0 10px #ffda88",
        borderColor: "#fff1bc",
        zIndex: 3,
      },
      { transform: "none", zIndex: 3 },
    ],
    duration,
  );
  animate(
    preview,
    "preview",
    [
      { transform: "translateY(9%) scale(.86)", opacity: 0 },
      { transform: "none", opacity: 1 },
    ],
    150,
    55,
  );
}

function goldChange(tray: HTMLElement, from: number, to: number) {
  const gain = to > from;
  const cells = tray.querySelectorAll(".gold-track i");
  for (const { index, duration, delay } of goldSteps(from, to)) {
    const cell = cells[index];
    if (gain) {
      animate(
        cell,
        "gain",
        [
          { transform: "scale(.65,.8)", filter: "brightness(1)" },
          {
            transform: "scale(1.03,1.45)",
            filter: "brightness(1.9)",
            boxShadow: "0 0 9px 1px #ffcf58",
            offset: 0.32,
          },
          { transform: "none", filter: "brightness(1)" },
        ],
        duration,
        delay,
      );
    } else {
      animate(
        cell,
        "spend",
        [
          { backgroundColor: "#cb8840", transform: "scaleY(.9)" },
          { backgroundColor: "transparent", transform: "scaleY(.15)" },
        ],
        duration,
        delay,
      );
    }
  }
  animate(
    tray.querySelector(".battle-gold strong")!,
    "count",
    [
      { transform: "none" },
      {
        transform: gain ? "translateY(-14%) scale(1.3)" : "scale(.8)",
        color: gain ? "#fffed5" : "#ffb475",
        offset: 0.3,
      },
      { transform: "none" },
    ],
    270,
  );
  const coin = tray.querySelector(".battle-gold img")!;
  if (!gain) stopMotion(coin);
  else
    animate(
      coin,
      "coin",
      [
        { transform: "rotateY(0)" },
        {
          transform: "translateY(-16%) rotateY(180deg) scale(1.18)",
          filter: "brightness(1.4)",
          offset: 0.42,
        },
        { transform: "rotateY(360deg)" },
      ],
      370,
    );
}

type TrayState = {
  frame: Frame;
  selected?: number;
  playable: HTMLButtonElement[];
};

export function useHandMotion(frame: Frame | undefined, selected?: number) {
  const tray = useRef<HTMLElement>(null);
  const previous = useRef<TrayState | undefined>(undefined);
  const [reduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)"));
  useLayoutEffect(() => {
    function reset() {
      previous.current = undefined;
      if (tray.current) stopMotion(tray.current, true);
    }
    reduced.addEventListener("change", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      reduced.removeEventListener("change", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [reduced]);

  useLayoutEffect(() => {
    const root = tray.current,
      last = previous.current;
    if (!root || !frame || reduced.matches || document.hidden) {
      if (root && last) stopMotion(root, true);
      previous.current = undefined;
      return;
    }
    const playable = Array.from(
      root.querySelectorAll<HTMLButtonElement>(
        ".battle-hand button:not(.unaffordable), .battle-skills button:enabled:not(:has(.poor))",
      ),
    );
    previous.current = { frame, selected, playable };
    if (!last) return;
    const old = last.frame;
    const change = handChange(old, frame);
    if (change === "reset") {
      stopMotion(root, true);
      return;
    }
    if (typeof change === "number") deal(root, change);
    if (selected !== undefined && selected !== last.selected)
      stopMotion(root.querySelectorAll(".battle-hand .battle-card")[selected]);
    if (frame.gold !== old.gold) goldChange(root, old.gold, frame.gold);
    for (const button of last.playable)
      if (!playable.includes(button))
        stopMotion(button.dataset.card ? button.querySelector(".coin-cost")! : button);
    for (const button of playable) {
      if (last.playable.includes(button)) continue;
      if (button.dataset.card) {
        if (frame.gold <= old.gold) continue;
        animate(
          button.querySelector(".coin-cost")!,
          "affordable",
          [
            { transform: "none" },
            { transform: "scale(1.15)", filter: "brightness(1.65)", offset: 0.35 },
            { transform: "none" },
          ],
          300,
        );
      } else {
        animate(
          button,
          "ready",
          [
            { boxShadow: "0 0 0 0 #fff8c6", borderColor: "#fff" },
            { boxShadow: "0 0 0 3px #ffdd8e85, 0 0 9px #ffda88", offset: 0.35 },
            { boxShadow: "0 0 0 7px #ffdd8e00" },
          ],
          440,
        );
      }
    }
  });
  return tray;
}
