export interface LiveParticles {
  readonly offsets: Uint32Array;
  readonly rows: Float32Array;
  readonly birthPositions: Float32Array;
  readonly paletteShifts: (number[] | undefined)[];
  advanceTo(age: number): void;
}
export function prepareLive(
  definition: unknown,
  layers: {
    name: string;
    emitterKey?: string;
    bind: number;
    worldAligned?: boolean;
    palette?: { animated?: boolean; shift: number[] };
  }[],
  options: {
    randomBirth?: string[];
    missileSpeed?: number;
    motion?: string;
    liveHz: number;
  },
  sizeRules?: Record<number, { offset?: number; size?: number }>,
): (seed: number) => LiveParticles;
