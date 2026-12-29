import { readVfxSystem } from "@vfx/engine/parsing/readVfxSystem";

export function readNativeModel(
  raw: Parameters<typeof readVfxSystem>[0],
  randomBirth?: readonly string[],
) {
  const native = readVfxSystem(raw);
  if (!randomBirth?.length) return native;
  // The pinned evaluator samples emitterPosition's time keys but skips its
  // per-particle probability tables. Use the birth sampler's translation slot
  // only when it is free and the shape applies no rotation to that translation.
  return {
    ...native,
    emitters: native.emitters.map((e) => {
      if (!randomBirth?.includes(e.name)) return e;
      const shape = e.shape;
      if (!e.emitterPosition.tables.length || e.emitterSpace ||
          !(shape.kind === "point" || (shape.kind === "legacy" &&
            !shape.angles.length && !shape.translation.keys.length &&
            !shape.translation.tables.length && shape.translation.constant.every(v => v === 0))))
        throw Error("Expected an unrotated emitter with a free birth translation: " + e.name);
      return {
        ...e,
        emitterPosition: { constant: [0, 0, 0], keys: [], tables: [] },
        shape: {
          kind: "legacy" as const,
          translation: e.emitterPosition,
          offset: shape.kind === "point"
            ? { constant: shape.offset, keys: [], tables: [] }
            : shape.offset,
          angles: [],
          axes: [],
        },
      };
    }),
  };
}
