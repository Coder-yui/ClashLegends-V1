import deployment from "../../../content/deployment_frames.json" with { type: "json" };

// Ground_Mesh starts after 0.9 s and hands off to Ground_Child four seconds later.
export const wallGround = { start: .9, exit: 4.9, fade: .6 } as const;
// Hold the settled mesh after the debris clears until the building dies.
export const wallGroundAge = (age: number, deploySeconds: number) =>
  Math.min(age * deployment.endFrame.tombstone / deployment.fps / deploySeconds, 4);
export const tombstoneBirth = ["tombstone/birth", "tombstone/birth_enemy"];
export const tombstoneSystems = [...tombstoneBirth, "tombstone/death"];
export const tombstoneReserves = ["tombstone/pass"];
export const tombstoneGather = {
  skill: "tombstone.gather-the-fallen",
  system: "tombstone/damage",
  seconds: .5, // W_Damage / Turn_To_Stone particleLifetime
} as const;
export const tombstoneAssets = [...tombstoneSystems, tombstoneGather.system, ...tombstoneReserves];

// Keep the faction glow on its own clock without re-emitting the dust and rock burst.
export const wallGlowScroll: Readonly<Record<string, readonly [number, number]>> = {
  // Warning2 / Warning2_Enemy, textureMult.birthUvScrollRateMult.
  GroundGlow: [.03, .05], GroundGlow_Red: [.03, .1],
  Vertical_Glow_1: [.0125, 0], Vertical_Glow_1_Red: [.0125, 0],
  Vertical_Glow_2: [-.0075, 0], Vertical_Glow_2_Red: [-.0075, 0],
};
export const wallGlow = new Set(Object.keys(wallGlowScroll));
