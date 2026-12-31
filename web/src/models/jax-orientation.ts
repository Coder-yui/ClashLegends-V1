import { Quaternion, Vector3, type Object3D } from "three";
import type { Unit } from "../battle/frame";
import { ticksAt } from "../battle/time";
import type { Motion } from "../motion/timing";

// Skin0 LockRootOrientationEventData, Attack1_To_Run and Attack2_To_Run.
// The two clips run at 30 fps. The release uses elapsed time after F2.
const hold = ticksAt(2 / 30), release = ticksAt(.3);
const up = new Vector3(0, 1, 0);

export class JaxOrientation {
  private readonly mixed = new Quaternion();
  private readonly correction = new Quaternion();
  private start = -Infinity;
  private end = -Infinity;
  private heading = 0;
  private applied = false;

  constructor(private readonly joint: Object3D) {}

  // The mixer can skip unchanged tracks on a held or repeated sample.
  restore() {
    if (this.applied) this.joint.quaternion.copy(this.mixed);
    this.applied = false;
  }

  apply(motion: Motion, tick: number, facing: Unit["facing"]) {
    const yaw = Math.atan2(facing.x, facing.y);
    if (motion.clip === "Attack1_To_Run" || motion.clip === "Attack2_To_Run") {
      if (this.start !== motion.start) {
        this.start = motion.start;
        this.end = motion.start + hold;
        this.heading = yaw;
      }
    } else {
      const stopped = motion.entered ?? motion.start;
      if (stopped >= this.start && stopped < this.end) this.end = stopped;
    }
    if (tick >= this.end + release || tick < this.start) return;
    const weight = Math.min(1, 1 - (tick - this.end) / release);
    const delta = this.heading - yaw;
    const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
    // Root's parent in this rig is unrotated. Correct only the mixed joint,
    // preserving the host facing, root translation and other skeleton roots.
    this.mixed.copy(this.joint.quaternion);
    this.joint.quaternion.premultiply(this.correction.setFromAxisAngle(up, turn * weight));
    this.applied = true;
  }
}
