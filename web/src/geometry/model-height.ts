import type { ModelProfile } from "../motion/index";
import { airborneCenterHeight, flightClearance } from "../battle/projection.ts";

// Used until the visible rig provides its measured height.
export function estimatedBodyHeight(radius: number) {
  return radius * 2.5;
}

type Placement = Pick<ModelProfile, "asset" | "scale" | "air">;

// Signed height of the reference floor in unscaled GLB coordinates. Unlisted
// rigs keep the authored plane (including hovering, buried and rising meshes).
// Never sample a live clip to move this plane. See the unit placement audit.
const localFloor: Readonly<Record<string, number | undefined>> = {
  "super-chaos": 3.649635, // soles clear the floor throughout Idle1
  "target_dummy-blue": .836 / 90,
  "target_dummy-red": .836 / 90,
  apex_turret: -.11 / .66,
  powder_keg: -2.612 / .7,
  tombstone: -3.89 / .2,
  jack_in_the_box: .657 / 4,
};

export function groundElevation(profile: Placement, scale = profile.scale) {
  const asset = profile.asset === "aatrox-alt" ? "aatrox" : profile.asset;
  const floor = localFloor[asset];
  return floor === undefined ? 0 : -floor * scale;
}

type FlightRule = {
  support: RegExp;
  soles?: boolean;
  offset?: number; // battlefield units, independent of art scale and growth
};
const feet = /^[lr]_(foot|toe)$/i;
const fish = /^(root|frontspine1|backspine[12]|head|jaw)$/i;
export const flightRules: Readonly<Record<string, FlightRule | undefined>> = {
  "aatrox-alt": { support: feet, soles: true },
  kayle: { support: feet, soles: true },
  kayle_ranged: { support: feet, soles: true },
  malzahar: { support: feet, soles: true },
  aurelionsol: { support: /^(neck1|tail0)$/i },
  anivia: { support: /^(spine|chest|[lr]_(foot|finger_.*))$/i },
  belveth: { support: /^(pelvis|spine1|chest|creaturespine[123]|[lr]_(foot|toe))$/i },
  corki: { support: /^(root|pelvis|spine)$/i },
  nocturne: { support: /^(root|hip|spine|chest)$/i },
  pix: { support: /^(hip|spine|chest|[lr]_(thigh|knee))$/i },
  sona: { support: /^(c_hip.*|[fb]_skirt.*|spine|chest)$/i },
  voidfish: { support: fish },
  voidfish_ranged: { support: fish },
};

export function flightElevation(center: number, base: number, scale: number, asset?: string) {
  const target = airborneCenterHeight + (asset ? flightRules[asset]?.offset ?? 0 : 0);
  return Math.max(target - center * scale, flightClearance - base * scale);
}

export function modelElevation(profile: Placement, center: number, base: number,
  scale = profile.scale, flightBlend = 1) {
  const ground = groundElevation(profile, scale);
  if (!profile.air || flightBlend === 0) return ground;
  const air = flightElevation(center, base, scale, profile.asset);
  return ground + (air - ground) * flightBlend;
}
