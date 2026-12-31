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
import { ticksPerSecond } from "../battle/time";

// A late emitter and a falling bind weight need the visible movements
// after impact. Seed only whole steps, never fractional display poses.
export function restoreImpact(scene: EffectScene, item: Instance, input: EffectFrame) {
  if (!item.contact || item.hitReceiver === undefined) return;
  const { seq, through } = item.contact;
  const { frame } = input;
  const cue = frame.presentation.contactTails?.find(e => e.seq === seq) ?? frame.cues?.find(e => e.seq === seq);
  const receiver = cue?.receiver;
  const sign = scene.seat ? -1 : 1;
  for (const [at, x, y, radius] of receiver?.path ?? []) {
    const position = item.position.clone().set(
      sign * (x - frame.map.width / 2),
      input.receiverHeight?.(item.hitReceiver, at, radius) ?? item.position.y,
      sign * (y - frame.map.height / 2),
    );
    (item.trailStart ??= []).push({ age: (at - item.start) / ticksPerSecond, position, orientation: item.rotation });
  }
  if (receiver?.closed) {
    // No interpolation to a later reveal. Keep the last visible centre
    // until the detached sparks expire, even when no Death rig exists.
    item.followAnchor = undefined;
    const last = item.trailStart?.at(-1);
    if (last) item.position.copy(last.position);
    else item.position.set(
      sign * (receiver.x - frame.map.width / 2),
      input.receiverHeight?.(item.hitReceiver, item.start, receiver.radius) ?? item.position.y,
      sign * (receiver.y - frame.map.height / 2),
    );
  }
  if (receiver?.closed || frame.tick >= through) item.contact = undefined;
}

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
  const sizeAtContact = (fx: Instance, id: number) => {
    fx.sizeOwner = id;
    const body = actor(id) ?? frame.presentation.motion?.[id]?.death?.[1];
    if (body && receiver && body.radius !== receiver.radius)
      fx.sizeBody = input.receiverBody?.(id, receiver.radius);
  };
  const attachHit = (fx: Instance, target: Unit | undefined, id: number) => {
    sizeAtContact(fx, id);
    const slot = impactAnchor(fx.name);
    if (slot === "world") return;
    if (target) follow(fx, target, slot);
    else if (slot === "center") input.modelPoint?.(id, slot, fx.position);
    else if (slot === "head") {
      fx.followAnchor = { id, slot };
      fx.moving = true;
    }
    if (slot === "center" && receiver) {
      // The first native update is one contact burst. Birth times inside
      // that update all use the recorded centre, even on a lethal hit.
      // Bound particles still read the moving root in sampleInstances.
      fx.moving = true;
      if (receiver.through !== undefined) fx.contact = { seq: event.seq, through: receiver.through };
      const sign = scene.seat ? -1 : 1;
      const position = fx.position.clone();
      position.x = sign * (receiver.x - frame.map.width / 2);
      position.y = input.receiverHeight?.(id, event.tick, receiver.radius) ?? position.y;
      position.z = sign * (receiver.y - frame.map.height / 2);
      fx.trailStart = [{ age: Math.fround(1 / 60), position, orientation: fx.rotation.clone() }];
    }
  };
  // Start detached particles at the recorded contact even on a seek.
  // Bound layers keep following the receiver at the chosen height.
  const recordedHit = (key: string, system: string, id: number, position: Point, direction: Point, radius?: number) => {
    const slot = contactAnchor(system) === "ground" ? "ground" : "center";
    const height = slot === "ground" ? 0 : input.modelPoint?.(id, slot, scene.delta)?.y ?? radius ?? restHeight ?? actor(id)?.radius ?? 0;
    const hit = scene.placeHit(id, key, system, event.tick, worldPerParticleUnit, position, direction, frame, height, false, true);
    if (!hit) return;
    sizeAtContact(hit, id);
    hit.trailStart = [{ age: 1 / 60, position: hit.position.clone(), orientation: hit.rotation.clone() }];
    hit.followAnchor = { id, slot };
  };
  return { receiver, restHeight, actor, follow, attachHit, recordedHit };
}
