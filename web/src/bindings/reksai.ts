import type { EffectPath } from "../battle/frame";
import { ticksPerSecond } from "../battle/time.ts";
import type { FlightPath } from "../effects/particles/index";
import type { Motion } from "../motion/timing.ts";

export const clawBones = ["L_Buffbone_Glb_Hand_Loc", "R_Buffbone_Glb_Hand_Loc"];
// Skin0 calls the cyan ally variant "green". The tunnel mesh is shared.
export const nestTeamGlow = ["queen_nest/team_green", "queen_nest/team_red"];
// The mouth and both emitters point along model -Z. Root supplies the position
// but its idle bone rotation would turn the smoke back towards the rocks.
export const nestGlowMount = { bone: "Root", useModelRotation: true };
// Both forms use only the sustained hand emitters of Skin0 Q_cas_frenzy.
export const frenzyClaws = new Set(["Bright_glow", "Dark_Spark", "Dark_Swirl"]);

// Keep the native W clock independent of the deployment lock. The loaded
// clip's actual end starts the idle pose, including on a replay seek.
export function burrowEmergence(clip: string, start: number, end: number): Motion {
  return { clip, key: "deploy:0", start, end,
    playback: { tick: start, seconds: 0, secondsPerTick: 1 / ticksPerSecond } };
}

// Use the host's sampled curve for the moving source and all earlier
// particle births. A late first frame must not pile the trail up at the tip.
export function burrowRoute({ path, start, impact }: EffectPath) {
  const points = path.filter((p, i) => !i || p.x !== path[i - 1].x || p.y !== path[i - 1].y);
  if (points.length < 2) return () => ({ ...path[0], dx: 0, dy: 0 });
  const distances = [0];
  const directions = points.slice(1).map((b, i) => {
    const x = b.x - points[i].x, y = b.y - points[i].y;
    const length = Math.hypot(x, y);
    distances.push(distances[i] + length);
    return { x: x / length, y: y / length };
  });
  // Interpolate the facing through each join without cutting a corner in position.
  const tangents = points.map((_, i) => {
    const a = directions[i - 1] ?? directions[i], b = directions[i] ?? a;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  });
  return (tick: number) => {
    let i = 0, j = points.length - 1;
    const distance = distances[j] * Math.max(0, Math.min(1, (tick - start) / Math.max(1, impact - start)));
    while (i + 1 < j) {
      const mid = (i + j) >> 1;
      if (distances[mid] < distance) i = mid;
      else j = mid;
    }
    const t = (distance - distances[i]) / (distances[j] - distances[i]);
    return {
      x: points[i].x * (1 - t) + points[j].x * t,
      y: points[i].y * (1 - t) + points[j].y * t,
      dx: tangents[i].x * (1 - t) + tangents[j].x * t,
      dy: tangents[i].y * (1 - t) + tangents[j].y * t,
    };
  };
}

export function burrowFlight(path: EffectPath, born: number, stop: number,
  map: {width: number; height: number}, sign: number): FlightPath {
  const at = burrowRoute(path);
  return {
    seconds: (stop - born) / ticksPerSecond,
    pose(age, position, rotation) {
      const { x, y, dx, dy } = at(Math.min(stop, born + age * ticksPerSecond));
      position.set(sign * (x - map.width / 2), 0, sign * (y - map.height / 2));
      const half = Math.atan2(sign * dx, sign * dy) / 2;
      rotation.set(0, Math.sin(half), 0, Math.cos(half));
    },
  };
}
