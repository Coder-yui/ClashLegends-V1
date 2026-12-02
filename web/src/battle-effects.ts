import { structureStages, structureSystems } from "./structure-effects";
import { aatroxSwingEvents, unitPresentation } from "./unit-presentation";
import { airborneHeight } from "./battle-geometry";
import memberKinds from "./model-members.json";
import { visibleSkill } from "./battle-loadout";
import { evolution_turret as evolutionRules, gnar as gnarRules, jayce as jayceRules, jinx as jinxRules, zap, event_horizon as horizon, medium_lightning as thunder } from "../../content/battle_rules.json";
import { bodyGrowth, effectBody, referenceHeight, rigScaleFactor, worldPerParticleUnit, type EffectBody } from "./effect-size";
import { profileFor } from "./battle-motion";
import {
  effectPhase,
  explosiveCaskScale,
  emissionTail,
  fixedEffectScale,
  nativeAreaRadius,
  voidfishBirth,
  wallopNearEdge, haymakerNearEdge, haymakerScale,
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
import { BaronProjectiles } from "./baron-projectiles";
import { EvolutionComets } from "./evolution-comets";
import { RewindHistory } from "./rewind-history";
import type { EffectPath, Frame, Unit } from "./battle-field";
import type { BattleEvent, Point } from "./presentation";
import { attackImpact, attackImpactSystems, impactAnchor, type HitVariant } from "./attack-impact";
import { animationClipEffects, animationEffectSystems } from "./animation-effects";
import { jinxMinigun, jinxWeapon, jinxRocket, jinxPassive, jinxShotForm, jinxMinigunCast } from "./jinx-effects";
import {
  gnarMiniScale, gnarMegaScale, skillEffects,
  ambientEffects,
  bearFireBones,
  strutBones,
  channelSystems,
  phaseEffects,
  controlEffects,
  impacts,
  volleyImpacts,
  buffEffects,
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
  type RocketExhaust,
  type FlightPath,
  spellFlightPath,
  type Track,
} from "./native-particles";

const shockwaveParent = new Set(["Temp_Mesh1"]);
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
const unitEffectSockets: Record<string, string> = {
  "aatrox/empowered": "C_Buffbone_Glb_Center_Loc",
  "aatrox/passive_ready": "Weapon_Heart",
  "gwen_tristana/rapid": "Buffbone_Glb_Weapon_1",
  "thorn_spitter/buff": "C_Buffbone_Glb_Center_Loc",
};
// These Godot projectile adapters interpolate from the firing socket to the
// target's torso. Free-flight and bouncing shots follow the published path.
const torsoShots = new Set([
  "ranged_minion",
  "siege_minion",
  "princess_tower",
  "sun_disc",
  "apex_turret",
  "voidfish_ranged",
  "voidfish_ranged_single",
  "voidfish_ranged_army",
  "jayce",
  "gnar",
  "jinx",
  "ashe",
  "ivern",
  "jack_in_the_box",
  "thorn_spitter",
  "twisted_fate",
  "sona",
  "graves",
]);
const jayceSkillTicks = jayceRules.active_skills[0].duration * 20;
const chestSockets = [
  "C_Buffbone_Glb_Chest_Loc",
  "Buffbone_Glb_Chest_Loc",
  "Spine2",
  "Chest",
  "Spine1",
  "Spine",
];
const centerSockets = ["C_Buffbone_Glb_Center_Loc", ...chestSockets];
const hitSockets = {
  center: centerSockets,
  chest: chestSockets,
  head: ["C_Buffbone_Glb_Head_Loc", "Head", ...chestSockets],
  root: ["Root"],
};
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
// Opt in body-attached systems. Some effects share the owner's origin while
// describing a gameplay area (for example Sona's healing zone).
const bodySystems = new Set([
  "azir/shield", "belveth/dash", "demacian_standard/shield", "garen/silence",
  "gwen/snip", "janna/heal", "kassadin/vanish", "kayle/blessing", "lulu/growth",
  "malzahar/cast", "morgana/rooted", "olaf/r_buf", "olaf/shield",
  "pool_of_reflection/break", "pool_of_reflection/shield", "reksai/buff",
  "reksai/emerge_cast", "sion_w/Shield", "sivir/shield", "solar_flare/mark",
  "xin_dash/buff",
]);
function bodyAttachment(name: string) {
  return rigScaleFactor[name] !== undefined || bodySystems.has(name);
}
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
// Old battlefield units convert to 40 world units per metre. These scales
// multiply the geometry and curves decoded from the original champion WAD.
const contactScales: Record<string, number> = {
  "hecarim/qtar": 0.2,
  "ivern/slam": 0.48,
  "azir/hit": 0.44,
  "jayce/first_hit_m": 0.38,
  "jayce/first_hit_r": 0.38,
  "blitzcrank/etar": 0.425,
};
export interface Launch {
  exhaust?: Vector3;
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
  rocketExhaust?: RocketExhaust;
  sizeOwner?: number;
  sizeBody?: EffectBody;
  useRigScale?: boolean;
  followSocket?: { id: number; names: readonly string[]; resolved?: string };
  actor?: ParticleActor;
  redFreezeRim?: boolean;
  owner?: number;
  beamLength?: number;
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
  readonly shots = new Set<number>();
  readonly spells = new Set<number>();
  readonly areas = new Set<number>();
  readonly metrics = { instances: 0, particles: 0 };
  quality: ParticleQuality = "high";
  private instances = new Map<string, Instance>();
  private baronShots?: BaronProjectiles;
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
    point: Point & { radius?: number },
    direction: Point,
    frame: Frame,
    height = 0,
    persistent = false,
    moving = false,
    forwardY = false,
  ) {
    scale = fixedEffectScale[name] ?? scale;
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
      const side = wallopNearEdge.x * scale;
      this.point.x += sign * (forward * direction.x - side * direction.y);
      this.point.z += sign * (forward * direction.y + side * direction.x);
    }
    this.orientation.setFromAxisAngle(
      up,
      Math.atan2(direction.x * sign, direction.y * sign),
    );
    if (forwardY) this.orientation.multiply(missileOrientation);
    let item = this.instances.get(key);
    if (!item || item.name !== name || item.start !== start) {
      item?.actor?.dispose();
      item = {
        name,
        start,
        scale,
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
    return item;
  }
  private facing(team: number) {
    return { x: 0, y: team ? 1 : -1 };
  }
  private targetPoint(
    target: Unit, frame: Frame, anchor: (id: number) => Vector3 | undefined,
    socket?: (id: number, name: string) => Object3D | undefined,
    fallbackHeight = target.radius, out = new Vector3(),
  ) {
    for (const name of chestSockets) {
      const chest = socket?.(target.id, name);
      if (chest) return chest.getWorldPosition(out);
    }
    const sign = this.seat ? -1 : 1;
    return out.set(sign * (target.x - frame.map.width / 2),
      (anchor(target.id)?.y ?? (target.air ? airborneHeight : 0)) + fallbackHeight,
      sign * (target.y - frame.map.height / 2));
  }
  private cues(
    event: BattleEvent,
    frame: Frame,
    units: Map<number, Unit>,
    launches: Map<number, Launch>,
    anchor: (id: number) => Vector3 | undefined,
    socket?: (id: number, name: string) => Object3D | undefined,
  ) {
    const { kind, data } = event.fact;
    const actor = (id: number) => units.get(id) ?? this.lastUnits.get(id);
    const attachHit = (fx: Instance, target: Unit, segment?: number) => {
      fx.sizeOwner = target.id;
      const bone = impactAnchor(fx.name, segment);
      if (bone === "world") return;
      fx.followSocket = { id: target.id, names: hitSockets[bone] };
      fx.moving = true;
      // Buildings and rigs without the named bone still get a hit at the target.
      this.targetPoint(target, frame, anchor, bone === "root" ? undefined : socket,
        bone === "root" ? 0 : target.radius, fx.position);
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
        this.place("cracks/" + event.seq, "gnar/wallop_cracks", event.tick, gnarMegaScale, origin,
          { x: -d.direction.x, y: -d.direction.y }, frame);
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
      const d = data as { key: string; position: Point; target: number };
      if (d.key === "field_hit" || d.key === "rewind_hit") {
        const target = actor(d.target);
        const fx = this.place(
          "skill-hit/" + event.seq,
          d.key === "field_hit" ? "jayce/field_hit" : "ekko/r-Tar_Impact",
          event.tick,
          d.key === "field_hit" ? 0.38 : 0.538,
          d.position,
          this.facing(target?.team ?? 0),
          frame,
          d.key === "field_hit" ? (target?.radius ?? 18) : 0,
        );
        if (fx) {
          fx.sizeOwner = fx.owner = d.target;
          if (d.key === "field_hit") {
            fx.followSocket = { id: d.target, names: chestSockets };
            fx.moving = true;
            if (target) fx.position.copy(this.targetPoint(target, frame, anchor, socket));
          }
        }
      }
      const cask = d.key === "explosive_cask";
      if (cask || d.key === "severing_bolt") {
        const hit = this.place(
          "spell-contact/" + event.seq,
          cask ? "explosive_cask/hit" : "severing_bolt/hit",
          event.tick,
          cask ? explosiveCaskScale : 65 / 225,
          d.position,
          cask ? { x: 0, y: 1 } : this.facing(actor(d.target)?.team ?? 0),
          frame,
          cask ? 34.4 : actor(d.target)?.air ? (anchor(d.target)?.y ?? airborneHeight) : 0,
        );
        if (hit && !cask) hit.sizeOwner = d.target;
      }
    } else if (kind === "effectBlocked") {
      const u = actor(Number(data));
      if (u?.kind === "sivir") {
        const blocked = this.place(
          "blocked/" + event.seq,
          "sivir/shield_impact",
          event.tick,
          0.4,
          u,
          u.facing,
          frame,
        );
        if (blocked) blocked.sizeOwner = blocked.owner = u.id;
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
        const aim = enemy ? this.targetPoint(enemy, frame, anchor, socket) :
          this.delta.set(sign * direction.x, 0, sign * direction.y).add(origin);
        const cast = gun ? jinxMinigunCast(origin.distanceTo(aim)) : jinxRocket.cast;
        const flash = this.place("muzzle/" + event.seq, cast, event.tick, 0.4,
          u, direction, frame, u.radius, false, true);
        if (flash) {
          flash.position.copy(origin);
          // Minigun tracers use -Z. Fishbones uses +Z for its flash and -Z for rear exhaust.
          flash.rotation.setFromRotationMatrix(gun ? this.aim.lookAt(origin, aim, up) : this.aim.lookAt(aim, origin, up));
          flash.followSocket = { id: owner, names: [weapon.socket] };
          if (!gun) {
            const tail = launch?.exhaust ?? socket?.(owner, jinxRocket.exhaustSocket)?.getWorldPosition(new Vector3());
            if (tail && tail.distanceToSquared(origin) > 0.0001)
              flash.rocketExhaust = { tail, rotation: new Quaternion().setFromRotationMatrix(this.aim.lookAt(origin, tail, up)) };
          }
        }
        // A point-blank missile may already have hit before its first snapshot.
        if (gun && !frame.shots.some(s => s.id === projectile) &&
          frame.cues?.some(e => e.fact.kind === "projectileHit" && e.tick === event.tick &&
            (e.fact.data as { projectile: number }).projectile === projectile)) {
          const bullet = this.place("shot/" + projectile, weapon.flight, event.tick, 0.4,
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
        baron?: boolean;
        source_kind: string;
        team?: "Blue" | "Red";
        first?: boolean;
        volley?: boolean;
        projectile: number;
        target: number;
        position: Point;
        splash?: [Point, number, boolean?];
      };
      // Finish surviving world-space knots at the collision, including when a
      // display frame skipped the last fractional tick before the host hit.
      const flight = this.instances.get("shot/" + d.projectile);
      if (flight && d.position && (flight.name === jinxRocket.flight || flight.name === "gnar/boomerang")) {
        const sign = this.seat ? -1 : 1;
        flight.position.x = sign * (d.position.x - frame.map.width / 2);
        flight.position.z = sign * (d.position.y - frame.map.height / 2);
        flight.cutoff = (event.tick - flight.start) / 20;
      }
      if (d.source_kind === "jinx") {
        const sound = event.sounds?.find(s => s.kind === "jinx" && s.phase === "hit");
        if (d.form ?? sound?.form) return;
        // Earlier recordings carry the primary target center on the hit sound.
        const [center, radius, air = actor(d.target)?.air] = d.splash ?? [sound?.position ?? d.position, jinxRules.splash_radius];
        // Skin0 Ring_A uses Jinx_Base_Q_Circle.scb, radius 497.8384,
        // with a maximum uniform scale of 0.4545 in the native scale curve.
        const scale = radius / nativeAreaRadius.jinxRocket;
        for (const [suffix, system] of jinxExplosion) {
          this.place("hit/" + event.seq + suffix, system, event.tick, scale, center,
            { x: 0, y: 1 }, frame, air ? airborneHeight : 0);
        }
        return;
      }
      const ashe = d.source_kind === "ashe";
      // Older replays recorded the shot type only on the presentation sound cue.
      const cue = event.sounds?.find(s => s.projectile === d.projectile);
      const volley = d.volley ?? event.sounds?.some((s) => s.phase === "volleyHit");
      const target = actor(d.target);
      const team = d.team ? Number(d.team === "Red") : (cue?.team ?? (target ? 1 - target.team : 0));
      const variant = { ...cue, ...d, volley };
      const nativeHit = attackImpact(d.source_kind, variant, team, target?.structure);
      if (d.baron && target) {
        (this.baronShots ??= new BaronProjectiles(this.root)).impact(
          d.projectile, this.targetPoint(target, frame, anchor, socket), event.tick,
        );
      }
      const sys =
          volley && volleyImpacts[d.source_kind]
            ? volleyImpacts[d.source_kind]
            : d.source_kind === "jayce" && (d.first ?? event.sounds?.some(s => s.phase === "hit" && s.first))
            ? "jayce/first_hit_r"
            : nativeHit ?? impacts[d.source_kind];
      if (sys && d.position) {
        const hit = this.place(
          "hit/" + event.seq,
          sys,
          event.tick,
          contactScales[sys] ?? 0.4,
          d.position,
          nativeHit ? this.facing(team) : this.facing(target?.team ?? 0),
          frame,
          (ashe && target?.air ? airborneHeight : 0) + Math.max(10, target?.radius ?? 16),
        );
        if (hit) hit.sizeOwner = d.target;
        if (hit && target && nativeHit) attachHit(hit, target, variant.segment);
        if ((ashe || sys === "jayce/first_hit_r") && hit) {
          if (!ashe && target) hit.position.copy(this.targetPoint(target, frame, anchor, socket));
          hit.followSocket = { id: d.target, names: volley ? centerSockets : chestSockets };
          hit.moving = true;
        }
      }
    } else if (kind === "actionPhase" || kind === "sound") {
      const d = data as {
        source: { kind: string; team: string; action: string; owner: number };
        phase: string;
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
        const burst = this.place(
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
              overlay.stop = event.tick + thunder.stun_duration * 20 + 6;
            }
          }
        } else {
          const cast = this.spellHistory.get(d.source.owner);
          let scale = phaseScales[id] ?? 0.4;
          if (d.source.kind === "event_horizon") scale = (cast?.skillRadius ?? horizon.active_skills[0].radius) / nativeAreaRadius.darkMatter;
          if (d.source.kind === "zap") scale = (cast?.radius ?? zap.radius) / nativeAreaRadius.zap;
          const airborneStrike = d.source.kind === "lightning" && affected !== undefined && actor(affected)?.air;
          const effect = this.place(
            "phase/" + event.seq,
            id,
            event.tick,
            scale,
            d.position,
            this.facing(team),
            frame,
            airborneStrike ? (anchor(affected)?.y ?? airborneHeight) : 0,
          );
          if (effect) {
            effect.owner = affected;
            if (id === "solar_flare/consume" || id === "stellar_convergence/execute")
              effect.sizeOwner = affected;
            if (id === "solar_flare/consume" && affected !== undefined) {
              effect.moving = true;
              // A lethal hit can remove the unit in the same frame as consumption.
              const mark = this.instances.get("unit/" + affected + "/solar_flare/mark");
              if (mark) effect.position.copy(mark.position);
            }
            if (id === "malphite/break") {
              effect.sizeOwner = d.source.owner;
              effect.useRigScale = true;
            }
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
      const d = data as { source: number; target: number; change: number; heal_cast?: number };
      const u = actor(d.target);
      // The H-28G wrapper reuses its assembly sparks for its own repair.
      if (u?.kind === "evolution_turret" && d.source === u.id && d.heal_cast === undefined) return;
      if (u && (d.change > 0 || d.heal_cast !== undefined)) {
        const key = d.heal_cast === undefined ? "heal/" + u.id : "heal/" + d.heal_cast + "/" + u.id;
        const old = this.instances.get(key);
        if (!old || event.tick - old.start >= 12) {
          const spell = d.heal_cast !== undefined;
          const heal = this.place(key, spell ? "heal/target" : "janna/heal", event.tick, 0.32,
            u, u.facing, frame, spell ? (anchor(u.id)?.y ?? (u.air ? airborneHeight : 0)) : 0);
          if (heal) {
            heal.sizeOwner = u.id;
            if (spell) {
              heal.owner = u.id;
              heal.moving = true;
            }
          }
        }
      }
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
        if (u.kind === "jayce" && hit.first && hit.form) system = "jayce/first_hit_m";
      }
      if (system && u && target && d.contact) {
        const impact = this.place(
          "contact/" + event.seq,
          system,
          event.tick,
          contactScales[system] ?? 0.4,
          target,
          u.facing,
          frame,
          system === "aatrox/passive_hit" ? target.radius : 0,
        );
        if (impact) {
          impact.sizeOwner = target.id;
          if (nativeHit === system) attachHit(impact, target, hit?.segment);
          if (system === "aatrox/passive_hit" || system === "jayce/first_hit_m") {
            if (system === "jayce/first_hit_m") impact.position.copy(this.targetPoint(target, frame, anchor, socket));
            impact.followSocket = { id: target.id, names: chestSockets };
            impact.moving = true;
          }
        }
      }
    } else if (kind === "worldEnderBurst") {
      const d = data as { id: number; position: Point; facing: Point };
      const burst = this.place("world-ender/" + event.seq, "aatrox/r_fear", event.tick, 0.4, d.position, d.facing, frame);
      if (burst) {
        burst.sizeOwner = d.id;
        burst.useRigScale = true;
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
          body.fieldRadius = unit.visual?.slowFieldRadius ?? 110;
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
            cast.actionOwner = cast.owner = d.caster;
            if (bodyAttachment(b.system)) {
              cast.sizeOwner = d.caster;
              cast.useRigScale = rigScaleFactor[b.system] !== undefined;
            }
          }
        }
    }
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
    const stage = structureStages[path.kind];
    if (stage && path.pose) {
      const kind = path.kind.startsWith("tower_break_") ? "princess_tower" : path.kind;
      const team = Number(path.team === "Red");
      const profile = profileFor({kind, team})!;
      const scale = effectBody(profile.asset, 0, profile.scale).nativeScale!;
      const tip = kind === "gold_ward" ? socket?.(path.owner, "Ward_Tip") : undefined;
      if (kind === "gold_ward" && !tip) return;
      for (const name of stage) {
        if (tick - start >= systems[name].duration * 20) continue;
        const item = this.place("structure/" + path.owner + "/" + start + "/" + name, name, start,
          scale, from, profile.fixedFacing ? this.facing(team) : path.pose.facing, frame, profile.groundOffset);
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
        effectBody(profile.asset, 0, profile.scale).nativeScale!, from, path.pose.facing, frame, profile.groundOffset, true);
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
        mark.system, born, scale, from, path.pose.facing, frame, profile.groundOffset, true);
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
          add("reksai/emerge_cast", impact, 0.32, to);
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
        fist.beamLength = 0;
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
    history.capture(Math.floor(tick));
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
  private jinxHasteFlashes(u: Unit, frame: Frame, tick: number, excited: [number, number], center: Object3D, scale: number) {
    const latest = Math.max(excited[0], excited[1] - Math.round(jinxRules.structure_haste_duration * 20));
    const lifetime = systems[jinxPassive.burst].duration * 20;
    const exit = u.visual?.stasisExit ?? -1;
    if (latest < exit || tick > latest + lifetime) return;

    const flash = (start: number, key: string) => {
      const effect = this.place(key, jinxPassive.burst, start, scale, u, u.facing, frame, 0, true, true);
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
      // These three cards only add contact/phase actors when their skill is equipped.
      if (!skill && (card === "event_horizon" || card === "solar_flare" || card === "stellar_convergence")) continue;
      // Instantaneous contacts may never appear in the active spell snapshot.
      if (layers.length || card === "lightning" || card === "zap" || card === "heal") {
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
    anchor: (id: number, hand?: boolean) => Vector3 | undefined,
    skin: (id: number) => readonly Mesh[] | undefined,
    socket?: (id: number, name: string) => Object3D | undefined,
    model?: (id: number) => Object3D | undefined,
    body?: (id: number) => EffectBody | undefined,
    playing?: (id: number) => { clip?: string; time?: number; cycle?: number; profileAsset?: string; motionKey?: string } | undefined,
  ) {
    this.needsBackdrop = 0;
    this.shots.clear();
    this.baronShots?.begin();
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
        units: frame.units.filter(u => u.controls.some(c => controlEffects[c])) };
    }
    const units = new Map(frame.units.map((u) => [u.id, u]));
    for (const item of this.instances.values()) item.seen = false;
    for (const e of frame.cues ?? [])
      if (e.seq > this.cursor && e.tick <= tick) {
        this.cursor = e.seq;
        this.cues(e, frame, units, launches, anchor, socket);
      }
    if (!controlsOnly) for (const s of frame.spellTails ?? []) this.spellHistory.set(s.id, s);
    for (const s of frame.spells) this.spellHistory.set(s.id, s);
    for (const [id, s] of this.spellHistory) {
      if (tick > s.end + 100) {
        this.spellHistory.delete(id);
        continue;
      }
      if (s.key === "medium_lightning" && s.enhanced && tick <= s.impact)
        this.warm("medium_lightning/shield");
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
        let flightSlope: number | undefined;
        if (l.motion === "arc" && s.key === "explosive_cask") {
          const f = Math.min(
            1,
            (tick - s.born) / Math.max(1, s.impact - s.born),
          );
          p = {
            x: s.origin.x + (s.position.x - s.origin.x) * f,
            y: s.origin.y + (s.position.y - s.origin.y) * f,
          };
          const q = frame.map.projection;
          const screenToHeight = q / Math.sqrt(1 - q * q);
          const peak = 140;
          const launch = 45;
          height += screenToHeight * (Math.sin(f * Math.PI) * peak + (1 - f) * launch);
          flightSlope = screenToHeight * (Math.PI * Math.cos(f * Math.PI) * peak - launch);
        } else if (l.motion === "tidal")
          p = {
            x: p.x,
            y: p.y + dir.y * Math.min(s.range ?? 440, (s.speed ?? 320) * age),
          };
        if (l.forwardOffset !== undefined)
          p = { x: p.x, y: p.y + dir.y * l.forwardOffset };
        const entry = systems[l.system];
        if (!entry) continue;
        const loop = l.stop !== undefined;
        if (!loop && age > entry.duration) continue;
        const item = this.place(
          "spell/" + id + "/" + (l.part ?? l.system),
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
          if ((s.key === "mega_inferno_bomb" || s.key === "stasis") && l.motion === "arc") {
            if (!item.flight) {
              const sign = this.seat ? -1 : 1;
              const q = frame.map.projection;
              item.flight = spellFlightPath(s.key,
                sign * (s.origin.x - frame.map.width / 2), sign * (s.origin.y - frame.map.height / 2),
                sign * (s.position.x - s.origin.x), sign * (s.position.y - s.origin.y),
                Math.max(1, s.impact - s.born) / 20,
                s.key === "stasis" ? q / Math.sqrt(1 - q*q) : 1,
              );
            }
            item.flight.pose(age, item.position, item.rotation);
          }
          item.innerFraction = l.innerFraction;
          item.redFreezeRim = l.redFreezeRim;
          // Lux R has independent length and width in its native line targeter.
          if (l.system === "final_spark/beam") {
            item.axes ??= new Vector3();
            item.axes.set((s.waveWidth ?? 40) / nativeLuxBeamWidth, l.scale, l.scale);
          }
          item.onlyLayers = afterStop ? l.releaseLayers : l.onlyLayers;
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
          if (flightSlope !== undefined) {
            const sign = this.seat ? -1 : 1;
            const tangent = this.delta.set(
              sign * (s.position.x - s.origin.x),
              flightSlope,
              sign * (s.position.y - s.origin.y),
            );
            if (tangent.lengthSq())
              item.rotation.setFromRotationMatrix(
                this.aim.lookAt(this.zero, tangent, up),
              );
          }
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
    for (const path of frame.effectPaths ?? []) {
      if (tick < path.start || tick >= path.end || !path.path.length) continue;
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
    this.rocks.retain(burrows);
    this.arrivals.retain(pantheons);
    for (const [id, h] of this.histories)
      if (!units.has(id)) {
        h.dispose();
        this.histories.delete(id);
      }
    for (const u of frame.units) {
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
          if (!loop) entry.actionOwner = u.id;
          if (bone || bodyAttachment(name)) {
            entry.sizeOwner = u.id;
            entry.useRigScale = !!bone || rigScaleFactor[name] !== undefined;
          }
          if (node) {
            node.getWorldPosition(entry.position);
            if (name === "thorn_spitter/buff")
              entry.rotation.setFromAxisAngle(up, this.seat ? Math.PI : 0);
            else node.getWorldQuaternion(entry.rotation);
          }
        }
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
      const fishStart = voidfishBirthStart(u, tick);
      if (fishStart !== undefined) {
        const nativeModel = model?.(u.id)?.getObjectByName(voidfishBirth.modelNode);
        if (nativeModel) {
          const egg = attach(voidfishBirth.system, fishStart, 1);
          if (egg) {
            // Keep the whole egg in the live rig's coordinates while the fish is hidden.
            nativeModel.updateWorldMatrix(true, false);
            nativeModel.matrixWorld.decompose(egg.position, egg.rotation, egg.axes ??= new Vector3());
            egg.moving = false;
          }
        }
      }
      if (u.kind === "princess_tower") {
        const profile = profileFor(u)!;
        attach(u.team === 0 ? "turret/blue_idle" : "turret/red_idle", 0,
          effectBody(profile.asset, 0, profile.scale).nativeScale!, true, 0, "joint2");
      }
      if (u.kind === "nexus") {
        const profile = profileFor(u)!;
        const born = profile.intro!.ticks;
        if (tick >= born) this.place("nexus-idle/" + u.id, "nexus/idle", born,
          effectBody(profile.asset, 0, profile.scale).nativeScale!, u, this.facing(u.team), frame, profile.groundOffset, true);
      }
      const idles = skinIdleEffects(u.kind);
      if (idles) {
        const scale = body?.(u.id)?.nativeScale ?? worldPerParticleUnit;
        for (const [index, binding] of idles.entries()) {
          const target = binding.targetBone && socket?.(u.id, binding.targetBone);
          if (binding.targetBone && !target) continue;
          const item = attach(binding.system, u.deployStart ?? 0, scale, true, 0, binding.bone, "/" + index);
          if (item && target) {
            const delta = target.getWorldPosition(this.delta).sub(item.position);
            item.beamLength = delta.length() / scale;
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
            trail.sizeOwner = undefined;
            trail.cutoff = duration;
            trail.sampleAge = age;
          }
        }
        const splatTick = born + (ready - born) * 18 / 34;
        const splatKey = "spawn-splat/" + u.id;
        const birth = u.visual?.voidBirthOrigin ?? (tick < ready ? u : undefined);
        if (birth && age >= 0.6 && age < 2.8 && !this.instances.has(splatKey) && (u.visual?.poseStop ?? -1) < born) {
          // VoidSpawn_Spawn frame 18, C_Buffbone_Glb_Overhead_Loc in the
          // exported body measures (0, 1.68046882, 0.253710948) at scene scale 40.
          // A seek after the child turned or walked still needs the entrance pose.
          const facing = this.facing(u.team);
          const landing = { x: birth.x, y: birth.y + facing.y * 0.253710948 * 40 };
          const splat = this.place(splatKey, "void_spawn/spawn", splatTick, 0.6, landing, facing, frame, 0.6);
          if (splat) {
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
          const scale = body?.(u.id)?.nativeScale ?? worldPerParticleUnit;
          const entry = attach(mark.system, born, scale, true, 0, mark.bone, generation);
          if (!entry) continue;
          entry.seen = true;
          entry.useRigScale = false; // The rig conversion above already includes current body growth.
          entry.sampleAge = mark.scaleTime ? elapsed : (tick - born) / 20;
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
      if (u.kind === "aatrox") {
        const pose = playing?.(u.id);
        if (pose?.clip === "Aatrox_ReSheath_fullbody_anm" && pose.time !== undefined && pose.time >= 24 / 30) {
          const age = pose.time - 24 / 30;
          const fx = attach("aatrox/passive_sheathe", Math.round(tick - age * 20), 0.4, false, 0, "C_Buffbone_GLB_Layout_Loc");
          if (fx) fx.sampleAge = age;
        }
      }
      const excited = u.visual?.structureHaste;
      if (u.kind === "jinx" && excited && tick >= excited[0] && tick < excited[1]) {
        const center = socket?.(u.id, "C_Buffbone_Glb_Center_Loc");
        if (center) {
          const scale = body?.(u.id)?.nativeScale ?? worldPerParticleUnit;
          const emissionStart = Math.max(excited[0], u.visual?.stasisExit ?? 0);
          const streaks = attach(jinxPassive.streaks, excited[0], scale, true, 0, undefined, "/" + emissionStart);
          if (streaks) {
            streaks.emissionFrom = (emissionStart - excited[0]) / 20;
            center.getWorldPosition(streaks.position);
            // Skin0 emits at Y 100..200, Z 80. Center that band on the torso, just behind it.
            streaks.position.add(this.delta.set(0, -150, -90).multiplyScalar(scale).applyQuaternion(streaks.rotation));
          }
          this.jinxHasteFlashes(u, frame, tick, excited, center, scale);
        }
      }
      if (u.visual?.lifestealStart != null)
        attach("pix/siphon", u.visual.lifestealStart, 0.4, true, 0, "spine");
      if (u.visual?.regenerationUntil && tick < u.visual.regenerationUntil) {
        const start = Math.min(since("voidfish_ranged/regeneration_glow", "Head"), u.visual.regenerationUntil - 60);
        attach("voidfish_ranged/regeneration", start, 0.4, true, 0, "Root");
        attach("voidfish_ranged/regeneration_glow", start, 0.4, true, 0, "Head");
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
      if (u.visual?.lightningShieldStart != null) {
        const height = body?.(u.id)?.height || 2 * u.radius;
        // The original shield sphere has a radius of 156.478 native units.
        const scale = Math.max(height * 0.57, u.radius * 1.15) / 156.478;
        const shell = attach("medium_lightning/shield", u.visual.lightningShieldStart, scale);
        if (shell) {
          const center = socket?.(u.id, "C_Buffbone_Glb_Center_Loc");
          if (center) center.getWorldPosition(shell.position);
          else this.targetPoint(u, frame, anchor, socket, height / 2, shell.position);
        }
      }
      if (u.visual?.poolShield)
        attach(
          "pool_of_reflection/shield",
          u.visual.poolShieldStart ?? since("pool_of_reflection/shield"),
          0.5,
        );
      else if (existed?.visual?.poolShield) {
        const burst = this.place("shield-break/" + u.id + "/" + frame.tick, "pool_of_reflection/break",
          frame.tick, 0.5, u, u.facing, frame, anchor(u.id)?.y ?? 0, false, true);
        if (burst) burst.owner = burst.sizeOwner = u.id;
      }
      if (u.visual?.sunlightUntil)
        attach("solar_flare/mark", u.visual.sunlightUntil - 50);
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
        if (root) this.rewind(u, frame, tick, root, socket);
      }
      if (u.kind === "jayce") {
        const hammer = !!u.alternateForm;
        if (u.visual?.firstReady) {
          const name = hammer ? "jayce/ready_m" : "jayce/ready_r";
          for (const bone of hammer
            ? ["BUFFBONE_GLB_WEAPON_1"]
            : [
                "BUFFBONE_CSTM_WEAPON_1",
                "BUFFBONE_CSTM_WEAPON_GAP_1",
                "BUFFBONE_CSTM_WEAPON_GAP_2",
              ])
            attach(
              name,
              this.instances.get("unit/" + u.id + "/" + name + "/" + bone)
                ?.start ?? Math.floor(tick),
              0.38,
              true,
              0,
              bone,
            );
        }
        const swap = u.visual?.weaponSwapStart ?? u.visual?.formStart;
        if (swap !== undefined && tick >= swap) {
          const flash = tick < swap + 20 && attach(hammer ? "jayce/swap_m" : "jayce/swap_r", swap, 0.38, false);
          if (flash) {
            flash.rotation.identity();
            flash.sizeOwner = u.id;
            flash.stop = swap + 20;
          }
          for (const name of hammer
            ? ["jayce/stance_m"]
            : ["jayce/stance_r", "jayce/stance_hammer"]) {
            const stance = attach(
              name,
              swap,
              0.38,
              true,
              0,
              hammer ? "BUFFBONE_GLB_WEAPON_1" : "BUFFBONE_CSTM_WEAPON_1",
            );
            if (stance && tick >= swap + 6) stance.cutoff = 0.3;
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
          if (tick < land + 23) attach("demacian_standard/landing", land);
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
            85 / (199.7413454464 * 1.6),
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
        attach("jayce/field", u.visual.fieldUntil - jayceSkillTicks, 0.38);
      const chargeEnd = u.visual?.hyperChargeUntil;
      if (u.kind === "jayce" && u.visual?.buff) {
        for (const n of [1, 2])
          attach(
            "jayce/w_ready2",
            chargeEnd ? chargeEnd - jayceSkillTicks : since("jayce/w_ready2", "BUFFBONE_CSTM_WEAPON_GAP_" + n),
            0.38,
            true,
            0,
            "BUFFBONE_CSTM_WEAPON_GAP_" + n,
          );
      }
      if (u.kind === "tibbers" && u.visual?.burningAura) {
        const aura = attach("airdrop_bear/aura", u.deployStart ?? 0, 100 / 280);
        if (aura) socket?.(u.id, "Buffbone_Glb_Ground_Loc")?.getWorldPosition(aura.position);
        for (const [part, bones] of Object.entries(bearFireBones))
          for (const bone of bones)
            attach(
              "airdrop_bear/" + part,
              u.deployStart ?? 0,
              0.4,
              true,
              0,
              bone,
            );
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
          const z = 360 / (2 * halfLength);
          entry.axes = new Vector3(
            80 / (slam ? 500 : ally ? 240 : 280),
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
          const sign = this.seat ? -1 : 1,
            end = new Vector3(
              sign * (target.x - frame.map.width / 2),
              (anchor(id)?.y ?? 0) + target.radius,
              sign * (target.y - frame.map.height / 2),
            );
          if (u.kind === "aurelionsol") {
            const hit = this.place(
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
          item.beamLength = direction.length() / item.scale;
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
          item.fieldRadius = u.visual?.slowFieldRadius ?? 110;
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
        const targetPoint = this.targetPoint(target, frame, anchor, socket, 45 * 0.88);
        const distance = Math.hypot(s.position.x - s.origin.x, s.position.y - s.origin.y);
        const remaining = Math.hypot(target.x - s.position.x, target.y - s.position.y);
        const progress = Math.min(distance, Math.max(0, tick - s.born) * evolutionRules.projectile_speed / 20) / Math.max(1, distance + remaining);
        // Both original attacks have this Rocket transform at 12.775/30 s.
        const facing = s.releaseFacing ?? units.get(s.owner)?.facing ?? this.facing(s.team);
        const right = -0.26374914, forward = 5.31622120;
        const origin = launches.get(s.id)?.world ?? this.point.set(
          sign * (s.origin.x - frame.map.width / 2 + (forward*facing.x + right*facing.y) * 0.88),
          60.62328922 * 0.88,
          sign * (s.origin.y - frame.map.height / 2 + (forward*facing.y - right*facing.x) * 0.88));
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
        baseHeight[s.sourceKind] ??
        32;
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
      if (s.sourceKind === "gnar") {
        // A released boomerang keeps the small rig’s scale if Gnar transforms in flight.
        item.useRigScale = true;
        if (!source?.alternateForm) item.sizeBody ??= body?.(s.owner);
      }
      if (launch && !item.muzzle) item.muzzle = launch.world.clone();
      const sign = this.seat ? -1 : 1;
      const torso = !!target && !s.direction && torsoShots.has(s.sourceKind);
      if (item.muzzle && !torso && s.sourceKind !== "ashe") {
        const remain =
          s.sourceKind === "sona" && s.volley
            ? 1
            : Math.max(0, 1 - (tick - s.born) / 2);
        item.position.x +=
          (item.muzzle.x - sign * (s.origin.x - frame.map.width / 2)) * remain;
        item.position.z +=
          (item.muzzle.z - sign * (s.origin.y - frame.map.height / 2)) * remain;
      }

      if (target && !s.direction) {
        const distance = Math.hypot(
          s.position.x - s.origin.x,
          s.position.y - s.origin.y,
        );
        const remaining = Math.hypot(
          target.x - s.position.x,
          target.y - s.position.y,
        );
        const targetPoint = this.targetPoint(target, frame, anchor, torso ? socket : undefined);
        // The first snapshot already includes the collider spawn offset.
        // The visible weapon starts at the hand and shares the host's arrival.
        const travel = s.sourceKind === "gnar" || s.sourceKind === "jayce"
          ? Math.min(distance, Math.max(0, tick - s.born) * (s.sourceKind === "jayce" ? jayceRules.projectile_speed : gnarRules.projectile_speed) / 20)
          : distance;
        const fraction = travel / Math.max(1, travel + remaining);
        if (torso) {
          const origin =
            item.muzzle ??
            new Vector3(
              sign * (s.origin.x - frame.map.width / 2),
              height,
              sign * (s.origin.y - frame.map.height / 2),
            );
          // Bend along the authoritative flight path when the target moves.
          // Blend only the socket offsets between launch and impact.
          const handWeight = 1 - fraction;
          const offset = distance > 0 ? (1 - travel / distance) * handWeight : 0;
          item.position.set(
            sign * (s.position.x - frame.map.width / 2) +
              (origin.x - sign * (s.origin.x - frame.map.width / 2)) * handWeight +
              (targetPoint.x - sign * (target.x - frame.map.width / 2)) * fraction - sign * delta.x * offset,
            origin.y * handWeight + targetPoint.y * fraction,
            sign * (s.position.y - frame.map.height / 2) +
              (origin.z - sign * (s.origin.y - frame.map.height / 2)) * handWeight +
              (targetPoint.z - sign * (target.y - frame.map.height / 2)) * fraction - sign * delta.y * offset,
          );
          if (remaining < 0.001) item.position.copy(targetPoint);
        } else item.position.y += (targetPoint.y - item.position.y) * fraction;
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
      if ((s.sourceKind === "ashe" || s.sourceKind === "jinx") && item.muzzle)
        item.position.lerp(item.muzzle, Math.max(0, 1 - (tick - s.born) / 2));
      if (s.baron) {
        const direction = this.delta.set(sign * dir.x, 0, sign * dir.y).normalize();
        (this.baronShots ??= new BaronProjectiles(this.root)).flight(
          item.position, direction, s.sourceKind === "siege_minion" ? 4 : 3, item.muzzle, tick - s.born,
        );
      }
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
    let particles = 0,
      instances = 0;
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
      if (item.sizeOwner !== undefined && (item.persistent || !item.sizeBody))
        item.sizeBody = body?.(item.sizeOwner) ?? item.sizeBody;
      if (!item.actor) {
        const track = this.tracks.get(item.name);
        if (!track) continue;
        const explosion = item.name === jinxRocket.hit || item.name === jinxRocket.ground;
        if (explosion && !jinxExplosion.every(([, name]) => this.tracks.has(name))) continue;
        item.actor = new ParticleActor(item.name, track, key + "/" + item.start);
        if (item.flight) item.actor.setFlightPath(item.flight);
        if (explosion) {
          // A shared transparent group order puts both systems above all models.
          // Their native pass, rank and blend modes still order the emitters within it.
          item.actor.root.renderOrder = 1;
          for (const material of track.materials) {
            material.transparent = true;
            material.depthTest = false;
            material.depthWrite = false;
            material.userData.beforeLate = false;
          }
        }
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
          sign * (p.x + d.x * 120 - frame.map.width / 2),
          item.thrust.launch.y,
          sign * (p.y + d.y * 120 - frame.map.height / 2),
        );
        item.position.copy(item.thrust.launch).lerp(end, f);
      }
      const a = item.actor;
      const projection = frame.map.projection;
      a.viewDirection.set(0, -projection, -Math.sqrt(1 - projection * projection));
      if (item.followSocket && socket) {
        const hit = item.followSocket;
        let node = hit.resolved ? socket(hit.id, hit.resolved) : undefined;
        if (!node) {
          for (const name of hit.names) {
            node = socket(hit.id, name);
            if (node) {
              hit.resolved = name;
              break;
            }
          }
        }
        node?.getWorldPosition(item.position);
      }
      if (item.owner !== undefined) {
        if (item.name === "heal/target") {
          const root = anchor(item.owner);
          if (root) item.position.copy(root);
        }
        if (item.name === "solar_flare/mark" || item.name === "solar_flare/consume") {
          const target = units.get(item.owner);
          if (target) {
            // Both phases use the animated chest, or the centre of a structure.
            const centreHeight = (body?.(item.owner)?.height ?? 2 * target.radius) / 2;
            this.targetPoint(target, frame, anchor, socket, centreHeight, item.position);
          }
        }
        if (item.name === "pool_of_reflection/shield" || item.name === "pool_of_reflection/break") {
          const target = units.get(item.owner);
          if (target) {
            const center = socket?.(target.id, "C_Buffbone_Glb_Center_Loc");
            if (center) center.getWorldPosition(item.position);
            else this.targetPoint(target, frame, anchor, socket, (item.sizeBody?.height ?? 2 * target.radius) / 2, item.position);
            // Both native shield systems already raise all particles by 118.
            item.position.y -= 118 * item.scale;
          }
        }
        const gate = item.name.startsWith("void_gate/");
        const shield =
          item.name === "sivir/shield" || item.name === "sivir/shield_impact";
        if (gate || shield) {
          const node = socket?.(
            item.owner,
            gate ? "Buffbone_Ground" : "shieldRestCenter",
          );
          if (node) {
            node.getWorldPosition(item.position);
            if (gate) node.getWorldQuaternion(item.rotation);
            else item.position.y -= 85 * item.scale;
          }
        }
      }
      a.onlyLayers = item.onlyLayers;
      a.redFreezeRim = !!item.redFreezeRim;
      a.rocketExhaust = item.rocketExhaust;
      a.sources =
        item.ghostSkin ??
        (item.owner === undefined ? undefined : skin(item.owner));
      a.cableStart = item.cableStart;
      a.cableEnd = item.cableEnd;
      a.beamLength = item.beamLength ?? 3410;
      if (item.beamFrom !== undefined && item.beamTo !== undefined) {
        const from = anchor(item.beamFrom, true),
          target = units.get(item.beamTo);
        if (from) item.position.copy(from);
        if (target) {
          const sign = this.seat ? -1 : 1;
          this.delta
            .set(
              sign * (target.x - frame.map.width / 2),
              (anchor(target.id)?.y ?? 0) + target.radius,
              sign * (target.y - frame.map.height / 2),
            )
            .sub(item.position);
          a.beamLength = this.delta.length() / item.scale;
          if (this.delta.lengthSq())
            item.rotation.setFromRotationMatrix(
              this.aim.lookAt(this.delta, this.zero, up),
            );
        }
      }
      a.root.position.copy(item.position);
      a.root.quaternion.copy(item.rotation);
      const rig = item.useRigScale ? rigScaleFactor[item.name] : undefined;
      const conversion = rig === undefined ? undefined : item.sizeBody?.nativeScale;
      const growth = item.useRigScale ? item.sizeBody?.growth ?? 1 : 1;
      const scale = conversion !== undefined && rig !== undefined ? conversion * rig : item.scale * growth;
      if (item.axes) a.root.scale.copy(item.axes);
      else a.root.scale.setScalar(scale);
      // Aatrox's own particles use the same native rig conversion in both forms.
      // Their root transform already includes gameplay growth.
      const height = rig !== undefined && item.name.startsWith("aatrox/")
        ? undefined : item.sizeBody?.height;
      a.boundHeight = height !== undefined && height > 0 && Number.isFinite(height)
        ? height / (conversion ?? worldPerParticleUnit * growth) : referenceHeight;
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
      const showAtLaunch = item.shot && (item.name === jinxRocket.flight || item.name === jinxMinigun.flight || item.name === "jayce/bullet");
      const warmup = showAtLaunch ? 1 / 30 : 0;
      a.sample(
        item.sampleAge ?? phase + warmup,
        controlsOnly ? "low" : this.quality,
        item.mutedLayers ?? empty,
        item.moving,
        item.cutoff === undefined ? undefined : item.cutoff - cycleOffset + warmup,
      );
      this.needsBackdrop |= a.inputs;
      particles += a.drawn;
      if (a.drawn) instances++;
    }
    this.trim();
    this.baronShots?.finish(tick);
    this.comets?.retain(this.shots);
    this.lastUnits = units;
    Object.assign(this.metrics, { instances, particles });
  }
  trace() {
    return [...this.instances]
      .filter(([, i]) => i.actor?.drawn)
      .map(([key, i]) => ({
        key,
        system: i.name,
        start: i.start,
        scale: i.actor!.root.scale.toArray(),
        position: i.position.toArray(),
        orientation: i.rotation.toArray(),
        particles: i.actor!.drawn,
        cutoff: i.cutoff,
      }));
  }
  reset(cursor: number) {
    this.comets?.dispose();
    this.comets = undefined;
    this.baronShots?.dispose();
    this.baronShots = undefined;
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
