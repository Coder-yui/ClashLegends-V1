import { voidImpact } from "../bindings/void-spawn";
import { ticksAt } from "../battle/time";
import { voidlingBirth } from "./bindings/voidling";
import { placeTap, recordedTapDirection } from "./bindings/pantheon";
import { placeTowerDisable, towerDisableSystem } from "./bindings/medium-lightning";
import type { Spell } from "./bindings/spells";
import { eventHeight } from "../geometry/anchors";
import battleRules from "../../../content/battle_rules.json" with { type: "json" };
import { worldPerParticleUnit } from "./size/dimensions";
import {
  glacialStorm, stormScale,
  gnarMegaScale,
  nativeAreaRadius,
  haymakerNearEdge,
  haymakerScale,
  phaseScales,
} from "./size/calibration";
import type { Unit } from "../battle/frame";
import { isAttackFact, type BattleEvent, type Point } from "../battle/presentation";
import {
  phaseEffects,
  receiverPhases,
  buffEffects,
  cardAttachments,
  castBindings,
  deathEffects,
  spawnEffects,
} from "./bindings/units";
import type { EffectFrame } from "./frame";
import type { EffectScene } from "./scene";
import { applyAttackCue } from "./attack-events";
import { eventAnchors } from "./event-anchors";

const {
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
  const { frame, units, pointAt, socket } = input;
  const { kind, data } = event.fact;
  const anchors = eventAnchors(scene, event, input);
  if (isAttackFact(event.fact)) return applyAttackCue(scene, event, event.fact, input, anchors);
  const { actor, receiver, restHeight, attachHit, recordedHit, follow } = anchors;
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
    if (d.skill === "pantheon.comet-spear") {
      placeTap(scene, frame, d.caster, event.tick, d.enhanced, d.position, d.direction);
    } else if (d.skill === "gnar.rage-burst") {
      // The native -Z offsets already place the crater and flash ahead of the caster.
      scene.place("cracks/" + event.seq, "gnar/wallop_cracks", event.tick,
        gnarMegaScale, d.position, aimNegativeZ(d.direction), frame);
    } else if (d.skill === "sett.haymaker") {
      const p = {
        x: d.position.x - haymakerNearEdge * haymakerScale * d.direction.x,
        y: d.position.y - haymakerNearEdge * haymakerScale * d.direction.y,
      };
      const impact = scene.place(
        "punch/" + event.seq,
        d.enhanced ? "sett/max" : "sett/min",
        event.tick,
        haymakerScale,
        p,
        d.direction,
        frame,
      );
      // Avatar is a skinned layer. The cone itself stays on the ground
      // at the original impact, including after stasis or death.
      if (impact) impact.skinOwner = d.caster;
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
    } else if (d.key === "powder_keg") {
      // The caster has already left the field. Restore even a lethal contact
      // from its recorded footprint and the receiver's resting body centre.
      recordedHit("spell-contact/" + event.seq, "powder_keg/hit", d.target, d.position,
        d.direction ?? { x: 0, y: 1 }, d.radius);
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
    const id = Number(data), u = actor(id), body = u ?? receiver;
    if (body) {
      // One shared shield-surface flash. Shield acquisition stays card-specific.
      const blocked = scene.placeHit(id,
        "blocked/" + event.seq,
        "sivir/shield_impact",
        event.tick,
        0.4,
        body,
        receiver?.facing ?? body.facing,
        frame,
        u ? 0 : restHeight,
      );
      if (blocked) {
        blocked.sizeOwner = blocked.owner = id;
        blocked.attachment = (u && cardAttachments[u.kind]?.[blocked.name]) ?? cardAttachments.sivir?.[blocked.name];
        if (!units.has(id)) blocked.attachmentFallback = restHeight;
      }
    }
  } else if (kind === "actionPhase" || kind === "sound") {
    const d = data as {
      source: { kind: string; team: string; action: string; owner: number };
      phase: string;
      direction?: Point;
      targetAir?: boolean;
      position: Point;
    };
    const team = d.source.team === "Blue" ? 0 : 1;
    if (d.source.kind === "anivia" && d.phase === "frost_storm:zone_end") {
      // Reuse the area seed on both live expiry and a seek into the native wind tail.
      const name = team === scene.seat ? "anivia/storm" : "anivia/storm_red";
      const storm = scene.place("area/" + d.source.owner, name, event.tick - ticksAt(glacialStorm.zone_duration),
        stormScale(), d.position, scene.facing(team), frame);
      if (storm) storm.cutoff = glacialStorm.zone_duration;
      return;
    }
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
        event.tick + ticksAt(voidlingBirth.portalSeconds),
        0.4,
        d.position,
        scene.facing(team),
        frame,
      );
    }
    if (d.phase === "sacrifice:impact") {
      // Keep the burst on the original launcher's channel, even on a miss.
      // Older events named the building as owner and lacked a released pose.
      const { radius, target } = data as { radius?: number; target?: number | null };
      const leap = frame.effectPaths?.find(p => p.kind === "sacrifice" && p.impact === event.tick &&
        (radius !== undefined ? p.owner === d.source.owner : p.target === d.source.owner &&
          Math.hypot(p.path.at(-1)!.x - d.position.x, p.path.at(-1)!.y - d.position.y) < .001));
      const burst = scene.place("burst/" + event.seq, "void_spawn/burst", event.tick,
        worldPerParticleUnit, d.position, d.direction ?? scene.facing(team), frame);
      if (!burst) return;
      if (target != null) burst.hitReceiver = target;
      const joint = leap && socket?.(leap.owner, voidImpact.socket);
      if (leap && joint) {
        burst.sizeOwner = leap.owner;
        joint.getWorldPosition(burst.position);
        joint.getWorldQuaternion(burst.rotation);
      } else if (radius !== undefined) {
        // A late paint or a replay baseline may have no body left to sample.
        const impact = input.leapImpact?.({ kind: d.source.kind, team, radius });
        if (impact) {
          burst.sizeBody = impact.body;
          burst.position.y = impact.height;
          burst.rotation.multiply(impact.rotation);
        }
      }
    }
    const phase = phaseEffects[d.source.kind]?.[d.phase];
    if (phase) {
      const id =
        d.source.kind === "event_horizon" && team !== scene.seat
          ? phase + "_red"
          : phase;
      const affected = (data as { target?: number }).target;
      if (id === "reksai/emerge" || id === "aftershock/native/Tar" || id === "jack_in_the_box/hit" ||
          id === "anivia/storm_hit" || id === "aurelionsol_r/wave_hit" || id === "kayle/wave_hit") {
        if (affected !== undefined)
          recordedHit("phase/" + event.seq, id, affected, d.position, scene.facing(team));
        return;
      }
      const tower =
        id === towerDisableSystem && affected !== undefined
          ? actor(affected)
          : undefined;
      if (tower) {
        placeTowerDisable(scene, frame, tower, team, event.tick, "impact");
      } else {
        const cast = scene.spellHistory.get(d.source.owner);
        let scale = id === "anivia/storm_full" ? stormScale() : phaseScales[id] ?? 0.4;
        if (d.source.kind === "event_horizon") scale = (cast?.skillRadius ?? horizon.active_skills[0].radius) / nativeAreaRadius.darkMatter;
        if (d.source.kind === "zap") scale = (cast?.radius ?? zap.radius) / nativeAreaRadius.zap;
        const recipient = affected === undefined ? undefined : actor(affected);
        const burstHeight = id === "jax/tar" && affected !== undefined
          ? (recipient ? pointAt(recipient, "center", scene.delta).y :
            input.modelPoint?.(affected, "center", scene.delta)?.y ?? restHeight) : undefined;
        const thrust = d.source.kind === "pantheon"
          ? d.direction ?? recordedTapDirection(frame, d.source.owner, event.tick)
          : undefined;
        const effect = scene.place(
          "phase/" + event.seq,
          id,
          event.tick,
          scale,
          d.position,
          thrust ? aimNegativeZ(thrust) : scene.facing(team),
          frame,
          burstHeight ?? eventHeight(id, d.targetAir ?? recipient?.air),
        );
        if (effect) {
          if (id === "anivia/rebirth") effect.sizeOwner = d.source.owner;
          if (d.source.kind === "zap") effect.enemyTint = team !== scene.seat;
          if (receiverPhases.has(id)) effect.hitReceiver = affected;
          effect.owner = affected;
          effect.attachment = cardAttachments[d.source.kind]?.[id];
          if (effect.sizePolicy === "targetLayers")
            effect.sizeOwner = affected;
          if (d.source.kind === "pantheon" && recipient) attachHit(effect, recipient, recipient.id);
          if (id === "solar_flare/consume" && affected !== undefined) {
            effect.moving = true;
            // A lethal hit can remove the unit in the same frame as consumption.
            const mark = scene.instances.get("unit/" + affected + "/solar_flare/mark");
            const target = actor(affected);
            if (mark) effect.position.copy(mark.position);
            else if (target) pointAt(target, "center", effect.position);
          }
          if (id === "malphite/break") effect.owner = effect.sizeOwner = d.source.owner;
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
  } else if (kind === "worldEnderBurst") {
    const d = data as { id: number; position: Point; facing: Point };
    const burst = scene.place("world-ender/" + event.seq, "aatrox/r_fear", event.tick, 0.4, d.position, d.facing, frame);
    if (burst) {
      burst.sizeOwner = d.id;

    }
  } else if (kind === "summoned") {
    const { source, child } = data as { source: number; child: number };
    const summon = units.get(child);
    if (summon?.kind === "voidling") {
      const birth = scene.place("voidling/" + event.seq, voidlingBirth.surface, event.tick,
        worldPerParticleUnit, summon, summon.facing, frame);
      if (birth) {
        birth.owner = child;
        birth.stop = event.tick + ticksAt(voidlingBirth.surfaceSeconds);
      }
    }
    // Never replay BirthSpit from a previous pose after Void Burst.
    const gate = units.get(source);
    if (gate?.kind === "void_gate") {
      const spit = scene.place("spit/" + source + "/" + event.tick, "void_gate/spit",
        event.tick, 0.4, gate, gate.facing, frame);
      if (spit) {
        spit.owner = source;
        spit.actionOwner = source;
      }
    }
  } else if (kind === "spawned" || kind === "died") {
    // Spawn particles stay at the recorded birth pose even after a move.
    const unit = kind === "spawned" && event.effectSource ? event.effectSource : actor(Number(data)) ?? event.effectSource;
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
        worldPerParticleUnit,
        unit,
        unit.facing,
        frame,
      );
      if (spawned && system.startsWith("void_gate/")) spawned.owner = unit.id;
      if (spawned && system === "void_spawn/death") {
        socket?.(unit.id, voidImpact.socket)?.getWorldPosition(spawned.position);
        if (!input.unitBodies.has(unit.id)) spawned.sizeBody = input.leapImpact?.(unit)?.body;
      }
      if (spawned && system === "azir/spawn") {
        // Both soldier entrances leave their dust on the ground even when
        // another action takes the body. The original 1.8s cap still applies.
        spawned.position.y = 2.4;
        spawned.stop = event.tick + 36;
      }
    }
  } else if (kind === "cast") {
    const d = data as {
      caster: number;
      skill: string;
      origin: Point;
      direction: Point;
    };
    // Zero-duration casts can begin and end between snapshots.
    const owner = actor(d.caster);
    if (
      !owner ||
      owner.castEnd <= event.tick ||
      owner.castStart !== event.tick
    )
      for (const b of castBindings(d.skill, owner?.kind)) {
        if (b.trigger) continue;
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
          d.origin,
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
