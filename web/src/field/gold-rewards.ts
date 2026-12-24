import type { Frame } from "../battle/frame";
import type { Point } from "../battle/presentation";
import { ticksAt } from "../battle/time";

type Reward = {
  source: { owner: number; team: "Blue" | "Red" };
  position: Point;
  amount: number;
};

// Only retained visuals are sampled here. The live event carries the sound once.
export function goldRewards() {
  const coin = new Image();
  coin.src = "/play/media/battle/coin.svg";
  return (ctx: CanvasRenderingContext2D, frame: Frame, me: number, tick: number,
    reduced: boolean, bars?: ReadonlyMap<number, number>) => {
    if (!frame.impactTails) return;
    const { width, height, projection } = frame.map;
    // A ward can die while its last income is still on screen. Keep the newest
    // amount nearest the source, and lift the previous one clear of its coin.
    let nextLift: Map<number, number> | undefined;
    for (let i = frame.impactTails.length - 1; i >= 0; i--) {
      const event = frame.impactTails[i];
      if (event.fact.kind !== "goldReward") continue;
      const age = (tick - event.tick) / ticksAt(1.2);
      if (age < 0 || age >= 1) continue;
      const { source, position, amount } = event.fact.data as Reward;
      const friendly = (source.team === "Blue" ? 0 : 1) === me;
      const head = (bars?.get(source.owner) ?? 28) * projection;
      const lift = Math.max(reduced ? 0 : age * 34, nextLift?.get(source.owner) ?? 0);
      (nextLift ??= new Map()).set(source.owner, lift + 26);
      const text = "+" + amount;
      ctx.save();
      ctx.translate(me ? width - position.x : position.x, me ? height - position.y : position.y);
      ctx.scale(1, 1 / projection);
      ctx.translate(0, -head - 28 - lift);
      ctx.globalAlpha *= Math.min(1, (1 - age) * 3);
      ctx.font = "bold 20px system-ui";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#0a0f1a";
      ctx.fillStyle = friendly ? "#48aeff" : "#ff573d";
      const w = ctx.measureText(text).width;
      const left = -(w + 26) / 2;
      ctx.strokeText(text, left, 0);
      ctx.fillText(text, left, 0);
      if (coin.naturalWidth) ctx.drawImage(coin, left + w + 2, -12, 24, 24);
      ctx.restore();
    }
  };
}
