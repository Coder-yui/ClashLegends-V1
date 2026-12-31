import type { prepareLive } from "../../generated/ltk-particles";
import * as T from "three";
import { isStaffCrystalGlow, type LayerSizeRule } from "../size/dimensions";
import { shieldSourceRadius } from "../size/policy";
import index from "../../battle-effect-assets.json" with { type: "json" };

export const systems: Record<
  string,
  { file: string; duration: number; layers: number; sizeLayers?: Record<number, LayerSizeRule> }
> = index.systems;

export function particleSizeRules(name: string): Record<number, LayerSizeRule> | undefined {
  // External shields are fitted at the root. Do not apply the native box
  // to birth sizes or offsets a second time. Skin overlays use the receiver.
  if (shieldSourceRadius[name]) return;
  const rules = systems[name]?.sizeLayers;
  // Staff glows share a physical mesh size. Only the offset channel uses the individual host.
  if (rules && isStaffCrystalGlow(name)) return { 0: { offset: rules[0]?.offset } };
  return rules;
}

export type UV = {
  center?: number[];
  flipU?: boolean;
  flipV?: boolean;
  addressMode?: number;
};
export interface Layer {
  emitterKey?: string;
  name: string;
  worldAligned?: boolean;
  birthOrientation?: boolean;
  quadType: number;
  rank: number;
  pass: number;
  groundLayer: boolean;
  phases: {
    colour: "under" | "over" | null;
    warpsEarly: boolean;
    warpsLate: boolean;
  };
  depthBias: [number, number];
  depthPushPull: number;
  soft: {
    beginIn: number;
    deltaIn: number;
    beginOut: number;
    deltaOut: number;
    target: number;
  } | null;
  projection: { yRange: number; fading: number } | null;
  blendMode: number;
  fixedAlphaUV?: boolean;
  screenUV?: boolean;
  miscRenderFlags: number;
  bind: number;
  billboard: boolean;
  meshDraw: boolean;
  cameraFacingMesh?: boolean;
  meshFace?: "front" | "back";
  meshPivot?: [number, number, number];
  attachedMaterial?: boolean;
  skinTransition?: { seconds: number; sample: number };
  hostMeshes?: number[];
  alwaysMeshes?: number[];
  attachedFresnel?: [number, number, number, number];
  whiteReflection?: { params: [number, number, number]; tint: [number, number, number] };
  cubeReflection?: Layer["whiteReflection"];
  reflectionFile?: string;
  meshFresnel?: [number, number, number, number];
  sphereRim?: [number, number, number, number];
  ray: boolean;
  reach: number;
  pivotUp: boolean;
  directionOriented: boolean;
  cell: number[];
  cellMult: number[];
  uv: UV;
  multUv: UV;
  alphaRef: number;
  textureFile?: string;
  meshFile?: string;
  emissionMeshFile?: string;
  multFile?: string;
  colorFile?: string;
  paletteFile?: string;
  palette?: { mix: number[]; row: number; address: number; shift: number[]; animated?: boolean };
  erosionFile?: string;
  normalFile?: string;
  beam?: { sourceOffset: number[]; targetOffset: number[] };
  trail?: {
    smoothing: number;
    mode: number;
    cutoff: number;
    tiling: { constant: number[] };
  };
  erosion?: {
    mixer: { constant: number[] };
    addressMode?: number;
    sliceWidth: number;
    featherIn: number;
    featherOut: number;
  };
  distortion?: { strength: number };
}
export type Header = {
  version: number;
  missileSpeed?: number;
  hostDrivenWake?: boolean;
  width: number;
  duration: number;
  liveHz: number;
  layers: Layer[];
};
export interface Track extends Header {
  createLive: ReturnType<typeof prepareLive>;
  createSocketLive?: (distance: (seconds: number) => number) => ReturnType<typeof prepareLive>;
  createShards?: ReturnType<typeof prepareLive>;
  definitionBytes: number;
  lateScreen: { value: T.Texture | null };
  lateScreenEncoded: { value: number };
  materials: T.ShaderMaterial[];
  shapes: T.BufferGeometry[];
}

export const sceneDepthInput = 1,
  terrainInput = 2,
  lateColorInput = 4;
// These audited hits keep the receiver exemption but retain each emitter's terrain test.
// The two tower PoolGlow layers have a separately accepted walking-surface exemption.
export const nativeHitTerrain: ReadonlySet<string> = new Set(["aatrox/passive_hit", "aftershock/native/Tar", "baron/siege_hit",
  "anivia/storm_hit", "aurelionsol_r/wave_hit",
  "explosive_cask/hit", "mega_inferno_bomb/hit", "severing_bolt/hit", "severing_bolt/passive_hit",
  "final_spark/hit", "tidal_wave/hit", "pantheon/tap_hit", "pantheon/tap_hit_empowered",
  "solar_flare/consume", "stellar_convergence/execute", "stellar_convergence/suction", "lightning_spells/electrocute",
  "medium_lightning/tower_hit", "medium_lightning/tower_crack",
  "heal/hit", "medium_lightning/hit", "medium_lightning/hit_right", "jack_in_the_box/hit",
  "corrosion/hit", "solar_flare/hit",
  "jinx/rocket_hit", "jinx/rocket_ground", "jayce/first_hit_m", "jayce/first_hit_r", "jayce/field_hit", "gnar/slam"]);
export function testsHitTerrain(system: string, l: Layer) {
  return nativeHitTerrain.has(system) && !(l.miscRenderFlags & 1);
}
export function inputMask(l: Layer, receiver: boolean, system: string) {
  return (
    (l.soft && !receiver
      ? l.groundLayer || l.phases.warpsEarly
        ? terrainInput
        : sceneDepthInput
      : 0) |
    (l.phases.warpsEarly || l.projection || (receiver && testsHitTerrain(system, l)) ? terrainInput : 0) |
    (l.phases.warpsLate ? lateColorInput : 0)
  );
}
// Keep pass signed across systems. Rank breaks ties within the source definition.
export function orderOf(l: Layer, early = l.phases.warpsEarly) {
  if (early) return -1_500_000_000;
  const priority =
    l.pass * 4096 + (l.groundLayer ? l.rank + 1_000_000 : l.rank);
  if (l.groundLayer) return -1_000_000_000 + priority;
  if (l.phases.warpsLate) return 400_000_000 + priority;
  return (l.phases.colour === "under" ? 200_000_000 : 650_000_000) + priority;
}
