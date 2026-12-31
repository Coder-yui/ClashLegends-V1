import { Quaternion, Vector3 } from "three";
import { ticksPerSecond } from "../../battle/time";
import { missileOrientation, type FlightPath } from "../particles/index";

const up = new Vector3(0, 1, 0);
const right = new Vector3(1, 0, 0);

export function aimMissile(facing: Vector3, rotation: Quaternion, forwardY: boolean) {
  if (facing.lengthSq() > 0) {
    const flat = Math.hypot(facing.x, facing.z);
    rotation.setFromAxisAngle(up, Math.atan2(facing.x, facing.z))
      .multiply(new Quaternion().setFromAxisAngle(right, -Math.atan2(facing.y, flat)));
    if (forwardY) rotation.multiply(missileOrientation);
  }
  return rotation;
}

export const scatterSeconds = .1;

// The simulation resolves the whole salvo immediately. Only the tracers
// travel, from a common release socket to each ray's own first intersection.
export function scatterFlight(origin: Vector3, end: Vector3, ray: Vector3): FlightPath {
  const delta = end.clone().sub(origin);
  // A point-blank hit can be behind the barrel. Keep the muzzle flash in
  // place rather than sending the tracer backwards through the shooter.
  if (delta.dot(ray) <= 0) delta.set(0, 0, 0);
  const rotation = aimMissile(delta.lengthSq() ? delta : ray, new Quaternion(), true);
  return {
    seconds: scatterSeconds,
    closeWakeAtHost: true,
    pose(age, position, orientation) {
      position.copy(origin).addScaledVector(delta, Math.max(0, Math.min(1, age / this.seconds)));
      orientation.copy(rotation);
    },
  };
}

// Fixed-target bombs use the project's 28-unit release and 42-unit arc.
// Interpolate the last partial stride separately, as the host lands exactly
// on the waypoint. Only the initial throw has already advanced at birth.
export function bombFlight(from: Vector3, to: Vector3, ticks: number, step: number, first: boolean): FlightPath {
  const delta = to.clone().sub(from).setY(0);
  const distance = delta.length();
  const initial = first ? 28 : 0;
  const last = Math.max(0, (ticks - 1 + Number(first)) * step);
  const tangent = new Vector3();
  return {
    seconds: ticks / ticksPerSecond,
    pose(age, position, orientation) {
      const at = Math.min(ticks, Math.max(0, age * ticksPerSecond));
      const travel = at <= ticks - 1 ? step * (at + Number(first)) :
        distance - (distance - last) * (ticks - at);
      const t = distance > 0 ? Math.min(1, travel / distance) : 1;
      position.copy(from).addScaledVector(delta, t);
      position.y += initial * (1 - t) + 42 * Math.sin(Math.PI * t);
      tangent.copy(delta).setY(42 * Math.PI * Math.cos(Math.PI * t) - initial);
      aimMissile(tangent, orientation, false);
    },
  };
}
