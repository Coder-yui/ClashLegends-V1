import { Quaternion, Vector3, type Object3D } from "three";

// Skin0 has no recorded W_buf_glow endpoint pair. The two weapon
// centre lines are a project binding, shared by battle and the inspector.
export const axeHeads: Readonly<Record<string, string>> = {
  R_weapon: "BUFFBONE_CSTM_WEAPON_1",
  L_weapon: "BUFFBONE_CSTM_WEAPON_5",
};
const toShaft = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
const inverse = new Quaternion();

// glowOverlay and statics_weapon1 are 100 units along native +Y.
// On both weapon bones the direction from the grip to the blade is -X.
export function axeRotation(rotation: Quaternion) {
  return rotation.normalize().multiply(toShaft);
}

export function bindAxeGlow(
  beam: { cableStart?: Vector3; cableEnd?: Vector3 },
  position: Vector3, rotation: Quaternion, tip: Object3D, scale: number,
) {
  axeRotation(rotation);
  beam.cableStart ??= new Vector3();
  const end = beam.cableEnd ??= new Vector3();
  tip.getWorldPosition(end).sub(position).applyQuaternion(inverse.copy(rotation).invert()).divideScalar(scale);
}
