import { tidalLayerDistance, tidalTravelSeconds } from "./tidal-wave";
import { groundElevation } from "./model-height";
import artScales from "./model-art-scales.json";
import { sourceSize } from "./spell-size-references";
import { isLaneMinion, structureStage, structureSystems } from "./structure-effects";
import { aatroxSwingEvents, unitPresentation } from "./unit-presentation";
import { eventHeight, homingPosition, resolveTargetPoint, type BodyAnchor, type ModelPoint, type TargetPoint } from "./battle-anchors";
import memberKinds from "./model-members.json";
import { visibleSkill } from "./battle-loadout";
import { sun_disc, soul_tentacle, pillar_of_ice, pantheon, evolution_turret as evolutionRules, gnar as gnarRules, jayce as jayceRules, jinx as jinxRules, zap, event_horizon as horizon, medium_lightning as thunder } from "../../content/battle_rules.json";
import { bodyGrowth, effectBody, estimatedBodyHeight, referenceHeight, effectTuning, isAatroxFlex, usesNativeBoundSize, particleDimensions, worldPerParticleUnit, type EffectBody } from "./effect-size";
import { sizePolicy, type SizePolicy } from "./effect-size-policy";
import { profileFor, windupProgress } from "./battle-motion";
import {
  effectPhase,
  emissionTail,
  contactScales, fixedEffectScale, ruleEffectScale, wallopWidthScale, haymakerWidthScale,
  nativeAreaRadius,
  voidfishBirth,
  wallopNearEdge, wallopGroundScale, haymakerNearEdge, haymakerScale,
  nativeLuxBeamWidth,
  phaseScales,
} from "./effect-calibration";
import {
  Group,
  Matrix4,
  Quaternion,
  Vector3,
  Mesh,
  type Object3D,
} from "three";
import { ArrivalModels, arrivalPose, arrivalScale } from "./pantheon-arrival";
import { BurrowRocks } from "./reksai-rocks";
import { EvolutionComets } from "./evolution-comets";
import { BodyGlyphs, slowArrowShader, slowArrowSize } from "./body-glyphs";
import { sampleSlowRain, slowRainCount } from "./slow-rain";
import { RestorationHeal, restorationDuration, restorationSystem } from "./restoration-heal";
import { impactSeconds, regenerationSystem, VoidRegeneration } from "./void-regeneration";
import { MirrorCast } from "./mirror-cast";
import { RewindHistory } from "./rewind-history";
import type { EffectPath, Frame, Unit } from "./battle-field";
import type { BattleEvent, Point } from "./presentation";
import { attackImpact, attackImpactSystems, impactAnchor, jayceFirstHits, type HitVariant } from "./attack-impact";
import { animationClipEffects, animationEffectSystems } from "./animation-effects";
import { jinxParticleScale, jinxMinigun, jinxWeapon, jinxRocket, jinxPassive, jinxShotForm, jinxMinigunCast } from "./jinx-effects";
import {
  gnarMiniScale, gnarMegaScale, wallopSwing, skillEffects, baronMount, baronSystems, siegeCharge, unitEffectSockets,
  ambientEffects,
  bearFireBones, jayceEffectSockets,
  strutBones,
  channelSystems,
  phaseEffects, receiverPhases,
  controlEffects,
  impacts,
  volleyImpacts,
  buffEffects,
  cardAttachments,
  type TargetAttachment,
  castBindings,
  deathEffects,
  deploymentEffects,
  missile,
  missiles,
  spawnEffects,
  spellLayers, stagedSystems,
  effectSkill,
  skinIdleEffects,
  type Spell,
} from "./effect-bindings";
import {
  ParticleActor,
  ParticleLibrary,
  ParticleBackdrop,
  missileOrientation,
  systems,
  type ParticleQuality,
  type FlightPath,
  spellFlightPath,
  type Track,
} from "./native-particles";

const shockwaveParent = new Set(["Temp_Mesh1"]);
const enhancedSpellHits = new Set(["explosive_cask", "final_spark", "mega_inferno_bomb"]);
const jinxExplosion = [["", jinxRocket.hit], ["/ground", jinxRocket.ground]] as const;
const empty = new Set<string>();
const up = new Vector3(0, 1, 0);
const zForwardShots = new Set([
  "gnar",
  "ziggs",
  "voidfish_ranged",
  "voidfish_ranged_army",
  "voidfish_ranged_single",
  "kayle",
  "kayle_ranged",
]);
const jayceSkillTicks = jayceRules.active_skills[0].duration * 20;
const baseHeight: Record<string, number> = {
  apex_turret: 46.75,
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
// Both voidling rigs use the same egg. Scattered births have their own entrance.
function voidfishBirthStart(u: Unit, tick: number) {
  if (deploymentEffects[u.kind] !== voidfishBirth.system) return;
  const start = u.deployStart ?? (u.activity === "Deploying" ? u.since : undefined);
  if (start === undefined || tick < start || (u.visual?.poseStop ?? -1) >= start) return;
  const deploying = u.readyTick === undefined ? u.activity === "Deploying" : tick < u.readyTick;
  if (deploying && tick - start < systems[voidfishBirth.system].duration * 20 &&
      u.hp > 0 && !u.controls.includes("Stasis") && u.visual?.action?.[0] !== "scatter_birth")
    return start;
}
export interface Launch {
  form?: boolean;
  tick: number;
  x: number;
  y: number;
  world: Vector3;
}
interface Instance {
  name: string;
  start: number;
  scale: number;
  position: Vector3;
  rotation: Quaternion;
  muzzle?: Vector3;
  homing?: boolean;
  followAnchor?: { id: number; slot: BodyAnchor };
  attachment?: TargetAttachment;
  sizeOwner?: number;
  hitReceiver?: number;
  sizeBody?: EffectBody;
  sizePolicy: SizePolicy;
  liveSize?: boolean;
  fitRadius?: number;
  dimensions?: ReturnType<typeof particleDimensions>;
  calibratedScale?: number;
  followSocket?: { id: number; name: string };
  actor?: ParticleActor;
  enemyTint?: boolean;
  owner?: number;
  beamWorldLength?: number;
  onlyLayers?: ReadonlySet<string>;
  mutedLayers?: ReadonlySet<string>;
  ghostSkin?: readonly Mesh[];
  cableStart?: Vector3;
  cableEnd?: Vector3;
  thrust?: { caster: number; from: Point; direction: Point; launch?: Vector3 };
  beamFrom?: number;
  beamTo?: number;
  sampleAge?: number;
  animation?: { lastTick: number; finish: boolean };
  innerFraction?: number;
  lingerAtRest?: boolean;
  fieldRadius?: number;
  deathAge?: number;
  emissionFrom?: number;
  stop?: number;
  actionOwner?: number;
  axes?: Vector3;
  seen: boolean;
  persistent: boolean;
  moving: boolean;
  flight?: FlightPath;
  cutoff?: number;
  shot?: boolean;
}
interface SpellEvent extends Omit<Spell, "team" | "born"> {
  team: "Blue" | "Red";
}
export class BattleEffects {
  readonly root = new Group();
  readonly library = new ParticleLibrary();
  readonly backdrop = new ParticleBackdrop(this.library);
  needsBackdrop = 0;
  readonly hitReceivers = new Map<number, Object3D | undefined>();
  readonly shots = new Set<number>();
  readonly spells = new Set<number>();
  readonly areas = new Set<number>();
  readonly metrics = { instances: 0, particles: 0 };
  quality: ParticleQuality = "high";
  private instances = new Map<string, Instance>();
  private slowRain = new Map<number, { start: number; rain: BodyGlyphs }>();
  private restoration = new Map<number, { start: number; pulse: RestorationHeal }>();
  private regeneration = new Map<number, { start: number; lights: VoidRegeneration }>();
  private mirrors: MirrorCast[] = [];
  private comets?: EvolutionComets;
  private tracks = new Map<string, Track>();
  private lastUse = new Map<string, number>();
  private nextTrim = 0;
  private waiting = new Map<string, number>();
  private spellHistory = new Map<number, Spell>();
  private lastUnits = new Map<number, Unit>();
  private cursor = 0;
  private controlsOnly = false;
  private disposed = false;
  private point = new Vector3();
  private delta = new Vector3();
  private orientation = new Quaternion();
  private aim = new Matrix4();
  private zero = new Vector3();
  private histories = new Map<number, RewindHistory>();
  private rocks = new BurrowRocks();
  private arrivals = new ArrivalModels();
  constructor(private seat: number) {
    this.root.add(
      this.rocks.root,
      this.arrivals.root,
    );
  }

  get preparing() {
    for (const until of this.waiting.values())
      if (until === Infinity) return true;
    return this.arrivals.loading || this.rocks.loading;
  }
  hidesVoidfishBody(u: Unit | undefined, tick: number, root: Object3D) {
    const start = u && voidfishBirthStart(u, tick);
    return start !== undefined && tick - start < voidfishBirth.revealSeconds * 20 &&
      this.quality !== "off" && this.tracks.has(voidfishBirth.system) &&
      !!root.getObjectByName(voidfishBirth.modelNode);
  }
  private warm(name?: string) {
    if (name) this.lastUse.set(name, performance.now());
    if (
      !name ||
      !systems[name] ||
      this.tracks.has(name) ||
      (this.waiting.get(name) ?? 0) > performance.now()
    )
      return;
    this.waiting.set(name, Infinity);
    void this.library
      .load(name)
      .then((track) => {
        if (!this.disposed) {
          this.tracks.set(name, track);
          this.waiting.delete(name);
        }
      })
      .catch((error) => {
        if (!this.disposed) {
          this.waiting.set(name, performance.now() + 10000);
          console.warn("特效资源载入失败", name, error);
        }
      });
  }
  private place(
    key: string,
    name: string,
    start: number,
    scale: number,
    point: Point & { radius?: number; id?: number },
    direction: Point,
    frame: Frame,
    height = 0,
    persistent = false,
    moving = false,
    forwardY = false,
  ) {
    scale = ruleEffectScale[name] ?? fixedEffectScale[name] ?? scale;
    if (!systems[name] || scale <= 0) return;
    this.warm(name);
    const sign = this.seat ? -1 : 1;
    this.point.set(
      (point.x - frame.map.width / 2) * sign,
      height,
      (point.y - frame.map.height / 2) * sign,
    );
    if (name === "gnar/wallop_area") {
      // PowProjection's alpha-128 front edge and lateral center in native units.
      const forward = (point.radius ?? gnarRules.transformed_stats.radius) - wallopNearEdge.z * scale;
      const side = wallopNearEdge.x * scale * wallopWidthScale;
      this.point.x += sign * (forward * direction.x - side * direction.y);
      this.point.z += sign * (forward * direction.y + side * direction.x);
    }
    this.orientation.setFromAxisAngle(
      up,
      Math.atan2(direction.x * sign, direction.y * sign) + (name === wallopSwing.system ? wallopSwing.yaw : 0),
    );
    if (forwardY) this.orientation.multiply(missileOrientation);
    let item = this.instances.get(key);
    if (!item || item.name !== name || item.start !== start) {
      item?.actor?.dispose();
      item = {
        name,
        start,
        scale,
        sizePolicy: sizePolicy(name),
        sizeOwner: point.id,
        liveSize: persistent,
        position: this.point.clone(),
        rotation: this.orientation.clone(),
        seen: true,
        persistent,
        moving,
      };
      this.instances.set(key, item);
    } else {
      item.position.copy(this.point);
      item.rotation.copy(this.orientation);
      item.scale = scale;
      item.persistent = persistent;
      item.seen = true;
    }
    if (name === "gnar/wallop_area" || name === "gnar/wallop_cracks") {
      (item.axes ??= new Vector3()).set(scale * wallopWidthScale, scale, scale);
    } else if (name === "sett/warning" || name === "sett/max" || name === "sett/min") {
      (item.axes ??= new Vector3()).set(.25 * haymakerWidthScale, scale, scale);
    }
    return item;
  }
  private placeHit(receiver: number, ...args: Parameters<BattleEffects["place"]>) {
    const effect = this.place(...args);
    if (effect) effect.hitReceiver = receiver;
    return effect;
  }
  private solarImpact(name: string, u: Unit, start: number, frame: Frame) {
    const key = name + "/" + u.id + "/" + start;
    if (this.instances.has(key)) return;
    const fx = this.place(key, name, start, worldPerParticleUnit, u, u.facing, frame, 0, false, true);
    if (fx) {
      fx.owner = u.id;
      fx.attachment = cardAttachments.sun_disc?.[name];
    }
  }
  private poolBreak(u: Unit, start: number, frame: Frame) {
    const key = "shield-break/" + u.id + "/" + start;
    if (this.instances.has(key)) return;
    const burst = this.place(key, "pool_of_reflection/break", start, 0.5, u, u.facing, frame, 0, false, true);
    if (burst) {
      burst.owner = burst.sizeOwner = u.id;
      burst.attachment = cardAttachments.pool_of_reflection?.[burst.name];
    }
  }
  private facing(team: number) {
    return { x: 0, y: team ? 1 : -1 };
  }
  private cues(
    event: BattleEvent,
    frame: Frame,
    units: Map<number, Unit>,
    launches: Map<number, Launch>,
    pointAt: TargetPoint,
    socket?: (id: number, name: string) => Object3D | undefined,
  ) {
    const { kind, data } = event.fact;
    const actor = (id: number) => units.get(id) ?? this.lastUnits.get(id);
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
      this.spellHistory.set(d.id, {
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
        this.place("cracks/" + event.seq, "gnar/wallop_cracks", event.tick, wallopGroundScale, origin, backward, frame);
      } else if (d.skill === "sett.haymaker") {
        const p = {
          x: d.position.x - haymakerNearEdge * haymakerScale * d.direction.x,
          y: d.position.y - haymakerNearEdge * haymakerScale * d.direction.y,
        };
        this.place(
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
      const d = data as { key: string; position: Point; target: number; radius?: number; targetAir?: boolean };
      if (d.key === "gnar_wallop_hit") {
        // Keep debris and cracks at the contact footprint. Only WhiteFlash uses
        // the moving skin. Hit and Spike take the receiver's native dimensions.
        const fx = this.placeHit(d.target, "skill-hit/" + event.seq, "gnar/slam", event.tick,
          worldPerParticleUnit, d.position, this.facing(actor(d.target)?.team ?? 0), frame);
        if (fx) fx.owner = fx.sizeOwner = d.target;
      } else if (d.key === "field_hit" || d.key === "rewind_hit") {
        const target = actor(d.target);
        const fx = this.placeHit(d.target,
          "skill-hit/" + event.seq,
          d.key === "field_hit" ? "jayce/field_hit" : "ekko/r-Tar_Impact",
          event.tick,
          d.key === "field_hit" ? worldPerParticleUnit : 0.538,
          d.position,
          this.facing(target?.team ?? 0),
          frame,
          target ? pointAt(target, "center", this.delta).y : 0,
        );
        if (fx) {
          fx.sizeOwner = fx.owner = d.target;
          if (d.key === "field_hit" && target) follow(fx, target, "center");
        }
      }
      if (d.key === "mega_inferno_bomb") {
        // R_tar supplies its own vertical offsets relative to the contact footprint.
        const system = "mega_inferno_bomb/hit", victim = actor(d.target);
        const hit = this.placeHit(d.target, "spell-contact/" + event.seq, system, event.tick,
          worldPerParticleUnit, d.position,
          this.facing(victim?.team ?? 0), frame, eventHeight(system, d.targetAir ?? victim?.air));
        if (hit) hit.sizeOwner = d.target;
      } else if (d.key === "explosive_cask") {
        const victim = actor(d.target);
        const hit = this.placeHit(d.target, "spell-contact/" + event.seq, "explosive_cask/hit", event.tick,
          worldPerParticleUnit,
          d.position, { x: 0, y: 1 }, frame, victim ? pointAt(victim, "center", this.delta).y : 0);
        if (hit) hit.sizeOwner = d.target;
      } else if (d.key === "final_spark" || d.key === "severing_bolt" || d.key === "severing_bolt_passive") {
        const system = d.key === "severing_bolt_passive" ? "severing_bolt/passive_hit" : d.key + "/hit";
        const victim = actor(d.target);
        const hit = this.placeHit(d.target, "spell-contact/" + event.seq, system, event.tick, worldPerParticleUnit,
          d.position, this.facing(victim?.team ?? 0), frame);
        if (hit) {
          hit.sizeOwner = d.target;
          if (victim) follow(hit, victim, "center");
        }
      }
    } else if (kind === "effectBlocked") {
      const u = actor(Number(data));
      if (u?.kind === "sivir") {
        const blocked = this.placeHit(u.id,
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
        const sign = this.seat ? -1 : 1;
        const origin = launch?.world ?? socket?.(owner, weapon.socket)?.getWorldPosition(new Vector3()) ??
          new Vector3(sign * (u.x - frame.map.width / 2), u.radius, sign * (u.y - frame.map.height / 2));
        const aim = enemy ? pointAt(enemy, "center", new Vector3()) :
          this.delta.set(sign * direction.x, 0, sign * direction.y).add(origin);
        const cast = gun ? jinxMinigunCast(origin.distanceTo(aim)) : jinxRocket.cast;
        const flash = this.place("muzzle/" + event.seq, cast, event.tick, jinxParticleScale,
          u, direction, frame, u.radius, false, true);
        if (flash) {
          flash.position.copy(origin);
          // Minigun tracers use -Z. Fishbones uses +Z for its flash and -Z for rear exhaust.
          flash.rotation.setFromRotationMatrix(gun ? this.aim.lookAt(origin, aim, up) : this.aim.lookAt(aim, origin, up));
          flash.followSocket = { id: owner, name: weapon.socket };
        }
        // A point-blank missile may already have hit before its first snapshot.
        if (gun && !frame.shots.some(s => s.id === projectile) &&
          frame.cues?.some(e => e.fact.kind === "projectileHit" && e.tick === event.tick &&
            (e.fact.data as { projectile: number }).projectile === projectile)) {
          const bullet = this.place("shot/" + projectile, weapon.flight, event.tick, jinxParticleScale,
            u, direction, frame, u.radius, false, false, true);
          if (bullet) {
            bullet.position.copy(origin);
            bullet.rotation.setFromRotationMatrix(this.aim.lookAt(aim, origin, up)).multiply(missileOrientation);
            bullet.sampleAge = 1 / 30;
            bullet.stop = event.tick + 1;
          }
        }
      }
    } else if (kind === "projectileLost") {
      const key = "shot/" + data;
      const item = this.instances.get(key);
      item?.actor?.dispose();
      this.instances.delete(key);
    } else if (kind === "projectileHit") {
      const d = data as HitVariant & {
        source_kind: string;
        team?: "Blue" | "Red";
        first?: boolean;
        volley?: boolean;
        projectile: number;
        target: number;
        position: Point;
        splash?: [Point, number, boolean?];
      };
      const flight = this.instances.get("shot/" + d.projectile);
      const target = actor(d.target);
      if (flight?.homing && target) {
        pointAt(target, "center", flight.position);
        flight.cutoff = (event.tick - flight.start) / 20;
      }
      if (d.source_kind === "siege_minion" && d.splash) {
        const [center, radius, air] = d.splash;
        const system = "baron/siege_hit";
        this.placeHit(d.target, "hit/" + event.seq, system, event.tick,
          radius / sourceSize.baronSiege.value, center, this.facing(d.team === "Red" ? 1 : 0),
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
          this.placeHit(d.target, "hit/" + event.seq + suffix, system, event.tick, scale, center,
            { x: 0, y: 1 }, frame, height);
        }
        return;
      }
      // Older replays recorded the shot type only on the presentation sound cue.
      const cue = event.sounds?.find(s => s.projectile === d.projectile);
      const volley = d.volley ?? event.sounds?.some((s) => s.phase === "volleyHit");
      const team = d.team ? Number(d.team === "Red") : (cue?.team ?? (target ? 1 - target.team : 0));
      const variant = { ...cue, ...d, volley };
      const nativeHit = attackImpact(d.source_kind, variant, team, target?.structure);
      const sys =
          volley && volleyImpacts[d.source_kind]
            ? volleyImpacts[d.source_kind]
            : d.source_kind === "jayce" && (d.first ?? cue?.first)
            ? jayceFirstHits.cannon
            : nativeHit ?? impacts[d.source_kind];
      if (sys && d.position) {
        const hit = this.placeHit(d.target,
          "hit/" + event.seq,
          sys,
          event.tick,
          contactScales[sys] ?? 0.4,
          d.position,
          sys === nativeHit ? this.facing(team) : this.facing(target?.team ?? 0),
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
        this.place(
          "portal/" + event.seq,
          "malzahar/portal_start",
          event.tick,
          0.4,
          d.position,
          this.facing(team),
          frame,
        );
        this.place(
          "portal-end/" + event.seq,
          "malzahar/portal_end",
          event.tick + 30,
          0.4,
          d.position,
          this.facing(team),
          frame,
        );
      }
      if (d.phase === "sacrifice:impact") {
        const burst = this.placeHit(d.source.owner,
          "burst/" + event.seq,
          "void_spawn/burst",
          event.tick,
          0.48,
          d.position,
          this.facing(team),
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
          d.source.kind === "event_horizon" && team !== this.seat
            ? phase + "_red"
            : phase;
        const affected = (data as { target?: number }).target;
        const tower =
          id === "medium_lightning/disabled" && affected !== undefined
            ? actor(affected)
            : undefined;
        if (tower) {
          for (const name of [
            id,
            "medium_lightning/tower_hit",
            "medium_lightning/tower_crack",
          ]) {
            const overlay = this.place(
              "disabled/" + tower.id + "/" + name,
              name,
              event.tick,
              tower.radius / 325,
              tower,
              this.facing(team),
              frame,
            );
            if (overlay) {
              overlay.owner = tower.id;
              if (name !== id) overlay.hitReceiver = tower.id;
              overlay.stop = event.tick + thunder.stun_duration * 20 + 6;
            }
          }
        } else {
          const cast = this.spellHistory.get(d.source.owner);
          let scale = phaseScales[id] ?? 0.4;
          if (d.source.kind === "event_horizon") scale = (cast?.skillRadius ?? horizon.active_skills[0].radius) / nativeAreaRadius.darkMatter;
          if (d.source.kind === "zap") scale = (cast?.radius ?? zap.radius) / nativeAreaRadius.zap;
          const recipient = affected === undefined ? undefined : actor(affected);
          const targetBurst = id === "jax/tar" || id === "xin_dash/hit";
          const effect = this.place(
            "phase/" + event.seq,
            id,
            event.tick,
            scale,
            d.position,
            this.facing(team),
            frame,
            targetBurst && recipient ? pointAt(recipient, "center", this.delta).y : eventHeight(id, d.targetAir ?? recipient?.air),
          );
          if (effect) {
            if (d.source.kind === "zap") effect.enemyTint = team !== this.seat;
            if (receiverPhases.has(id)) effect.hitReceiver = affected;
            effect.owner = affected;
            effect.attachment = cardAttachments[d.source.kind]?.[id];
            if (id === "solar_flare/consume" || id === "stellar_convergence/execute")
              effect.sizeOwner = affected;
            if (id === "solar_flare/consume" && affected !== undefined) {
              effect.moving = true;
              // A lethal hit can remove the unit in the same frame as consumption.
              const mark = this.instances.get("unit/" + affected + "/solar_flare/mark");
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
        this.place(
          "impact/" + event.seq,
          strong ? "aurelionsol_r/strong_impact" : "aurelionsol_r/impact",
          event.tick,
          phaseScales["aurelionsol_r/impact"],
          d.position,
          this.facing(d.source.team === "Blue" ? 0 : 1),
          frame,
        );
      }
    } else if (kind === "health") {
      const { target, change } = data as { target: number; change: number };
      if (change > 0 && units.has(target)) this.startHealing(target, event.tick);
    } else if (kind === "damage") {
      const d = data as {
          source: number;
          target: number;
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
      const nativeHit = u && hit && attackImpact(u.kind, hit, u.team, target?.structure);
      if (nativeHit) system = nativeHit;
      if (u && hit && target) {
        if (u.kind === "aatrox" && hit.passive) system = "aatrox/passive_hit";
        if (u.kind === "azir") {
          const beam = this.place(
            "azir-beam/" + event.seq,
            "azir/beam",
            event.tick,
            0.44,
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
        const impact = this.placeHit(target.id,
          "contact/" + event.seq,
          system,
          event.tick,
          contactScales[system] ?? 0.4,
          target,
          u.facing,
          frame,
        );
        if (impact) attachHit(impact, target);
      }
    } else if (kind === "worldEnderBurst") {
      const d = data as { id: number; position: Point; facing: Point };
      const burst = this.place("world-ender/" + event.seq, "aatrox/r_fear", event.tick, 0.4, d.position, d.facing, frame);
      if (burst) {
        burst.sizeOwner = d.id;

      }
    } else if (kind === "summoned") {
      const { source } = data as { source: number };
      const gate = actor(source);
      if (gate?.kind === "void_gate") {
        // The two children of Void Burst share a single Spit animation.
        const spit = this.place("spit/" + source + "/" + event.tick, "void_gate/spit",
          event.tick, 0.4, gate, gate.facing, frame);
        if (spit) spit.owner = source;
      }
    } else if (kind === "spawned" || kind === "died") {
      const unit = actor(Number(data));
      if (kind === "died" && unit?.kind === "pillar_of_ice") {
        const body = this.place(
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
        const spawned = this.place(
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
          spawned.scale = 0.44;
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
        const spear = this.place(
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
          const cast = this.place(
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
  private startHealing(target: number, tick: number) {
    const previous = this.restoration.get(target);
    if (previous && tick < previous.start + restorationDuration * 20) return;
    const pulse = previous?.pulse ?? new RestorationHeal();
    if (!previous) this.root.add(pulse.root);
    pulse.begin(target, tick, this.seat);
    this.restoration.set(target, { start: tick, pulse });
  }
  private renderPath(
    path: EffectPath,
    tick: number,
    frame: Frame,
    socket?: (id: number, name: string) => Object3D | undefined,
  ) {
    const { start, impact, end } = path,
      from = path.path[0],
      to = path.path.at(-1)!;
    const dir = this.facing(path.team === "Blue" ? 0 : 1),
      sign = this.seat ? -1 : 1;
    const team = Number(path.team === "Red");
    if (path.kind === "inhibitor_reinforcements") {
      const name = team ? "inhibitor/activation" : "inhibitor/blue_activation";
      if (tick >= start + systems[name].duration * 20) return;
      const profile = profileFor({kind: "inhibitor", team})!;
      const item = this.place("inhibitor-activation/" + path.owner, name, start,
        effectBody(profile.asset, 0, profile.scale).nativeScale!, from, this.facing(team), frame, groundElevation(profile), true);
      if (item) {
        // Use the standing crystal's Tower anchor for the detached reinforcement flash.
        item.rotation.multiply(this.orientation.setFromAxisAngle(up, profile.yaw ?? 0));
        item.position.add(this.delta.set(-0.002815843, 1.864685204, -0.000541236)
          .multiplyScalar(profile.scale).applyQuaternion(item.rotation));
        item.rotation.multiply(this.orientation.set(0.000061037, 0.999999998, 0, 0));
      }
      return;
    }
    if (path.kind === "minion_birth") {
      const kind = path.sourceKind ?? frame.units.find(u => u.id === path.owner)?.kind ?? this.lastUnits.get(path.owner)?.kind;
      // Older snapshots may contain only the flash after its owner has despawned.
      const key = "minion-birth/" + path.owner;
      const scale = isLaneMinion(kind) ? artScales[kind] * 40 : this.instances.get(key)?.scale ?? worldPerParticleUnit;
      this.place(key, team ? "minion/red_birth" : "minion/blue_birth",
        start, scale, from, this.facing(team), frame);
      return;
    }
    const stage = structureStage(path.kind, team);
    if (stage && path.pose) {
      const kind = path.kind.startsWith("tower_break_") ? "princess_tower" : path.kind;
      const profile = profileFor({kind, team})!;
      const scale = effectBody(profile.asset, 0, profile.scale).nativeScale!;
      const tip = kind === "gold_ward" ? socket?.(path.owner, "Ward_Tip") : undefined;
      if (kind === "gold_ward" && !tip) return;
      for (const name of stage) {
        if (tick - start >= systems[name].duration * 20) continue;
        const item = this.place("structure/" + path.owner + "/" + start + "/" + name, name, start,
          scale, from, profile.fixedFacing ? this.facing(team) : path.pose.facing, frame, groundElevation(profile));
        if (!item) continue;
        if (tip) {
          tip.getWorldPosition(item.position);
          tip.getWorldQuaternion(item.rotation);
        } else if (kind === "inhibitor") {
          // Both Root and the unbound DeathVfx point are the same ground origin.
          item.rotation.multiply(this.orientation.setFromAxisAngle(up, profile.yaw ?? 0));
        }
      }
      return;
    }
    if (path.kind === "apex_turret" && path.pose) {
      const profile = profileFor({kind: path.kind, team: Number(path.team === "Red")})!;
      const item = this.place("turret-death/" + path.owner, "apex_turret/death", start,
        effectBody(profile.asset, 0, profile.scale).nativeScale!, from, path.pose.facing, frame, groundElevation(profile), true);
      if (!item) return;
      const root = socket?.(path.owner, "Root");
      if (root) {
        root.getWorldPosition(item.position);
        root.getWorldQuaternion(item.rotation);
      } else {
        // The remaining particles stay at the Root pose at the end of Death.
        item.position.add(this.delta.set(-0.302734375, 18.9111328125, -10.619140625).multiplyScalar(profile.scale).applyQuaternion(item.rotation));
        item.rotation.multiply(this.orientation.set(-0.50398609, 0.84436099, 0.14011254, 0.11584989));
      }
      item.sampleAge = (tick - start) / 20;
      return;
    }
    if ((path.kind === "malphite" || path.kind === "voidmite") && path.pose) {
      const action = animationClipEffects(path.kind, path.kind === "malphite" ? "Spell3" : "SRU_Horde_Mini_Death2_anm");
      const mark = action.events.find(event => event.detach)!;
      const native = mark.detach!;
      const profile = profileFor({ kind: path.kind, team: Number(path.team === "Red") })!;
      const clipTicks = path.kind === "voidmite" ? profile.death.ticks : path.pose.cast_end - start;
      const born = start + clipTicks * (mark.frame! / action.fps) / native.clipDuration;
      const age = (tick - born) / 20;
      if (age < 0 || age >= systems[mark.system].duration) return;
      const growth = bodyGrowth({ kind: path.kind, radius: path.pose.radius });
      const scale = effectBody(path.kind, 0, profile.scale, growth).nativeScale!;
      const item = this.place("detached/" + path.owner + "/" + start + "/" + mark.system,
        mark.system, born, scale, from, path.pose.facing, frame, groundElevation(profile, profile.scale * growth), true);
      if (!item) return;
      if (profile.yaw) item.rotation.multiply(this.orientation.setFromAxisAngle(up, profile.yaw));
      item.position.add(this.delta.fromArray(native.position).multiplyScalar(profile.scale * growth).applyQuaternion(item.rotation));
      item.rotation.multiply(this.orientation.fromArray(native.rotation));
      item.sampleAge = age;
      item.animation = { lastTick: tick, finish: true };
      // Newly emitted particles stop with the cast; earlier particles finish in world space.
      if (tick >= path.pose.cast_end) item.cutoff = (path.pose.cast_end - born) / 20;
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
      this.place(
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
      const p = arrivalPose(path, tick, frame, this.seat);
      const part = (
        name: string,
        offset: number,
        at: Vector3,
        rot?: Quaternion,
      ) => {
        const e = add("pantheon/" + name, start + offset, arrivalScale, from);
        if (e) {
          e.position.copy(at);
          if (rot) e.rotation.copy(rot);
        }
        return e;
      };
      if (p.age >= 0.2 && p.age < 0.65)
        part("comet", 4, p.comet, p.orientation);
      if (p.age >= 0.65 && p.age < 1.3) {
        part("landing", 13, p.landing);
        part("slide", 13, p.comet, p.orientation);
      }
      if (p.age >= 0.65 && p.age < 1.35) {
        const parent = part("damage", 13, p.damage, p.orientation);
        if (parent)
          parent.onlyLayers = p.age >= 1.3 ? shockwaveParent : undefined;
      }
      if (p.age >= 1.35) {
        // Damage_Mis/Temp_Mesh1 dies 0.70 seconds after birth at local (0,-450,0).
        const at = p.end.clone();
        at.z -= 450 * arrivalScale * p.dir;
        part(
          "aftershock",
          27,
          at,
          new Quaternion().setFromAxisAngle(up, (-p.dir * Math.PI) / 2),
        );
      }
    } else if (path.kind === "reksai") {
      const lengths = path.path
        .slice(1)
        .map((p, i) => Math.hypot(p.x - path.path[i].x, p.y - path.path[i].y));
      let distance = lengths.reduce((a, b) => a + b, 0) * progress;
      for (let i = 0; i < lengths.length; i++) {
        if (distance > lengths[i] && i < lengths.length - 1) {
          distance -= lengths[i];
          continue;
        }
        const a = path.path[i],
          b = path.path[i + 1],
          f = Math.min(1, distance / Math.max(0.001, lengths[i]));
        // A fresh four-second emission cycle lets existing free particles fade for 1.8s.
        const cycle = Math.floor((Math.min(tick, impact) - start) / 80);
        for (let n = Math.max(0, cycle - 1); n <= cycle; n++) {
          const born = start + 80 * n,
            stop = Math.min(born + 80, impact);
          if (tick >= stop + 36) continue;
          const trail = this.place(
            "burrow/" + path.owner + "/" + born,
            "reksai/travel",
            born,
            0.32,
            { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f },
            { x: b.x - a.x, y: b.y - a.y },
            frame,
            0,
            true,
            true,
          );
          if (trail && tick >= stop) trail.cutoff = (stop - born) / 20;
        }
        if (tick >= impact) {
          add("reksai/knockup", impact, 0.32, to);
          const emerging = add("reksai/emerge_cast", impact, 0.32, to);
          if (emerging) emerging.sizeOwner = path.owner;
        }
        break;
      }
    } else if (path.kind === "sacrifice") {
      if (tick >= impact) return;
      for (const [particle, bone] of [
        ["energy", "C_Buffbone_Glb_Overhead_Loc"],
        ["glow", "Buffbone_Glb_Weapon_1"],
      ]) {
        const joint = socket?.(path.owner, bone);
        if (!joint) continue;
        const e = add("void_spawn/" + particle, start, 0.24, from);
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
      const trail = add("void_spawn/trail", start, 0.6, point, 20, {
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
      const hand = add("blitzcrank/qcas", start, 0.425, from);
      if (hand) hand.position.copy(origin);
      const face = { x: to.x - from.x, y: to.y - from.y };
      const fist = add(
        returning ? "blitzcrank/qreturn" : "blitzcrank/qmis",
        returning ? impact : start,
        0.425,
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
              .multiplyScalar(0.425)
              .applyQuaternion(fist.rotation),
          );
        fist.cableStart = origin
          .clone()
          .sub(fist.position)
          .applyQuaternion(fist.rotation.clone().invert())
          .divideScalar(0.425);
        fist.beamWorldLength = 0;
        fist.cableEnd = head
          .sub(fist.position)
          .applyQuaternion(fist.rotation.clone().invert())
          .divideScalar(0.425);
      }
    }
  }
  private rewind(
    u: Unit,
    frame: Frame,
    tick: number,
    root: Object3D,
    body: EffectBody | undefined,
    socket?: (id: number, name: string) => Object3D | undefined,
  ) {
    const casting =
      u.skill === "ekko.chronobreak" &&
      tick >= u.castStart &&
      tick < u.impactTick;
    if (!casting && !u.visual?.rewindReady) return;
    let history = this.histories.get(u.id);
    if (!history || history.model !== root) {
      history?.dispose();
      history = new RewindHistory(root);
      this.histories.set(u.id, history);
    }
    history.capture(Math.floor(tick), body);
    const add = (name: string, start: number, scale = 0.538) =>
      this.place(
        "rewind/" + u.id + "/" + name,
        "ekko/" + name,
        start,
        scale,
        u,
        u.facing,
        frame,
        0,
        true,
        true,
      );
    const source = (
      name: string,
      at: number,
      born: number,
      scale = 0.538,
      ghost = false,
    ) => {
      const p = ghost ? history.pose(at) : history.at(at);
      const item = add(name, born, scale);
      if (item && p) {
        item.position.copy(p.position);
        item.rotation.copy(p.rotation);
        item.liveSize = false;
        if (item.sizeBody !== p.body) {
          item.sizeBody = p.body;
          item.dimensions = undefined;
        }
        if (at < p.tick && ghost && u.visual?.rewindPosition) {
          const pos = u.visual.rewindPosition,
            sign = this.seat ? -1 : 1;
          item.position.set(
            sign * (pos.x - frame.map.width / 2),
            p.position.y,
            sign * (pos.y - frame.map.height / 2),
          );
          history.anchor(item.position);
        }
        if (ghost) item.ghostSkin = history.skin;
      }
    };
    const deployed = u.deployStart ?? 0,
      enemy = u.team !== this.seat,
      age = tick - u.castStart;
    const device = add("r-TimeDevice_Active", deployed);
    if (device)
      socket?.(u.id, "Weapon_Back_Base")?.getWorldPosition(device.position);
    if (!casting) {
      source(
        enemy ? "r-TrailEnd_Red" : "r-TrailEnd",
        tick - 80,
        deployed,
        0.538,
        true,
      );
      source(
        enemy ? "r-RewindIndicator_Red" : "r-RewindIndicator",
        tick,
        deployed,
      );
    } else {
      root.visible = age < 5;
      if (age >= 5) {
        source("vanish", u.castStart, u.castStart + 5, 140 / 375);
        source("end", u.castStart - 80, u.castStart + 5, 140 / 375, true);
        for (let i = 0; i < 6; i++) {
          const born = u.castStart + 5 + (10 * i) / 6;
          if (tick >= born)
            source(
              "r-RewindPose" + (i + 1),
              u.castStart - (80 * (i + 1)) / 6,
              born,
            );
        }
      }
    }
  }
  private jinxHasteFlashes(u: Unit, frame: Frame, tick: number, excited: [number, number], center: Object3D) {
    const latest = Math.max(excited[0], excited[1] - Math.round(jinxRules.structure_haste_duration * 20));
    const lifetime = systems[jinxPassive.burst].duration * 20;
    const exit = u.visual?.stasisExit ?? -1;
    if (latest < exit || tick > latest + lifetime) return;

    const flash = (start: number, key: string) => {
      const effect = this.place(key, jinxPassive.burst, start, jinxParticleScale, u, u.facing, frame, 0, true, true);
      if (effect) center.getWorldPosition(effect.position);
    };
    let sawLatest = false;
    for (const cue of frame.cues ?? []) {
      if (cue.tick < exit || cue.tick < excited[0] || cue.tick > tick || tick - cue.tick > lifetime || (cue.fact.kind !== "actionPhase" && cue.fact.kind !== "sound")) continue;
      const grant = cue.fact.data as { phase: string; source: { owner: number } };
      if (grant.phase !== "structure_haste:start" || grant.source.owner !== u.id) continue;
      flash(cue.tick, "jinx-haste/" + cue.seq);
      if (cue.tick === latest) sawLatest = true;
    }
    // Reconstruct the latest flash if a baseline snapshot arrived without its grant event.
    if (!sawLatest && tick >= latest) flash(latest, "jinx-haste/snapshot/" + u.id);
  }
  private warmUnit(kind: string, skill?: string | null) {
    if (skill) skill = effectSkill(kind, skill);
    if (skill?.endsWith(".hand-of-baron")) for (const name of baronSystems(kind)) this.warm(name);
    this.warm(missiles[kind]?.system);
    this.warm(impacts[kind]);
    this.warm(spawnEffects[kind]);
    this.warm(deploymentEffects[kind]);
    this.warm(deathEffects[kind]);
    for (const system of ambientEffects[kind] ?? []) this.warm(system);
    for (const system of structureSystems(kind)) this.warm(system);
    for (const binding of skinIdleEffects(kind) ?? []) this.warm(binding.system);
    for (const system of attackImpactSystems(kind, skill ? [skill] : [])) this.warm(system);
    for (const system of animationEffectSystems(kind, skill ? [skill] : [])) this.warm(system);
    for (const fx of unitPresentation[kind]?.baseEffects ?? []) this.warm(fx);
    if (skill) {
      for (const fx of skillEffects[skill] ?? []) this.warm(fx);
      for (const binding of castBindings(skill, kind)) this.warm(binding.system);
    }
  }
  prepare(frame: Frame, deck?: readonly string[], activeSkills?: Readonly<Record<string, string>>) {
    this.warm("stasis/native/body");
    if (this.quality === "off") return;
    if (frame.units.some(u => u.visual?.tidalHaste)) this.warm("tidal_wave/haste");
    // Opposing casts and restored snapshots may never be in our own hand.
    for (const spell of [...frame.spells, ...(frame.spellTails ?? [])]) {
      for (const layer of spellLayers(spell, this.seat)) this.warm(layer.system);
      for (const member of (memberKinds as Record<string, string[]>)[spell.key] ?? []) this.warmUnit(member);
      if (spell.key === "tidal_wave" && spell.enhanced) this.warm("tidal_wave/haste");
      if (spell.key === "airdrop_bear" && spell.enhanced) this.warm("airdrop_bear/aura");
      if (spell.key === "severing_bolt") this.warm(spell.enhanced ? "severing_bolt/passive_hit" : "severing_bolt/hit");
      if (spell.enhanced && enhancedSpellHits.has(spell.key))
        this.warm(spell.key + "/hit");
      if (!spell.enhanced && ["event_horizon", "solar_flare"].includes(spell.key)) continue;
      if (spell.key !== "stellar_convergence" || spell.enhanced) {
        for (const system of Object.values(phaseEffects[spell.key] ?? {}))
          this.warm(spell.key === "event_horizon" && spell.team !== this.seat ? system + "_red" : system);
      }
      for (const system of stagedSystems[spell.key] ?? []) this.warm(system);
      if (spell.enhanced && spell.key === "medium_lightning") this.warm("medium_lightning/shield");
    }
    for (const card of deck ?? frame.hand) {
      const skill = activeSkills?.[card];
      this.warmUnit(card, skill);
      for (const member of (memberKinds as Record<string, string[]>)[card] ?? []) this.warmUnit(member, skill);
      if (card === "reksai") this.rocks.prepare();
      if (card === "pantheon") this.arrivals.prepare();
      const spell = {
        id: 0,
        key: card,
        enhanced: !!skill,
        team: this.seat,
        position: { x: 0, y: 0 },
        origin: { x: 0, y: 0 },
        born: 0,
        impact: 20,
        end: 60,
        radius: 100,
      };
      const layers = spellLayers(spell, this.seat);
      for (const layer of layers) this.warm(layer.system);
      if (!skill && (card === "event_horizon" || card === "solar_flare")) continue;
      // Instantaneous contacts may never appear in the active spell snapshot.
      if (layers.length || card === "lightning" || card === "zap") {
        // Both variants pull, but only the enhanced spell can execute.
        if (card !== "stellar_convergence" || skill)
          for (const system of Object.values(phaseEffects[card] ?? {})) this.warm(system);
        for (const system of stagedSystems[card] ?? []) this.warm(system);
      }
    }
  }
  private trim() {
    const now = performance.now();
    if (now < this.nextTrim) return;
    this.nextTrim = now + 2000;
    let bytes = 0;
    for (const track of this.tracks.values()) bytes += track.definitionBytes;
    const busy = new Set([...this.instances.values()].map((i) => i.name));
    const names = [...this.tracks.keys()].sort(
      (a, b) => (this.lastUse.get(a) ?? 0) - (this.lastUse.get(b) ?? 0),
    );
    for (const name of names) {
      if (bytes <= 64 * 1024 * 1024) break;
      if (busy.has(name) || now - (this.lastUse.get(name) ?? 0) < 3000)
        continue;
      bytes -= this.tracks.get(name)!.definitionBytes;
      this.tracks.delete(name);
      this.library.release(name);
      this.lastUse.delete(name);
    }
  }
  render(
    frame: Frame,
    tick: number,
    launches: Map<number, Launch>,
    unitBodies: ReadonlyMap<number, EffectBody>,
    resized: ReadonlySet<number>,
    anchor: (id: number, hand?: boolean) => Vector3 | undefined,
    skin: (id: number) => readonly Mesh[] | undefined,
    socket?: (id: number, name: string) => Object3D | undefined,
    model?: (id: number) => Object3D | undefined,
    playing?: (id: number) => { clip?: string; time?: number; cycle?: number; profileAsset?: string; motionKey?: string } | undefined,
    modelPoint?: ModelPoint,
    releasedBody?: (shot: Frame["shots"][number]) => EffectBody | undefined,
  ) {
    const pointAt: TargetPoint = (target, slot, out) => resolveTargetPoint(target, slot, frame.map, this.seat, modelPoint, out);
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
      // Keep essential body materials readable with decorative particles disabled.
      this.cursor = frame.presentation.cursor;
      frame = { ...frame, spells: [], shots: [], waves: [], areas: [], effectPaths: [], soundLayers: [],
        units: frame.units.filter(u => u.visual?.attackSlow || u.controls.some(c => controlEffects[c])) };
    }
    const units = new Map(frame.units.map((u) => [u.id, u]));
    for (const item of this.instances.values()) item.seen = false;
    for (const e of frame.cues ?? [])
      if (e.seq > this.cursor && e.tick <= tick) {
        this.cursor = e.seq;
        this.cues(e, frame, units, launches, pointAt, socket);
      }
    if (!controlsOnly) for (const s of frame.spellTails ?? []) this.spellHistory.set(s.id, s);
    for (const s of frame.spells) {
      this.spellHistory.set(s.id, s);
      if (s.key !== "stellar_convergence" || tick >= s.end) continue;
      // Only live pull contacts drive the trails. Spell tails retain the ground art alone.
      const sign = this.seat ? -1 : 1;
      for (const [id, start] of s.pulls ?? []) {
        const target = units.get(id);
        if (!target || tick < start) continue;
        const item = this.placeHit(id, "suction/" + s.id + "/" + id,
          "stellar_convergence/suction", start, worldPerParticleUnit, target, target.facing, frame, 0, true, true);
        if (!item) continue;
        pointAt(target, "center", item.position);
        // Native LightTrailFlat and DarkTrailFlat travel along local +Z.
        const center = this.delta.set(sign * (s.position.x - frame.map.width / 2), 0,
          sign * (s.position.y - frame.map.height / 2));
        item.rotation.setFromRotationMatrix(this.aim.lookAt(center, item.position, up));
      }
    }
    // Retained facts have no sounds. A seek restores them at their original
    // age. A live frame must not recreate a contact or restart a refreshed tower.
    if (!controlsOnly) for (const e of frame.impactTails ?? []) {
      if (e.tick > tick) continue;
      const { kind, data } = e.fact;
      if (kind === "solarShieldBreak") {
        const u = units.get(Number(data));
        if (u) this.solarImpact("sun_disc/pop", u, e.tick, frame);
        continue;
      }
      if (kind === "poolShieldBreak") {
        const u = units.get(Number(data));
        if (u) this.poolBreak(u, e.tick, frame);
        continue;
      }
      const d = data as { key?: string; target?: number; phase?: string };
      if (d.phase === "spell:tower_disable") {
        const current = this.instances.get("disabled/" + d.target + "/medium_lightning/tower_hit");
        if (current && current.start >= e.tick) continue;
      } else {
        const prefix = kind === "skillImpact" ? "cracks/" : kind === "actionPhase" ? "phase/" :
          d.key === "gnar_wallop_hit" ? "skill-hit/" : "spell-contact/";
        if (this.instances.has(prefix + e.seq)) continue;
      }
      this.cues(e, frame, units, launches, pointAt, socket);
    }
    for (const [id, s] of this.spellHistory) {
      if (tick > s.end + 100) {
        this.spellHistory.delete(id);
        continue;
      }
      if (s.key === "medium_lightning" && s.enhanced && tick <= s.impact)
        this.warm("medium_lightning/shield");
      if (s.key === "severing_bolt" && tick <= s.impact)
        this.warm(s.enhanced ? "severing_bolt/passive_hit" : "severing_bolt/hit");
      if (s.enhanced && tick <= s.impact && enhancedSpellHits.has(s.key))
        this.warm(s.key + "/hit");
      const dir = this.facing(s.team);
      for (const l of spellLayers(s, this.seat)) {
        this.warm(l.system);
        if (tick < l.start) continue;
        const afterStop = l.stop !== undefined && tick >= l.stop;
        if (l.stop !== undefined && afterStop) {
          const tail = l.motion || l.releaseLayers || l.lingerAtRest ? emissionTail(l.system) : 0;
          if (tick >= l.stop + tail * 20) continue;
        }
        const age = (tick - l.start) / 20;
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
        const item = this.place(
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
              const sign = this.seat ? -1 : 1;
              const q = frame.map.projection;
              item.flight = spellFlightPath(s.key,
                sign * (s.origin.x - frame.map.width / 2), sign * (s.origin.y - frame.map.height / 2),
                sign * (s.position.x - s.origin.x), sign * (s.position.y - s.origin.y),
                Math.max(1, s.impact - s.born) / 20,
                s.key === "mega_inferno_bomb" ? 1 : q / Math.sqrt(1 - q*q),
              );
            }
            item.flight.pose(age, item.position, item.rotation);
          }
          if (l.motion === "tidal" && !item.flight) {
            // Unbound spray needs the carrier's position at birth, even
            // when there was no previous frame (late load or replay seek).
            const sign = this.seat ? -1 : 1;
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
          if ((l.motion || l.lingerAtRest) && l.stop !== undefined && afterStop) item.cutoff = (l.stop - l.start) / 20;
          item.lingerAtRest = l.lingerAtRest;
          if (l.sampleAtImpact !== undefined) {
            const sinceImpact = (tick - s.impact) / 20;
            item.sampleAge = sinceImpact >= 0
              ? l.sampleAtImpact + sinceImpact
              : l.sampleAtImpact * (tick - l.start) / Math.max(1, s.impact - l.start);
          } else if (l.sampleRate !== undefined || l.sampleOffset !== undefined)
            item.sampleAge = age * (l.sampleRate ?? 1) + (l.sampleOffset ?? 0);
        }
        if (item && this.tracks.has(item.name)) this.spells.add(id);
      }
    }
    for (const sound of frame.soundLayers ?? []) {
      if (sound.kind !== "medium_lightning" || sound.phase !== "spell:zone_sustain") continue;
      const tower = units.get(sound.owner);
      if (!tower) continue;
      const name = "medium_lightning/disabled";
      const overlay = this.place("disabled/" + tower.id + "/" + name, name, sound.key,
        tower.radius / 325, tower, this.facing(1 - tower.team), frame);
      if (overlay) {
        overlay.owner = tower.id;
        overlay.stop = sound.key + thunder.stun_duration * 20 + 6;
      }
    }
    const burrows = new Set<number>();
    const pantheons = new Set<number>();
    let mirrorCount = 0;
    for (const path of frame.effectPaths ?? []) {
      if (tick < path.start || tick >= path.end || !path.path.length) continue;
      if (path.kind === "solar_block") {
        const u = units.get(path.owner);
        if (u) this.solarImpact("sun_disc/block", u, path.start, frame);
        continue;
      }
      if (path.kind === "mirror") {
        const mirror = this.mirrors[mirrorCount] ??= new MirrorCast();
        if (!mirror.root.parent) this.root.add(mirror.root);
        mirror.sample(path, tick, frame.map, this.seat);
        mirrorCount++;
        continue;
      }
      this.renderPath(path, tick, frame, socket);
      if (path.kind === "reksai") {
        burrows.add(path.owner);
        this.rocks.show(path, tick, frame, this.seat, this.tracks.get("reksai/knockup"));
      }
      if (path.kind === "pantheon") {
        pantheons.add(path.owner);
        this.arrivals.show(path, tick, frame, this.seat);
      }
    }
    while (this.mirrors.length > mirrorCount) this.mirrors.pop()!.dispose();
    this.rocks.retain(burrows);
    this.arrivals.retain(pantheons);
    let particles = mirrorCount, instances = mirrorCount;
    for (const { lights } of this.regeneration.values()) lights.root.visible = false;
    for (const [id, h] of this.histories)
      if (!units.has(id)) {
        h.dispose();
        this.histories.delete(id);
      }
    for (const u of frame.units) {
      const healStart = u.visual?.healPulseStart;
      if (!controlsOnly && healStart !== undefined && tick >= healStart && tick < healStart + restorationDuration * 20)
        this.startHealing(u.id, healStart);
      const existed = this.lastUnits.get(u.id);
      if (
        !controlsOnly && !u.controls.includes("Stasis") && u.kind === "twitch" &&
        (existed
          ? !!u.hidden !== !!existed.hidden
          : u.hidden && tick <= (u.deployStart ?? 0) + 1)
      ) {
        const name = u.hidden ? "twitch/stealth_enter" : "twitch/stealth_exit";
        this.place("stealth/" + u.id, name, Math.floor(tick), 0.4, u, u.facing, frame);
      }
      if (
        !existed ||
        existed.kind !== u.kind ||
        visibleSkill(existed) !== visibleSkill(u)
      ) {
        if (!controlsOnly) this.warmUnit(u.kind, visibleSkill(u));
      }
      const attach = (
        name: string,
        start: number,
        scale = 0.4,
        loop = true,
        height = 0,
        bone?: string,
        generation = "",
      ) => {
        bone ??= unitEffectSockets[name];
        const node = bone ? socket?.(u.id, bone) : undefined;
        if (bone && !node) return;
        const entry = this.place(
          "unit/" + u.id + "/" + name + (bone ? "/" + bone : "") + generation,
          name,
          start,
          scale,
          u,
          u.facing,
          frame,
          height + (anchor(u.id)?.y ?? 0),
          loop,
          true,
        );
        if (entry) {
          entry.owner = u.id;
          entry.attachment = cardAttachments[u.kind]?.[name];
          if (!loop) entry.actionOwner = u.id;
          entry.liveSize = true;
          if (node) {
            node.getWorldPosition(entry.position);
            // World-aligned attachments take the socket position, never the pose's tilt.
            if (name === "thorn_spitter/buff" || name === "voidfish_ranged/regeneration")
              entry.rotation.setFromAxisAngle(up, this.seat ? Math.PI : 0);
            else node.getWorldQuaternion(entry.rotation);
          }
        }
        return entry;
      };
      const granted = (card: string, name: string, start: number, scale = 0.4) => {
        const entry = attach(name, start, scale);
        if (entry) entry.attachment = cardAttachments[card]?.[name];
        return entry;
      };
      const since = (name: string, bone = unitEffectSockets[name]) =>
        this.instances.get(
          "unit/" + u.id + "/" + name + (bone ? "/" + bone : ""),
        )?.start ?? Math.floor(tick);
      const stasis = u.controls.includes("Stasis");
      for (const control of stasis ? ["Stasis"] : u.controls) {
        const sys = controlEffects[control];
        if (!sys) continue;
        const start = u.visual?.controlStarts?.[control];
        attach(sys, start ?? since(sys), 0.25, true,
          control === "Silence" ? 2 * u.radius : 0);
      }
      // World areas, missiles and committed impacts are rendered outside this pass.
      if (stasis || controlsOnly) continue;
      if (u.kind === "sun_disc") {
        const born = u.deployStart ?? 0, ready = u.readyTick ?? born;
        const scale = artScales.sun_disc * 40;
        // The GLB's 4.967 s Spawn is compressed into the host deployment window.
        // SpawnIn starts emitting after one source second and has its own dust tail.
        const elapsed = tick - born;
        const age = ready > born ? elapsed * (149 / 30) / (ready - born) : elapsed / 20;
        if (age >= 0 && age < systems["sun_disc/spawn"].duration) {
          const dust = attach("sun_disc/spawn", born, scale);
          if (dust) dust.sampleAge = age;
        }
        if (tick >= ready && tick - ready < systems["sun_disc/ready"].duration * 20)
          attach("sun_disc/ready", ready, scale);
        const attack = u.attack;
        if (attack && tick >= attack.start && tick - attack.start < systems["sun_disc/cast"].duration * 20)
          attach("sun_disc/cast", attack.start, scale);
      }
      const fishStart = voidfishBirthStart(u, tick);
      if (fishStart !== undefined) {
        const root = model?.(u.id);
        const nativeModel = root?.getObjectByName(voidfishBirth.modelNode);
        if (nativeModel && root) {
          const egg = attach(voidfishBirth.system, fishStart, 1);
          if (egg) {
            // Preserve authored node transforms, including nonuniform scale and local offsets.
            nativeModel.updateWorldMatrix(true, false);
            nativeModel.matrixWorld.decompose(egg.position, egg.rotation, egg.axes ??= new Vector3());
            const growth = unitBodies.get(u.id)?.growth ?? 1;
            if (growth !== 1) {
              egg.axes.divideScalar(growth);
              egg.position.sub(root.position).divideScalar(growth);
              egg.position.add(pointAt(u, "baseOrigin", this.delta));
            }
            egg.moving = false;
          }
        }
      }
      if (u.visual?.skillBuffStart != null) {
        const aura = baronMount(u.kind, u.team);
        if (aura) {
          const buffStart = u.visual.skillBuffStart;
          const auraEffect = attach(aura.system, buffStart, aura.scale, true, 0, aura.bone);
          if (auraEffect) auraEffect.onlyLayers = aura.onlyLayers;
          if (u.kind === "siege_minion") {
            const attack = u.attack;
            if (u.activity === "Windup" && attack && !attack.released &&
                tick >= attack.start && tick >= buffStart && tick < attack.release) {
              const start = Math.max(attack.start, buffStart);
              const cast = attach(siegeCharge.cast, start, aura.scale, true, 0, aura.bone);
              if (cast) cast.sampleAge = siegeCharge.collapseSeconds * windupProgress(attack, attack.release, tick);
            }
          }
        }
      }
      if (u.kind === "inhibitor") {
        const profile = profileFor(u)!;
        attach(u.team === 0 ? "inhibitor/blue_idle" : "inhibitor/idle", u.deployStart ?? 0,
          effectBody(profile.asset, 0, profile.scale).nativeScale!, true, 0, "Root");
      }
      if (u.kind === "princess_tower") {
        const profile = profileFor(u)!;
        attach(u.team === 0 ? "turret/blue_idle" : "turret/red_idle", 0,
          effectBody(profile.asset, 0, profile.scale).nativeScale!, true, 0, "joint2");
      }
      if (u.kind === "nexus") {
        const profile = profileFor(u)!;
        const born = profile.intro!.ticks;
        if (tick >= born) this.place("nexus-idle/" + u.id, u.team === 0 ? "nexus/idle" : "nexus/red_idle", born,
          effectBody(profile.asset, 0, profile.scale).nativeScale!, u, this.facing(u.team), frame, groundElevation(profile), true);
      }
      const idles = skinIdleEffects(u.kind);
      // The teeth are hidden with the fish until its egg opens.
      if (idles && (fishStart === undefined || tick - fishStart >= voidfishBirth.revealSeconds * 20)) {
        for (const [index, binding] of idles.entries()) {
          const target = binding.targetBone && socket?.(u.id, binding.targetBone);
          if (binding.targetBone && !target) continue;
          const item = attach(binding.system, u.deployStart ?? 0, worldPerParticleUnit, true, 0, binding.bone, "/" + index);
          if (item && target) {
            const delta = target.getWorldPosition(this.delta).sub(item.position);
            item.beamWorldLength = delta.length();
            if (delta.lengthSq()) item.rotation.setFromRotationMatrix(this.aim.lookAt(delta, this.zero, up));
          }
        }
      }
      const pose = playing?.(u.id);
      const clip = pose?.clip && animationClipEffects(pose.profileAsset ?? u.kind, pose.clip);
      // The gate's single child plays VoidSpawn_Spawn (34 frames at 30 fps).
      // Chest dust follows the jump; the splat samples its overhead XZ once at frame 18.
      if (u.kind === "void_spawn_single" && u.deployStart !== undefined && u.readyTick !== undefined) {
        const born = u.deployStart, ready = u.readyTick;
        const duration = 34 / 30;
        const age = pose?.clip === "VoidSpawn_Spawn_anm" && pose.time !== undefined
          ? pose.time : duration + (tick - ready) / 20;
        if (age >= 0 && age < duration + 0.4 && (u.visual?.poseStop ?? -1) < born) {
          const trail = attach("void_spawn/trail", born, 0.6, true, 0, "Thorax");
          if (trail) {
            trail.cutoff = duration;
            trail.sampleAge = age;
          }
        }
        const splatTick = born + (ready - born) * 18 / 34;
        const splatKey = "spawn-splat/" + u.id;
        const birth = u.visual?.voidBirthOrigin ?? (tick < ready ? u : undefined);
        if (birth && age >= 0.6 && age < 2.8 && !this.instances.has(splatKey) && (u.visual?.poseStop ?? -1) < born) {
          // VoidSpawn_Spawn frame 18, C_Buffbone_Glb_Overhead_Loc in the
          // exported body measures (0, 1.68046882, 0.253710948) in model space.
          // A seek after the child turned or walked still needs the entrance pose.
          const facing = this.facing(u.team);
          const landing = { x: birth.x, y: birth.y + facing.y * 0.253710948 * profileFor(u)!.scale };
          const splat = this.place(splatKey, "void_spawn/spawn", splatTick, 0.6, landing, facing, frame, 0.6);
          if (splat) {
            splat.sizeOwner = u.id;
            splat.stop = ready + (2.8 - duration) * 20;
            splat.actionOwner = u.id;
          }
        }
      }
      if (clip && pose?.time !== undefined) {
        for (const [index, mark] of clip.events.entries()) {
          if (mark.detach) continue; // Replayed from the transform captured on the host.
          const elapsed = pose.time - (mark.frame ?? 0) / clip.fps;
          if (elapsed < 0 || (mark.endFrame !== undefined && pose.time >= mark.endFrame / clip.fps)) continue;
          const cycle = mark.loop ? "/" + (pose.cycle ?? 0) : "";
          const generation = "/" + (pose.motionKey ?? u.attack?.start ?? u.castStart) + "/" + pose.clip + cycle + "/" + index;
          const key = "unit/" + u.id + "/" + mark.system + (mark.bone ? "/" + mark.bone : "") + generation;
          const old = this.instances.get(key);
          const born = old?.start ?? tick - elapsed * 20;
          const entry = attach(mark.system, born, worldPerParticleUnit, true, 0, mark.bone, generation);
          if (!entry) continue;
          entry.seen = true;
          entry.sampleAge = mark.scaleTime ? elapsed : (tick - born) / 20;
          // The last sword overlay particle stays skinned while its life curve finishes.
          if (mark.system === "aatrox/passive_sheathe") entry.lingerAtRest = true;
          entry.animation = { lastTick: tick, finish: !!mark.finish };
        }
      }

      if (u.kind === "gnar" && u.visual?.formStart !== undefined) {
        const start = u.visual.formStart;
        if (u.alternateForm) {
          attach("gnar/grow", start, gnarMegaScale, false);
          attach("gnar/transform", start, gnarMegaScale, false);
        } else {
          attach("gnar/revert", start, gnarMiniScale, false);
        }
      }
      if (u.kind === "aatrox" && u.visual?.deathbringerReady)
        attach("aatrox/passive_ready", since("aatrox/passive_ready"));
      const excited = u.visual?.structureHaste;
      if (u.kind === "jinx" && excited && tick >= excited[0] && tick < excited[1]) {
        // Streaks already emits at native Y 100..200, Z 80 relative to the unit.
        const emissionStart = Math.max(excited[0], u.visual?.stasisExit ?? 0);
        const streaks = attach(jinxPassive.streaks, excited[0], jinxParticleScale, true, 0, undefined, "/" + emissionStart);
        if (streaks) {
          streaks.emissionFrom = (emissionStart - excited[0]) / 20;
          pointAt(u, "modelBase", streaks.position);
        }
        const center = socket?.(u.id, jinxPassive.socket);
        if (center) this.jinxHasteFlashes(u, frame, tick, excited, center);
      }
      if (u.visual?.lifestealStart != null)
        attach("pix/siphon", u.visual.lifestealStart, 0.4, true, 0, "spine");
      const start = u.visual?.regenerationStart, until = u.visual?.regenerationUntil;
      if (start !== undefined && until !== undefined && u.hp > 0 && tick >= start && tick < until) {
        const age = (tick - start) / 20;
        const name = "voidfish_ranged/regeneration";
        if (age < impactSeconds) {
          attach(name, start, artScales.voidfish_ranged * 40);
        } else {
          const node = socket?.(u.id, unitEffectSockets[name]);
          if (node) {
            let item = this.regeneration.get(u.id);
            if (!item) {
              item = { start, lights: new VoidRegeneration() };
              item.lights.root.rotation.y = this.seat * Math.PI;
              this.root.add(item.lights.root);
              this.regeneration.set(u.id, item);
            }
            item.start = start;
            const { lights } = item;
            node.getWorldPosition(lights.root.position);
            const height = unitBodies.get(u.id)?.height ?? estimatedBodyHeight(u.radius);
            particles += lights.sample(age, (until - start) / 20, height);
            if (lights.drawn) instances++;
          }
        }
      }
      if (u.visual?.sandWardUntil && tick < u.visual.sandWardUntil)
        attach("azir/shield", Math.min(since("azir/shield", "Root"), u.visual.sandWardUntil - 40), 0.4, true, 0, "Root");
      const haste = u.visual?.formHaste;
      if (u.kind === "aatrox" && haste && tick >= haste[0] && tick < haste[1]) {
        attach("aatrox/empowered", haste[0]);
      }
      if (u.kind === "aatrox" && u.attack && tick >= u.attack.start && tick < u.attack.end) {
        const motion = playing?.(u.id);
        const event = motion?.clip && aatroxSwingEvents[motion.clip];
        if (event && motion.time !== undefined && motion.time >= event.time) {
          const trail = attach(event.system, u.attack.start, 0.4, true, 0, "C_Buffbone_GLB_Layout_Loc");
          if (trail) trail.sampleAge = motion.time - event.time;
        }
      }
      if (u.visual?.solarAegis) {
        const [start, caster] = u.visual.solarAegis;
        const age = (tick - start) / 20;
        const shell = granted("sun_disc", "sun_disc/shield", start);
        // 3190 ShieldDuration is 2.5 s. Stretch the single envelope, without retriggering it.
        if (shell) shell.sampleAge = age * 2.5 / sun_disc.active_skills[0].shield_duration;
        const beam = u.team === this.seat ? "sun_disc/beam_ally" : "sun_disc/beam_enemy";
        const source = units.get(caster);
        if (source && age >= 0 && age < systems[beam].duration) {
          const link = this.place("solar-beam/" + u.id, beam, start, worldPerParticleUnit,
            source, source.facing, frame, 0, true, true);
          if (link) {
            link.beamFrom = caster;
            link.beamTo = u.id;
          }
        }
      }
      if (u.visual?.lightningShieldStart != null) {
        const shield = granted("medium_lightning", "medium_lightning/shield", u.visual.lightningShieldStart);
        if (shield && shield.fitRadius !== u.radius) {
          shield.fitRadius = u.radius;
          shield.dimensions = undefined;
        }
      }
      if (u.visual?.poolShield)
        granted(
          "pool_of_reflection", "pool_of_reflection/shield",
          u.visual.poolShieldStart ?? since("pool_of_reflection/shield"),
          0.5,
        );
      else if (existed?.visual?.poolShield && !frame.impactTails?.some(e =>
        e.fact.kind === "poolShieldBreak" && e.fact.data === u.id && e.tick > (existed.visual?.poolShieldStart ?? 0)))
        this.poolBreak(u, frame.tick, frame);
      const tide = u.visual?.tidalHaste;
      if (tide && tick >= tide[0] && tick < tide[1] && u.hp > 0)
        granted("tidal_wave", "tidal_wave/haste", tide[0]);
      if (u.visual?.sunlightUntil)
        granted("solar_flare", "solar_flare/mark", u.visual.sunlightUntil - 50);
      if (u.visual?.explosiveShield)
        attach("sion_w/Shield", since("sion_w/Shield"));
      if (
        u.kind === "malphite" &&
        u.visual?.deploymentShield &&
        tick - (u.deployStart ?? 0) <= 80
      )
        attach("malphite/shield", u.deployStart ?? 0);
      if (u.visual?.sanctuary) {
        const [center, radius, until] = u.visual.sanctuary;
        this.place(
          "mist/" + u.id,
          "gwen_tristana/mist",
          until - 80,
          radius / nativeAreaRadius.gwenMist,
          center,
          this.facing(u.team),
          frame,
          0,
          true,
        );
      }
      if (u.kind === "ekko") {
        const root = model?.(u.id);
        if (root) this.rewind(u, frame, tick, root, unitBodies.get(u.id), socket);
      }
      if (u.kind === "jayce") {
        const hammer = !!u.alternateForm;
        if (u.visual?.firstReady) {
          const name = hammer ? "jayce/ready_m" : "jayce/ready_r";
          for (const bone of jayceEffectSockets[name])
            attach(name, since(name, bone), 0.4, true, 0, bone);
        }
        const swap = u.visual?.weaponSwapStart ?? u.visual?.formStart;
        const stance = hammer ? ["jayce/stance_m"] as const : ["jayce/stance_r", "jayce/stance_hammer"] as const;
        for (const name of stance) {
          const bone = jayceEffectSockets[name][0];
          const start = u.visual?.weaponStanceStart ?? swap ?? since(name, bone);
          attach(name, start, 0.4, true, 0, bone);
        }
        if (swap !== undefined && tick >= swap && tick < swap + 20) {
          const flash = attach(hammer ? "jayce/swap_m" : "jayce/swap_r", swap, 0.4, false);
          if (flash) {
            flash.rotation.identity();
            flash.sizeOwner = u.id;
            flash.stop = swap + 20;
          }
        }
      }
      if (
        (u.kind === "fiddlesticks" || u.kind === "scarecrow") &&
        u.visual?.drainTargets?.length
      )
        attach("fiddlesticks/channel", u.visual.action?.[1] ?? u.since, 0.4);
      if (u.kind === "samira" && u.visual?.full)
        attach("samira/ready", since("samira/ready"), 0.408);
      if (u.kind === "ziggs" && u.visual?.empowered) {
        const key = "unit/" + u.id + "/ziggs/passive/Bomb";
        const start = this.instances.get(key)?.start ?? Math.floor(tick);
        attach("ziggs/passive", start, 0.56, true, 0, "Bomb");
      }
      if (u.kind === "sett") {
        if (u.visual?.full) attach("sett/full_body", since("sett/full_body"));
        if (
          u.skill === "sett.haymaker" &&
          tick >= u.castStart &&
          tick < u.impactTick
        ) {
          const warning = attach("sett/warning", u.castStart, haymakerScale);
          if (warning)
            warning.position.add(
              this.delta
                .set(0, 0, u.radius - haymakerNearEdge * haymakerScale)
                .applyQuaternion(warning.rotation),
            );
          if (u.visual?.strong) attach("sett/cast_body", u.castStart);
        }
      }
      if (u.kind === "demacian_standard") {
        const start = u.deployStart ?? 0,
          land = start + 10;
        if (tick < land)
          attach(
            u.team ? "demacian_standard/fall_red" : "demacian_standard/fall",
            start,
          );
        else {
          attach("demacian_standard/flag", land, 0.4, true, 0, "root");
          if (tick < land + 23) {
            const impact = attach("demacian_standard/landing", land);
            if (impact) impact.liveSize = false;
          }
        }
        if (u.visual?.goldenAegisStart != null)
          attach("demacian_standard/shield", u.visual.goldenAegisStart);
      }
      if (u.kind === "azir" && u.attack) {
        const start = u.attack.start + 20 / 30;
        if (tick >= start && tick < start + 16)
          attach(
            "azir/cast" + (((u.attack.segment ?? 0) % 2) + 1),
            start,
            0.44,
            true,
            0,
            "Weapon",
          );
      }
      if (
        u.kind === "hecarim" &&
        u.attack &&
        !u.visual?.action?.[0]?.startsWith("charge")
      ) {
        for (const n of ["hecarim/qcas", "hecarim/qbuf"]) {
          const q = attach(
            n,
            u.attack.start,
            ruleEffectScale[n],
            true,
            0,
          );
          if (q) {
            q.position.y =
              socket?.(u.id, "root")?.getWorldPosition(this.delta).y ?? 42;
            q.sampleAge =
              ((tick - u.attack.start) * 0.96774149) /
              Math.max(1, u.attack.end - u.attack.start);
          }
        }
      }
      if ((u.kind === "olaf" || u.kind === "olaf_single") && u.visual?.buff) {
        const base = u.visual.immune ? "olaf/r_buf" : "olaf/buf_blood";
        const start = since(base);
        attach(base, start, 0.34);
        if (u.visual.immune) attach("olaf/r_cas", start, 0.34);
        else if ((u.shield ?? 0) > 0) attach("olaf/shield", start, 0.255);
        for (const side of ["R", "L"]) {
          const hand = side + "_BUFFBONE_GLB_HAND_LOC";
          if (u.visual.immune)
            attach("olaf/r_buff_weap", start, 0.34, true, 0, hand);
          else {
            attach("olaf/cas", start, 0.204, true, 0, hand);
            attach("olaf/buf_glow", start, 0.17, true, 0, side + "_weapon");
          }
        }
      }
      if (u.visual?.fieldUntil)
        attach("jayce/field", u.visual.fieldUntil - jayceSkillTicks, ruleEffectScale["jayce/field"]);
      const chargeEnd = u.visual?.hyperChargeUntil;
      if (u.kind === "jayce" && u.visual?.buff) {
        for (const bone of jayceEffectSockets["jayce/w_ready2"]) {
          const start = chargeEnd ? chargeEnd - jayceSkillTicks : since("jayce/w_ready2", bone);
          attach("jayce/w_ready2", start, 0.4, true, 0, bone);
        }
      }
      if (u.kind === "tibbers" && u.visual?.burningAura) {
        for (const [name, bones] of Object.entries(bearFireBones))
          for (const bone of bones)
            attach(name, u.deployStart ?? 0, ruleEffectScale[name] ?? worldPerParticleUnit, true, 0, bone);
      }
      if (u.kind === "kassadin")
        attach(
          "kassadin/idle_blade",
          u.deployStart ?? 0,
          0.4,
          true,
          0,
          "BUFFBONE_GLB_WEAPON_1",
        );
      if (u.kind === "missfortune") {
        if (u.visual?.buff)
          attach("missfortune_w/trail", since("missfortune_w/trail"), 0.56);
        for (const [side, bone] of Object.entries(strutBones)) {
          if (u.visual?.buff)
            attach(
              "missfortune_w/" + side,
              since("missfortune_w/trail"),
              0.56,
              true,
              0,
              bone,
            );
          else if (existed?.visual?.buff)
            attach(
              "missfortune_w/end_" + side,
              Math.floor(tick),
              0.56,
              false,
              0,
              bone,
            );
        }
      }
      if (
        u.kind === "soul_tentacle" &&
        u.attack &&
        tick >= u.attack.start &&
        tick < u.attack.end
      ) {
        const slam = tick >= u.attack.release,
          ally = u.team === this.seat;
        const system = slam
          ? "slam"
          : ally
            ? "indicator_blue"
            : "indicator_red";
        const halfLength = slam ? 517.5 : ally ? 506 : 540.5;
        const entry = attach(
          "soul_tentacle/" + system,
          slam ? u.attack.release : u.attack.start,
        );
        if (entry) {
          const z = soul_tentacle.fixed_attack_length / (2 * halfLength);
          (entry.axes ??= new Vector3()).set(
            soul_tentacle.fixed_attack_width / (slam ? 500 : ally ? 240 : 280),
            0.4,
            z,
          );
          entry.position.add(
            this.delta
              .set(0, 0, (halfLength - (slam ? 430 : 460)) * z)
              .applyQuaternion(entry.rotation),
          );
        }
      }
      if (u.kind === "reksai" || u.kind === "enraged_reksai") {
        const nestSpawn = u.kind === "enraged_reksai";
        if (nestSpawn) {
          for (const hand of ["L_Buffbone_Glb_Hand_Loc", "R_Buffbone_Glb_Hand_Loc"])
            attach("reksai/buff", u.deployStart ?? 0, 0.32, true, 0, hand);
        }
        if (u.attack && (nestSpawn || u.attack.empowered)) {
          const second = (u.attack.segment ?? 0) % (nestSpawn ? 2 : 3) === 1;
          const swipe = attach(
            second ? "reksai/swipe_second" : "reksai/swipe",
            u.attack.start,
          );
          if (swipe)
            swipe.sampleAge =
              (2 * (tick - u.attack.start)) /
              Math.max(1, u.attack.end - u.attack.start);
        }
      }
      if (u.activity === "Channeling" || u.visual?.action?.[0] === "channel") {
        const targets = u.visual?.drainTargets?.length
          ? u.visual.drainTargets
          : u.target == null
            ? []
            : [u.target];
        const system = channelSystems[u.kind];
        for (const id of targets) {
          const target = units.get(id);
          if (!target || !system) continue;
          const key = "tether/" + u.id + "/" + id;
          const item = this.place(
            key,
            system,
            this.instances.get(key)?.start ?? u.since,
            u.kind === "aurelionsol" ? 0.24 : 0.4,
            u,
            u.facing,
            frame,
            u.radius,
            true,
            true,
          );
          if (!item) continue;
          const chest = socket?.(u.id, "Chest"),
            head = socket?.(u.id, "head");
          const start =
            system === "fiddlesticks/tether" && chest
              ? chest.getWorldPosition(new Vector3())
              : system === "malzahar/grasp" && head
                ? head.localToWorld(new Vector3(0, 5, 10))
                : anchor(u.id, true);
          if (start) item.position.copy(start);
          const end = pointAt(target, "center", new Vector3());
          if (u.kind === "aurelionsol") {
            const hit = this.placeHit(id,
              "channel-end/" + u.id + "/" + id,
              "aurelionsol_q/end",
              item.start,
              0.24,
              target,
              u.facing,
              frame,
              0,
              true,
              true,
            );
            if (hit) {
              hit.position.copy(end);
              hit.sizeOwner = id;
            }
          }
          const direction = end.sub(item.position);
          item.beamWorldLength = direction.length();
          if (direction.lengthSq() > 0)
            item.rotation.setFromRotationMatrix(
              this.aim.lookAt(direction, this.zero, up),
            );
        }
      }
      for (const name of ambientEffects[u.kind] ?? []) {
        const start = u.deployStart ?? 0;
        if (name === "void_gate/idle" && tick < (u.readyTick ?? start))
          continue;
        const item = attach(
          name,
          name === "void_gate/idle" ? (u.readyTick ?? start) : start,
        );
        if (item && name === "pillar_of_ice/pillar")
          item.fieldRadius = u.visual?.slowFieldRadius ?? pillar_of_ice.debuff_aura_radius;
      }
      if (u.visual?.auraStart != null && u.kind === "sona")
        attach("sona/heal_self", u.visual.auraStart);
      if (u.visual?.buff && buffEffects[u.kind]) {
        const sys = buffEffects[u.kind];
        if (sys === "thorn_spitter/buff" || sys === "soul_tentacle/activation" || sys === "aftershock/native/Buff") {
          if (u.visual.skillBuffStart != null) attach(sys, u.visual.skillBuffStart);
        } else if (sys === "reksai/buff") {
          for (const hand of [
            "L_Buffbone_Glb_Hand_Loc",
            "R_Buffbone_Glb_Hand_Loc",
          ])
            attach(sys, since(sys, hand), 0.32, true, 0, hand);
        } else attach(sys, since(sys));
      }
      if (u.kind === "evolution_turret" && u.castStart > 0 &&
          tick >= u.castStart && tick < u.castStart + 40 && visibleSkill(u) === "evolution_turret.hextech-repair") {
        const repair = attach("evolution_turret/spawn", u.castStart, 0.88, false, 0, undefined, "/repair");
        if (repair) {
          repair.stop = u.castStart + 40;
          repair.sampleAge = (tick - u.castStart) / 20;
        }
      }
      const castingSkill = u.skill ?? (u.kind === "gnar" ? visibleSkill(u) : undefined);
      if (castingSkill && tick >= u.castStart && tick < u.castEnd)
        for (const b of castBindings(castingSkill, u.kind))
          if (!(b.system === buffEffects[u.kind] && u.visual?.buff))
            attach(b.system, u.castStart, b.scale, castingSkill !== "gnar.rage-burst");
    }
    for (const s of frame.shots) {
      if (s.sourceKind === "evolution_turret") {
        const target = units.get(s.target);
        if (!target) continue;
        const sign = this.seat ? -1 : 1;
        const targetPoint = pointAt(target, "center", new Vector3());
        const pos = s.contact?.from ?? s.position;
        const distance = Math.hypot(pos.x - s.origin.x, pos.y - s.origin.y);
        const remaining = Math.hypot(target.x - pos.x, target.y - pos.y);
        const age = Math.max(0, (s.contact?.tick ?? tick) - s.born);
        const travelFraction = Math.min(distance, age * evolutionRules.projectile_speed / 20) / Math.max(1, distance + remaining);
        const progress = travelFraction + (1 - travelFraction) * (s.contact?.fraction ?? 0);
        // Both original attacks have this Rocket transform at 12.775/30 s.
        const facing = s.releaseFacing ?? units.get(s.owner)?.facing ?? this.facing(s.team);
        const right = -0.26374914, forward = 5.31622120;
        const sceneScale = profileFor({kind: s.sourceKind, team: s.team})!.scale;
        const origin = launches.get(s.id)?.world ?? this.point.set(
          sign * (s.origin.x - frame.map.width / 2 + (forward*facing.x + right*facing.y) * sceneScale),
          60.62328922 * sceneScale,
          sign * (s.origin.y - frame.map.height / 2 + (forward*facing.y - right*facing.x) * sceneScale));
        (this.comets ??= new EvolutionComets(this.root)).show(s.id, origin, targetPoint, progress, s.born, tick);
        this.shots.add(s.id);
        continue;
      }
      const b = missile(s);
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
            : (source?.facing ?? this.facing(s.team)));
      const key = "shot/" + s.id,
        // The charged beam follows its authored level, free-flight axis.
        // Only the turret's homing basic shot starts at the animated muzzle.
        launch = s.sourceKind === "apex_turret" && s.volley ? undefined : launches.get(s.id);
      const height =
        launch?.world.y ??
        this.instances.get(key)?.muzzle?.y ??
        (source?.air ? pointAt(source, "center", this.delta).y : baseHeight[s.sourceKind]) ?? 32;
      const item = this.place(
        key,
        b.system,
        s.bounce
          ? this.instances.get(key)?.name === b.system
            ? this.instances.get(key)!.start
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
      const sign = this.seat ? -1 : 1;
      const homing = !!target && !s.direction;
      if (item.muzzle && !homing && s.sourceKind !== "ashe") {
        const remain =
          s.sourceKind === "sona" && s.volley
            ? 1
            : Math.max(0, 1 - (tick - s.born) / 2);
        item.position.x +=
          (item.muzzle.x - sign * (s.origin.x - frame.map.width / 2)) * remain;
        item.position.z +=
          (item.muzzle.z - sign * (s.origin.y - frame.map.height / 2)) * remain;
      }

      if (homing) {
        item.homing = true;
        const targetPoint = pointAt(target, "center", new Vector3());
        homingPosition(s, target, targetPoint, item.muzzle, height, tick, frame.map, this.seat, item.position);
        const facing = targetPoint.sub(item.position);
        if (facing.lengthSq() > 0) {
          facing.normalize();
          const flat = Math.hypot(facing.x, facing.z);
          item.rotation
            .setFromAxisAngle(up, Math.atan2(facing.x, facing.z))
            .multiply(
              new Quaternion().setFromAxisAngle(
                new Vector3(1, 0, 0),
                -Math.atan2(facing.y, flat),
              ),
            );
          if (!zForwardShots.has(s.sourceKind))
            item.rotation.multiply(missileOrientation);
        }
      }
      // A newly published shot has already advanced one simulation step.
      if (!homing && (s.sourceKind === "ashe" || s.sourceKind === "jinx") && item.muzzle)
        item.position.lerp(item.muzzle, Math.max(0, 1 - (tick - s.born) / 2));
      if (this.tracks.has(b.system)) this.shots.add(s.id);
    }
    for (const w of frame.waves ?? []) {
      const p = {
        x: w.origin.x + w.direction.x * w.travel,
        y: w.origin.y + w.direction.y * w.travel,
      };
      this.place(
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
    }
    for (const a of frame.areas) {
      const stellar = a.source_kind === "aurelionsol";
      const radius = Object.values(a.shape)[0]?.radius ?? 80;
      const born = a.born ?? 0;
      if (a.source_kind === "malzahar" && a.effect === "channel") {
        const allied = (a.team === "Red" ? 1 : 0) === this.seat;
        this.place("area/" + a.id, allied ? "malzahar/grasp_zone" : "malzahar/grasp_zone_red", born, radius / nativeAreaRadius.malzaharZone,
          a.position, a.direction, frame, 1.2, true);
        this.areas.add(a.id);
        continue;
      }
      const shrine =
        a.source_kind === "scuttle_crab" ||
        a.source_kind === "void_scuttle_crab";
      const voidShrine = a.source_kind === "void_scuttle_crab";
      const ally = (a.team === "Red" ? 1 : 0) === this.seat;
      const name = stellar
        ? "aurelionsol_r/" +
          (a.phase === "wave" ? "wave" : a.enhanced ? "strong_tell" : ally ? "tell" : "tell_enemy")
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
        this.place(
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
          const age = (radius * 2.8) / 1500;
          start = (a.next_tick ?? Math.floor(tick) + 1) - Math.round(age * 20);
          scale = radius / (30.553667 * (14.977777 + 61.333333 * age));
        }
      } else {
        scale = radius / nativeAreaRadius.aniviaStorm;
      }
      const item = this.place(
        "area/" + a.id,
        name,
        start,
        scale,
        a.position,
        a.direction,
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
        const falling = this.place(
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
        this.warm(
          a.enhanced ? "aurelionsol_r/strong_impact" : "aurelionsol_r/impact",
        );
      }
      if (item && this.tracks.has(name)) this.areas.add(a.id);
    }
    const showSlowRain = (u: Unit | undefined) => u?.visual?.attackSlow && u.hp > 0 &&
      !u.controls.includes("Stasis") && (u.deployStart ?? 0) <= tick;
    for (const u of frame.units) {
      if (!showSlowRain(u)) continue;
      let item = this.slowRain.get(u.id);
      if (!item) {
        const rain = new BodyGlyphs(slowRainCount, slowArrowShader);
        rain.root.rotation.y = this.seat * Math.PI;
        this.root.add(rain.root);
        item = { start: tick, rain };
        this.slowRain.set(u.id, item);
      }
      const { rain } = item;
      const height = unitBodies.get(u.id)?.height ?? estimatedBodyHeight(u.radius);
      pointAt(u, "modelBase", rain.root.position);
      rain.root.position.y += height * .5;
      if (rain.root.scale.x !== height) rain.root.scale.setScalar(height);
      sampleSlowRain(u.id, tick, (i, x, y, z, alpha) => rain.set(i, x, y, z, slowArrowSize, alpha));
      particles += rain.update();
      instances++;
    }
    for (const [id, { lights }] of this.regeneration) {
      if (lights.root.visible) continue;
      lights.dispose();
      this.regeneration.delete(id);
    }
    for (const [id, { rain }] of this.slowRain) {
      if (showSlowRain(units.get(id))) continue;
      rain.dispose();
      this.slowRain.delete(id);
    }
    for (const [id, { start, pulse }] of this.restoration) {
      const u = units.get(id), age = (tick - start) / 20;
      if (!u || u.hp <= 0 || age >= restorationDuration) {
        pulse.dispose();
        this.restoration.delete(id);
        continue;
      }
      pointAt(u, "modelBase", pulse.root.position);
      const height = unitBodies.get(id)?.height ?? estimatedBodyHeight(u.radius);
      const scale = height / (referenceHeight * worldPerParticleUnit);
      if (pulse.root.scale.x !== scale) pulse.root.scale.setScalar(scale);
      const drawn = pulse.sample(age);
      particles += drawn;
      instances += drawn;
    }
    for (const [key, item] of this.instances) {
      const info = systems[item.name],
        duration = info.duration;
      let age = Math.max(0, (tick - item.start) / 20);
      if (item.animation && item.sampleAge !== undefined) {
        if (!item.seen && item.animation.finish) {
          item.cutoff ??= item.sampleAge;
          item.sampleAge += Math.max(0, tick - item.animation.lastTick) / 20;
          item.animation.lastTick = tick;
        }
        age = item.sampleAge;
      }
      if (!item.seen && item.name === jinxPassive.streaks && item.cutoff === undefined) {
        const unit = item.owner === undefined ? undefined : units.get(item.owner);
        if (unit) item.cutoff = Math.max(0, ((unit.visual?.controlStarts?.Stasis ?? tick) - item.start) / 20);
      }
      if (
        !item.seen &&
        item.persistent &&
        item.shot &&
        item.cutoff === undefined
      )
        item.cutoff = age;
      if (
        item.name === "void_gate/spawn" &&
        item.owner !== undefined &&
        item.cutoff === undefined
      ) {
        const until = units.get(item.owner)?.readyTick;
        if (until !== undefined && tick >= until)
          item.cutoff = Math.max(0, (until - item.start) / 20);
      }
      const expired =
        item.cutoff !== undefined
          ? age >= (item.animation ? duration : Math.min(
              item.name === jinxPassive.streaks ? Infinity : duration,
              item.cutoff + emissionTail(item.name),
            ))
          : item.persistent
            ? !item.seen
            : age > duration;
      if (
        expired ||
        (item.actionOwner !== undefined &&
          (!units.has(item.actionOwner) || (units.get(item.actionOwner)?.visual?.poseStop ?? -1) >= item.start)) ||
        (item.stop !== undefined &&
          (tick >= item.stop ||
            (item.owner !== undefined && !units.has(item.owner))))
      ) {
        item.actor?.dispose();
        this.instances.delete(key);
        continue;
      }
      const policy = item.sizePolicy;
      if (item.sizeOwner !== undefined && (!item.sizeBody || (item.liveSize && item.seen && resized.has(item.sizeOwner))) &&
          (policy === "body" || policy === "rig" || policy === "baseRig" || policy === "fitted" ||
           policy === "sourceLayers" || policy === "rigLayers" || policy === "targetLayers" || usesNativeBoundSize(item.name) || item.name === "baron/body")) {
        const current = unitBodies.get(item.sizeOwner);
        if (current && current !== item.sizeBody) {
          item.sizeBody = current;
          item.dimensions = undefined;
        }
      }
      if (!item.dimensions || item.calibratedScale !== item.scale) {
        item.dimensions = particleDimensions(policy, item.name, item.scale, item.sizeBody, item.fitRadius);
        item.calibratedScale = item.scale;
      }
      const dimensions = item.dimensions;
      const attachment = item.attachment;
      if (attachment && item.owner !== undefined) {
        const target = units.get(item.owner);
        if (target) {
          pointAt(target, attachment.anchor, item.position);
          item.position.y -= attachment.nativeY * dimensions.scale;
        }
      }
      if (!item.actor) {
        const track = this.tracks.get(item.name);
        if (!track) continue;
        const explosion = item.name === jinxRocket.hit || item.name === jinxRocket.ground;
        if (explosion && !jinxExplosion.every(([, name]) => this.tracks.has(name))) continue;
        item.actor = new ParticleActor(item.name, track, key + "/" + item.start);
        if (item.hitReceiver !== undefined) {
          item.actor.hitReceiver = item.hitReceiver;
          item.actor.hitOcclusion = this.library.hitOcclusion;
        }
        if (item.flight) item.actor.setFlightPath(item.flight);
        this.root.add(item.actor.root);
      }
      if (tick < item.start) {
        item.actor.root.visible = false;
        continue;
      }
      item.actor.root.visible = true;
      if (item.thrust) {
        const sign = this.seat ? -1 : 1,
          f = Math.min(1, (tick - item.start) / 6);
        const p = item.thrust.from,
          d = item.thrust.direction;
        item.thrust.launch ??=
          socket?.(
            item.thrust.caster,
            "Buffbone_Glb_Spear_Loc",
          )?.getWorldPosition(new Vector3()) ?? item.position.clone();
        const end = new Vector3(
          sign * (p.x + d.x * pantheon.active_skills[0].length - frame.map.width / 2),
          item.thrust.launch.y,
          sign * (p.y + d.y * pantheon.active_skills[0].length - frame.map.height / 2),
        );
        item.position.copy(item.thrust.launch).lerp(end, f);
      }
      const a = item.actor;
      const projection = frame.map.projection;
      a.viewDirection.set(0, -projection, -Math.sqrt(1 - projection * projection));
      if (item.followAnchor) {
        const target = units.get(item.followAnchor.id);
        if (target) pointAt(target, item.followAnchor.slot, item.position);
      }
      if (item.followSocket)
        socket?.(item.followSocket.id, item.followSocket.name)?.getWorldPosition(item.position);
      if (item.owner !== undefined && item.name.startsWith("void_gate/")) {
        const node = socket?.(item.owner, "Buffbone_Ground");
        if (node) {
          node.getWorldPosition(item.position);
          node.getWorldQuaternion(item.rotation);
        }
      }
      a.onlyLayers = item.onlyLayers;
      a.enemyTint = !!item.enemyTint;
      a.sources =
        item.ghostSkin ??
        (item.owner === undefined ? undefined : skin(item.owner));
      a.cableStart = item.cableStart;
      a.cableEnd = item.cableEnd;
      a.beamLength = item.beamWorldLength === undefined ? 3410 : item.beamWorldLength / dimensions.scale;
      if (item.beamFrom !== undefined && item.beamTo !== undefined) {
        const from = anchor(item.beamFrom, true),
          target = units.get(item.beamTo);
        if (from) item.position.copy(from);
        if (target) {
          pointAt(target, "center", this.delta).sub(item.position);
          a.beamLength = this.delta.length() / dimensions.scale;
          if (this.delta.lengthSq())
            item.rotation.setFromRotationMatrix(
              this.aim.lookAt(this.delta, this.zero, up),
            );
        }
      }
      a.root.position.copy(item.position);
      a.root.quaternion.copy(item.rotation);
      const tuning = effectTuning[item.name];
      if (item.axes) a.root.scale.copy(item.axes).multiplyScalar(tuning?.scale ?? 1);
      else if (a.root.scale.x !== dimensions.scale) a.root.scale.setScalar(dimensions.scale);
      if (tuning?.offset) a.root.position.add(this.delta.fromArray(tuning.offset)
        .multiply(a.root.scale).applyQuaternion(a.root.quaternion));
      a.boundHeight = dimensions.boundHeight;
      a.lingerAtRest = !!item.lingerAtRest;
      a.innerFraction = item.innerFraction;
      a.fieldRadius = item.fieldRadius;
      a.overlayTime = item.name === "soul_tentacle/avatar" ? age : undefined;
      a.deathAge = item.deathAge === undefined ? undefined : age;
      const phase = item.persistent
        ? effectPhase(item.name, age, duration)
        : age;
      const cycleOffset = item.name === jinxPassive.streaks ? age - phase : 0;
      a.emissionFrom = (item.emissionFrom ?? -Infinity) - cycleOffset;
      // These Skin0 missiles need time to emit. Show the first emitted
      // particles at release, even if a close-range shot lands one tick later.
      const showAtLaunch = item.shot && (item.name === "sun_disc/bolt" || item.name === jinxRocket.flight || item.name === jinxMinigun.flight || item.name === "jayce/bullet");
      const warmup = showAtLaunch ? 1 / 30 : 0;
      a.sample(
        item.sampleAge ?? phase + warmup,
        controlsOnly ? "low" : this.quality,
        item.mutedLayers ?? empty,
        item.moving,
        item.cutoff === undefined ? undefined : item.cutoff - cycleOffset + warmup,
      );
      if (a.drawn && item.hitReceiver !== undefined) this.hitReceivers.set(item.hitReceiver, model?.(item.hitReceiver));
      this.needsBackdrop |= a.inputs;
      particles += a.drawn;
      if (a.drawn) instances++;
    }
    this.trim();
    this.comets?.retain(this.shots);
    this.lastUnits = units;
    Object.assign(this.metrics, { instances, particles });
  }
  trace() {
    const active = [...this.instances]
      .filter(([, i]) => i.actor?.drawn)
      .map(([key, i]) => ({
        key,
        system: i.name,
        ...(i.hitReceiver !== undefined && { hitReceiver: i.hitReceiver }),
        ...(isAatroxFlex(i.name) && { boundSize: i.actor!.boundHeight }),
        start: i.start,
        scale: i.actor!.root.scale.toArray(),
        position: i.actor!.root.position.toArray(),
        orientation: i.rotation.toArray(),
        particles: i.actor!.drawn,
        cutoff: i.cutoff,
      }));
    for (const [id, { start, pulse }] of this.restoration) {
      if (!pulse.root.visible) continue;
      active.push({ key: "heal/" + id, system: restorationSystem, start,
        scale: pulse.root.scale.toArray(), position: pulse.root.position.toArray(),
        orientation: pulse.root.quaternion.toArray(), particles: pulse.drawn, cutoff: undefined });
    }
    for (const [id, { start, lights }] of this.regeneration) {
      if (!lights.root.visible) continue;
      active.push({ key: "regeneration/" + id, system: regenerationSystem, start,
        scale: lights.root.scale.toArray(), position: lights.root.position.toArray(),
        orientation: lights.root.quaternion.toArray(), particles: lights.drawn, cutoff: undefined });
    }
    for (const [id, { start, rain }] of this.slowRain) {
      active.push({ key: "attackSlow/" + id, system: "status/attack_slow", start,
        scale: rain.root.scale.toArray(), position: rain.root.position.toArray(),
        orientation: rain.root.quaternion.toArray(), particles: rain.drawn, cutoff: undefined });
    }
    return active;
  }
  reset(cursor: number) {
    for (const mirror of this.mirrors) mirror.dispose();
    this.mirrors.length = 0;
    for (const { rain } of this.slowRain.values()) rain.dispose();
    this.slowRain.clear();
    for (const { lights } of this.regeneration.values()) lights.dispose();
    this.regeneration.clear();
    for (const { pulse } of this.restoration.values()) pulse.dispose();
    this.restoration.clear();
    this.comets?.dispose();
    this.comets = undefined;
    for (const i of this.instances.values()) i.actor?.dispose();
    this.cursor = cursor;
    this.instances.clear();
    this.lastUnits.clear();
    for (const h of this.histories.values()) h.dispose();
    this.histories.clear();
    this.rocks.retain(new Set());
    this.arrivals.retain(new Set());
    this.spellHistory.clear();
    this.needsBackdrop = 0;
    this.hitReceivers.clear();
    this.shots.clear();
    this.areas.clear();
    this.spells.clear();
    Object.assign(this.metrics, { instances: 0, particles: 0 });
  }
  dispose() {
    this.disposed = true;
    this.reset(0);
    this.backdrop.dispose();
    this.library.dispose();
    this.tracks.clear();
    this.waiting.clear();
  }
}
