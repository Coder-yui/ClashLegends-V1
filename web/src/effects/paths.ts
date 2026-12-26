import { burrowFlight } from "../bindings/reksai";
import { viewTeam } from "../battle/projection";
import { discDeathRate } from "../bindings/sun-disc";
import { groundElevation } from "../geometry/model-height";
import artScales from "../model-art-scales.json" with { type: "json" };
import { isLaneMinion, structureStage } from "./bindings/structure-effects";
import { bodyGrowth, effectBody, worldPerParticleUnit } from "./size/dimensions";
import { profileFor } from "../motion/index";
import { Vector3, type Object3D } from "three";
import {
  arrivalIndicators, arrivalScale, diveTick, indicatorSeconds, shockTick, spearLaunchTick, spearTick, sweepDistance, sweepTick,
} from "../bindings/pantheon-arrival";
import { apexDeathPath } from "./special/apex-artillery";
import { wardDeath, wardDeathPath } from "./special/gold-ward";
import { arrivalFlight, arrivalHandoff, arrivalSampleAge, plantedSpearLayers } from "./special/pantheon-arrival";
import { MirrorCast, mirrorTail } from "./special/mirror-cast";
import type { EffectPath, Frame } from "../battle/frame";
import type { Point } from "../battle/presentation";
import { animationClipEffects } from "./bindings/animation-effects";
import { systems } from "./particles/index";
import { ticksPerSecond } from "../battle/time";
import type { EffectFrame } from "./frame";
import { EffectScene, up } from "./scene";

export function renderPath(scene: EffectScene,
  path: EffectPath,
  tick: number,
  frame: Frame,
  socket?: (id: number, name: string) => Object3D | undefined,
  deathClip?: EffectFrame["deathClip"],
) {
  const { start, impact, end } = path,
    from = path.path[0],
    to = path.path.at(-1)!;
  const team = Number(path.team === "Red");
  const side = viewTeam(team, scene.seat);
  const dir = scene.facing(team),
    sign = scene.seat ? -1 : 1;
  if (path.kind === "scatter") {
    // A deterministic, visual-only tracer. Replay seeks sample the entire
    // recorded segment, including the history needed by unbound trails.
    const face = { x: to.x - from.x, y: to.y - from.y };
    const item = scene.place("scatter/" + path.owner, "graves/missile", start,
      artScales.graves * 40, from, face, frame, 48, true, true, true);
    if (!item) return;
    if (!item.flight) {
      const origin = item.position.clone(), rotation = item.rotation.clone();
      const delta = new Vector3(sign * face.x, 0, sign * face.y);
      item.flight = {
        seconds: 0.1,
        closeWakeAtHost: true,
        pose(age, position, orientation) {
          position.copy(origin).addScaledVector(delta, Math.max(0, Math.min(1, age / this.seconds)));
          orientation.copy(rotation);
        },
      };
    }
    item.flight.pose((tick - start) / ticksPerSecond, item.position, item.rotation);
    item.cutoff = item.flight.seconds;
    return;
  }
  if (path.kind === "apex_blast") {
    const blast = scene.round(path.owner, start, false);
    blast.root.position.set(sign * (from.x - frame.map.width / 2), 0, sign * (from.y - frame.map.height / 2));
    blast.burst((tick - start) / (end - start));
    return;
  }
  if (path.kind === "inhibitor_reinforcements") {
    const name = side ? "inhibitor/activation" : "inhibitor/blue_activation";
    if (tick >= start + systems[name].duration * ticksPerSecond) return;
    const profile = profileFor({kind: "inhibitor", team: side})!;
    const item = scene.place("inhibitor-activation/" + path.owner, name, start,
      effectBody(profile.asset, 0, profile.scale).nativeScale!, from, scene.facing(team), frame, groundElevation(profile), true);
    if (item) {
      // Use the standing crystal's Tower anchor for the detached reinforcement flash.
      item.rotation.multiply(scene.orientation.setFromAxisAngle(up, profile.yaw ?? 0));
      item.position.add(scene.delta.set(-0.002815843, 1.864685204, -0.000541236)
        .multiplyScalar(profile.scale).applyQuaternion(item.rotation));
      item.rotation.multiply(scene.orientation.set(0.000061037, 0.999999998, 0, 0));
    }
    return;
  }
  if (path.kind === "minion_birth") {
    const kind = path.sourceKind ?? frame.units.find(u => u.id === path.owner)?.kind ?? scene.lastUnits.get(path.owner)?.kind;
    // Older snapshots may contain only the flash after its owner has despawned.
    const key = "minion-birth/" + path.owner;
    const scale = isLaneMinion(kind) ? artScales[kind] * 40 : scene.instances.get(key)?.scale ?? worldPerParticleUnit;
    scene.place(key, side ? "minion/red_birth" : "minion/blue_birth",
      start, scale, from, scene.facing(team), frame);
    return;
  }
  const stage = structureStage(path.kind, side);
  if (stage && path.pose) {
    const kind = path.kind.startsWith("tower_break_") ? "princess_tower" : path.kind;
    const profile = profileFor({kind, team: side})!;
    const scale = effectBody(profile.asset, 0, profile.scale).nativeScale!;
    const tip = kind === "gold_ward" ? socket?.(path.owner, wardDeath.socket) : undefined;
    const clip = tip && deathClip?.(profile);
    if (kind === "gold_ward" && !(tip && clip)) return;
    for (const name of stage) {
      const destruction = kind === "sun_disc";
      const age = (tick - start) / ticksPerSecond * (destruction ? discDeathRate : 1);
      if (age >= systems[name].duration) continue;
      const item = scene.place("structure/" + path.owner + "/" + start + "/" + name, name, start,
        scale, from, profile.fixedFacing ? scene.facing(team) : path.pose.facing, frame,
        kind === "powder_keg" ? 0 : groundElevation(profile),
        destruction, !!tip);
      if (!item) continue;
      if (destruction) item.sampleAge = age;
      if (tip && clip) {
        item.flight ??= wardDeathPath(clip, (path.pose.cast_end - start) / ticksPerSecond, tip);
        tip.getWorldPosition(item.position);
        tip.getWorldQuaternion(item.rotation).normalize();
      } else if (kind === "inhibitor") {
        // Both Root and the unbound DeathVfx point are the same ground origin.
        item.rotation.multiply(scene.orientation.setFromAxisAngle(up, profile.yaw ?? 0));
      }
    }
    return;
  }
  if (path.kind === "apex_turret" && path.pose) {
    const profile = profileFor({kind: path.kind, team: side})!;
    const clip = deathClip?.(profile);
    if (!clip) return;
    const item = scene.place("turret-death/" + path.owner, "apex_turret/death", start,
      effectBody(profile.asset, 0, profile.scale).nativeScale!, from, path.pose.facing, frame, groundElevation(profile), true, true);
    if (!item) return;
    item.flight ??= apexDeathPath(clip, (path.pose.cast_end - start) / ticksPerSecond, profile.scale,
      item.position.clone(), item.rotation.clone());
    item.sampleAge = (tick - start) / ticksPerSecond;
    item.flight.pose(item.sampleAge, item.position, item.rotation);
    return;
  }
  if ((path.kind === "malphite" || path.kind === "voidmite") && path.pose) {
    const action = animationClipEffects(path.kind, path.kind === "malphite" ? "Spell3" : "SRU_Horde_Mini_Death2_anm");
    const mark = action.events.find(event => event.detach)!;
    const native = mark.detach!;
    const profile = profileFor({ kind: path.kind, team: side })!;
    const clipTicks = path.kind === "voidmite" ? profile.death.ticks : path.pose.cast_end - start;
    const born = start + clipTicks * (mark.frame! / action.fps) / native.clipDuration;
    const age = (tick - born) / ticksPerSecond;
    if (age < 0 || age >= systems[mark.system].duration) return;
    const growth = bodyGrowth({ kind: path.kind, radius: path.pose.radius });
    const scale = effectBody(profile.asset, 0, profile.scale).nativeScale!;
    const item = scene.place("detached/" + path.owner + "/" + start + "/" + mark.system,
      mark.system, born, scale, from, path.pose.facing, frame, groundElevation(profile, profile.scale * growth), true);
    if (!item) return;
    item.sizeBody ??= effectBody(profile.asset, 0, profile.scale, growth);
    if (profile.yaw) item.rotation.multiply(scene.orientation.setFromAxisAngle(up, profile.yaw));
    item.position.add(scene.delta.fromArray(native.position).multiplyScalar(profile.scale * growth).applyQuaternion(item.rotation));
    item.rotation.multiply(scene.orientation.fromArray(native.rotation));
    item.sampleAge = age;
    item.animation = { lastTick: tick, finish: true };
    // Newly emitted particles stop with the cast; earlier particles finish in world space.
    if (tick >= path.pose.cast_end) item.cutoff = (path.pose.cast_end - born) / ticksPerSecond;
    return;
  }
  const add = (
    name: string,
    born: number,
    scale: number,
    point: Point,
    height = 0,
    face = dir,
  ) =>
    scene.place(
      "travel/" + path.owner + "/" + start + "/" + name,
      name,
      born,
      scale,
      point,
      face,
      frame,
      height,
      true,
      true,
    );
  const progress = Math.max(
    0,
    Math.min(1, (tick - start) / Math.max(1, impact - start)),
  );
  if (path.kind === "pantheon") {
    const forward = (path.team === "Blue" ? -1 : 1) * sign;
    const sweep = start + sweepTick;
    const indicator = arrivalIndicators[side];
    const part = (name: string, born: number) => {
      const age = (tick - born) / ticksPerSecond;
      if (age < 0 || age >= (name === indicator ? indicatorSeconds : systems[name].duration)) return;
      const item = add(name, born, arrivalScale, from);
      if (!item) return;
      // Ground lines are offset +775 and the marker +1350 from the fixed
      // impact point. Both are already in the authored local +Z frame.
      if (name === indicator || name === "pantheon/landing" || name === "pantheon/comet")
        item.position.z -= forward * sweepDistance;
      item.sampleAge = arrivalSampleAge(age, name === indicator);
      if (name === indicator) {
        item.moving = false;
        return;
      }
      // Rebuild the full trajectory on a seek, including the birth poses of
      // unbound particles. Only the two spear meshes disappear at pickup.
      if (name === "pantheon/spear_impact" || name === "pantheon/aftershock") {
        arrivalHandoff(name, item.position, item.rotation, forward);
        item.mutedLayers = name === "pantheon/spear_impact" && tick >= impact ? plantedSpearLayers : undefined;
      } else if (name !== "pantheon/landing") {
        item.flight ??= arrivalFlight(name, item.position.clone(), forward);
      }
      item.moving = !!item.flight;
      if (item.flight) {
        item.flight.pose(age, item.position, item.rotation);
        item.cutoff = age + 1e-9 >= item.flight.seconds ? item.flight.seconds : undefined;
      }
    };
    part(indicator, start);
    part("pantheon/spear_flight", start + spearLaunchTick);
    part("pantheon/spear_impact", start + spearTick);
    part("pantheon/comet", start + diveTick);
    part("pantheon/landing", sweep);
    part("pantheon/slide", sweep);
    part("pantheon/damage", sweep);
    part("pantheon/aftershock", start + shockTick);
  } else if (path.kind === "reksai") {
    if (tick < impact) scene.rocks.prepare();
    // Each cycle stops emitting at the boundary. Its last particles finish
    // on their own path even while the next cycle is already moving.
    const cycle = Math.floor((Math.min(tick, impact) - start) / 80);
    for (let n = Math.max(0, cycle - 1); n <= cycle; n++) {
      const born = start + 80 * n, stop = Math.min(born + 80, impact);
      if (born >= stop || tick >= stop + 36) continue;
      const trail = scene.place("burrow/" + path.owner + "/" + born, "reksai/travel",
        born, artScales.reksai * 40, from, dir, frame, 0, true, true);
      if (!trail) continue;
      trail.flight ??= burrowFlight(path, born, stop, frame.map, sign);
      trail.flight.pose((tick - born) / ticksPerSecond, trail.position, trail.rotation);
      if (tick >= stop) trail.cutoff = trail.flight.seconds;
    }
    if (tick >= impact) {
      const system = path.burrowHit ? "reksai/knockup" : "reksai/emerge_cast";
      const emerging = add(system, impact, artScales.reksai * 40, to);
      if (emerging) emerging.sizeOwner = path.owner;
    }
  } else if (path.kind === "sacrifice") {
    if (tick >= impact) return;
    for (const [particle, bone] of [
      ["energy", "C_Buffbone_Glb_Overhead_Loc"],
      ["glow", "Buffbone_Glb_Weapon_1"],
    ]) {
      const joint = socket?.(path.owner, bone);
      if (!joint) continue;
      const e = add("void_spawn/" + particle, start, artScales.void_spawn * 40, from);
      if (e) {
        e.sizeOwner = path.owner;
        joint.getWorldPosition(e.position);
        e.sampleAge = (23 / 30) * progress;
      }
    }
    const point = {
      x: from.x + (to.x - from.x) * progress,
      y: from.y + (to.y - from.y) * progress,
    };
    const trail = add("void_spawn/trail", start, artScales.void_spawn * 40, point, 20, {
      x: to.x - from.x,
      y: to.y - from.y,
    });
    if (trail) trail.sizeOwner = path.owner;
    if (trail)
      socket?.(path.owner, "Buffbone_Glb_Channel_Loc")?.getWorldPosition(
        trail.position,
      );
  } else if (path.kind === "hook") {
    const origin =
      socket?.(path.owner, "R_hand")?.getWorldPosition(new Vector3()) ??
      new Vector3(
        sign * (from.x - frame.map.width / 2),
        25.5,
        sign * (from.y - frame.map.height / 2),
      );
    const returning = tick >= impact;
    const tip = new Vector3(
      sign * (to.x - frame.map.width / 2),
      origin.y,
      sign * (to.y - frame.map.height / 2),
    );
    const f = returning ? (end - tick) / Math.max(1, end - impact) : progress;
    const scale = artScales.blitzcrank * 40;
    const hand = add("blitzcrank/qcas", start, scale, from);
    if (hand) {
      hand.owner = path.owner;
      hand.position.copy(origin);
    }
    const face = { x: to.x - from.x, y: to.y - from.y };
    const fist = add(
      returning ? "blitzcrank/qreturn" : "blitzcrank/qmis",
      returning ? impact : start,
      scale,
      from,
      0,
      face,
    );
    if (fist) {
      fist.sizeOwner = path.owner;
      const head = origin.clone().lerp(tip, f);
      fist.position.copy(head);
      if (!returning)
        fist.position.sub(
          new Vector3(10, 60, -60)
            .multiplyScalar(scale)
            .applyQuaternion(fist.rotation),
        );
      fist.cableStart = origin
        .clone()
        .sub(fist.position)
        .applyQuaternion(fist.rotation.clone().invert())
        .divideScalar(scale);
      fist.beamWorldLength = 0;
      fist.cableEnd = head
        .sub(fist.position)
        .applyQuaternion(fist.rotation.clone().invert())
        .divideScalar(scale);
    }
  }
}

export function updatePaths(scene: EffectScene, input: EffectFrame) {
  const { frame, tick, socket } = input;
  const burrows = new Set<number>();
  const mirrors = new Set<number>();
  for (const path of frame.effectPaths ?? []) {
    if (tick < path.start || tick >= path.end || !path.path.length) continue;
    if (path.kind === "apex_beam_tail") continue; // Rebuilt alongside live shots.
    if (path.kind === "mirror") {
      // Audio tails keep the path alive longer than the last visible shard.
      if (tick >= path.impact + mirrorTail * ticksPerSecond) continue;
      const enhanced = path.sourceKind === "mirror_enhanced";
      const burst = tick >= path.impact;
      const system = "mirror/" + (enhanced ? "enhanced_" : "") + (burst ? "burst" : "form");
      let instance = scene.mirrors.get(path.owner);
      if (!instance) {
        instance = { effect: new MirrorCast(), start: path.start, system };
        scene.mirrors.set(path.owner, instance);
        scene.root.add(instance.effect.root);
      }
      mirrors.add(path.owner);
      instance.start = burst ? path.impact : path.start;
      instance.system = system;
      const { effect } = instance;
      const sign = scene.seat ? -1 : 1, point = path.path[0];
      effect.root.position.set(sign * (point.x - frame.map.width / 2), 0, sign * (point.y - frame.map.height / 2));
      effect.sample((tick - path.start) / ticksPerSecond,
        Number(path.team === "Red") !== scene.seat, enhanced, scene.quality === "low",
        (path.impact - path.start) / ticksPerSecond);
      scene.metrics.instances++;
      scene.metrics.particles += effect.drawn;
      continue;
    }
    renderPath(scene, path, tick, frame, socket, input.deathClip);
    if (path.kind === "reksai" && path.burrowHit && tick >= path.impact) {
      burrows.add(path.owner);
      scene.rocks.show(path, tick, frame, scene.seat, scene.tracks.get("reksai/knockup"));
    }
  }
  for (const [id, { effect }] of scene.mirrors) {
    if (mirrors.has(id)) continue;
    effect.dispose();
    scene.mirrors.delete(id);
  }
  scene.rocks.retain(burrows);
}
