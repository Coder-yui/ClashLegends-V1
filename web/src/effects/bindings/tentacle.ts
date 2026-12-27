import { Vector3 } from "three";
import rules from "../../../../content/battle_rules.json" with { type: "json" };
import type { EffectScene, Instance } from "../scene";

export const tentacleEnemy = "soul_tentacle/enemy";
const allyAmbient = ["soul_tentacle/base_active", "soul_tentacle/avatar"];
const enemyAmbient = [...allyAmbient, tentacleEnemy];
export function tentacleAmbient(side: number) {
  return side ? enemyAmbient : allyAmbient;
}

// GroundLines (blue, red) and SpikeGroundLine2 have different extents
// and offsets. Align the near edge with the foot of the same 2D rectangle.
function area(width: number, length: number, center: number) {
  const start = center - length / 2;
  const scale = rules.soul_tentacle.fixed_attack_length / length;
  const scaleX = rules.soul_tentacle.fixed_attack_width / width;
  return { width, length, start, scale, scaleX, scaleY: .4, offsetZ: -start * scale };
}

export const tentacleAreas: Readonly<Record<string, ReturnType<typeof area> | undefined>> = {
  "soul_tentacle/slam": area(500, 1035, 430),
  "soul_tentacle/indicator_blue": area(240, 1012, 460),
  "soul_tentacle/indicator_red": area(280, 1081, 460),
};
export const tentacleAreaSystems = Object.keys(tentacleAreas);

export function fitTentacleArea(scene: EffectScene, item: Instance) {
  const { scaleX, scaleY, scale, offsetZ } = tentacleAreas[item.name]!;
  (item.axes ??= new Vector3()).set(scaleX, scaleY, scale);
  item.position.add(scene.delta.set(0, 0, offsetZ).applyQuaternion(item.rotation));
}
