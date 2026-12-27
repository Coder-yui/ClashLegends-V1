import { Vector3 } from "three";
import rules from "../../../../content/battle_rules.json" with { type: "json" };
import type { EffectScene, Instance } from "../scene";

// GroundLines (blue, red) and SpikeGroundLine2 have different extents
// and offsets. Align the near edge with the foot of the same 2D rectangle.
export function fitTentacleArea(scene: EffectScene, item: Instance) {
  const slam = item.name === "soul_tentacle/slam";
  const ally = item.name === "soul_tentacle/indicator_blue";
  const halfLength = slam ? 517.5 : ally ? 506 : 540.5;
  const z = rules.soul_tentacle.fixed_attack_length / (2 * halfLength);
  const x = rules.soul_tentacle.fixed_attack_width / (slam ? 500 : ally ? 240 : 280);
  (item.axes ??= new Vector3()).set(x, 0.4, z);
  item.position.add(scene.delta.set(0, 0, (halfLength - (slam ? 430 : 460)) * z).applyQuaternion(item.rotation));
}
