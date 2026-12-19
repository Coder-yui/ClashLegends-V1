import { estimatedBodyHeight } from "../geometry/model-height";
import { referenceHeight, worldPerParticleUnit } from "./size/dimensions";
import { BodyGlyphs, slowArrowShader, slowArrowSize } from "./special/body-glyphs";
import { sampleSlowRain, slowRainCount } from "./special/slow-rain";
import { restorationDuration } from "./special/restoration-heal";
import type { Unit } from "../battle/frame";
import { ticksPerSecond } from "../battle/time";
import type { EffectFrame } from "./frame";
import { EffectScene } from "./scene";

export function updateStatus(scene: EffectScene, input: EffectFrame) {
  const { frame, tick, units, unitBodies, pointAt } = input;
  const showSlowRain = (u: Unit | undefined) => u?.visual?.attackSlow && u.hp > 0 &&
    !u.controls.includes("Stasis") && (u.deployStart ?? 0) <= tick;
  for (const u of frame.units) {
    if (!showSlowRain(u)) continue;
    let item = scene.slowRain.get(u.id);
    if (!item) {
      const rain = new BodyGlyphs(slowRainCount, slowArrowShader);
      rain.root.rotation.y = scene.seat * Math.PI;
      scene.root.add(rain.root);
      item = { start: tick, rain };
      scene.slowRain.set(u.id, item);
    }
    const { rain } = item;
    const height = unitBodies.get(u.id)?.height ?? estimatedBodyHeight(u.radius);
    pointAt(u, "modelBase", rain.root.position);
    rain.root.position.y += height * .5;
    if (rain.root.scale.x !== height) rain.root.scale.setScalar(height);
    sampleSlowRain(u.id, tick, (i, x, y, z, alpha) => rain.set(i, x, y, z, slowArrowSize, alpha));
    scene.metrics.particles += rain.update();
    scene.metrics.instances++;
  }
  for (const [id, { lights }] of scene.regeneration) {
    if (lights.root.visible) continue;
    lights.dispose();
    scene.regeneration.delete(id);
  }
  for (const [id, { rain }] of scene.slowRain) {
    if (showSlowRain(units.get(id))) continue;
    rain.dispose();
    scene.slowRain.delete(id);
  }
  for (const [id, { start, pulse }] of scene.restoration) {
    const u = units.get(id), age = (tick - start) / ticksPerSecond;
    if (!u || u.hp <= 0 || age >= restorationDuration) {
      pulse.dispose();
      scene.restoration.delete(id);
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
