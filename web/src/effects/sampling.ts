import { effectTuning, usesNativeBoundSize, attachmentHeight, particleDimensions } from "./size/dimensions";
import { chargedWeapon, effectPhase, emissionTail } from "./size/calibration";
import { jinxRocket, jinxPassive } from "./bindings/jinx-effects";
import { contactAnchor, controlEffects, missileWarmup } from "./bindings/units";
import { hatchSeconds, socketHistorySystems } from "./bindings/animation-effects";
import { voidlingBirth } from "./bindings/voidling";
import { beamWarmup } from "./special/apex-artillery";
import { ParticleActor, systems } from "./particles/index";
import { ticksPerSecond } from "../battle/time";
import { slowLifetime } from "../battle/status-effects";
import { restoreImpact } from "./event-anchors";
import { socketPath, type EffectFrame } from "./frame";
import { EffectScene, jinxExplosion, up } from "./scene";

const empty = new Set<string>();
export function sampleInstances(scene: EffectScene, input: EffectFrame) {
  const { frame, tick, units, unitBodies, resized, anchor, skin, socket, model, pointAt, controlsOnly } = input;
  const inStasis = (id?: number) => id !== undefined && !!units.get(id)?.controls.includes("Stasis");
  for (const [key, item] of scene.instances) {
    const info = systems[item.name],
      duration = info.duration;
    const rate = item.sampleRate ?? 1;
    let age = Math.max(0, (tick - item.start) * rate / ticksPerSecond);
    let finalSocket = false;
    // Interpolate a moving root while it emits. Once the action ends,
    // its tail belongs at the last confirmed position, regardless of FPS.
    const streaks = item.name === jinxPassive.streaks;
    if (item.seen && item.owner !== undefined &&
        (streaks || (item.animation?.finish && !item.animation.bone && !item.birthPose))) {
      const source = units.get(item.owner);
      // A dying or blinking unit stays at the confirmed position until
      // the next step. The clock can then omit the interpolation origin.
      const step = tick > frame.tick && (source?.stepOrigin ?? source);
      if (step) {
        const sign = scene.seat ? -1 : 1;
        const root = item.lastStep ??= { age: 0, position: item.position.clone(), orientation: item.rotation.clone() };
        root.age = (frame.tick - item.start) / ticksPerSecond;
        root.position.set(sign * (step.x - frame.map.width / 2), item.position.y, sign * (step.y - frame.map.height / 2));
        root.orientation.setFromAxisAngle(up, Math.atan2(step.facing.x * sign, step.facing.y * sign));
        if (streaks && !item.trailStart?.length) item.trailStart = [
          { age: root.age, position: root.position.clone(), orientation: root.orientation.clone() },
        ];
      } else item.lastStep = undefined;
    } else if (!item.seen && item.lastStep) {
      item.position.copy(item.lastStep.position);
      item.rotation.copy(item.lastStep.orientation);
      item.lastStep = undefined;
    }
    if (item.animation && item.sampleAge !== undefined) {
      // A parallel cue can temporarily replace the recovery pose. Preserve
      // the original swing stamp so returning to it cannot replay a swipe.
      if (!item.seen && !item.animation.finish && item.animation.swing !== undefined &&
          item.owner !== undefined && units.get(item.owner)?.attack?.start === item.animation.swing) {
        if (item.actor) {
          item.actor.root.visible = false;
          item.actor.drawn = 0;
        }
        continue;
      }
      if (!item.seen && item.animation.finish) {
        // The last displayed sample can be anywhere in the previous
        // step. Stop at the pose change, even on a seek or a slow display.
        const boundary = Math.min(Math.floor(item.animation.lastTick) + 1, item.animation.endTick ?? Infinity);
        const endAge = item.animation.endAge ?? (boundary - item.start) * rate / ticksPerSecond;
        // Even a future cutoff hides bound quads. Let complete one-shots
        // expire by age without sending a stop to the particle renderer.
        if (item.animation.finish === "natural") item.persistent = false;
        else if (item.name === "voidmite/hatch" && item.owner !== undefined) {
          // The last birth is between two movement steps. Use the HEAD
          // immediately after it, even if the seek lands deep in the fade.
          item.cutoff ??= Math.min(endAge, hatchSeconds);
          const next = input.idleTrails?.get(item.owner)?.get("HEAD")?.find(p => p.age >= endAge);
          if (next && (!item.actor || tick < boundary + 1))
            item.trailStart = [...(item.trailStart ?? []), next];
          // At the boundary itself the right endpoint is on the model.
          // It enters history only when the clock passes that whole step.
          finalSocket = !next && tick <= boundary && endAge >= hatchSeconds && units.has(item.owner);
        } else item.cutoff ??= endAge;
        item.sampleAge = endAge + (tick - boundary) * rate / ticksPerSecond;
        // The next motion can begin while particles bound to the previous
        // motion are still alive. Keep their emitter on the posed socket.
        if (item.animation.bone && item.owner !== undefined) {
          const bone = socket?.(item.owner, item.animation.bone);
          bone?.getWorldPosition(item.position);
          bone?.getWorldQuaternion(item.rotation);
        }
      }
      age = item.sampleAge;
    }
    if (!item.seen && item.name === jinxPassive.streaks && item.cutoff === undefined) {
      const unit = item.owner === undefined ? undefined : units.get(item.owner);
      if (unit) item.cutoff = Math.max(0, ((unit.visual?.controlStarts?.Stasis ?? frame.tick) - item.start) / ticksPerSecond);
    }
    if (
      !item.seen &&
      item.persistent &&
      item.shot &&
      item.cutoff === undefined
    ) {
      item.cutoff = Math.max(0, (frame.tick - item.start) / ticksPerSecond);
      if (item.flight && item.name.startsWith("ziggs/")) {
        // Live deltas omit the baseline tail. A skipped last stride must
        // end on the same landing step and position as a direct seek.
        item.cutoff = Math.min(item.cutoff, item.flight.seconds);
        item.flight.pose(item.cutoff, item.position, item.rotation);
      }
    }
    if (
      item.name === "void_gate/spawn" &&
      item.owner !== undefined &&
      item.cutoff === undefined
    ) {
      const until = units.get(item.owner)?.readyTick;
      if (until !== undefined && tick >= until)
        item.cutoff = Math.max(0, (until - item.start) / ticksPerSecond);
    }
    if (!item.seen && item.walk) {
      item.cutoff ??= (item.walk.at(-1)!.tick - item.start) / ticksPerSecond;
    }
    // A size reference alone never attaches a projectile or area to its caster.
    // The standard's cloth is part of the model. Spent speed lines are free particles.
    const host = item.followAnchor?.id ?? item.followSocket?.id ?? item.owner ?? item.hitReceiver;
    const masked = (inStasis(host) || inStasis(item.beamFrom) || inStasis(item.beamTo)) &&
      item.name !== controlEffects.Stasis && item.name !== "demacian_standard/flag" &&
      !(item.name === jinxPassive.streaks && item.cutoff !== undefined);
    const groundOnly = masked && item.hitReceiver !== undefined && contactAnchor(item.name) === "world";
    // Never draw a wake across the hidden interval on leaving stasis.
    const resetTrail = masked && (socketHistorySystems.has(item.name) || item.name.startsWith("nocturne/idle_trail") || item.name === "aurelionsol/stars");
    const expired =
      item.name === "soul_tentacle/base_active" ? !item.seen :
      item.walk ? item.cutoff !== undefined && age + 1e-9 >= item.cutoff + slowLifetime :
      item.cutoff !== undefined
        // Six steps is 0.3 s, but 0.1 s of flight + 0.2 s of tail rounds
        // upward. Retire on the same step as the authoritative path.
        ? age + 1e-9 >= (item.animation ? duration : Math.min(
            item.name === jinxPassive.streaks || chargedWeapon(item.name) ? Infinity : duration,
            item.cutoff + emissionTail(item.name),
          ))
        : item.persistent
          ? !item.seen && !(masked && item.owner !== undefined)
          : age > duration;
    if (
      resetTrail || expired ||
      (item.actionOwner !== undefined &&
        (!units.has(item.actionOwner) || (units.get(item.actionOwner)?.visual?.poseStop ?? -1) >= item.start)) ||
      (item.stop !== undefined &&
        (tick >= item.stop ||
          (item.owner !== undefined && !units.has(item.owner))))
    ) {
      item.actor?.dispose();
      scene.instances.delete(key);
      continue;
    }
    // Keep the original start and existing particles. On exit the unit pass
    // renews only effects still active, and finite effects keep their own expiry.
    if (masked && !groundOnly) {
      if (item.liveSize && item.sizeOwner !== undefined && resized.has(item.sizeOwner))
        item.sizeBody = undefined;
      if (item.actor) {
        item.actor.root.visible = false;
        item.actor.drawn = 0;
      }
      continue;
    }
    const policy = item.sizePolicy;
    if (item.sizeOwner !== undefined && (!item.sizeBody || (item.liveSize && item.seen && resized.has(item.sizeOwner))) &&
        (policy === "body" || policy === "rig" || policy === "baseRig" ||
         policy === "sourceLayers" || policy === "rigLayers" || policy === "targetLayers" || policy === "bodyShield" || usesNativeBoundSize(item.name) || item.name === "baron/body")) {
      const current = unitBodies.get(item.sizeOwner) ?? input.receiverBody?.(item.sizeOwner);
      if (current && current !== item.sizeBody) {
        item.sizeBody = current;
        item.dimensions = undefined;
      }
    }
    if (!item.dimensions || item.calibratedScale !== item.scale) {
      item.dimensions = particleDimensions(policy, item.name, item.scale, item.sizeBody);
      item.calibratedScale = item.scale;
    }
    const dimensions = item.dimensions;
    const attachment = item.attachment;
    if (attachment && item.owner !== undefined) {
      const target = units.get(item.owner);
      if (target) {
        pointAt(target, attachment.anchor, item.position);
        item.position.y -= attachmentHeight(attachment, dimensions);
      } else if (item.attachmentFallback !== undefined) {
        // On seek the original owner may be gone. Offset the native centre
        // once from the recorded height, even while the track is loading.
        item.position.y = item.attachmentFallback - attachmentHeight(attachment, dimensions);
      }
    }
    if (!item.actor) {
      const track = scene.tracks.get(item.name);
      if (!track) continue;
      const explosion = item.name === jinxRocket.hit || item.name === jinxRocket.ground;
      if (explosion && !jinxExplosion.every(([, name]) => scene.tracks.has(name))) continue;
      item.actor = new ParticleActor(item.name, track, key + "/" + item.start);
      if (item.hitReceiver !== undefined) {
        item.actor.hitReceiver = item.hitReceiver;
        item.actor.hitOcclusion = scene.library.hitOcclusion;
      }
      item.actor.layerOffsets = item.layerOffsets;
      if (item.flight) item.actor.setFlightPath(item.flight, missileWarmup(item.name, track.liveHz, !!item.shot));
      scene.root.add(item.actor.root);
    }
    if (tick < item.start) {
      item.actor.root.visible = false;
      continue;
    }
    item.actor.root.visible = true;
    const a = item.actor;
    const projection = frame.map.projection;
    a.viewDirection.set(0, -projection, -Math.sqrt(1 - projection * projection));
    if (item.followAnchor) {
      const target = units.get(item.followAnchor.id);
      if (target) pointAt(target, item.followAnchor.slot, item.position);
      if (item.followAnchor.slot === "head") {
        const id = item.followAnchor.id;
        if (!target) input.modelPoint?.(id, "head", item.position);
        const body = target ?? frame.presentation.motion?.[id]?.death?.[1];
        if (body) item.trailStart = socketPath(input.idleTrails?.get(id)?.get("@head"), body, item.start, item.rotation);
      }
    }
    if (item.contact) restoreImpact(scene, item, input);
    if (item.followSocket) {
      const { id, name } = item.followSocket;
      socket?.(id, name)?.getWorldPosition(item.position);
      const owner = units.get(id) ?? frame.presentation.motion?.[id]?.death?.[1];
      if (owner) item.trailStart = socketPath(input.idleTrails?.get(id)?.get(name), owner, item.start, item.rotation);
    }
    if (item.owner !== undefined && (item.name === voidlingBirth.surface || item.name.startsWith("void_gate/"))) {
      // Keep the instance origin in sync with the already posed skin on a
      // running frame and a seek. The static flash owns a different instance.
      const node = item.name === voidlingBirth.surface
        ? model?.(item.owner)
        : socket?.(item.owner, "Buffbone_Ground");
      if (node) {
        node.getWorldPosition(item.position);
        node.getWorldQuaternion(item.rotation);
      }
    }
    a.onlyLayers = item.onlyLayers;
    a.enemyTint = !!item.enemyTint;
    // A ground contact can also have a skin flash (Gnar's slam).
    const skinOwner = item.skinOwner ?? item.owner;
    const hideSkin = groundOnly || (item.skinOwner !== undefined &&
      (!units.has(item.skinOwner) || inStasis(item.skinOwner)));
    a.sources = hideSkin ? undefined :
      item.ghostSkin ?? (skinOwner === undefined ? undefined : skin(skinOwner));
    a.cableStart = item.cableStart;
    a.cableEnd = item.cableEnd;
    if (item.beamWorldLength !== undefined) a.beamLength = item.beamWorldLength / dimensions.scale;
    if (item.beamFrom !== undefined && item.beamTo !== undefined) {
      const from = anchor(item.beamFrom, true),
        target = units.get(item.beamTo);
      if (from) item.position.copy(from);
      const end = target ? pointAt(target, "center", scene.delta)
        : input.modelPoint?.(item.beamTo, "center", scene.delta);
      if (end) {
        end.sub(item.position);
        a.beamLength = scene.delta.length() / dimensions.scale;
        if (scene.delta.lengthSq())
          item.rotation.setFromRotationMatrix(
            scene.aim.lookAt(scene.delta, scene.zero, up),
          );
      }
    }
    a.root.position.copy(item.position);
    a.root.quaternion.copy(item.rotation);
    const tuning = effectTuning[item.name];
    if (item.axes) a.root.scale.copy(item.axes).multiplyScalar(tuning?.scale ?? 1);
    else if (a.root.scale.x !== dimensions.scale) a.root.scale.setScalar(dimensions.scale);
    if (tuning?.offset) a.root.position.add(scene.delta.fromArray(tuning.offset)
      .multiply(a.root.scale).applyQuaternion(a.root.quaternion));
    a.boundHeight = dimensions.boundHeight;
    a.lingerAtRest = !!item.lingerAtRest;
    a.projectile = !!item.shot;
    // A complete one-shot can still give birth after its clip ends. Keep
    // the last emitting socket, e.g. Daisy's landing dirt after a freeze.
    a.socketStopped = !item.seen && !finalSocket && !!item.animation?.finish &&
      !!item.animation.bone && socketHistorySystems.has(item.name);
    a.innerFraction = item.innerFraction;
    a.fieldRadius = item.fieldRadius;
    if (item.name === "soul_tentacle/avatar" && item.owner !== undefined)
      a.tentacleSkin = { age, fade: input.skinFade(item.owner) };
    a.deathAge = item.deathAge;
    // Freeze the last birth frame, not the particle clock. Old ground
    // positions and UVs stay put even if the live loop would have wrapped.
    const activeAge = item.walk ? item.cutoff ?? age : age;
    const phase = item.persistent
      ? effectPhase(item.name, activeAge, duration)
      : activeAge;
    if (item.walk) a.setWalkPath(item.walk, phase, scene.seat);
    const cycleOffset = item.walk || item.name === jinxPassive.streaks ? activeAge - phase : 0;
    a.emissionFrom = (item.emissionFrom ?? -Infinity) - cycleOffset;
    const warmup = item.name === "heimerdinger/charged" ? beamWarmup :
      missileWarmup(item.name, a.track.liveHz, !!item.shot);
    if (item.trailStart?.length) {
      let samples = item.trailStart;
      if (item.persistent && item.sampleAge === undefined && phase < activeAge) {
        // Live emitters drop the old ribbon when their loop clock wraps.
        // Rebase only the most recent monotonic span to the same clock.
        const span = [];
        let next = phase;
        for (let i = samples.length - 1; i >= 0; i--) {
          const p = samples[i];
          const time = effectPhase(item.name, p.age, duration);
          if (time > next) break;
          span.push({ ...p, age: time });
          next = time;
        }
        samples = span.reverse();
      }
      if (samples.length) a.seedTrail(samples, warmup);
      item.trailStart = undefined;
    }
    a.sample(
      item.sampleAge ?? phase + (age - activeAge) + warmup,
      controlsOnly ? "low" : scene.quality,
      item.mutedLayers ?? empty,
      item.moving,
      item.cutoff === undefined ? undefined : item.cutoff - cycleOffset + warmup,
      false,
      tick > frame.tick && ((item.seen && (streaks || item.shot)) || socketHistorySystems.has(item.name) ||
        !!item.contact || !!item.followSocket || item.followAnchor?.slot === "head" ||
        item.name === "fiddlesticks/hand_sparks" || item.name === "fiddlesticks/drain_target"),
    );
    if (item.name === "pillar_of_ice/pillar" && item.owner !== undefined && a.drawsLayer("ice_pillar")) {
      const fallback = model?.(item.owner)?.getObjectByName("IcePillar");
      if (fallback) fallback.visible = false;
    }
    if (a.drawn && item.hitReceiver !== undefined) scene.hitReceivers.set(item.hitReceiver, model?.(item.hitReceiver));
    scene.needsBackdrop |= a.inputs;
    scene.metrics.particles += a.drawn;
    if (a.drawn) scene.metrics.instances++;
  }
}
