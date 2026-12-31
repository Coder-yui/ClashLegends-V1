import { type AnimationClip, type Object3D } from "three";
import type { FlightPath } from "../effects/particles/index";
import { entrancePath } from "../effects/special/entrance-path";

// The slider can jump to any particle birth without the live mixer ever
// visiting that pose. Rebuild the joint chain on the emitter's clock.
export function effectClipPath(
  root: Object3D, node: Object3D, clip: AnimationClip, start: number,
  duration: number, continuous: boolean,
  follow?: { clip: AnimationClip; at: number; rate: number },
  loopingBody?: AnimationClip,
): FlightPath {
  root.updateWorldMatrix(true, false);
  const placement = root.matrixWorld.clone();
  const curve = (c: AnimationClip) => entrancePath(c, root, node, (_, m) => m.copy(placement));
  const first = loopingBody
    ? entrancePath(clip, root, node, (_, m) => m.copy(placement), loopingBody) : curve(clip);
  const second = follow && curve(follow.clip);
  // A deployment (e.g. Hatch) uses source seconds until the handoff.
  // A split swing (e.g. Samira) uses the same clock in both clips.
  const loop = continuous && !follow && !loopingBody;
  return {
    seconds: loop ? clip.duration : duration, loop,
    pose(age, p, q) {
      const time = start + age;
      if (follow && second) {
        if (time >= follow.at) second.pose((time - follow.at) / follow.rate, p, q);
        else first.pose(time, p, q);
      } else first.pose(loopingBody ? time : time % clip.duration, p, q);
    },
  };
}
