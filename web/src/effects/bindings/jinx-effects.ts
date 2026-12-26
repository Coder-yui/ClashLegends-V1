import { flightContact } from "../../battle/presentation.ts";
import rules from "../../../../content/battle_rules.json" with { type: "json" };
import artScales from "../../model-art-scales.json" with { type: "json" };
import type { Frame } from "../../battle/frame";

export const jinxParticleScale = artScales.jinx * 40;
export const jinxRocket = {
  flight: "jinx/rocket",
  cast: "jinx/rocket_cast",
  hit: "jinx/rocket_hit",
  ground: "jinx/rocket_ground",
  socket: "Cstm_Buffbone_Rocket_Launcher",
};
export const jinxPassive = { socket: "C_Buffbone_Glb_Center_Loc", streaks: "jinx/passive_buff", burst: "jinx/passive_on_kill" };
export const jinxMinigun = { flight: "jinx/bullet", socket: "Cstm_Buffbone_Minigun" };
// Cas also contains travelling bullet tracers. An empty firing animation
// keeps only the two muzzle flashes and ejected casing.
export const jinxEmptyCastLayers = new Set(["Muzzle_Flash", "Flash", "bullet_Shell"]);
export const jinxWeapon = (alternate = false) => alternate ? jinxMinigun : jinxRocket;

// Trail distance is measured before the particle actor applies its scene scale.
export function jinxFlightSpeed(system: string) {
  if (system === jinxRocket.flight) return rules.jinx.projectile_speed / jinxParticleScale;
  if (system === jinxMinigun.flight) return rules.jinx.transformed_stats.projectile_speed / jinxParticleScale;
}

// Skin0 Cas.bullet travels along -Z with a 1.5–2.0 speed multiplier.
// Choose the nearest nominal reach. Midpoints are a project approximation.
const tracerReach = (speed: number, lifetime: number) => speed * 1.75 * lifetime * jinxParticleScale;
const minigunCasts = [
  { system: "jinx/bullet_cast_close", reach: tracerReach(1200, 0.08) },
  { system: "jinx/bullet_cast_short", reach: tracerReach(1400, 0.10) },
  { system: "jinx/bullet_cast_medium", reach: tracerReach(1450, 0.14) },
  { system: "jinx/bullet_cast_long", reach: tracerReach(1680, 0.17) },
];
export const jinxMinigunSystems = [jinxMinigun.flight, ...minigunCasts.map(c => c.system)];
export const jinxBaseAttachments = [jinxRocket.cast, jinxRocket.ground, jinxPassive.streaks, jinxPassive.burst];

export function jinxMinigunCast(distance: number) {
  for (let i = 1; i < minigunCasts.length; i++) {
    const previous = minigunCasts[i - 1];
    if (distance <= (previous.reach + minigunCasts[i].reach) / 2) return previous.system;
  }
  return minigunCasts.at(-1)!.system;
}

export function jinxShotForm(frame: Frame, projectile: number, fallback = false) {
  const shot = frame.shots.find(s => s.id === projectile);
  if (shot) return !!shot.form;
  // A shot can be fired and hit between two snapshots. The impact carries
  // the release form even if its owner has since changed weapons.
  for (const cue of frame.cues ?? []) {
    const hit = flightContact(cue);
    if (hit?.projectile === projectile)
      return hit.form ?? cue.sounds?.find(s => s.kind === "jinx" && s.phase === "hit")?.form ?? fallback;
  }
  return fallback;
}
