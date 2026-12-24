import { Matrix4, Quaternion, Vector3, type AnimationClip, type Object3D } from "three";
import type { FlightPath } from "../particles/index";

export const wardDeath = { system: "gold_ward/death", socket: "Ward_Tip" };

// DeathVfx starts on Ward_Tip. Flare and Snowsparkle detach at birth,
// so a first render midway through Death also needs the earlier socket poses.
export function wardDeathPath(clip: AnimationClip, seconds: number, tip: Object3D): FlightPath {
  tip.updateWorldMatrix(true, false);
  const root = tip.parent!;
  const basis = root.parent!.matrixWorld.clone();
  const bone = (name: string) => {
    const track = (key: string) => clip.tracks.find(t => t.name === name + "." + key)!.InterpolantFactoryMethodLinear();
    const p = track("position"), q = track("quaternion"), s = track("scale");
    const position = new Vector3(), rotation = new Quaternion(), scale = new Vector3(), local = new Matrix4();
    return (at: number) => local.compose(position.fromArray(p.evaluate(at)),
      rotation.fromArray(q.evaluate(at)), scale.fromArray(s.evaluate(at)));
  };
  const parentPose = bone(root.name), tipPose = bone(tip.name);
  const world = new Matrix4(), scale = new Vector3();
  return {
    seconds,
    pose(age, position, orientation) {
      const at = Math.min(1, age / seconds) * clip.duration;
      world.copy(basis).multiply(parentPose(at)).multiply(tipPose(at)).decompose(position, orientation, scale);
      orientation.normalize();
    },
  };
}
