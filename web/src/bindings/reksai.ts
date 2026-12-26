import type { EffectPath } from "../battle/frame";
import { ticksPerSecond } from "../battle/time";
import type { FlightPath } from "../effects/particles/index";

export const clawBones = ["L_Buffbone_Glb_Hand_Loc", "R_Buffbone_Glb_Hand_Loc"];
// Both forms use only the sustained hand emitters of Skin0 Q_cas_frenzy.
export const frenzyClaws = new Set(["Bright_glow", "Dark_Spark", "Dark_Swirl"]);

// Use the host's original polyline for the moving source and all earlier
// particle births. A late first frame must not pile the trail up at the tip.
export function burrowRoute({ path, start, impact }: EffectPath) {
  const lengths = path.slice(1).map((p, i) => Math.hypot(p.x - path[i].x, p.y - path[i].y));
  const total = lengths.reduce((a, b) => a + b, 0);
  return (tick: number) => {
    let distance = total * Math.max(0, Math.min(1, (tick - start) / Math.max(1, impact - start)));
    for (const [i, length] of lengths.entries()) {
      if (distance > length && i + 1 < lengths.length) {
        distance -= length;
        continue;
      }
      const a = path[i], dx = path[i + 1].x - a.x, dy = path[i + 1].y - a.y;
      const t = length ? Math.min(distance / length, 1) : 0;
      return { x: a.x + dx * t, y: a.y + dy * t, dx, dy };
    }
    return { ...path[0], dx: 0, dy: 0 };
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
