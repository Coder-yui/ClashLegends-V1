import { readVfxSystem } from "@vfx/engine/parsing/readVfxSystem";

export function readNativeModel(
  raw: Parameters<typeof readVfxSystem>[0],
  randomBirth?: readonly string[],
) {
  const native = readVfxSystem(raw);
  if (!randomBirth?.length) return native;
  // The pinned evaluator only samples emitterPosition's time keys. For native
  // randomized point emitters, let its birth sampler draw the authored tables.
  return {
    ...native,
    emitters: native.emitters.map((e) => {
      if (!randomBirth?.includes(e.name)) return e;
      if (e.shape.kind !== "point" || !e.emitterPosition.tables.length)
        throw Error("Expected a randomized point emitter: " + e.name);
      return {
        ...e,
        emitterPosition: { constant: [0, 0, 0], keys: [], tables: [] },
        shape: {
          kind: "legacy" as const,
          translation: e.emitterPosition,
          offset: { constant: e.shape.offset, keys: [], tables: [] },
          angles: [],
          axes: [],
        },
      };
    }),
  };
}
