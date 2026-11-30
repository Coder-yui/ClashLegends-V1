import type { Frame } from "./battle-field";

export const jinxRocket = {
  flight: "jinx/rocket",
  cast: "jinx/rocket_cast",
  hit: "jinx/rocket_hit",
  ground: "jinx/rocket_ground",
  socket: "Cstm_Buffbone_Rocket_Launcher",
  exhaustSocket: "Rocket_Launcher_End",
};
export const jinxPassive = { streaks: "jinx/passive_buff", burst: "jinx/passive_on_kill" };
export const jinxMinigun = { flight: "jinx/bullet", socket: "Cstm_Buffbone_Minigun" };
export const jinxWeapon = (alternate = false) => alternate ? jinxMinigun : jinxRocket;
// Measured travel of each Skin0 cast's bullet particles at battlefield scale 0.4.
// Select the nearest authored reach; the spell BIN does not expose its cutoffs.
const minigunCasts = [
  { system: "jinx/bullet_cast_close", reach: 61 },
  { system: "jinx/bullet_cast_short", reach: 107 },
  { system: "jinx/bullet_cast_medium", reach: 148 },
  { system: "jinx/bullet_cast_long", reach: 190 },
];
export const jinxMinigunSystems = [jinxMinigun.flight, ...minigunCasts.map(c => c.system)];
export const jinxBaseAttachments = [jinxRocket.cast, jinxRocket.ground, jinxPassive.streaks, jinxPassive.burst];

export function jinxMinigunCast(distance: number) {
  return minigunCasts.reduce((best, next) =>
    Math.abs(next.reach - distance) < Math.abs(best.reach - distance) ? next : best).system;
}

export function jinxShotForm(frame: Frame, projectile: number, fallback = false) {
  const shot = frame.shots.find(s => s.id === projectile);
  if (shot) return !!shot.form;
  // A shot can be fired and hit between two snapshots. The impact carries
  // the release form even if its owner has since changed weapons.
  for (const cue of frame.cues ?? []) {
    if (cue.fact.kind !== "projectileHit") continue;
    const hit = cue.fact.data as { projectile: number; form?: boolean };
    if (hit.projectile === projectile)
      return hit.form ?? cue.sounds?.find(s => s.kind === "jinx" && s.phase === "hit")?.form ?? fallback;
  }
  return fallback;
}
