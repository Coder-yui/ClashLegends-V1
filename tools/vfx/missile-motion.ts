import type { Motion } from "@vfx/engine/model/rig";

// Simulate motion in native units so velocity-driven emitters receive the missile's speed.
export function missileMotion(distanceAt: (time: number) => number, local = false): Motion {
  return {
    kind: "bone",
    target: null,
    anchor: {
      originAt: (t) => [0, 0, distanceAt(t)],
      basisInto: (_t, out) => {
        out.set(local ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : [-1, 0, 0, 0, 0, 1, 0, 1, 0]);
        return out;
      },
    },
  };
}

// The battle renderer supplies the real projectile pose at birth and at draw time.
export function localMissilePose(
  xyz: number[], basis: Float32Array, travelled: number, worldAligned?: boolean,
) {
  xyz[2] -= travelled;
  if (worldAligned) return;
  const y = xyz[1];
  xyz[0] *= -1;
  xyz[1] = xyz[2];
  xyz[2] = y;
  for (let column = 0; column < 3; column++) {
    const up = basis[3 + column];
    basis[column] *= -1;
    basis[3 + column] = basis[6 + column];
    basis[6 + column] = up;
  }
}
