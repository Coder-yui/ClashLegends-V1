// Presentation follows release, flight and the recorded contact outcome.
// A lost or defended projectile never enters the successful-hit bindings.
import { Vector3 } from "three";
import { viewTeam } from "../battle/projection";
import { endsFlight, firstContactBlast, type AttackFact, type BattleEvent } from "../battle/presentation";
import { ticksPerSecond } from "../battle/time";
import { eventHeight } from "../geometry/anchors";
import battleRules from "../../../content/battle_rules.json" with { type: "json" };
import { sourceSize } from "./size/spell-references";
import { worldPerParticleUnit } from "./size/dimensions";
import { nativeAreaRadius, ruleEffectDimensions } from "./size/calibration";
import { attackImpact, baronMeleeHits, baronRangedHit, corkiRocket, impactAnchor, rangedFishHit, tibbersHit } from "./bindings/attack-impact";
import { fitTentacleArea } from "./bindings/tentacle";
import { jinxEmptyCastLayers, jinxParticleScale, jinxWeapon, jinxRocket, jinxShotForm, jinxMinigunCast } from "./bindings/jinx-effects";
import { castBindings, impacts, missiles, volleyImpacts } from "./bindings/units";
import { missileOrientation } from "./particles/index";
import type { EffectFrame } from "./frame";
import type { eventAnchors } from "./event-anchors";
import { type EffectScene, jinxExplosion, up } from "./scene";

const { jinx: jinxRules } = battleRules;
export function applyAttackCue(
  scene: EffectScene, event: BattleEvent, fact: AttackFact,
  input: EffectFrame, anchors: ReturnType<typeof eventAnchors>,
) {
  const { kind, data } = fact;
  const { frame, launches, pointAt, socket } = input;
  const { actor, receiver, restHeight, attachHit, recordedHit } = anchors;
  if ((kind === "projectileHit" || kind === "projectileDefended") && data.path === "first" && data.position) {
    // A straight missile stops at the first collision along its ray.
    // A receiver's centre can be well beyond that point.
    const item = scene.instances.get("shot/" + data.projectile);
    if (item) {
      const sign = scene.seat ? -1 : 1;
      item.position.x = sign * (data.position.x - frame.map.width / 2);
      item.position.z = sign * (data.position.y - frame.map.height / 2);
      item.cutoff = Math.max(0, (event.tick - item.start) / ticksPerSecond);
    }
  }
  if (kind === "fired" || kind === "attackReleased") {
    // Normal muzzle effects use the firing socket saved with the shot. A blind
    // release owns its flash but cannot create a projectile or point-blank hit.
    const release = kind === "attackReleased" ? data : undefined;
    // Arming an attack is not a swing. A released area is independent of how
    // many targets defend it, but a blind miss never creates that area.
    if (release?.skill) {
      const owner = actor(release.source);
      const at = release.position ?? owner;
      if (at) for (const b of castBindings(release.skill, owner?.kind)) {
        if (b.trigger !== "swing" && !(b.trigger === "area" && !release.missed)) continue;
        const effect = scene.place("release/" + event.seq + "/" + b.system, b.system, event.tick,
          b.scale, at, release.direction ?? owner?.facing ?? scene.facing(0), frame);
        if (effect) {
          effect.sizeOwner = release.source;
          if (b.trigger === "swing" && owner) effect.owner = release.source;
        }
      }
    }
    if (release && !release.missed) {
      // A ground strike survives the loss of its target, recovery or caster.
      const source = event.effectSource ?? actor(release.source);
      if (source?.kind === "soul_tentacle") {
        const slam = scene.place("slam/" + event.seq, "soul_tentacle/slam", event.tick,
          0.4, source, source.facing, frame);
        if (slam) fitTentacleArea(scene, slam);
      }
      return;
    }
    const [owner, target, projectile] = kind === "attackReleased" ? [data.source, data.target, 0] : data;
    const u = event.effectSource ?? actor(owner);
    if (u?.kind === "jinx") {
      const launch = launches.get(projectile);
      const gun = release?.attack?.form ?? launch?.form ?? jinxShotForm(frame, projectile, event.effectSource?.form ?? actor(owner)?.alternateForm);
      const enemy = actor(target);
      const end = receiver ?? enemy;
      const direction = end ? { x: end.x - u.x, y: end.y - u.y } : u.facing;
      const weapon = jinxWeapon(gun);
      const sign = scene.seat ? -1 : 1;
      // A blinded shot has no projectile or Launch. Use the release
      // pose for the flash's fixed axis, even after the weapon moves.
      const caster = actor(owner) ?? frame.presentation.motion?.[owner]?.death?.[1];
      const at = (event.tick - (caster?.deployStart ?? 0)) / ticksPerSecond;
      const muzzle = input.idleTrails?.get(owner)?.get(weapon.socket)?.find(p => p.age === at);
      const origin = launch?.world ?? muzzle?.position ?? socket?.(owner, weapon.socket)?.getWorldPosition(new Vector3()) ??
        new Vector3(sign * (u.x - frame.map.width / 2), u.radius, sign * (u.y - frame.map.height / 2));
      const aim = enemy ? pointAt(enemy, "center", new Vector3()) :
        scene.delta.set(sign * direction.x, 0, sign * direction.y).add(origin);
      if (receiver) {
        aim.x = sign * (receiver.x - frame.map.width / 2);
        aim.z = sign * (receiver.y - frame.map.height / 2);
        if (!enemy) aim.y = input.modelPoint?.(target, "center", scene.delta)?.y ?? restHeight!;
      }
      const cast = gun ? jinxMinigunCast(release ? 0 : origin.distanceTo(aim)) : jinxRocket.cast;
      const flash = scene.place("muzzle/" + event.seq, cast, event.tick, jinxParticleScale,
        u, direction, frame, u.radius, false, true);
      if (flash) {
        if (release && gun) flash.onlyLayers = jinxEmptyCastLayers;
        flash.position.copy(origin);
        // Minigun tracers use -Z. Fishbones uses +Z for its flash and -Z for rear exhaust.
        flash.rotation.setFromRotationMatrix(gun ? scene.aim.lookAt(origin, aim, up) : scene.aim.lookAt(aim, origin, up));
        flash.followSocket = { id: owner, name: weapon.socket };
      }
      // A point-blank missile may already have hit before its first snapshot.
      const sameStep = (e: BattleEvent) => e.fact.kind === "projectileHit" && e.tick === event.tick &&
        (e.fact.data as { projectile: number }).projectile === projectile;
      if (gun && !release && input.tick < event.tick + 1 && !frame.shots.some(s => s.id === projectile) &&
        (frame.cues?.some(sameStep) || frame.presentation.contactTails?.some(sameStep))) {
        const bullet = scene.place("shot/" + projectile, weapon.flight, event.tick, jinxParticleScale,
          u, direction, frame, u.radius, false, false, true);
        if (bullet) {
          bullet.position.copy(origin);
          bullet.rotation.setFromRotationMatrix(scene.aim.lookAt(aim, origin, up)).multiply(missileOrientation);
          bullet.sampleAge = 1 / 30;
          bullet.stop = event.tick + 1;
        }
      }
    }
  } else if (kind === "projectileLost" || kind === "projectileDefended") {
    if (kind === "projectileDefended" && !endsFlight(data)) return;
    // Freeze the emitter at its last visible point. Do not snap to the
    // recipient or run any impact handlers. Detached particles may fade.
    const item = scene.instances.get("shot/" + (kind === "projectileDefended" ? data.projectile : data));
    if (item) {
      // A shield or dodge still has a confirmed contact. Do not leave
      // the homing tail at whichever fraction was painted last.
      if (kind === "projectileDefended" && item.homing) {
        const target = actor(data.target);
        if (target) pointAt(target, "center", item.position);
        const end = receiver ?? data.position;
        const sign = scene.seat ? -1 : 1;
        item.position.x = sign * (end.x - frame.map.width / 2);
        item.position.z = sign * (end.y - frame.map.height / 2);
      }
      item.cutoff = Math.max(0, (event.tick - item.start) / ticksPerSecond);
    }
  } else if (kind === "projectileHit") {
    const d = data;
    if (d.path === "ground") return; // the landing phase owns the single burst
    if (!d.path && d.source_kind === "ziggs" && frame.cues?.some(e => {
      if (e.tick !== event.tick || e.fact.kind !== "actionPhase") return false;
      const phase = e.fact.data as { source: { owner: number }; phase: string };
      return phase.source.owner === d.projectile && phase.phase.startsWith("bomb:") && phase.phase.endsWith("impact");
    })) return;
    const flight = scene.instances.get("shot/" + d.projectile);
    const target = actor(d.target);
    let siegeDirection = d.direction;
    if (d.source_kind === "siege_minion" && !siegeDirection && d.position && flight?.homing) {
      // Read the last visible segment before snapping legacy shots to the target.
      const sign = scene.seat ? -1 : 1;
      const x = d.position.x - frame.map.width / 2 - sign * flight.position.x;
      const y = d.position.y - frame.map.height / 2 - sign * flight.position.z;
      if (Math.hypot(x, y) > .001) siegeDirection = { x, y };
    }
    if (flight?.homing && target) {
      pointAt(target, "center", flight.position);
      // The first paint may already show the next part of the walk. The
      // detached tail belongs to the body at the recorded impact.
      if (receiver) {
        const sign = scene.seat ? -1 : 1;
        flight.position.x += sign * (receiver.x - target.x);
        flight.position.z += sign * (receiver.y - target.y);
      }
      flight.cutoff = (event.tick - flight.start) / ticksPerSecond;
    }
    if (firstContactBlast(d)) {
      // The interceptor is only a collision point. Never attach a burst
      // to its model or play another successful hit for each recipient.
      if (d.source_kind === "corki") {
        const { blast } = corkiRocket(d.action);
        const [radius, native] = ruleEffectDimensions[blast];
        scene.place("blast/" + event.seq, blast, event.tick, (d.splash?.[1] ?? radius) / native,
          d.splash?.[0] ?? d.position, scene.facing(d.team === "Red" ? 1 : 0), frame, 0);
      }
      return;
    }
    if (d.source_kind === "siege_minion" && d.splash) {
      const [center, radius, air] = d.splash;
      const system = "baron/siege_hit";
      scene.placeHit(d.target, "hit/" + event.seq, system, event.tick,
        radius / sourceSize.baronSiege.value, center, siegeDirection ?? scene.facing(d.team === "Red" ? 1 : 0),
        frame, eventHeight(system, air));
      return;
    }
    if (d.source_kind === "jinx") {
      const sound = event.sounds?.find(s => s.kind === "jinx" && s.phase === "hit");
      // Ordinary minigun hits intentionally have no impact burst. Only rockets splash.
      if (d.form ?? sound?.form) return;
      // Earlier recordings carry the primary target center on the hit sound.
      const [center, radius, air = actor(d.target)?.air] = d.splash ?? [sound?.position ?? d.position, jinxRules.splash_radius];
      // Both native systems express the one Q splash recorded by the host.
      const scale = radius / nativeAreaRadius.jinxRocket;
      const height = eventHeight(jinxRocket.hit, air);
      for (const [suffix, system] of jinxExplosion) {
        scene.placeHit(d.target, "hit/" + event.seq + suffix, system, event.tick, scale, center,
          { x: 0, y: 1 }, frame, height);
      }
      return;
    }
    // Older replays recorded the shot type only on the presentation sound cue.
    const cue = event.sounds?.find(s => s.projectile === d.projectile);
    const volley = d.volley ?? event.sounds?.some((s) => s.phase === "volleyHit");
    const team = d.team ? Number(d.team === "Red") : (cue?.team ?? (target ? 1 - target.team : 0));
    const variant = { ...cue, ...d, volley };
    const nativeHit = attackImpact(d.source_kind, variant, viewTeam(team, scene.seat), receiver?.structure ?? target?.structure);
    const sys =
        volley && volleyImpacts[d.source_kind]
          ? volleyImpacts[d.source_kind]
          : nativeHit ?? impacts[d.source_kind];
    if (sys && d.position) {
      const receiverFacing = sys === baronRangedHit || sys === rangedFishHit || sys === "sun_disc/hit" ||
        sys === "turret/blue_hit" || sys === "turret/red_hit";
      const direction = receiverFacing ? d.direction ?? receiver?.facing ?? target?.facing : sys === "baron/siege_hit" ? siegeDirection : undefined;
      const hit = scene.placeHit(d.target,
        "hit/" + event.seq,
        sys,
        event.tick,
        worldPerParticleUnit,
        d.position,
        direction ?? (sys === nativeHit ? scene.facing(team) : scene.facing(target?.team ?? 1 - team)),
        frame,
        Math.max(10, restHeight ?? target?.radius ?? 16),
      );
      if (hit) {
        // Older single-target cannon recordings used the receiver for their offset channels.
        if (sys === "baron/siege_hit") hit.sizePolicy = "targetLayers";
        attachHit(hit, target, d.target);
        if (impactAnchor(sys) === "world")
          hit.position.y = flight?.position.y ?? launches.get(d.projectile)?.world.y ?? hit.position.y;
      }
    }
  } else if (kind === "damage") {
    const d = data,
      u = actor(d.source),
      target = actor(d.target);
    const hit = d.contact;
    const point = d.position ?? target;
    const owner = d.source_kind ?? u?.kind;
    let system = owner && !missiles[owner] ? impacts[owner] : undefined;
    const nativeHit = owner && hit && attackImpact(owner, hit, viewTeam(d.sourceTeam ?? u?.team ?? 0, scene.seat),
      receiver?.structure ?? target?.structure, d.secondary);
    if (nativeHit === "soul_tentacle/hit") {
      // P_tarMinion ejects sparks along local -Z. Every victim shares the
      // released strip's axis, including those off its centre line.
      const facing = d.sourceFacing ?? u?.facing;
      if (point && facing)
        recordedHit("contact/" + event.seq, nativeHit, d.target, point, { x: -facing.x, y: -facing.y });
      return;
    }
    if (nativeHit && d.position && d.direction && (owner === "reksai" || owner === "enraged_reksai")) {
      recordedHit("contact/" + event.seq, nativeHit, d.target, d.position, d.direction);
      return;
    }
    if (nativeHit) system = nativeHit;
    // Azir can die between the strike and the beam's first visible sample.
    // His public death pose still has the staff socket for the short beam.
    const caster = u ?? frame.presentation.motion?.[d.source]?.death?.[1];
    if (owner === "azir" && hit && caster && point) {
      const beam = scene.place(
        "azir-beam/" + event.seq,
        "azir/beam",
        event.tick,
        worldPerParticleUnit,
        caster,
        caster.facing,
        frame,
        caster.radius,
      );
      if (beam) {
        beam.sizeOwner = d.source;
        beam.beamFrom = d.source;
        beam.beamTo = d.target;
      }
    }
    if (system && point && d.contact) {
      // Legacy frames have positions but no committed contact vector.
      const facing = d.sourceFacing ?? u?.facing ?? scene.facing(d.sourceTeam ?? 0);
      const direction = baronMeleeHits.includes(system) || system === tibbersHit ? receiver?.facing ?? target?.facing ?? facing
        : system === "aatrox/passive_hit"
        ? d.direction ?? (u && (u.x !== point.x || u.y !== point.y) ? { x: point.x - u.x, y: point.y - u.y } : facing)
        : facing;
      const impact = scene.placeHit(d.target,
        "contact/" + event.seq,
        system,
        event.tick,
        worldPerParticleUnit,
        point,
        direction,
        frame,
        target || impactAnchor(system) === "world" ? 0 : restHeight,
      );
      if (impact) attachHit(impact, target, d.target);
    }
  }
}
