import { type AnimationClip, type Object3D, Quaternion, Vector3 } from "three";
import { ticksAt } from "../battle/time";
import { placeFist } from "../effects/bindings/rocket-fist";
import { missileWarmup } from "../effects/bindings/units";
import type { ParticleActor } from "../effects/particles/index";
import { entrancePath } from "../effects/special/entrance-path";
import { rocketFist } from "../models/clip-parts";
import type { ActorModel } from "../models/actor";
import { clipTime, type Motion } from "../motion/index";

export interface HookPreview {
  returning: boolean;
  distance: number;
  seconds: number;
}

// Sample joints on the battle clock. Unbound launch smoke, the outgoing
// wake and the returning sparks all use these birth positions.
export function setWristPath(motion: Motion, clip: AnimationClip, model: ActorModel, hand: Object3D,
  native: ParticleActor, seconds: number, warmup = 0, position?: (p: Vector3, progress: number) => void) {
  model.root.updateMatrixWorld(true);
  const placement = model.root.matrixWorld.clone();
  const path = entrancePath(clip, model.root, hand, (_, matrix) => matrix.copy(placement));
  const rotation = new Quaternion();
  const steps = Math.round(ticksAt(seconds));
  const positions = Array.from({ length: steps + 1 }, (_, tick) => {
    const p = new Vector3();
    path.pose(clipTime(motion, tick, clip.duration), p, rotation);
    position?.(p, tick / steps);
    return p;
  });
  native.setFlightPath({
    seconds,
    pose(age, p, q) {
      const t = ticksAt(age);
      const i = Math.min(steps - 1, Math.floor(t));
      p.lerpVectors(positions[i], positions[i + 1], t - i);
      q.identity();
    },
  }, warmup);
}

// Each selectable system has its own clock. Spell1 and the wrist continue
// through the turn, so seeking into the return leg must not restart the cast.
export function hookPreview(route: HookPreview, motion: Motion, clip: AnimationClip,
  model: ActorModel, hand: Object3D, native: ParticleActor, scale: number) {
  const { returning, distance, seconds } = route;
  const grab = model.socket("R_hand_grab")!;
  const target = new Vector3(0, 0, distance), wrist = new Vector3(), rotation = new Quaternion();
  const warmup = missileWarmup(native.name, native.track.liveHz, false);
  const progress = (t: number) => returning ? 1 - t : t;
  setWristPath(motion, clip, model, hand, native, seconds, warmup, (p, t) => {
    placeFist(p, rotation.identity(), wrist.copy(p), target, progress(t), returning, scale);
  });
  return {
    update(age: number) {
      const { position, quaternion } = native.root;
      placeFist(position, quaternion.identity(), hand.getWorldPosition(wrist), target,
        progress(Math.min(1, age / seconds)), returning, scale, native);
      return age + warmup;
    },
    visibility() {
      rocketFist(hand, grab, native.drawsLayer(returning ? "fist" : "fist_open"));
    },
  };
}
