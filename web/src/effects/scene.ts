import { standardAuraSystem } from "../bindings/demacian-standard";
import type { StandardAura } from "./special/standard-aura";
import { enhancedSpellHits, previewSpell, spellLayers, type Spell } from "./bindings/spells";
import { type BodyAnchor } from "../geometry/anchors";
import { cardMembers, cardSources } from "../bindings/loadout";
import { isAatroxFlex, particleDimensions, worldPerParticleUnit, type EffectBody } from "./size/dimensions";
import { sizePolicy, type SizePolicy } from "./size/policy";
import {
  fixedEffectScale, ownerScale,
  ruleEffectScale,
  haymakerWidthScale,
  voidfishBirth,
} from "./size/calibration";
import { Group, Matrix4, Quaternion, Vector3, Mesh, type Object3D } from "three";
import { BurrowRocks } from "./special/reksai-rocks";
import { ApexArtillery } from "./special/apex-artillery";
import type { MirrorCast } from "./special/mirror-cast";
import type { AttackSlow } from "./special/attack-slow";
import type { HasteWind } from "./special/movement";
import { slowSystem, type WalkPath } from "../battle/status-effects";
import type { QueenNestSigns } from "./special/queen-nest";
import { RestorationHeal, restorationDuration, restorationSystem } from "./special/restoration-heal";
import { regenerationSystem, VoidRegeneration } from "./special/void-regeneration";
import { RewindHistory } from "./special/rewind-history";
import type { Frame, Unit } from "../battle/frame";
import type { TrailPose } from "./frame";
import type { Point } from "../battle/presentation";
import { jinxRocket } from "./bindings/jinx-effects";
import {
  wallopSwing, cardAttachments, type TargetAttachment, deploymentEffects,
  equippedSystems, spellPhaseSystems,
} from "./bindings/units";
import {
  ParticleActor,
  ParticleLibrary,
  ParticleBackdrop,
  missileOrientation,
  systems,
  type ParticleQuality,
  type FlightPath,
  type Track,
} from "./particles/index";
import { ticksPerSecond } from "../battle/time";

export const jinxExplosion = [["", jinxRocket.hit], ["/ground", jinxRocket.ground]] as const;
export const up = new Vector3(0, 1, 0);
// Both voidling rigs use the same egg. Scattered births have their own entrance.
export function voidfishBirthStart(u: Unit, tick: number) {
  if (deploymentEffects[u.kind] !== voidfishBirth.system) return;
  const start = u.deployStart ?? (u.activity === "Deploying" ? u.since : undefined);
  if (start === undefined || tick < start || (u.visual?.poseStop ?? -1) >= start) return;
  const deploying = u.readyTick === undefined ? u.activity === "Deploying" : tick < u.readyTick;
  if (deploying && tick - start < systems[voidfishBirth.system].duration * ticksPerSecond &&
      u.hp > 0 && !u.controls.includes("Stasis") && u.visual?.action?.[0] !== "scatter_birth")
    return start;
}
export interface Instance {
  name: string;
  start: number;
  scale: number;
  position: Vector3;
  rotation: Quaternion;
  muzzle?: Vector3;
  birthPose?: Pick<TrailPose, "position" | "orientation">;
  trailStart?: TrailPose[];
  contact?: { seq: number; through: number };
  lastStep?: TrailPose;
  homing?: boolean;
  followAnchor?: { id: number; slot: BodyAnchor | "ground" };
  attachment?: TargetAttachment;
  attachmentFallback?: number;
  sizeOwner?: number;
  skinOwner?: number;
  hitReceiver?: number;
  sizeBody?: EffectBody;
  sizePolicy: SizePolicy;
  liveSize?: boolean;
  dimensions?: ReturnType<typeof particleDimensions>;
  calibratedScale?: number;
  followSocket?: { id: number; name: string };
  actor?: ParticleActor;
  enemyTint?: boolean;
  owner?: number;
  beamWorldLength?: number;
  onlyLayers?: ReadonlySet<string>;
  layerOffsets?: ParticleActor["layerOffsets"];
  mutedLayers?: ReadonlySet<string>;
  ghostSkin?: readonly Mesh[];
  cableStart?: Vector3;
  cableEnd?: Vector3;
  beamFrom?: number;
  beamTo?: number;
  sampleAge?: number;
  sampleRate?: number;
  walk?: WalkPath["points"];
  animation?: { lastTick: number; endAge?: number; endTick?: number; finish: boolean | "natural"; bone?: string; swing?: number };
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
export class EffectScene {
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
  readonly instances = new Map<string, Instance>();
  readonly attackSlow = new Map<number, { start: number; effect: AttackSlow }>();
  readonly haste = new Map<number, { start: number; effect: HasteWind }>();
  readonly slowPaths = new Map<number, WalkPath>();
  slowTick?: number;
  readonly mirrors = new Map<number, { start: number; system: string; effect: MirrorCast }>();
  readonly nests = new Map<number, QueenNestSigns>();
  readonly restoration = new Map<number, { start: number; pulse: RestorationHeal }>();
  readonly regeneration = new Map<number, { start: number; lights: VoidRegeneration }>();
  readonly standardAuras = new Map<number, StandardAura>();
  readonly artillery = new Map<string, ApexArtillery>();
  round(id: number, start: number, shell: boolean) {
    const key = (shell ? "shot/" : "blast/") + id;
    let fx = this.artillery.get(key);
    if (!fx) {
      fx = new ApexArtillery(start, shell, id);
      this.artillery.set(key, fx);
      this.root.add(fx.root);
    }
    fx.seen = true;
    this.metrics.instances++;
    this.metrics.particles += fx.root.children.length;
    return fx;
  }
  readonly tracks = new Map<string, Track>();
  private lastUse = new Map<string, number>();
  private nextTrim = 0;
  private waiting = new Map<string, number>();
  readonly spellHistory = new Map<number, Spell>();
  lastUnits = new Map<number, Unit>();
  cursor = 0;
  contactCursor = 0;
  controlsOnly = false;
  private disposed = false;
  readonly point = new Vector3();
  readonly delta = new Vector3();
  readonly orientation = new Quaternion();
  readonly aim = new Matrix4();
  readonly zero = new Vector3();
  readonly histories = new Map<number, RewindHistory>();
  readonly rocks = new BurrowRocks();
  constructor(readonly seat: number) {
    this.root.add(this.rocks.root);
  }

  get preparing() {
    for (const until of this.waiting.values())
      if (until === Infinity) return true;
    return this.rocks.loading;
  }
  hidesVoidfishBody(u: Unit | undefined, tick: number, root: Object3D) {
    const start = u && voidfishBirthStart(u, tick);
    return start !== undefined && tick - start < voidfishBirth.revealSeconds * ticksPerSecond &&
      this.quality !== "off" && this.tracks.has(voidfishBirth.system) &&
      !!root.getObjectByName(voidfishBirth.modelNode);
  }
  warm(name?: string) {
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
  place(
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
    scale = ruleEffectScale[name] ?? ownerScale[name] ?? fixedEffectScale[name] ?? scale;
    if (!systems[name] || scale <= 0) return;
    this.warm(name);
    const sign = this.seat ? -1 : 1;
    this.point.set(
      (point.x - frame.map.width / 2) * sign,
      height,
      (point.y - frame.map.height / 2) * sign,
    );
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
    if (name === "sett/warning" || name === "sett/max" || name === "sett/min") {
      (item.axes ??= new Vector3()).set(.25 * haymakerWidthScale, scale, scale);
    }
    return item;
  }
  placeHit(receiver: number, ...args: Parameters<EffectScene["place"]>) {
    const effect = this.place(...args);
    if (effect) effect.hitReceiver = receiver;
    return effect;
  }
  solarBreak(u: Unit, start: number, frame: Frame) {
    const name = "sun_disc/pop";
    const key = name + "/" + u.id + "/" + start;
    if (this.instances.has(key)) return;
    const fx = this.place(key, name, start, worldPerParticleUnit, u, u.facing, frame, 0, false, true);
    if (fx) {
      fx.owner = u.id;
      fx.attachment = cardAttachments.sun_disc?.[name];
    }
  }
  poolBreak(u: Unit, start: number, frame: Frame) {
    const key = "shield-break/" + u.id + "/" + start;
    if (this.instances.has(key)) return;
    const burst = this.place(key, "pool_of_reflection/break", start, 0.5, u, u.facing, frame, 0, false, true);
    if (burst) {
      burst.owner = burst.sizeOwner = u.id;
      burst.attachment = cardAttachments.pool_of_reflection?.[burst.name];
    }
  }
  facing(team: number) {
    return { x: 0, y: team ? 1 : -1 };
  }
  startHealing(target: number, tick: number) {
    const previous = this.restoration.get(target);
    if (previous && tick < previous.start + restorationDuration * ticksPerSecond) return;
    const pulse = previous?.pulse ?? new RestorationHeal();
    if (!previous) this.root.add(pulse.root);
    pulse.begin(target, tick, this.seat);
    this.restoration.set(target, { start: tick, pulse });
  }
  // Cache names only. warm() still refreshes residency and retries failed downloads.
  private readonly loadouts = new Map<string, readonly string[]>();

  warmUnit(kind: string, skill?: string | null) {
    const key = kind + "/" + (skill ?? "");
    let names = this.loadouts.get(key);
    if (!names) {
      names = cardSources(kind, skill).flatMap(source => equippedSystems(source.kind, source.skill));
      this.loadouts.set(key, names);
    }
    for (const name of names) this.warm(name);
  }

  prepare(frame: Frame, deck?: readonly string[], activeSkills?: Readonly<Record<string, string>>) {
    this.warm("stasis/native/body");
    this.warm(slowSystem);
    if (this.quality === "off") return;
    if (frame.units.some(u => u.visual?.tidalHaste)) this.warm("tidal_wave/haste");
    // Opposing casts and restored snapshots may never be in our own hand.
    for (const spell of [...frame.spells, ...(frame.spellTails ?? [])]) {
      for (const layer of spellLayers(spell, this.seat)) this.warm(layer.system);
      for (const member of cardMembers[spell.key] ?? []) this.warmUnit(member);
      if (spell.key === "tidal_wave" && spell.enhanced) this.warm("tidal_wave/haste");
      if (spell.key === "airdrop_bear" && spell.enhanced) this.warmUnit(spell.key, "airdrop_bear.furious-arrival");
      if (spell.key === "severing_bolt") this.warm(spell.enhanced ? "severing_bolt/passive_hit" : "severing_bolt/hit");
      if (spell.enhanced && enhancedSpellHits.has(spell.key))
        this.warm(spell.key + "/hit");
      for (const system of spellPhaseSystems(spell, this.seat)) this.warm(system);
      if (spell.enhanced && spell.key === "medium_lightning") this.warm("medium_lightning/shield");
    }
    for (const card of deck ?? frame.hand) {
      const skill = activeSkills?.[card];
      this.warmUnit(card, skill);
      if (card === "reksai") this.rocks.prepare();
      const spell = previewSpell(card, this.seat, !!skill);
      const layers = spellLayers(spell, this.seat);
      for (const layer of layers) this.warm(layer.system);
      // Instantaneous contacts may never appear in the active spell snapshot.
      if (layers.length || card === "lightning" || card === "zap")
        for (const system of spellPhaseSystems(spell, this.seat)) this.warm(system);
    }
  }

  trim() {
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
  trace() {
    const active = [...this.instances]
      .filter(([, i]) => i.actor?.drawn)
      .map(([key, i]) => ({
        key,
        system: i.name,
        ...(i.shot && { shotLayers: i.actor!.drawnLayerNames() }),
        ...(i.hitReceiver !== undefined && { hitReceiver: i.hitReceiver }),
        ...(isAatroxFlex(i.name) && { boundSize: i.actor!.boundHeight }),
        start: i.start,
        scale: i.actor!.root.scale.toArray(),
        position: i.actor!.root.position.toArray(),
        orientation: i.rotation.toArray(),
        particles: i.actor!.drawn,
        ...(i.sampleAge !== undefined && { sampleAge: i.sampleAge }),
        cutoff: i.cutoff,
      }));
    for (const [id, { root, start, drawn }] of this.standardAuras) {
      active.push({ key: "unit/" + id + "/" + standardAuraSystem, system: standardAuraSystem, start,
        scale: root.scale.toArray(), position: root.position.toArray(), orientation: root.quaternion.toArray(),
        particles: drawn, cutoff: undefined });
    }
    for (const [key, { start, system, root }] of this.artillery) {
      active.push({ key, system, start, scale: root.scale.toArray(), position: root.position.toArray(),
        orientation: root.quaternion.toArray(), particles: root.children.length, cutoff: undefined });
    }
    for (const [id, { start, system, effect }] of this.mirrors) {
      const { root, drawn } = effect;
      if (drawn) active.push({ key: "mirror/" + id, system, start,
        scale: root.scale.toArray(), position: root.position.toArray(),
        orientation: root.quaternion.toArray(), particles: drawn, cutoff: undefined });
    }
    for (const [id, { system, start, root, drawn }] of this.nests) {
      active.push({ key: "nest/" + id, system, start,
        scale: root.scale.toArray(), position: root.position.toArray(),
        orientation: root.quaternion.toArray(), particles: drawn, cutoff: undefined });
    }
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
    for (const entries of [this.attackSlow, this.haste]) {
      for (const [id, { start, effect }] of entries) {
        const { root, drawn } = effect;
        if (!root.visible) continue;
        const key = "path" in effect ? "move_haste" : "attack_slow";
        active.push({ key: key + "/" + id, system: "status/" + key, start,
          scale: root.scale.toArray(), position: root.position.toArray(),
          orientation: root.quaternion.toArray(), particles: drawn, cutoff: undefined });
      }
    }
    return active;
  }
  reset(cursor: number) {
    this.contactCursor = 0;
    this.slowPaths.clear();
    this.slowTick = undefined;
    for (const { effect } of this.mirrors.values()) effect.dispose();
    this.mirrors.clear();
    for (const entries of [this.attackSlow, this.haste]) {
      for (const { effect } of entries.values()) effect.dispose();
      entries.clear();
    }
    for (const { lights } of this.regeneration.values()) lights.dispose();
    this.regeneration.clear();
    for (const aura of this.standardAuras.values()) aura.dispose();
    this.standardAuras.clear();
    for (const { pulse } of this.restoration.values()) pulse.dispose();
    this.restoration.clear();
    for (const signs of this.nests.values()) signs.dispose();
    this.nests.clear();
    for (const item of this.artillery.values()) item.dispose();
    this.artillery.clear();
    for (const i of this.instances.values()) i.actor?.dispose();
    this.cursor = cursor;
    this.instances.clear();
    this.lastUnits.clear();
    for (const h of this.histories.values()) h.dispose();
    this.histories.clear();
    this.rocks.retain(new Set());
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
