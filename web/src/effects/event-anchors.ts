// Live and restored events share the same receiver and model fallback.
import type { BattleEvent, Point } from "../battle/presentation";
import type { Unit } from "../battle/frame";
import { airborneCenterHeight } from "../battle/projection";
import type { BodyAnchor } from "../geometry/anchors";
import { impactAnchor } from "./bindings/attack-impact";
import { contactAnchor } from "./bindings/units";
import { worldPerParticleUnit } from "./size/dimensions";
import type { EffectScene, Instance } from "./scene";
import type { EffectFrame } from "./frame";

export function eventAnchors(scene: EffectScene, event: BattleEvent, input: EffectFrame) {
  const { frame, units, pointAt } = input;
  const receiver = event.receiver;
  const restHeight = receiver?.air ? airborneCenterHeight : receiver?.radius;
  const actor = (id: number) => units.get(id) ?? scene.lastUnits.get(id);
  const follow = (fx: Instance, target: Unit, slot: BodyAnchor) => {
    fx.followAnchor = { id: target.id, slot };
    fx.moving = true;
    pointAt(target, slot, fx.position);
  };
  const attachHit = (fx: Instance, target: Unit | undefined, id: number) => {
    fx.sizeOwner = id;
    const slot = impactAnchor(fx.name);
    if (slot === "world") return;
    if (target) follow(fx, target, slot);
    else if (slot === "center") input.modelPoint?.(id, slot, fx.position);
  };
  // Start detached particles at the recorded contact even on a seek.
  // Bound layers keep following the receiver at the chosen height.
  const recordedHit = (key: string, system: string, id: number, position: Point, direction: Point, radius?: number) => {
    const slot = contactAnchor(system) === "ground" ? "ground" : "center";
    const height = slot === "ground" ? 0 : input.modelPoint?.(id, slot, scene.delta)?.y ?? radius ?? restHeight ?? actor(id)?.radius ?? 0;
    const hit = scene.placeHit(id, key, system, event.tick, worldPerParticleUnit, position, direction, frame, height, false, true);
    if (!hit) return;
    hit.sizeOwner = id;
    hit.trailStart = [{ age: 1 / 60, position: hit.position.clone(), orientation: hit.rotation.clone() }];
    hit.followAnchor = { id, slot };
  };
  return { receiver, restHeight, actor, follow, attachHit, recordedHit };
}
