import { viewTeam } from "../battle/projection";
import { placeTowerDisable, towerDisableSystem } from "./bindings/medium-lightning";
import type { Spell } from "./bindings/spells";
import { sourceSize } from "./size/spell-references";
import { eventHeight, type BodyAnchor } from "../geometry/anchors";
import battleRules from "../../../content/battle_rules.json" with { type: "json" };
import { worldPerParticleUnit } from "./size/dimensions";
import {
  nativeAreaRadius,
  wallopGroundScale,
  haymakerNearEdge,
  haymakerScale,
  phaseScales,
} from "./size/calibration";
import { Vector3 } from "three";
import type { Unit } from "../battle/frame";
import type { BattleEvent, Point } from "../battle/presentation";
import { attackImpact, impactAnchor, jayceFirstHits, type HitVariant } from "./bindings/attack-impact";
import { jinxParticleScale, jinxWeapon, jinxRocket, jinxShotForm, jinxMinigunCast } from "./bindings/jinx-effects";
import {
  phaseEffects,
  receiverPhases,
  impacts,
  volleyImpacts,
  buffEffects,
  cardAttachments,
  castBindings,
  deathEffects,
  missiles,
  spawnEffects,
} from "./bindings/units";
import { missileOrientation } from "./particles/index";
import { ticksPerSecond } from "../battle/time";
import type { EffectFrame } from "./frame";
import { EffectScene, type Instance, jinxExplosion, up } from "./scene";

const {
  pillar_of_ice,
  gnar: gnarRules,
  jinx: jinxRules,
  zap,
  event_horizon: horizon,
} = battleRules;

interface SpellEvent extends Omit<Spell, "team" | "born"> {
  team: "Blue" | "Red";
}

// place() aims local +Z. Both Tap_Hit and Ziggs_R_tar disperse along -Z.
function aimNegativeZ(direction: Point) {
  return { x: -direction.x, y: -direction.y };
}

// Reconstruct legacy contacts only if a single explosion matches the hit.
function recordedBlastDirection(scene: EffectScene, tick: number, point: Point, victim?: Unit) {
  let cast: Spell | undefined;
  for (const s of scene.spellHistory.values()) {
    if (s.key !== "mega_inferno_bomb" || !s.enhanced || s.impact !== tick || s.team === victim?.team) continue;
    if (cast) return;
    cast = s;
  }
  if (!cast) return;
  const { position, origin } = cast;
  if (point.x !== position.x || point.y !== position.y)
    return { x: point.x - position.x, y: point.y - position.y };
  if (origin.x !== position.x || origin.y !== position.y)
    return { x: position.x - origin.x, y: position.y - origin.y };
  return scene.facing(cast.team);
}

export function applyCue(scene: EffectScene, event: BattleEvent, input: EffectFrame) {
  const { frame, units, launches, pointAt, socket } = input;
  const { kind, data } = event.fact;
  const actor = (id: number) => units.get(id) ?? scene.lastUnits.get(id);
  const follow = (fx: Instance, target: Unit, slot: BodyAnchor) => {
    fx.followAnchor = { id: target.id, slot };
    fx.moving = true;
    pointAt(target, slot, fx.position);
  };
  const attachHit = (fx: Instance, target: Unit) => {
    fx.sizeOwner = target.id;
    const slot = impactAnchor(fx.name);
    if (slot !== "world") follow(fx, target, slot);
  };
  if (kind === "spellPlayed") {
    const d = data as SpellEvent;
    scene.spellHistory.set(d.id, {
      ...d,
      born: event.tick,
      team: d.team === "Blue" ? 0 : 1,
    });
  } else if (kind === "skillImpact") {
    const d = data as {
      caster: number;
      skill: string;
      enhanced: boolean;
      position: Point;
      direction: Point;
    };
    if (d.skill === "gnar.rage-burst") {
      const baseRadius = gnarRules.transformed_stats.radius;
      const origin = { x: d.position.x - baseRadius * d.direction.x, y: d.position.y - baseRadius * d.direction.y };
      // The shared crater extends along local -Z even on a miss.
      const backward = { x: -d.direction.x, y: -d.direction.y };
      scene.place("cracks/" + event.seq, "gnar/wallop_cracks", event.tick, wallopGroundScale, origin, backward, frame);
    } else if (d.skill === "sett.haymaker") {
      const p = {
        x: d.position.x - haymakerNearEdge * haymakerScale * d.direction.x,
        y: d.position.y - haymakerNearEdge * haymakerScale * d.direction.y,
      };
      scene.place(
        "punch/" + event.seq,
        d.enhanced ? "sett/max" : "sett/min",
        event.tick,
        haymakerScale,
        p,
        d.direction,
        frame,
      );
    }
  } else if (kind === "spellContact") {
    const d = data as { key: string; position: Point; target: number; radius?: number; targetAir?: boolean; direction?: Point };
    if (d.key === "gnar_wallop_hit") {
      // Keep debris and cracks at the contact footprint. Only WhiteFlash uses
      // the moving skin. Hit and Spike take the receiver's native dimensions.
      const fx = scene.placeHit(d.target, "skill-hit/" + event.seq, "gnar/slam", event.tick,
        worldPerParticleUnit, d.position, scene.facing(actor(d.target)?.team ?? 0), frame);
      if (fx) fx.owner = fx.sizeOwner = d.target;
    } else if (d.key === "field_hit" || d.key === "rewind_hit") {
      const target = actor(d.target);
      const fx = scene.placeHit(d.target,
        "skill-hit/" + event.seq,
        d.key === "field_hit" ? "jayce/field_hit" : "ekko/r-Tar_Impact",
        event.tick,
        worldPerParticleUnit,
        d.position,
        scene.facing(target?.team ?? 0),
        frame,
        target ? pointAt(target, "center", scene.delta).y : 0,
      );
      if (fx) {
        fx.sizeOwner = fx.owner = d.target;
        if (d.key === "field_hit" && target) follow(fx, target, "center");
      }
    }
    if (d.key === "mega_inferno_bomb") {
      // R_tar supplies its own vertical offsets relative to the contact footprint.
      const system = "mega_inferno_bomb/hit", victim = actor(d.target);
      const outward = d.direction ?? recordedBlastDirection(scene, event.tick, d.position, victim);
      const hit = scene.placeHit(d.target, "spell-contact/" + event.seq, system, event.tick,
        worldPerParticleUnit, d.position,
        outward ? aimNegativeZ(outward) : scene.facing(victim?.team ?? 0),
        frame, eventHeight(system, d.targetAir ?? victim?.air));
      if (hit) hit.sizeOwner = d.target;
    } else if (d.key === "explosive_cask") {
      const victim = actor(d.target);
      const hit = scene.placeHit(d.target, "spell-contact/" + event.seq, "explosive_cask/hit", event.tick,
        worldPerParticleUnit,
        d.position, { x: 0, y: 1 }, frame, victim ? pointAt(victim, "center", scene.delta).y : 0);
      if (hit) hit.sizeOwner = d.target;
    } else if (d.key === "final_spark" || d.key === "severing_bolt" || d.key === "severing_bolt_passive") {
      const system = d.key === "severing_bolt_passive" ? "severing_bolt/passive_hit" : d.key + "/hit";
      const victim = actor(d.target);
      const hit = scene.placeHit(d.target, "spell-contact/" + event.seq, system, event.tick, worldPerParticleUnit,
        d.position, scene.facing(victim?.team ?? 0), frame);
      if (hit) {
        hit.sizeOwner = d.target;
        if (victim) follow(hit, victim, "center");
      }
    }
  } else if (kind === "effectBlocked") {
    const u = actor(Number(data));
    if (u?.kind === "sivir") {
      const blocked = scene.placeHit(u.id,
        "blocked/" + event.seq,
        "sivir/shield_impact",
        event.tick,
        0.4,
        u,
        u.facing,
        frame,
      );
      if (blocked) {
        blocked.sizeOwner = blocked.owner = u.id;
        blocked.attachment = cardAttachments[u.kind]?.[blocked.name];
      }
    }
  } else if (kind === "fired" && Array.isArray(data)) {
    const [owner, target, projectile] = data;
    const u = actor(owner);
    if (u?.kind === "jinx") {
      const launch = launches.get(projectile);
      const gun = launch?.form ?? jinxShotForm(frame, projectile, u.alternateForm);
      const enemy = actor(target);
      const direction = enemy ? { x: enemy.x - u.x, y: enemy.y - u.y } : u.facing;
      const weapon = jinxWeapon(gun);
      const sign = scene.seat ? -1 : 1;
      const origin = launch?.world ?? socket?.(owner, weapon.socket)?.getWorldPosition(new Vector3()) ??
        new Vector3(sign * (u.x - frame.map.width / 2), u.radius, sign * (u.y - frame.map.height / 2));
      const aim = enemy ? pointAt(enemy, "center", new Vector3()) :
        scene.delta.set(sign * direction.x, 0, sign * direction.y).add(origin);
      const cast = gun ? jinxMinigunCast(origin.distanceTo(aim)) : jinxRocket.cast;
      const flash = scene.place("muzzle/" + event.seq, cast, event.tick, jinxParticleScale,
        u, direction, frame, u.radius, false, true);
      if (flash) {
        flash.position.copy(origin);
        // Minigun tracers use -Z. Fishbones uses +Z for its flash and -Z for rear exhaust.
        flash.rotation.setFromRotationMatrix(gun ? scene.aim.lookAt(origin, aim, up) : scene.aim.lookAt(aim, origin, up));
        flash.followSocket = { id: owner, name: weapon.socket };
      }
      // A point-blank missile may already have hit before its first snapshot.
      if (gun && !frame.shots.some(s => s.id === projectile) &&
        frame.cues?.some(e => e.fact.kind === "projectileHit" && e.tick === event.tick &&
          (e.fact.data as { projectile: number }).projectile === projectile)) {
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
  } else if (kind === "projectileLost") {
    const key = "shot/" + data;
    const item = scene.instances.get(key);
    item?.actor?.dispose();
    scene.instances.delete(key);
  } else if (kind === "projectileHit") {
    const d = data as HitVariant & {
      source_kind: string;
      team?: "Blue" | "Red";
      first?: boolean;
      volley?: boolean;
      projectile: number;
      target: number;
      position: Point;
      direction?: Point;
      splash?: [Point, number, boolean?];
    };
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
      flight.cutoff = (event.tick - flight.start) / ticksPerSecond;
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
    const nativeHit = attackImpact(d.source_kind, variant, viewTeam(team, scene.seat), target?.structure);
    const sys =
        volley && volleyImpacts[d.source_kind]
          ? volleyImpacts[d.source_kind]
          : d.source_kind === "jayce" && (d.first ?? cue?.first)
          ? jayceFirstHits.cannon
          : nativeHit ?? impacts[d.source_kind];
    if (sys && d.position) {
      const receiverFacing = sys === "baron/ranged_hit" || sys === "sun_disc/hit" ||
        sys === "turret/blue_hit" || sys === "turret/red_hit";
      const direction = receiverFacing ? d.direction ?? target?.facing : sys === "baron/siege_hit" ? siegeDirection : undefined;
      const hit = scene.placeHit(d.target,
        "hit/" + event.seq,
        sys,
        event.tick,
        worldPerParticleUnit,
        d.position,
        direction ?? (sys === nativeHit ? scene.facing(team) : scene.facing(target?.team ?? 0)),
        frame,
        Math.max(10, target?.radius ?? 16),
      );
      if (hit) {
        // Older single-target cannon recordings used the receiver for their offset channels.
        if (sys === "baron/siege_hit") hit.sizePolicy = "targetLayers";
        hit.sizeOwner = d.target;
        if (target) attachHit(hit, target);
        if (flight && impactAnchor(sys) === "world") hit.position.y = flight.position.y;
      }
    }
  } else if (kind === "actionPhase" || kind === "sound") {
    const d = data as {
      source: { kind: string; team: string; action: string; owner: number };
      phase: string;
      targetAir?: boolean;
      position: Point;
    };
    const team = d.source.team === "Blue" ? 0 : 1;
    if (d.source.kind === "malzahar" && d.phase === "summon:start") {
      scene.place(
        "portal/" + event.seq,
        "malzahar/portal_start",
        event.tick,
        0.4,
        d.position,
        scene.facing(team),
        frame,
      );
      scene.place(
        "portal-end/" + event.seq,
        "malzahar/portal_end",
        event.tick + 30,
        0.4,
        d.position,
        scene.facing(team),
        frame,
      );
    }
    if (d.phase === "sacrifice:impact") {
      const burst = scene.placeHit(d.source.owner,
        "burst/" + event.seq,
        "void_spawn/burst",
        event.tick,
        worldPerParticleUnit,
        d.position,
        scene.facing(team),
        frame,
      );
      const leap = frame.effectPaths?.find(
        (p) =>
          p.kind === "sacrifice" &&
          p.target === d.source.owner &&
          p.impact === event.tick &&
          Math.hypot(
            p.path.at(-1)!.x - d.position.x,
            p.path.at(-1)!.y - d.position.y,
          ) < 0.001,
      );
      const joint = leap && socket?.(leap.owner, "Buffbone_Glb_Channel_Loc");
      if (burst && leap) burst.sizeOwner = leap.owner;
      if (burst && joint) {
        joint.getWorldPosition(burst.position);
        joint.getWorldQuaternion(burst.rotation);
      }
    }
    const phase = phaseEffects[d.source.kind]?.[d.phase];
    if (phase) {
      const id =
        d.source.kind === "event_horizon" && team !== scene.seat
          ? phase + "_red"
          : phase;
      const affected = (data as { target?: number }).target;
      const tower =
        id === towerDisableSystem && affected !== undefined
          ? actor(affected)
          : undefined;
      if (tower) {
        placeTowerDisable(scene, frame, tower, team, event.tick, "impact");
      } else {
        const cast = scene.spellHistory.get(d.source.owner);
        let scale = phaseScales[id] ?? 0.4;
        if (d.source.kind === "event_horizon") scale = (cast?.skillRadius ?? horizon.active_skills[0].radius) / nativeAreaRadius.darkMatter;
        if (d.source.kind === "zap") scale = (cast?.radius ?? zap.radius) / nativeAreaRadius.zap;
        const recipient = affected === undefined ? undefined : actor(affected);
        const targetBurst = id === "jax/tar";
        const effect = scene.place(
          "phase/" + event.seq,
          id,
          event.tick,
          scale,
          d.position,
          scene.facing(team),
          frame,
          targetBurst && recipient ? pointAt(recipient, "center", scene.delta).y : eventHeight(id, d.targetAir ?? recipient?.air),
        );
        if (effect) {
          if (d.source.kind === "zap") effect.enemyTint = team !== scene.seat;
          if (receiverPhases.has(id)) effect.hitReceiver = affected;
          effect.owner = affected;
          effect.attachment = cardAttachments[d.source.kind]?.[id];
          if (effect.sizePolicy === "targetLayers")
            effect.sizeOwner = affected;
          if (id === "solar_flare/consume" && affected !== undefined) {
            effect.moving = true;
            // A lethal hit can remove the unit in the same frame as consumption.
            const mark = scene.instances.get("unit/" + affected + "/solar_flare/mark");
            const target = actor(affected);
            if (mark) effect.position.copy(mark.position);
            else if (target) pointAt(target, "center", effect.position);
          }
          if (id === "malphite/break") effect.sizeOwner = d.source.owner;
        }
      }
    }
    if (
      d.source.kind === "aurelionsol" &&
      d.phase === d.source.action + ":impact"
    ) {
      const strong =
        (d.source as { action?: string }).action === "active_strong";
      scene.place(
        "impact/" + event.seq,
        strong ? "aurelionsol_r/strong_impact" : "aurelionsol_r/impact",
        event.tick,
        phaseScales["aurelionsol_r/impact"],
        d.position,
        scene.facing(d.source.team === "Blue" ? 0 : 1),
        frame,
      );
    }
  } else if (kind === "health") {
    const { target, change } = data as { target: number; change: number };
    if (change > 0 && units.has(target)) scene.startHealing(target, event.tick);
  } else if (kind === "damage") {
    const d = data as {
        source: number;
        target: number;
        direction?: Point;
        contact?: HitVariant & {
          first: boolean;
          form: boolean;
          empowered: boolean;
          passive?: boolean;
          cycle: number;
        };
      },
      u = actor(d.source),
      target = actor(d.target);
    const hit = d.contact;
    let system = u && !missiles[u.kind] ? impacts[u.kind] : undefined;
    const nativeHit = u && hit && attackImpact(u.kind, hit, viewTeam(u.team, scene.seat), target?.structure);
    if (nativeHit) system = nativeHit;
    if (u && hit && target) {
      if (u.kind === "aatrox" && hit.passive) system = "aatrox/passive_hit";
      if (u.kind === "azir") {
        const beam = scene.place(
          "azir-beam/" + event.seq,
          "azir/beam",
          event.tick,
          worldPerParticleUnit,
          u,
          u.facing,
          frame,
          u.radius,
        );
        if (beam) {
          beam.beamFrom = u.id;
          beam.beamTo = target.id;
        }
      }
      if (u.kind === "hecarim") system = "hecarim/qtar";
      if (u.kind === "daisy" && hit.cycle % 3 === 0) system = "ivern/slam";
      if (u.kind === "jayce" && hit.form && hit.first) system = jayceFirstHits.hammer;
    }
    if (system && u && target && d.contact) {
      // Legacy frames have positions but no committed contact vector.
      const direction = system === "aatrox/passive_hit"
        ? d.direction ?? (u.x !== target.x || u.y !== target.y ? { x: target.x - u.x, y: target.y - u.y } : u.facing)
        : u.facing;
      const impact = scene.placeHit(target.id,
        "contact/" + event.seq,
        system,
        event.tick,
        worldPerParticleUnit,
        target,
        direction,
        frame,
      );
      if (impact) attachHit(impact, target);
    }
  } else if (kind === "worldEnderBurst") {
    const d = data as { id: number; position: Point; facing: Point };
    const burst = scene.place("world-ender/" + event.seq, "aatrox/r_fear", event.tick, 0.4, d.position, d.facing, frame);
    if (burst) {
      burst.sizeOwner = d.id;

    }
  } else if (kind === "summoned") {
    const { source } = data as { source: number };
    const gate = actor(source);
    if (gate?.kind === "void_gate") {
      // The two children of Void Burst share a single Spit animation.
      const spit = scene.place("spit/" + source + "/" + event.tick, "void_gate/spit",
        event.tick, 0.4, gate, gate.facing, frame);
      if (spit) spit.owner = source;
    }
  } else if (kind === "spawned" || kind === "died") {
    const unit = actor(Number(data));
    if (kind === "died" && unit?.kind === "pillar_of_ice") {
      const body = scene.place(
        "pillar-death/" + event.seq,
        "pillar_of_ice/pillar",
        event.tick,
        0.36,
        unit,
        unit.facing,
        frame,
      );
      if (body) {
        body.stop = event.tick + 16;
        body.fieldRadius = unit.visual?.slowFieldRadius ?? pillar_of_ice.debuff_aura_radius;
        body.deathAge = 0;
      }
    }
    const system =
      unit && (kind === "died" ? deathEffects : spawnEffects)[unit.kind];
    if (
      unit &&
      system &&
      !(
        kind === "died" &&
        frame.effectPaths?.some(
          (p) => p.owner === unit.id && p.kind === "sacrifice",
        )
      )
    ) {
      const spawned = scene.place(
        "event/" + event.seq,
        system,
        event.tick,
        system === "powder_keg/explosion" ? 0.5 : 0.4,
        unit,
        unit.facing,
        frame,
      );
      if (spawned && system.startsWith("void_gate/")) spawned.owner = unit.id;
      if (spawned && system === "void_spawn/death") {
        socket?.(unit.id, "Buffbone_Glb_Channel_Loc")?.getWorldPosition(spawned.position);
      }
      if (spawned && system === "azir/spawn") {
        // Both spawned soldier rigs play 1.8 seconds of dust at the entrance.
        spawned.position.y = 2.4;
        spawned.stop = event.tick + 36;
        spawned.actionOwner = unit.id;
      }
    }
  } else if (kind === "cast") {
    const d = data as {
      caster: number;
      skill: string;
      origin: Point;
      direction: Point;
    };
    if (d.skill === "pantheon.comet-spear") {
      const spear = scene.place(
        "spear/" + event.seq,
        "pantheon/spear",
        event.tick,
        0.4,
        d.origin,
        d.direction,
        frame,
        38,
        false,
        true,
        true,
      );
      if (spear) {
        spear.sizeOwner = d.caster;
        spear.stop = event.tick + 7;
        spear.actionOwner = d.caster;
        spear.thrust = {
          caster: d.caster,
          from: d.origin,
          direction: d.direction,
        };
      }
    }
    // Zero-duration casts can begin and end between snapshots.
    const owner = actor(d.caster);
    if (
      !owner ||
      owner.castEnd <= event.tick ||
      owner.castStart !== event.tick
    )
      for (const b of castBindings(d.skill, owner?.kind)) {
        if (
          owner &&
          owner.visual?.buff &&
          b.system === buffEffects[owner.kind]
        )
          continue;
        const cast = scene.place(
          "cast/" + d.caster + "/" + event.tick + "/" + b.system,
          b.system,
          event.tick,
          b.scale,
          b.system === "gnar/wallop_area" ? { ...d.origin, radius: owner?.radius } : d.origin,
          d.direction,
          frame,
        );
        if (cast) {
          if (b.system !== "locket") cast.actionOwner = cast.owner = d.caster;
          cast.sizeOwner = d.caster;
          cast.attachment = cardAttachments[owner?.kind ?? d.skill.split(".")[0]]?.[b.system];
        }
      }
  }
}
