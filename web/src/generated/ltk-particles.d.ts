export interface LiveParticles {
  readonly offsets: Uint32Array;
  readonly binding?: {
    weights: readonly (((age: number) => number) | undefined)[];
    lifetimes: Float32Array;
  };
  readonly socketMotion?: { worldAxes: boolean[]; displacement: Float32Array };
  /** Exclusive row ends per child trail, in the same coordinate system as offsets. */
  readonly trailEnds: readonly (readonly number[] | undefined)[];
  readonly rows: Float32Array;
  readonly birthPositions: Float32Array;
  readonly paletteShifts: (number[] | undefined)[];
  advanceTo(age: number, stopAfter?: number): void;
}
export interface EmissionSampler {
  sample(time: number, rng: { unitFloat(): number }, out: { position: Float32Array; normal: Float32Array }): boolean;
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
    hostDrivenWake?: boolean;
    motion?: string;
    liveHz: number;
  },
  sizeRules?: Record<number, { offset?: number; size?: number }>,
  emissionMeshes?: ReadonlyMap<number, EmissionSampler>,
  hostDistance?: (seconds: number) => number,
): (seed: number) => LiveParticles;
