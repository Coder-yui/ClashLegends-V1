import rules from "../../../content/battle_rules.json" with { type: "json" };
import { flightContact, type BattleEvent } from "../battle/presentation";
import { homingPosition } from "../geometry/anchors";
import { crabWakeHeight, emissionTail, fallingStarWave, nativeAreaRadius, stormScale } from "./size/calibration";
import { Quaternion, Vector3 } from "three";
import { apexBeamFlight, beamTravelTime, beamWarmup, blastHeight } from "./special/apex-artillery";
import { alignStraightShot, missile, zForwardShots } from "./bindings/units";
import { systems } from "./particles/index";
import { renderBlade } from "./special/returning-blade";
import { aimMissile, bombFlight } from "./special/weapon-flights";
import { ticksPerSecond } from "../battle/time";
import { airborneCenterHeight } from "../battle/projection";
import type { EffectFrame } from "./frame";
import { EffectScene } from "./scene";

const baseHeight: Record<string, number> = {
  ashe: 45,
  sona: 70,
  anivia: 62,
  ivern: 80,
  tristana: 30,
  jayce: 38,
  graves: 48,
  kayle_ranged: 80,
  ziggs: 28,
  thorn_spitter: 50,
};

// A rebound starts a new emitter, but the detached smoke from earlier
// legs still needs its own clock and samples, including on a direct seek.
function renderBomb(scene: EffectScene, { frame, tick }: EffectFrame,
  s: EffectFrame["frame"]["shots"][number], retired: boolean) {
  const arc = s.groundArc!, direction = s.direction!;
  const sign = scene.seat ? -1 : 1;
  const bounce = s.bounce ?? 0;
  for (let i = 0; i <= bounce; i++) {
    const b = missile({ ...s, bounce: i }, scene.seat)!;
    const start = i ? arc.impact + (i - 1) * arc.hopTicks : s.born;
    const stop = arc.impact + i * arc.hopTicks;
    const age = (tick - start) / ticksPerSecond;
    if (age < 0 || age >= systems[b.system].duration || stop <= start ||
        tick >= stop + ticksPerSecond * emissionTail(b.system)) continue;
    const key = "shot/" + s.id + (i ? "/" + i : "");
    const item = scene.place(key, b.system, start, b.scale, s.origin, direction, frame, 0, true, true);
    if (!item) continue;
    if (!item.flight) {
      const landing = new Vector3(sign * (arc.first.x - frame.map.width / 2), 0,
        sign * (arc.first.y - frame.map.height / 2));
      const hop = new Vector3(sign * direction.x, 0, sign * direction.y).multiplyScalar(arc.hopDistance);
      const from = i ? landing.clone().addScaledVector(hop, i - 1) : item.position.clone();
      item.flight = bombFlight(from, landing.addScaledVector(hop, i), stop - start, arc.step, !i);
    }
    item.shot = true;
    item.flight.pose(age, item.position, item.rotation);
    if (tick >= stop) item.cutoff = item.flight.seconds;
    else if (!retired && scene.tracks.has(b.system)) scene.shots.add(s.id);
  }
}

export function updateProjectilesAndAreas(scene: EffectScene, input: EffectFrame) {
  const { frame, tick, launches, units, unitBodies, releasedBody, pointAt } = input;
  // A seek can land after a carrier disappeared but before its particles
  // expired. Never add these visual-only samples to frame.shots or the HUD.
  const tails = input.controlsOnly ? undefined : frame.presentation?.shotTails;
  const count = frame.shots.length + (tails?.length ?? 0);
  for (let i = 0; i < count; i++) {
    const tail = i < frame.shots.length ? undefined : tails?.[i - frame.shots.length];
    const s = tail?.shot ?? frame.shots[i];
    if (tail && tail.stop > tick) continue;
    if (s.sourceKind === "sivir" && s.direction) {
      renderBlade(scene, input, s, tail?.stop);
      continue;
    }
    if (s.sourceKind === "ziggs" && s.groundArc && s.direction) {
      renderBomb(scene, input, s, !!tail);
      continue;
    }
    if (tail && scene.instances.has("shot/" + s.id)) continue;
    // With no successor or contact, keep the last published pose.
    // Advancing only muzzle easing would push a lost shot forward.
    const atStep = tail ? tail.stop - 1 : s.held ? frame.tick : tick;
    const launch = launches.get(s.id);
    if (s.sourceKind === "apex_turret") {
      if (!launch) continue;
      if (!s.empowered) {
        const target = units.get(s.target);
        if (!target) continue;
        const aim = pointAt(target, "ground", scene.delta).setY(blastHeight);
        const shell = scene.round(s.id, s.born, true);
        homingPosition(s, target, aim, launch.world, launch.world.y, tick, frame.map, scene.seat, shell.root.position);
        shell.fly(launch.world, aim);
        scene.shots.add(s.id);
        continue;
      }
    }
    const b = missile(s, scene.seat);
    if (!b || (tail && tick >= tail.stop + ticksPerSecond * emissionTail(b.system))) continue;
    const path = frame.presentation?.shotPaths?.[s.id];
    const target = units.get(s.target),
      source = units.get(s.owner);
    const delta = {
      x: s.position.x - s.origin.x,
      y: s.position.y - s.origin.y,
    };
    const dir =
      s.direction ??
      (Math.hypot(delta.x, delta.y) > 0.01
        ? delta
        : target
          ? { x: target.x - s.position.x, y: target.y - s.position.y }
          : (source?.facing ?? scene.facing(s.team)));
    const key = "shot/" + s.id;
    const height =
      launch?.world.y ??
      scene.instances.get(key)?.muzzle?.y ??
      (source?.air ? pointAt(source, "center", scene.delta).y : baseHeight[s.sourceKind]) ?? 32;
    const item = scene.place(
      key,
      b.system,
      s.bounce
        ? scene.instances.get(key)?.name === b.system
          ? scene.instances.get(key)!.start
          : path?.[0]?.[0] ?? Math.floor(tick)
        : s.born,
      b.scale,
      s.position,
      dir,
      frame,
      height,
      true,
      true,
      !zForwardShots.has(s.sourceKind),
    );
    if (!item) continue;
    item.shot = true;
    if ((item.sizePolicy === "rig" || item.sizePolicy === "rigLayers" || item.sizePolicy === "sourceLayers") && !item.sizeBody) {
      // Old recordings can recover a size from the shooter while the release form is visible.
      item.liveSize = false;
      if (s.releaseRadius !== undefined) item.sizeBody = releasedBody?.(s);
      else if (s.sourceKind !== "gnar" || !source?.alternateForm) item.sizeBody = unitBodies.get(s.owner);
      if (item.sizeBody) {
        item.dimensions = undefined;
      }
    }
    if (launch && !item.muzzle) item.muzzle = launch.world.clone();
    const sign = scene.seat ? -1 : 1;
    // Seed the actual host point even if the first paint missed the
    // integer tick. Interpolated heads must not accumulate extra mileage.
    let samples = item.actor ? undefined : path;
    if (!tail && s.stepOrigin && samples?.at(-1)?.[0] !== frame.tick)
      samples = samples ? [...samples, s.stepOrigin] : [s.stepOrigin];
    const receiver = tail?.aim ?? (s.held && target?.stepOrigin ? { ...target, ...target.stepOrigin } : target);
    const homing = !!receiver && !s.direction;
    // Blend straight from the animated muzzle to the swept centerline.
    const laser = s.sourceKind === "apex_turret" && s.empowered;
    if (laser && item.muzzle && s.direction) {
      if (!item.flight) {
        const origin = new Vector3(sign * (s.origin.x - frame.map.width / 2), height,
          sign * (s.origin.y - frame.map.height / 2));
        const axis = new Vector3(s.direction.x * sign, 0, s.direction.y * sign);
        item.flight = apexBeamFlight(item.muzzle, origin, axis, item.rotation.clone());
      }
      const age = (tick - s.born) / ticksPerSecond;
      item.flight.pose(age + beamWarmup, item.position, item.rotation);
      if (age >= beamTravelTime) item.cutoff = beamTravelTime;
      else if (scene.tracks.has(b.system)) scene.shots.add(s.id);
      continue;
    }
    const landed = (e: BattleEvent) => e.tick === tail?.stop && flightContact(e)?.projectile === s.id;
    const contact = tail && (frame.presentation.contactTails?.find(landed) ?? frame.cues?.find(landed));
    // A blocked shot has no hit cue on a seek. Its flight still ends at
    // the last confirmed contact, without spawning a second impact.
    const hit = contact && flightContact(contact);
    const end = tail?.defended ?? (homing ? contact?.receiver : hit?.path === "first" ? hit.position : undefined);
    if (homing) {
      item.homing = true;
      const targetPoint = target ? pointAt(target, "center", new Vector3()) :
        new Vector3(sign * (receiver.x - frame.map.width / 2),
          input.modelPoint?.(s.target, "center", scene.delta)?.y ?? (receiver.air ? airborneCenterHeight : receiver.radius),
          sign * (receiver.y - frame.map.height / 2));
      if (target && (tail || s.held)) {
        targetPoint.x += sign * (receiver.x - target.x);
        targetPoint.z += sign * (receiver.y - target.y);
      }
      homingPosition(s, receiver, targetPoint, item.muzzle, height, atStep, frame.map, scene.seat, item.position);
      if (!item.trailStart && item.muzzle && tick > s.born &&
          (samples || (!item.actor && s.sourceKind === "jack_in_the_box"))) {
        // Recreate each visible segment with the same socket and aim as live
        // play. A late first draw without a baseline can still start at head.
        const trail = [];
        for (const [at, position, point] of samples ?? []) {
          if (at >= tick) break;
          const aim = targetPoint.clone();
          aim.x += sign * (point.x - receiver.x);
          aim.z += sign * (point.y - receiver.y);
          const past = homingPosition({ ...s, position, contact: undefined }, point,
            aim, item.muzzle, height, at, frame.map, scene.seat, new Vector3());
          trail.push({ age: (at - s.born) / ticksPerSecond, position: past,
            orientation: aimMissile(aim.sub(past), new Quaternion(), !zForwardShots.has(s.sourceKind)) });
        }
        if (!trail.length) trail.push({ age: 0, position: item.muzzle,
          orientation: aimMissile(targetPoint.clone().sub(item.muzzle), new Quaternion(), !zForwardShots.has(s.sourceKind)) });
        item.trailStart = trail;
      }
      // Keep the final confirmed heading as the recipient moves through
      // the impact interval, matching the stored aim on a silent seek.
      const aim = targetPoint.clone();
      if (s.contact && s.stepOrigin) {
        const prior = s.stepOrigin[2];
        aim.x += sign * (prior.x - receiver.x);
        aim.z += sign * (prior.y - receiver.y);
        const from = homingPosition({ ...s, position: s.contact.from, contact: undefined }, prior,
          aim, item.muzzle, height, s.contact.tick, frame.map, scene.seat, scene.delta);
        aim.sub(from);
      } else aim.sub(item.position);
      aimMissile(aim, item.rotation, !zForwardShots.has(s.sourceKind));
      if (contact || tail?.defended) {
        item.position.copy(targetPoint);
        if (end) {
          item.position.x += sign * (end.x - receiver.x);
          item.position.z += sign * (end.y - receiver.y);
        }
      }
    }
    if (!homing && (item.muzzle || s.sourceKind === "ziggs")) {
      // A newly published shot has already advanced one step. Reapply the
      // same offsets to *each* recorded sample, stopping at the final
      // visible step. A bounce restarts the effect but not the muzzle.
      const origin = scene.point.set(sign * (s.origin.x - frame.map.width / 2),
        height, sign * (s.origin.y - frame.map.height / 2));
      const muzzle = item.muzzle ?? origin;
      const positionAt = (position: Vector3, at: number) =>
        alignStraightShot(position, muzzle, s.sourceKind, !!s.volley, at - s.born, origin);
      if (s.contact) {
        // Interpolate the final segment from the corrected muzzle point.
        // Applying the easing again to the segment would stop short.
        const { from, fraction, tick } = s.contact;
        const start = new Vector3(sign * (from.x - frame.map.width / 2), height, sign * (from.y - frame.map.height / 2));
        const offset = positionAt(start.clone(), tick).sub(start);
        item.position.addScaledVector(offset, 1 - fraction);
      } else positionAt(item.position, atStep);
      if (samples) {
        item.trailStart = [];
        for (const [at, p] of samples) {
          if (at >= tick) break;
          const position = new Vector3(sign * (p.x - frame.map.width / 2), height, sign * (p.y - frame.map.height / 2));
          item.trailStart.push({ age: (at - item.start) / ticksPerSecond,
            position: positionAt(position, at), orientation: item.rotation.clone() });
        }
      }
    }
    if (tail) {
      if (!homing && end) {
        item.position.x = sign * (end.x - frame.map.width / 2);
        item.position.z = sign * (end.y - frame.map.height / 2);
      }
      item.cutoff = (tail.stop - item.start) / ticksPerSecond;
      item.seen = false;
    } else if (scene.tracks.has(b.system)) scene.shots.add(s.id);
  }
  for (const w of frame.waves ?? []) {
    if (tick < w.start) continue;
    const p = {
      x: w.origin.x + w.direction.x * w.travel,
      y: w.origin.y + w.direction.y * w.travel,
    };
    const wave = scene.place(
      "wave/" + w.caster + "/" + w.start,
      "kayle/native/wave",
      w.start,
      w.width / 360,
      p,
      w.direction,
      frame,
      26,
      true,
      true,
    );
    if (wave && !wave.actor && tick > w.start) {
      const position = wave.position.clone();
      const sign = scene.seat ? -1 : 1;
      const offset = w.travel * (tick - w.start) / (tick - w.start + 1);
      position.x -= sign * w.direction.x * offset;
      position.z -= sign * w.direction.y * offset;
      wave.trailStart = [{ age: 0, position, orientation: wave.rotation.clone() }];
    }
  }
  for (const a of frame.areas) {
    const stellar = a.source_kind === "aurelionsol";
    const radius = Object.values(a.shape)[0]?.radius ?? 80;
    const born = a.born ?? 0;
    if (a.source_kind === "malzahar" && a.effect === "channel") {
      const allied = (a.team === "Red" ? 1 : 0) === scene.seat;
      scene.place("area/" + a.id, allied ? "malzahar/grasp_zone" : "malzahar/grasp_zone_red", born, radius / nativeAreaRadius.malzaharZone,
        a.position, a.direction, frame, 1.2, true);
      scene.areas.add(a.id);
      continue;
    }
    const shrine = a.source_kind === "scuttle_crab" || a.source_kind === "void_scuttle_crab"
      ? rules[a.source_kind] : undefined;
    const voidShrine = a.source_kind === "void_scuttle_crab";
    const ally = (a.team === "Red" ? 1 : 0) === scene.seat;
    const name = stellar
      ? "aurelionsol_r/" +
        (a.phase === "wave" ? (ally ? "wave" : "wave_enemy") : a.enhanced ? "strong_tell" : ally ? "tell" : "tell_enemy")
      : shrine
        ? "scuttle_crab/" +
          (voidShrine ? "void_z_visionring_" : "shrine_") +
          (ally ? "green" : "red")
        : a.effect === "frost_storm" ? (ally ? "anivia/storm" : "anivia/storm_red") : undefined;
    if (!name) continue;
    let scale: number;
    let start = born;
    if (shrine) {
      // Match the host's shrine:start cue even when joining after the leap.
      start = born + Math.round(shrine.death_shrine_delay * ticksPerSecond);
      if (tick < start) continue;
      scale = radius / nativeAreaRadius.crabShrine;
      scene.place(
        "antenna/" + a.id,
        "scuttle_crab/" +
          (voidShrine ? "void" : "normal") +
          "_ward_antenna_wake",
        start,
        scale,
        a.position,
        a.direction,
        frame,
        crabWakeHeight * scale,
        true,
      );
    } else if (stellar) {
      scale = radius / nativeAreaRadius.fallingStarTell;
      if (a.phase === "wave") {
        const wave = fallingStarWave(radius, a.next_tick ?? frame.tick + 1, tick);
        start = wave.start;
        scale = wave.scale;
      }
    } else {
      scale = stormScale();
    }
    const item = scene.place(
      "area/" + a.id,
      name,
      start,
      scale,
      a.position,
      a.effect === "frost_storm" ? scene.facing(a.team === "Red" ? 1 : 0) : a.direction,
      frame,
      0,
      true,
    );
    if (stellar && a.phase === "warning" && a.next_tick != null) {
      const progress = Math.max(
        0,
        Math.min(1, (tick - born) / Math.max(1, a.next_tick - born)),
      );
      if (item) item.sampleAge = progress * (a.enhanced ? 2.4 : 1.4);
      const q = frame.map.projection;
      const falling = scene.place(
        "meteor/" + a.id,
        "aurelionsol_r/" + (a.enhanced ? "strong_missile" : "missile"),
        born,
        radius / 420,
        a.position,
        a.direction,
        frame,
        (420 * (1 - progress) * q) / Math.sqrt(1 - q * q),
        true,
        true,
      );
      falling?.rotation.multiply(
        new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI),
      );
      if (falling && !falling.actor && tick > born) {
        const position = falling.position.clone().setY(420 * q / Math.sqrt(1 - q * q));
        falling.trailStart = [{ age: 0, position, orientation: falling.rotation.clone() }];
      }
      scene.warm(
        a.enhanced ? "aurelionsol_r/strong_impact" : "aurelionsol_r/impact",
      );
    }
    if (item && scene.tracks.has(name)) scene.areas.add(a.id);
  }
}
