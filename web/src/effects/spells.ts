import { tidalLayerDistance, tidalTravelSeconds } from "../bindings/tidal-wave";
import { placeTowerDisable } from "./bindings/medium-lightning";
import { worldPerParticleUnit } from "./size/dimensions";
import { emissionTail, nativeLuxBeamWidth } from "./size/calibration";
import { Vector3 } from "three";
import { enhancedSpellHits, spellLayers } from "./bindings/spells";
import { systems, spellFlightPath } from "./particles/index";
import { ticksPerSecond } from "../battle/time";
import type { EffectFrame } from "./frame";
import { EffectScene, up } from "./scene";
import { applyCue } from "./events";

export function updateSpells(scene: EffectScene, input: EffectFrame) {
  const { frame, tick, units, pointAt, controlsOnly } = input;
  if (!controlsOnly) for (const s of frame.spellTails ?? []) scene.spellHistory.set(s.id, s);
  for (const s of frame.spells) {
    scene.spellHistory.set(s.id, s);
    if (s.key !== "stellar_convergence" || tick >= s.end) continue;
    // Only live pull contacts drive the trails. Spell tails retain the ground art alone.
    const sign = scene.seat ? -1 : 1;
    for (const [id, start] of s.pulls ?? []) {
      const target = units.get(id);
      if (!target || target.controls.includes("Stasis") || tick < start) continue;
      const item = scene.placeHit(id, "suction/" + s.id + "/" + id,
        "stellar_convergence/suction", start, worldPerParticleUnit, target, target.facing, frame, 0, true, true);
      if (!item) continue;
      pointAt(target, "center", item.position);
      // Native LightTrailFlat and DarkTrailFlat travel along local +Z.
      const center = scene.delta.set(sign * (s.position.x - frame.map.width / 2), 0,
        sign * (s.position.y - frame.map.height / 2));
      item.rotation.setFromRotationMatrix(scene.aim.lookAt(center, item.position, up));
    }
  }
  // Retained facts have no sounds. A seek restores them at their original
  // age. A live frame must not recreate a contact or restart a refreshed tower.
  if (!controlsOnly) for (const e of frame.impactTails ?? []) {
    if (e.tick > tick) continue;
    const { kind, data } = e.fact;
    if (kind === "goldReward" || kind === "resisted" || kind === "missed") continue;
    if (kind === "solarShieldBreak") {
      const u = units.get(Number(data));
      if (u) scene.solarBreak(u, e.tick, frame);
      continue;
    }
    if (kind === "poolShieldBreak") {
      const u = units.get(Number(data));
      if (u) scene.poolBreak(u, e.tick, frame);
      continue;
    }
    const d = data as { key?: string; target?: number; phase?: string };
    if (d.phase === "spell:tower_disable") {
      const current = scene.instances.get("disabled/" + d.target + "/medium_lightning/tower_hit");
      if (current && current.start >= e.tick) continue;
    } else {
      const prefix = kind === "damage" ? "contact/" :
        kind === "skillImpact" ? "cracks/" : kind === "actionPhase" ? "phase/" :
        d.key === "gnar_wallop_hit" ? "skill-hit/" : "spell-contact/";
      if (scene.instances.has(prefix + e.seq)) continue;
    }
    applyCue(scene, e, input);
  }
  for (const [id, s] of scene.spellHistory) {
    if (tick > s.end + 100) {
      scene.spellHistory.delete(id);
      continue;
    }
    if (s.key === "medium_lightning" && s.enhanced && tick <= s.impact)
      scene.warm("medium_lightning/shield");
    if (s.key === "severing_bolt" && tick <= s.impact)
      scene.warm(s.enhanced ? "severing_bolt/passive_hit" : "severing_bolt/hit");
    if (s.enhanced && tick <= s.impact && enhancedSpellHits.has(s.key))
      scene.warm(s.key + "/hit");
    const dir = scene.facing(s.team);
    for (const l of spellLayers(s, scene.seat)) {
      scene.warm(l.system);
      if (tick < l.start) continue;
      const afterStop = l.stop !== undefined && tick >= l.stop;
      if (l.stop !== undefined && afterStop) {
        const tail = l.motion || l.releaseLayers || l.lingerAtRest ? emissionTail(l.system) : 0;
        if (tick >= l.stop + tail * ticksPerSecond) continue;
      }
      const age = (tick - l.start) / ticksPerSecond;
      let p = s.position,
        height = l.height ?? 0;
      if (l.motion === "tidal")
        p = {
          x: p.x,
          y: p.y + dir.y * tidalLayerDistance(s, l.system, age),
        };
      const entry = systems[l.system];
      if (!entry) continue;
      const loop = l.stop !== undefined;
      if (!loop && age > entry.duration) continue;
      const item = scene.place(
        "spell/" + id + "/" + l.system,
        l.system,
        l.start,
        l.scale,
        p,
        // Ground bursts use fixed map axes. Veigar E starts its clockwise
        // sweep on the right in the default view, with one pillar at the front.
        s.key === "final_spark" ||
          s.key === "tidal_wave" ||
          (s.key === "mega_inferno_bomb" && l.system.includes("warning"))
          ? dir
          : { x: 0, y: s.key === "event_horizon" ? -1 : 1 },
        frame,
        height,
        loop,
        !!l.motion,
        s.key === "tidal_wave",
      );
      if (item) {
        if ((s.key === "mega_inferno_bomb" || s.key === "stasis" || s.key === "explosive_cask") && l.motion === "arc") {
          if (!item.flight) {
            const sign = scene.seat ? -1 : 1;
            const q = frame.map.projection;
            item.flight = spellFlightPath(s.key,
              sign * (s.origin.x - frame.map.width / 2), sign * (s.origin.y - frame.map.height / 2),
              sign * (s.position.x - s.origin.x), sign * (s.position.y - s.origin.y),
              Math.max(1, s.impact - s.born) / ticksPerSecond,
              s.key === "mega_inferno_bomb" ? 1 : q / Math.sqrt(1 - q*q),
            );
          }
          item.flight.pose(age, item.position, item.rotation);
        }
        if (l.motion === "tidal" && !item.flight) {
          // Unbound spray needs the carrier's position at birth, even
          // when there was no previous frame (late load or replay seek).
          const sign = scene.seat ? -1 : 1;
          const x = sign * (s.position.x - frame.map.width / 2);
          const z = sign * (s.position.y - frame.map.height / 2);
          const rotation = item.rotation.clone();
          item.flight = {
            seconds: tidalTravelSeconds(s, l.system),
            pose(time, position, orientation) {
              position.set(x, height, z + sign * dir.y * tidalLayerDistance(s, l.system, time));
              orientation.copy(rotation);
            },
          };
        }
        item.innerFraction = l.innerFraction;
        item.enemyTint = l.enemyTint;
        // Lux R has independent length and width in its native line targeter.
        if (l.system === "final_spark/beam") {
          item.axes ??= new Vector3();
          item.axes.set((s.waveWidth ?? 40) / nativeLuxBeamWidth, l.scale, l.scale);
        }
        item.onlyLayers = afterStop ? l.releaseLayers : undefined;
        item.mutedLayers = l.mutedLayers;
        if ((l.motion || l.lingerAtRest) && l.stop !== undefined && afterStop) item.cutoff = (l.stop - l.start) / ticksPerSecond;
        item.lingerAtRest = l.lingerAtRest;
        if (l.sampleAtImpact !== undefined) {
          const sinceImpact = (tick - s.impact) / ticksPerSecond;
          item.sampleAge = sinceImpact >= 0
            ? l.sampleAtImpact + sinceImpact
            : l.sampleAtImpact * (tick - l.start) / Math.max(1, s.impact - l.start);
        } else if (l.sampleRate !== undefined || l.sampleOffset !== undefined)
          item.sampleAge = age * (l.sampleRate ?? 1) + (l.sampleOffset ?? 0);
      }
      if (item && scene.tracks.has(item.name)) scene.spells.add(id);
    }
  }
  for (const sound of frame.soundLayers ?? []) {
    if (sound.kind !== "medium_lightning" || sound.phase !== "spell:zone_sustain") continue;
    const tower = units.get(sound.owner);
    if (!tower) continue;
    placeTowerDisable(scene, frame, tower, 1 - tower.team, sound.key, "restore");
  }
}
