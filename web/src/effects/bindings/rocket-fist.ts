import { Quaternion, Vector3 } from "three";

const openFist = new Vector3(10, 60, -60);
const inverse = new Quaternion();
const offset = new Vector3();

// Both legs use the animated wrist height. Only the open mesh is offset
// from its emitter. The cable terminates at the actual fist in either leg.
export function placeFist(position: Vector3, rotation: Quaternion, wrist: Vector3, target: Vector3,
  progress: number, returning: boolean, scale: number, cable?: { cableStart?: Vector3; cableEnd?: Vector3 }) {
  position.lerpVectors(wrist, target, progress).setY(wrist.y);
  if (!returning)
    position.sub(offset.copy(openFist).multiplyScalar(scale).applyQuaternion(rotation));
  if (cable) {
    (cable.cableStart ??= new Vector3()).subVectors(wrist, position)
      .applyQuaternion(inverse.copy(rotation).invert()).divideScalar(scale);
    const end = cable.cableEnd ??= new Vector3();
    if (returning) end.set(0, 0, 0);
    else end.copy(openFist);
  }
}
