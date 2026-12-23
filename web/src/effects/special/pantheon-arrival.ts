import { Matrix4, Quaternion, Vector3 } from "three";
import {
  arrivalScale, dive, diveSeconds, shockOffset, spear, spearSeconds, sweep, sweepReleaseSeconds,
} from "../../bindings/pantheon-arrival";
import type { FlightPath } from "../particles/index";

export const plantedSpearLayers = new Set(["spear1", "spear2"]);

// The first indicator sample is transparent. Show the first visible step
// at creation, without advancing the later emitter delays or the expiry.
export function arrivalSampleAge(age: number, indicator: boolean) {
  return Math.max(age, (indicator ? 2 : 1) / 60);
}

const shockAxes = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(
  new Vector3(0, -1, 0), new Vector3(0, 0, 1), new Vector3(-1, 0, 0),
));

// Battle positions use map units. The workbench effect viewer uses particle units.
function segment(end: Vector3, dir: number, units: number, motion: typeof sweep, seconds: number): FlightPath {
  const axis = new Vector3(), side = new Vector3(-dir, 0, 0), normal = new Vector3();
  const matrix = new Matrix4(), scale = arrivalScale / units;
  return {
    seconds,
    pose(age, position, orientation) {
      position.copy(end);
      position.z -= dir * (motion.range - motion.distance(age)) * scale;
      position.y += motion.height(age) * scale;
      axis.set(0, motion.slope(age), dir).normalize();
      orientation.setFromRotationMatrix(matrix.makeBasis(side, axis, normal.crossVectors(side, axis)));
    },
  };
}

export function arrivalFlight(name: string, end: Vector3, dir: number, units = 1) {
  switch (name) {
    case "pantheon/spear_flight":
      // The last native birth is at 11/60 s. The spear reaches its mark at 12/60.
      return { ...segment(end, dir, units, spear, spearSeconds), closeWakeAtHost: true };
    case "pantheon/comet":
      return segment(end, dir, units, dive, diveSeconds);
    case "pantheon/slide":
    case "pantheon/damage":
      return segment(end, dir, units, sweep, sweepReleaseSeconds);
  }
}

// The planted system inherits missile +Y. Ending_Shockwave inherits the
// death position of Temp_Mesh1 but its own forward axis is mirrored X.
export function arrivalHandoff(name: string, point: Vector3, rotation: Quaternion, dir: number, units = 1) {
  const plant = name === "pantheon/spear_impact";
  const flight = arrivalFlight(plant ? "pantheon/spear_flight" : "pantheon/damage", point.clone(), dir, units)!;
  flight.pose(flight.seconds, point, rotation);
  if (!plant) {
    point.add(new Vector3(0, shockOffset / units, 0).applyQuaternion(rotation));
    rotation.multiply(shockAxes);
  }
}
