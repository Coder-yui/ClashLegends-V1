import { resolveTargetPoint, type TargetPoint } from "../geometry/anchors";
import type { Frame } from "../battle/frame";
import { moveStatus } from "../battle/status-effects";
import { controlEffects } from "./bindings/units";
import type { EffectModels } from "./frame";
import { EffectScene } from "./scene";
import { applyCue } from "./events";
import { updateSpells } from "./spells";
import { updatePaths } from "./paths";
import { updateUnits } from "./units";
import { updateProjectilesAndAreas } from "./projectiles";
import { updateStatus } from "./status";
import { sampleInstances } from "./sampling";

export type { Launch } from "./frame";

// All phases observe the same tick and pose. New cues precede snapshot recovery.
// Sample only after all producers have marked their persistent instances.
export class BattleEffects extends EffectScene {
  render(frame: Frame, tick: number, models: EffectModels) {
    const { modelPoint } = models;
    const pointAt: TargetPoint = (target, slot, out) =>
      resolveTargetPoint(target, slot, frame.map, this.seat, modelPoint, out);
    this.metrics.particles = this.metrics.instances = 0;
    this.needsBackdrop = 0;
    this.hitReceivers.clear();
    this.shots.clear();
    this.spells.clear();
    this.areas.clear();
    const controlsOnly = this.quality === "off";
    if (controlsOnly !== this.controlsOnly) {
      this.reset(frame.presentation.cursor);
      this.controlsOnly = controlsOnly;
    }
    if (controlsOnly) {
      // Keep control effects and team identifiers when decorative particles are off.
      this.cursor = frame.presentation.cursor;
      frame = {
        ...frame,
        spells: [],
        shots: [],
        waves: [],
        areas: [],
        effectPaths: [],
        soundLayers: [],
        units: frame.units.filter((u) =>
          u.kind === "demacian_standard" || u.kind === "queen_nest" || u.kind === "powder_keg" || u.kind === "tombstone" ||
          u.visual?.attackSlow || moveStatus(u) || u.controls.some((c) => controlEffects[c])),
      };
    }
    const units = new Map(frame.units.map((u) => [u.id, u]));
    const input = { ...models, frame, tick, units, controlsOnly, pointAt };
    for (const item of this.instances.values()) item.seen = false;
    for (const item of this.artillery.values()) item.seen = false;
    // Restore older baseline contacts before any newer live events in this paint.
    // A lab frame can carry the same cue in both sets.
    if (!controlsOnly && frame.presentation.contactTails) {
      const firstLive = frame.cues?.find(e => e.seq > this.cursor)?.seq ?? Infinity;
      for (const e of frame.presentation.contactTails) {
        if (e.seq > this.contactCursor && e.seq < firstLive && e.tick <= tick) {
          applyCue(this, e, input);
          this.contactCursor = e.seq;
        }
      }
    }
    for (const e of frame.cues ?? [])
      if (e.seq > this.cursor && e.tick <= tick) {
        this.cursor = e.seq;
        applyCue(this, e, input);
        this.contactCursor = Math.max(this.contactCursor, e.seq);
      }

    updateSpells(this, input);
    updatePaths(this, input);
    updateUnits(this, input);
    updateProjectilesAndAreas(this, input);
    updateStatus(this, input);
    sampleInstances(this, input);
    this.trim();
    for (const [key, item] of this.artillery) {
      if (item.seen) continue;
      item.dispose();
      this.artillery.delete(key);
    }
    this.lastUnits = units;
  }
}
