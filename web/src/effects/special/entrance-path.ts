import { Matrix4, Vector3, type AnimationClip, type Object3D } from "three";
import type { FlightPath } from "../particles/index";

// Detached particles and strips need the earlier socket positions even on
// their first paint. Evaluate only the joint chain, never the live mixer.
export function entrancePath(clip: AnimationClip, root: Object3D, socket: Object3D,
  placement: (progress: number, matrix: Matrix4) => void): FlightPath {
  const tracks = new Map(clip.tracks.map(t => [t.name, t]));
  const chain: ((time: number) => Matrix4)[] = [];
  for (let node: Object3D | null = socket; node && node !== root; node = node.parent) {
    const prefix = node.name + ".";
    const curve = (key: string) => tracks.get(prefix + key)?.InterpolantFactoryMethodLinear();
    const p = curve("position"), q = curve("quaternion"), s = curve("scale");
    const xyz = node.position.clone(), rotation = node.quaternion.clone(), scale = node.scale.clone();
    const matrix = new Matrix4();
    chain.unshift(time => {
      if (p) xyz.fromArray(p.evaluate(time));
      if (q) rotation.fromArray(q.evaluate(time));
      if (s) scale.fromArray(s.evaluate(time));
      return matrix.compose(xyz, rotation, scale);
    });
  }
  const world = new Matrix4(), size = new Vector3();
  return {
    seconds: clip.duration,
    pose(age, position, orientation) {
      const time = Math.min(age, clip.duration);
      placement(time / clip.duration, world);
      for (const joint of chain) world.multiply(joint(time));
      world.decompose(position, orientation, size);
      orientation.normalize();
    },
  };
}
