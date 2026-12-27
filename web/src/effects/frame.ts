import { type ModelPoint, type TargetPoint } from "../geometry/anchors";
import { type EffectBody } from "./size/dimensions";
import { Vector3, Mesh, type Object3D, type AnimationClip, type Quaternion } from "three";
import type { ModelProfile } from "../motion/index";
import type { Frame, Unit } from "../battle/frame";
import type { BodyFade } from "./special/body-fade";
import type { FlightPath } from "./particles/index";
import type { ClipEmission, ClipPose } from "./bindings/animation-effects";
import type { DeathBinding } from "./special/death-clip";

export type TrailPose = { age: number; position: Vector3; orientation: Quaternion };

export interface Launch {
  form?: boolean;
  tick: number;
  x: number;
  y: number;
  world: Vector3;
}

// Model callbacks read the final sampled pose for this frame.
export interface EffectModels {
  deaths?: ReadonlyMap<number, DeathBinding>;
  scrapeTrails?: ReadonlyMap<number, TrailPose[]>;
  idleTrails?: ReadonlyMap<number, ReadonlyMap<string, TrailPose[]>>;
  clipHistory?: ReadonlyMap<number, ReadonlyMap<string, ClipEmission>>;
  drainChests?: ReadonlyMap<number, ReadonlyMap<number, Vector3>>;
  awakenOrigins?: ReadonlyMap<number, Vector3>;
  pillars?: readonly { unit: Unit; death?: number; useModel: boolean }[];
  tentacles?: readonly { unit: Unit; death?: number; ticks: number }[];
  standards?: readonly Unit[]; // Visible poles, including the sinking death pose.
  launches: Map<number, Launch>;
  bars: ReadonlyMap<number, number>;
  unitBodies: ReadonlyMap<number, EffectBody>;
  resized: ReadonlySet<number>;
  anchor: (id: number, hand?: boolean) => Vector3 | undefined;
  skin: (id: number) => readonly Mesh[] | undefined;
  skinFade: (id: number) => BodyFade | undefined;
  deathClip?: (profile: ModelProfile) => AnimationClip | undefined;
  socket?: (id: number, name: string) => Object3D | undefined;
  model?: (id: number) => Object3D | undefined;
  playing?: (id: number) => ClipPose | undefined;
  modelPoint?: ModelPoint;
  releasedBody?: (shot: Frame["shots"][number]) => EffectBody | undefined;
  voidBirthPose?: (profile: ModelProfile) => { offset: Vector3; first: Vector3 } | undefined;
  entrancePath?: (unit: Unit, socket: string) => FlightPath | undefined;
  leapImpact?: (source: Pick<Unit, "kind" | "team" | "radius">) =>
    { body: EffectBody; height: number; rotation: Quaternion } | undefined;
}

export interface EffectFrame extends EffectModels {
  frame: Frame;
  tick: number;
  units: Map<number, Unit>;
  controlsOnly: boolean;
  pointAt: TargetPoint;
}
