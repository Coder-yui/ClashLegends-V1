import { estimatedBodyHeight } from "../geometry/model-height";
import { referenceHeight, worldPerParticleUnit } from "./size/dimensions";
import { bodyHudVisible, moveStatus, restoreSlowStrips, slowSystem, WalkPath } from "../battle/status-effects";
import { AttackSlow } from "./special/attack-slow";
import { HasteWind } from "./special/movement";
import { nestSign, QueenNestSigns } from "./special/queen-nest";
import { restorationDuration } from "./special/restoration-heal";
import type { Unit } from "../battle/frame";
import { ticksPerSecond } from "../battle/time";
import type { EffectFrame } from "./frame";
import { EffectScene } from "./scene";

export function updateStatus(scene: EffectScene, input: EffectFrame) {
  const { frame, tick, units, unitBodies, pointAt } = input;
  const visible = (u: Unit | undefined): u is Unit => !!u && u.hp > 0 &&
    bodyHudVisible(u, tick);
  const gap = scene.slowTick === undefined || frame.tick > scene.slowTick + 1 || frame.tick < scene.slowTick;
  scene.slowTick = frame.tick;
  if (gap && frame.presentation.slowStrips?.length) {
    scene.slowPaths.clear();
    restoreSlowStrips(frame, scene.slowPaths, (id, path, end) => {
      if (end.tick === frame.tick) return; // attached in the unit pass below
      const key = "unit/" + id + "/" + slowSystem + "/" + path.start;
      const trail = scene.place(key, slowSystem, path.start, worldPerParticleUnit,
        end, scene.facing(0), frame, 0, true, true);
      if (trail) {
        trail.walk = path.points;
        trail.cutoff = (end.tick - path.start) / ticksPerSecond;
      }
    });
  }
  for (const [id, signs] of scene.nests) {
    const u = units.get(id);
    if (visible(u) && u.kind === "queen_nest" && nestSign(u, tick)) continue;
    signs.dispose();
    scene.nests.delete(id);
  }
  for (const [id, { effect }] of scene.attackSlow) {
    const u = units.get(id);
    if (visible(u) && u.visual?.attackSlow) continue;
    effect.dispose();
    scene.attackSlow.delete(id);
  }
  for (const [id, { effect }] of scene.haste) {
    const u = units.get(id);
    if (visible(u) && moveStatus(u) === "haste") continue;
    effect.dispose();
    scene.haste.delete(id);
  }
  for (const id of scene.slowPaths.keys()) {
    const u = units.get(id);
    if (!visible(u) || moveStatus(u) !== "slow") scene.slowPaths.delete(id);
  }
  for (const u of frame.units) {
    if (!visible(u)) continue;
    const sign = !input.controlsOnly && u.kind === "queen_nest" && nestSign(u, tick);
    if (sign) {
      let signs = scene.nests.get(u.id);
      if (!signs) {
        signs = new QueenNestSigns();
        scene.root.add(signs.root);
        scene.nests.set(u.id, signs);
      }
      pointAt(u, "modelBase", signs.root.position);
      const start = sign === "queen_nest/sleep" ? u.readyTick ?? 0 : u.castStart;
      scene.metrics.particles += signs.sample(sign, start, tick);
      scene.metrics.instances++;
    }
    if (u.visual?.attackSlow) {
      let effect = scene.attackSlow.get(u.id)?.effect;
      if (!effect) {
        effect = new AttackSlow();
        scene.root.add(effect.root);
        scene.attackSlow.set(u.id, { start: tick, effect });
      }
      const body = unitBodies.get(u.id);
      const height = body?.height ?? estimatedBodyHeight(u.radius);
      pointAt(u, "modelBase", effect.root.position).y += height * .5;
      scene.metrics.particles += effect.sample(u.id, tick, height, body?.bodyRadius ?? height / 2);
      scene.metrics.instances++;
    }
    const status = moveStatus(u);
    if (!status) continue;
    if (status === "slow") {
      let path = scene.slowPaths.get(u.id);
      if (!path) scene.slowPaths.set(u.id, path = new WalkPath("slow"));
      const points = path.slowPoints(u, tick, frame);
      if (points.length < 2) continue;
      const end = points.at(-1)!;
      // A new walk can start while the previous footprint is drying.
      // Pin the strip to the arena plane, including under airborne models.
      // The original emitOffset provides its own clearance above the floor.
      const key = "unit/" + u.id + "/" + slowSystem + "/" + path.start;
      // Each knot uses the heading of its path at birth. Keep the parent in
      // the same arena space as a restored strip, even if the walker turns.
      const trail = scene.place(key, slowSystem, path.start, worldPerParticleUnit,
        { ...end, id: u.id }, scene.facing(0), frame, 0, true, true);
      if (trail) {
        trail.walk = points;
        trail.cutoff = end.tick < tick ? (end.tick - path.start) / ticksPerSecond : undefined;
      }
      continue;
    }
    let effect = scene.haste.get(u.id)?.effect;
    if (!effect) {
      effect = new HasteWind();
      scene.root.add(effect.root);
      scene.haste.set(u.id, { start: tick, effect });
    }
    const origin = effect.root.position;
    const base = pointAt(u, "modelBase", origin).y;
    pointAt(u, "ground", origin).y = base;
    effect.path.sample(u, tick, frame.cues);
    scene.metrics.particles += effect.sample(tick / ticksPerSecond, u.radius, scene.seat, unitBodies.get(u.id)?.height);
    if (effect.drawn) scene.metrics.instances++;
  }
  for (const [id, { lights }] of scene.regeneration) {
    if (lights.root.visible) continue;
    lights.dispose();
    scene.regeneration.delete(id);
  }
  for (const [id, { start, pulse }] of scene.restoration) {
    const u = units.get(id), age = (tick - start) / ticksPerSecond;
    if (!u || u.hp <= 0 || age >= restorationDuration) {
      pulse.dispose();
      scene.restoration.delete(id);
      continue;
    }
    if (!visible(u)) {
      pulse.root.visible = false;
      continue;
    }
    pointAt(u, "modelBase", pulse.root.position);
    const height = unitBodies.get(id)?.height ?? estimatedBodyHeight(u.radius);
    const scale = height / (referenceHeight * worldPerParticleUnit);
    if (pulse.root.scale.x !== scale) pulse.root.scale.setScalar(scale);
    const drawn = pulse.sample(age);
    scene.metrics.particles += drawn;
    scene.metrics.instances += drawn;
  }
}
