import { homingPosition } from "../geometry/anchors";
import { fallingStarWave, nativeAreaRadius, stormScale } from "./size/calibration";
import { Quaternion, Vector3 } from "three";
import { apexBeamFlight, beamTravelTime, beamWarmup, blastHeight } from "./special/apex-artillery";
import { missile, muzzleWeight } from "./bindings/units";
import { missileOrientation } from "./particles/index";
import { ticksPerSecond } from "../battle/time";
import { airborneCenterHeight } from "../battle/projection";
import type { EffectFrame } from "./frame";
import { EffectScene, up } from "./scene";

const zForwardShots = new Set([
  "gnar",
  "ziggs",
  "voidfish_ranged",
  "voidfish_ranged_army",
  "voidfish_ranged_single",
  "kayle",
  "kayle_ranged",
]);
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

function aimMissile(facing: Vector3, rotation: Quaternion, forwardY: boolean) {
  if (facing.lengthSq() > 0) {
    facing.normalize();
    const flat = Math.hypot(facing.x, facing.z);
    rotation.setFromAxisAngle(up, Math.atan2(facing.x, facing.z))
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.atan2(facing.y, flat)));
    if (forwardY) rotation.multiply(missileOrientation);
  }
  return rotation;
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
    if (tail && (tail.stop > tick || scene.instances.has("shot/" + s.id))) continue;
    const atStep = tail ? tail.stop - 1 : tick;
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
    if (!b) continue;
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
          : Math.floor(tick)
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
    const receiver = (tail && tail.aim) || target;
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
    if (item.muzzle && !homing && s.sourceKind !== "ashe") {
      const blend = (at: number) => muzzleWeight(s.sourceKind, !!s.volley, at - s.born);
      const remain = blend(atStep);
      item.position.x +=
        (item.muzzle.x - sign * (s.origin.x - frame.map.width / 2)) * remain;
      item.position.z +=
        (item.muzzle.z - sign * (s.origin.y - frame.map.height / 2)) * remain;
      if (!item.actor && s.volley && frame.presentation?.shotPaths?.[s.id]) {
        const origin = new Vector3(sign * (s.origin.x - frame.map.width / 2), height,
          sign * (s.origin.y - frame.map.height / 2));
        const offset = item.muzzle.clone().sub(origin);
        item.trailStart = [];
        for (const [at, p] of frame.presentation.shotPaths[s.id]) {
          if (at >= tick) break;
          const position = new Vector3(sign * (p.x - frame.map.width / 2), height, sign * (p.y - frame.map.height / 2));
          item.trailStart.push({ age: (at - s.born) / ticksPerSecond,
            position: position.addScaledVector(offset, blend(at)), orientation: item.rotation.clone() });
        }
      }
    }

    if (homing) {
      item.homing = true;
      const targetPoint = target ? pointAt(target, "center", new Vector3()) :
        new Vector3(sign * (receiver.x - frame.map.width / 2),
          input.modelPoint?.(s.target, "center", scene.delta)?.y ?? (receiver.air ? airborneCenterHeight : receiver.radius),
          sign * (receiver.y - frame.map.height / 2));
      if (target && tail) {
        targetPoint.x += sign * (receiver.x - target.x);
        targetPoint.z += sign * (receiver.y - target.y);
      }
      homingPosition(s, receiver, targetPoint, item.muzzle, height, atStep, frame.map, scene.seat, item.position);
      if (!item.actor && !item.trailStart && item.muzzle && tick > s.born &&
          (s.sourceKind === "jack_in_the_box" || frame.presentation?.shotPaths?.[s.id])) {
        // Recreate each visible segment with the same socket and aim as live
        // play. A late first draw without a baseline can still start at head.
        const trail = [];
        for (const [at, position, point] of frame.presentation?.shotPaths?.[s.id] ?? []) {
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
      aimMissile(targetPoint.clone().sub(item.position), item.rotation, !zForwardShots.has(s.sourceKind));
      if (tail) {
        const contact = frame.presentation.contactTails?.find(e => e.tick === tail.stop &&
          e.fact.kind === "projectileHit" && (e.fact.data as { projectile: number }).projectile === s.id);
        if (contact) {
          item.position.copy(targetPoint);
          if (contact.receiver) {
            item.position.x += sign * (contact.receiver.x - receiver.x);
            item.position.z += sign * (contact.receiver.y - receiver.y);
          }
        }
      }
    }
    // A newly published shot has already advanced one simulation step.
    if (!homing && (!s.volley || s.sourceKind === "ashe" || s.sourceKind === "jinx")) {
      const weight = Math.max(0, 1 - (tick - s.born) / 2);
      if (item.muzzle) item.position.lerp(item.muzzle, weight);
      // Ziggs has an empty start bone. Use the recorded origin at his launch height.
      else if (s.sourceKind === "ziggs" && weight > 0)
        item.position.lerp(scene.point.set(sign * (s.origin.x - frame.map.width / 2),
          height, sign * (s.origin.y - frame.map.height / 2)), weight);
    }
    if (tail) {
      item.cutoff = (tail.stop - s.born) / ticksPerSecond;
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
    const shrine =
      a.source_kind === "scuttle_crab" ||
      a.source_kind === "void_scuttle_crab";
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
      // Both old shrine players start at the shrine cue, after the death leap.
      const delay = 40;
      if (tick < born + delay) continue;
      start = born + delay;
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
        0,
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
