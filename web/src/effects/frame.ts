import { ticksPerSecond } from "../battle/time";
import { type ModelPoint, type TargetPoint } from "../geometry/anchors";
import { type EffectBody } from "./size/dimensions";
import { Vector3, Mesh, type Object3D, type AnimationClip, type Quaternion } from "three";
import type { ModelProfile } from "../motion/index";
import type { Frame, Unit } from "../battle/frame";
import type { BodyFade } from "./special/body-fade";
import type { FlightPath } from "./particles/index";
import type { ClipEmission, ClipPose, WindupHistory } from "./bindings/animation-effects";
import type { DeathBinding } from "./special/death-clip";

export type TrailPose = { age: number; position: Vector3; orientation: Quaternion };

// Bone samples use the deployment clock. Rebase the visible segment to
// this particular flash or cast, optionally keeping the release direction.
export function socketPath(path: TrailPose[] | undefined, unit: { deployStart?: number }, start: number, fixed?: Quaternion) {
  const offset = (start - (unit.deployStart ?? 0)) / ticksPerSecond;
  return path?.filter(p => p.age >= offset)
    .map(p => ({ ...p, age: p.age - offset, orientation: fixed ?? p.orientation }));
}

export interface Launch {
  contact?: number;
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
  windups?: WindupHistory;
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
  receiverBody?: (id: number, radius?: number) => EffectBody | undefined;
  receiverHeight?: (id: number, tick: number, radius: number) => number | undefined;
  releasedBody?: (shot: Frame["shots"][number]) => EffectBody | undefined;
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
