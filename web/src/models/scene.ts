import { ticksPerSecond, tickMs } from "../battle/time.ts";
import { rewindHidesBody } from "../battle/status-effects";
import { standardLanding } from "../bindings/demacian-standard";
import { gateExit, voidBirthGrowth, voidImpact } from "../bindings/void-spawn";
import { reusesRig, rigFor } from "../motion/rig.ts";
import { restoreMotion, type MotionHistory } from "../motion/history";
import { walking } from "../motion/locomotion";
import { idlePlacements, placementLift } from "../motion/deployment";
import { visibleSkill } from "../bindings/loadout";
import type { EffectModels, TrailPose } from "../effects/frame";
import { animationClipEffects, clipEmissions, type ClipEmission } from "../effects/bindings/animation-effects";
import { deathBinding, type DeathBinding } from "../effects/special/death-clip";
import { skinIdleEffects } from "../effects/bindings/units";
import { bodyGrowth, effectBody, type EffectBody } from "../effects/size/dimensions";
import { Color, Material, Group, Mesh, OrthographicCamera, Quaternion, Scene, Vector3, WebGLRenderer } from "three";
import { jinxWeapon, jinxShotForm } from "../effects/bindings/jinx-effects";
import { BattleEffects, type Launch } from "../effects/index";
import {
  bearFallProgress,
  spellsWithGroundWarnings,
  states as placementStates,
  type Placement,
} from "../battle/deployment-preview";
import { homingPosition, projectBattlePoint, resolveTargetPoint } from "../geometry/anchors";
import { groundElevation, modelElevation } from "../geometry/model-height";
import { fieldMargin } from "../battle/projection";
import { ReplayCamera } from "./replay-camera";
import { LowtideTerrain } from "../terrain/lowtide-terrain";
import { BattleTerrain } from "../terrain/terrain";
import { GroundMarks } from "./unit-ground-marks";
import { type ControlPoints } from "./health-bars";
import { type Frame, type Unit } from "../battle/frame";
import type { Point } from "../battle/presentation";
import { castPack, modelBinding, followupProfile, clipTime, motionFor, profileFor, type ModelProfile } from "../motion/index";
import { enableStructureShadows } from "./surfaces.ts";
import { type ModelAsset, ModelResources } from "./assets.ts";
import { ActorModel, hitRoll } from "./actor.ts";
import { blastHeight, withBeamTails } from "../effects/special/apex-artillery";
import { entrancePath } from "../effects/special/entrance-path";
import { discReleaseSocket } from "./player.ts";

const animatedMuzzles = new Set([
  "gnar", "siege_minion", "ranged_minion", "sun_disc", "apex_turret", "evolution_turret", "jack_in_the_box",
  "thorn_spitter", "anivia", "corki", "kayle_ranged", "lulu", "malzahar", "pix", "pix_single", "sona",
]);

export class BattleModels {
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private field = new Group();
  private terrain: BattleTerrain | LowtideTerrain;
  get preparingTerrain() {
    return this.terrain.preparing;
  }
  private ground = new GroundMarks(32);
  private camera = new OrthographicCamera();
  private orbit?: ReplayCamera;
  private assets = new Map<string, ModelAsset | null>();
  private actors = new Map<number, ActorModel>();
  private effectBodies = new Map<number, EffectBody>();
  private resized = new Set<number>();
  private disposed = false;
  private vector = new Vector3();
  private width = 0;
  private height = 0;
  private seq = 0;
  private resources: ModelResources;
  private ownsResources: boolean;
  readonly controlPoints = new Map<number, ControlPoints>();
  readonly bars = new Map<number, number>();
  readonly launches = new Map<number, Launch>();
  readonly effects: BattleEffects;
  readonly metrics = {
    actors: 0,
    previewModels: 0,
    calls: 0,
    triangles: 0,
    launches: 0,
    maxMarkerError: 0,
    meleeContacts: 0,
    hitFrames: [] as { target: number; tick: number }[],
    maxDisplayDelayMs: 0,
  };

  constructor(
    private canvas: HTMLCanvasElement,
    private me: number,
    private collect = false,
    resources?: ModelResources,
    mapId = "rift",
    private overlay?: HTMLCanvasElement,
  ) {
    this.effects = new BattleEffects(me);
    const quality = new URLSearchParams(location.search).get("vfx");
    if (quality === "low" || quality === "off") this.effects.quality = quality;
    this.resources = resources ?? new ModelResources();
    this.ownsResources = !resources;
    this.renderer = new WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(0, 0);
    if (mapId === "lowtide-dock") {
      this.terrain = new LowtideTerrain(this.renderer);
      this.terrain.root.rotation.y = me ? Math.PI : 0;
    } else {
      this.terrain = new BattleTerrain();
    }
    this.effects.library.hitOcclusion.groundIntersection = this.terrain.groundIntersection;
    this.scene.add(this.terrain.root, this.field, this.ground.mesh, this.effects.root);
  }

  private load(profile: ModelProfile, skill?: string | null) {
    const binding = modelBinding(profile, skill);
    const { pack } = binding;
    const clips =
      skill &&
      (profile.packs?.[skill] ??
        (profile.casts?.[skill] ? [profile.casts[skill].clip] : []));
    // Keep the measured stance bounds separate in this view. ModelResources
    // owns the shared geometry, textures and animations.
    const bodyName = binding.rig.alternate && profile.body ? profile.asset : binding.body.asset;
    const prepared = this.assets.get(bodyName);
    if (
      !binding.winged && clips &&
      prepared &&
      clips.every((c) => prepared.animations.some((a) => a.name === c))
    )
      return prepared;
    const key = pack ? bodyName + "/" + pack : bodyName;
    if (this.assets.has(key)) return this.assets.get(key);
    this.assets.set(key, null);
    // A detached death path has only a kind and team. Keep the same base body
    // available synchronously on seek even when the live unit used a skill pack.
    // ModelResources shares the underlying body promise between both requests.
    if (pack && !this.assets.has(bodyName)) this.load(binding.body);
    if (binding.followup) this.load(binding.followup);
    void this.resources.equipped(profile, skill)
      .then((asset) => {
        if (!this.disposed) this.assets.set(key, asset);
      })
      .catch((error) => {
        console.warn("Battle model unavailable", key, error);
        setTimeout(() => this.assets.delete(key), 2000);
      });
  }

  // Preview instances own their pose and translucent materials. Their geometry
  // and textures come from the same body cache as deployed actors.
  private ghosts: {
    model: ActorModel;
    materials: Map<Material, Material>;
    state?: Placement["state"];
  }[] = [];

  private trimGhosts(count: number) {
    while (this.ghosts.length > count) {
      const ghost = this.ghosts.pop()!;
      ghost.model.dispose();
      for (const material of ghost.materials.values()) material.dispose();
    }
  }

  private placeGhosts(frame: Frame, placement?: Placement) {
    const members = placement?.members ?? [];
    this.trimGhosts(members.length);
    for (const [index, member] of members.entries()) {
      const profile = profileFor({ kind: member.kind, team: 0 });
      let ghost = this.ghosts[index];
      if (!profile || ghost?.model.profile !== profile) {
        this.trimGhosts(index);
        const asset = profile && this.load(profile);
        if (!profile || !asset) break;
        const model = new ActorModel(profile, asset, this.terrain instanceof LowtideTerrain);
        const copies = new Map<Material, Material>();
        function translucent(source: Material) {
          let copy = copies.get(source);
          if (!copy) {
            copy = source.clone();
            copy.onBeforeCompile = source.onBeforeCompile;
            copy.customProgramCacheKey = () => source.customProgramCacheKey();
            copy.transparent = true;
            copy.opacity *= 0.58;
            copy.alphaTest *= 0.58;
            copy.depthWrite = false;
            copies.set(source, copy);
          }
          return copy;
        }
        model.root.traverse((o) => {
          if (o instanceof Mesh)
            o.material = Array.isArray(o.material)
              ? o.material.map(translucent)
              : translucent(o.material);
        });
        model.sample(
          { clip: profile.idle, key: "preview", start: 0 },
          0,
          false,
        );
        this.field.add(model.root);
        ghost = { model, materials: copies };
        this.ghosts.push(ghost);
      }
      if (placement && ghost.state !== placement.state) {
        ghost.state = placement.state;
        const tint = new Color(placementStates[placement.state].color);
        for (const [source, copy] of ghost.materials) {
          if (
            "color" in source &&
            source.color instanceof Color &&
            "color" in copy &&
            copy.color instanceof Color
          )
            copy.color.copy(source.color).lerp(tint, 0.38);
        }
      }
      const { model } = ghost;
      const sign = this.me ? -1 : 1;
      model.root.position.set(
        sign * (member.x - frame.map.width / 2),
        model.elevation,
        sign * (member.y - frame.map.height / 2),
      );
      model.root.rotation.y = Math.PI + (profile.yaw ?? 0);
      if (member.kind === "sun_disc") model.placeRuin(!!placement?.ruin, true);
    }
  }

  private actorFor(id: number, profile: ModelProfile, skill?: string | null) {
    const asset = this.load(profile, skill);
    let actor = this.actors.get(id);
    const { rig, partner } = modelBinding(profile);
    if (rig.mode === "merge-stances" && !actor && partner) this.load(partner, skill);
    const reuse = actor && reusesRig(actor.profile.asset, profile.asset);
    // Preserve the current rig during an asynchronous workbench transformation.
    if (!asset) return reuse ? actor : undefined;
    if (actor && reuse && asset.worldEnderMaps && !actor.worldEnder) actor.equipWorldEnder(asset.worldEnderMaps);
    if (actor && actor.profile !== profile && reuse) {
      actor.switchForm(profile, asset);
    }
    if (!actor || actor.profile !== profile) {
      actor?.dispose();
      actor = new ActorModel(profile, asset, this.terrain instanceof LowtideTerrain);
      if (this.terrain instanceof LowtideTerrain &&
          (profile.surfaceMode === "tower" || profile.asset.startsWith("nexus-") || profile.asset === "sun_disc")) {
        enableStructureShadows(actor.root);
        actor.castsStructureShadow = true;
      }
      this.field.add(actor.root);
      this.actors.set(id, actor);
    }
    if (skill && castPack(profile, skill)) {
      for (const clip of asset.animations) {
        if (!actor.actions.has(clip.name))
          actor.actions.set(clip.name, actor.mixer.clipAction(clip));
      }
    }
    return actor;
  }

  private resizeBody(actor: ActorModel, id: number, body: Pick<Unit, "kind" | "radius" | "alternateForm">) {
    actor.resize(body);
    if (this.effectBodies.get(id) !== actor.effectBody) {
      this.effectBodies.set(id, actor.effectBody);
      this.resized.add(id);
    }
  }

  private place(actor: ActorModel, u: Unit, frame: Frame, tick: number) {
    const { width, height } = frame.map;
    const sign = this.me ? -1 : 1;
    this.resizeBody(actor, u.id, u);
    actor.placeFlight(u, tick);
    actor.root.visible = u.kind === "demacian_standard"
      ? tick >= standardLanding(u)
      : !rewindHidesBody(u, tick);
    const gate = u.visual?.voidGateOrigin;
    const first = gate && this.load(actor.profile)?.releaseSockets?.thorax;
    const exit = gate && first && u.deployStart !== undefined && u.readyTick !== undefined && tick < u.readyTick
      ? gateExit(gate, u.visual?.voidBirthOrigin ?? u, first, actor.root.scale.x,
        (tick - u.deployStart) / (u.readyTick - u.deployStart)) : undefined;
    const facing = exit?.facing ?? u.facing;
    const lift = placementLift(u, tick);
    actor.root.position.set(
      sign * ((exit ?? u).x - width / 2),
      actor.elevation + lift,
      sign * ((exit ?? u).y - height / 2),
    );
    actor.root.rotation.y =
      (actor.profile.fixedFacing
        ? u.team === this.me
          ? Math.PI
          : 0
        : Math.atan2(sign * facing.x, sign * facing.y)) +
      (actor.profile.yaw ?? 0);
    return lift;
  }

  bodyCenter(id: number, map: Frame["map"]) {
    const actor = this.actors.get(id);
    if (actor?.root.visible) return projectBattlePoint(actor.bodyPoint("center", this.vector), map);
  }

  // The particle-off view draws the same flight path with a simple 2D glyph.
  homingOverlay(shot: Frame["shots"][number], frame: Frame, tick: number) {
    if (shot.direction) return;
    const model = this.actors.get(shot.target);
    const target = frame.units.find(u => u.id === shot.target);
    if (!target) return;
    const aim = resolveTargetPoint(target, "center", frame.map, this.me,
      (_id, part, out) => model?.bodyPoint(part, out), new Vector3());
    if (shot.sourceKind === "apex_turret") resolveTargetPoint(target, "ground", frame.map, this.me, undefined, aim).setY(blastHeight);
    const height = this.actors.get(shot.owner)?.bodyPoint("center", this.vector).y ?? 32;
    homingPosition(shot, target, aim, this.launches.get(shot.id)?.world, height, tick, frame.map, this.me, this.vector);
    return projectBattlePoint(this.vector, frame.map);
  }

  traceActions() {
    return Array.from(this.actors, ([id, actor]) => ({
      id,
      asset: actor.profile.asset,
      rig: actor.root.id,
      ...(actor.worldEnder && { wings: actor.skinMeshes().find(mesh =>
        [mesh.material].flat().some(m => m.name === "Wings"))?.visible }),
      ...actor.playing(true),
    }));
  }

  playing(id: number | undefined) {
    return id === undefined ? undefined : this.actors.get(id)?.playing();
  }

  private pendingMotion: MotionHistory = {};
  private readonly scrapeTrails = new Map<number, TrailPose[]>();
  private readonly idleTrails = new Map<number, Map<string, TrailPose[]>>();
  private readonly clipHistory = new Map<number, Map<string, ClipEmission>>();
  private readonly deaths = new Map<number, DeathBinding>();
  private readonly drainChests = new Map<number, Map<number, Vector3>>();
  private readonly awakenOrigins = new Map<number, Vector3>();

  // Restored poses seed one render. Death effects keep their own lifetime.
  private clearPoseSamples() {
    this.scrapeTrails.clear();
    this.idleTrails.clear();
    this.clipHistory.clear();
    this.drainChests.clear();
    this.awakenOrigins.clear();
  }

  reset(cursor = 0, motion?: MotionHistory) {
    this.pendingMotion = { ...motion };
    this.deaths.clear();
    this.clearPoseSamples();
    this.trimGhosts(0);
    if (this.terrain instanceof LowtideTerrain) this.renderer.shadowMap.needsUpdate = true;
    for (const actor of this.actors.values()) actor.dispose();
    this.actors.clear();
    this.effectBodies.clear();
    this.launches.clear();
    this.controlPoints.clear();
    this.bars.clear();
    this.seq = cursor;
    this.effects.reset(cursor);
  }

  fragmentPosition(owner: number, bone: string, map: Frame["map"]) {
    const point = this.actors.get(owner)?.socket(bone)?.getWorldPosition(this.vector);
    if (!point) return;
    const sign = this.me ? -1 : 1;
    return { x: map.width / 2 + sign * point.x, y: map.height / 2 + sign * point.z };
  }
  private captureBirth(actor: ActorModel, id: number, at: number, start: number, type: "awaken" | "drain" | "scrape") {
    if (type !== "scrape") {
      const chest = actor.socket("Chest");
      if (!chest) return;
      const point = chest.getWorldPosition(new Vector3());
      if (type === "awaken") this.awakenOrigins.set(id, point);
      else {
        let path = this.drainChests.get(id);
        if (!path) this.drainChests.set(id, path = new Map());
        path.set(at, point);
      }
      return;
    }
    const hand = actor.socket("R_Buffbone_Glb_Hand_Loc");
    if (!hand) return;
    let trail = this.scrapeTrails.get(id);
    if (!trail) this.scrapeTrails.set(id, trail = []);
    const age = (at - start) / ticksPerSecond;
    if (trail.at(-1)?.age === age) trail.pop();
    trail.push({ age, position: hand.getWorldPosition(new Vector3()),
      orientation: hand.getWorldQuaternion(new Quaternion()) });
  }

  private restoreBodies(frame: Frame, tick: number) {
    for (const [key, track] of Object.entries(this.pendingMotion)) {
      const id = Number(key);
      const death = track.death;
      const live = frame.units.find(u => u.id === id);
      const body = live ?? death?.[1];
      const last = track.keys.at(-1)?.[1];
      if (!body || !last) {
        delete this.pendingMotion[id];
        continue;
      }
      const unit: Unit = live ?? {
        ...body, id, hp: 0, maxHp: 1, actionSerial: 0, frozen: false,
        attack: null, skill: null, target: null, ...last,
      };
      const profile = profileFor(unit, tick, this.me);
      // Older paths have no pose. Keep the departed actor's launch scale
      // until the jump ends, even after the short ordinary death clip.
      const jumping = death && frame.effectPaths?.some(p => p.kind === "sacrifice" && p.owner === id);
      const pastBody = profile && death && !jumping && !profile.followup && tick >= death[0] + profile.death.ticks;
      if (!profile || (pastBody && !animationClipEffects(profile.asset, profile.death.clip)?.events.some(e => e.finish))) {
        delete this.pendingMotion[id];
        continue;
      }
      // A just-finished cast can still own the exit into locomotion.
      let skill = visibleSkill(unit);
      for (let i = track.keys.length - 1; !skill && i >= 0; i--) {
        const pose = track.keys[i][1];
        skill = pose.skill ?? (profile.empoweredAttack && pose.attack?.empowered
          ? visibleSkill({ ...unit, attack: pose.attack }) : null);
      }
      const actor = this.actorFor(id, profile, skill);
      if (!actor) continue;
      delete this.pendingMotion[id];
      if (pastBody && death) {
        this.place(actor, unit, frame, death[0]);
        this.bindDeath(actor, unit, death[0]);
        actor.dispose();
        this.actors.delete(id);
        continue;
      }
      if (live && track.hit !== undefined) actor.hit(track.hit, track.hit);
      restoreMotion(track, unit, death?.[0] ?? frame.tick, profile, actor.sequence,
        (input, motion, at, frozen, heldUntil) => {
          actor.lastUnit = input;
          actor.sample(motion, at, frozen);
          // Reuse the restored mixer, including the first blended stride.
          // The live body is placed again before anything is drawn.
          if (!live) return;
          const type = track.awaken?.[0] === at ? "awaken" : track.drainSource ? "drain" :
            track.idleTrail ? "idle" : "scrape";
          const sample = type === "awaken" ? track.awaken : type === "drain" ?
            track.drainSource?.find(([t]) => t === at) : type === "idle" ?
              track.idleTrail?.find(([t]) => t === at || (heldUntil !== undefined && t >= at && t < heldUntil)) :
              motion.key === "run" && track.scrape?.find(([t]) => t === at);
          if (!sample) return;
          const [, position, facing, radius, hit] = sample;
          this.place(actor, { ...input, ...position, facing, radius }, frame, at);
          actor.applyHitRoll(at, frozen ? undefined : input, hit ?? -Infinity);
          if (type !== "idle") return this.captureBirth(actor, id, at, motion.start, type);
          let trails = this.idleTrails.get(id);
          if (!trails) this.idleTrails.set(id, trails = new Map());
          const sockets = input.kind === "aurelionsol"
            ? [{ bone: "Star1" }, { bone: "Star2" }] : skinIdleEffects(input.kind);
          for (const { bone } of sockets ?? []) {
            const node = actor.socket(bone);
            if (!node) continue;
            let trail = trails.get(bone);
            if (!trail) trails.set(bone, trail = []);
            const point = node.getWorldPosition(new Vector3());
            const orientation = node.getWorldQuaternion(new Quaternion());
            for (let t = sample[0]; t < (heldUntil ?? at + 1); t++) {
              const age = (t - (unit.deployStart ?? 0)) / ticksPerSecond;
              if (trail.at(-1)?.age === age) trail.pop();
              trail.push({ age, position: point, orientation });
            }
          }
        }, (input, motion, at) => {
          // Inspect the scalar clip clock only. Never replay commands, sounds
          // or a second full skeleton for the outgoing emitter's last step.
          // A star born during Respawn can still be drawn four seconds later.
          const historySeconds = profile.asset === "aurelionsol" ? 4 : 2;
          if (at < frame.tick - historySeconds * ticksPerSecond || input.controls.includes("Stasis")) return;
          const clip = actor.actions.get(motion.clip)?.getClip();
          if (!clip) return;
          const pose = { profileAsset: profile.asset, clip: clip.name, motionKey: motion.key,
            motionStart: motion.start, time: clipTime(motion, at, clip.duration),
            motion, clipDuration: clip.duration };
          for (const emission of clipEmissions(input, pose, at) ?? []) {
            const { mark, generation } = emission;
            if (mark.loop || (!mark.finish && (mark.scaleTime || !mark.frame))) continue;
            let history = this.clipHistory.get(id);
            if (!history) this.clipHistory.set(id, history = new Map());
            emission.born = history.get(generation)?.born ?? emission.born;
            history.set(generation, emission);
          }
        });
      if (death && !live) {
        this.place(actor, unit, frame, death[0]);
        actor.death = death[0];
      }
    }
  }

  private consumeEvents(frame: Frame, tick: number, units: ReadonlyMap<number, Unit>) {
    for (const event of frame.cues ?? []) {
      if (event.seq <= this.seq || event.tick > tick) continue;
      this.seq = event.seq;
      if (event.fact.kind === "died") {
        const actor = this.actors.get(Number(event.fact.data));
        if (actor) {
          // An interrupted entrance has no more model offset. Death and its
          // detached explosion share the body's last public location.
          if (actor.lastUnit?.visual?.voidGateOrigin && event.effectSource)
            this.place(actor, { ...actor.lastUnit, ...event.effectSource, visual: undefined }, frame, event.tick);
          actor.death = event.tick;
        }
      }
      const data = event.fact.data;
      if (event.fact.kind === "damage") {
        const hit = data as { target: number; lost: number; killed: boolean };
        const actor = this.actors.get(hit.target);
        if (actor && !hit.killed) {
          actor.hit(event.tick, tick);
          if (this.collect)
            this.metrics.hitFrames.push({
              target: hit.target,
              tick: event.tick,
            });
        }
      }
      // Body reactions come from seat-local pose state, including on seeks.
      const fired = event.fact.kind === "fired" && Array.isArray(data);
      const strike = this.collect && event.fact.kind === "attackReleased";
      if (!fired && !strike) continue;
      const owner = fired ? data[0] : (data as { source: number }).source;
      const actor = this.actors.get(owner);
      const u = units.get(owner) ?? actor?.lastUnit;
      if (!actor || !u) continue;
      const motion = motionFor(u, actor.profile, event.tick);
      const attackIndex = u.kind === "gnar" && motion.segment !== undefined
        ? motion.segment : (u.attack?.cycle ?? 1) - 1;
      const wildCard = fired && u.kind === "twisted_fate" &&
        frame.shots.some((shot) => shot.id === data[2] && shot.volley);
      const volley = fired && u.kind === "ashe" && data[1] === 0;
      const volleySocket = fired && data[1] === 0 && rigFor(actor.profile.asset).volley?.socket;
      const jinxForm = fired && u.kind === "jinx"
        ? jinxShotForm(frame, data[2], u.alternateForm) : undefined;
      const hand = volleySocket ? actor.socket(volleySocket) : jinxForm !== undefined ? actor.socket(jinxWeapon(jinxForm).socket) : volley
        ? actor.socket("Bow_01")
        : wildCard
          ? actor.socket("R_Hand")
          : actor.hands[attackIndex % actor.hands.length];
      if ((fired && !hand) || (strike && hand)) continue;
      if (
        (!fired && motion.release !== event.tick) ||
        (!fired && motion.marker === undefined)
      )
        continue;
      // Diagnostics must never advance the live mixer. Only projectiles
      // actually need a sampled hand transform.
      if (fired) {
        actor.sample(motion, event.tick, false);
        actor.applyHitRoll(event.tick, u);
        // A late cue has the right clip time but the shooter's newer position and facing.
        const useReleasePose = tick > event.tick && animatedMuzzles.has(u.kind) &&
          (u.kind !== "sun_disc" || Math.floor(tick) > event.tick || u.attack?.release !== event.tick) &&
          frame.shots.some(shot => shot.id === data[2] && shot.releaseFacing);
        if (!useReleasePose) {
          const world = hand!.getWorldPosition(this.vector).clone();
          this.launches.set(data[2], {
            world,
            form: jinxForm,
            tick: event.tick,
            ...projectBattlePoint(world, frame.map),
          });
        }
        this.metrics.launches++;
      } else {
        this.metrics.meleeContacts++;
      }
      this.metrics.maxDisplayDelayMs = Math.max(
        this.metrics.maxDisplayDelayMs,
        (tick - event.tick) * tickMs,
      );
      if (motion.marker !== undefined && motion.release === event.tick) {
        const track = actor.actions.get(motion.clip);
        if (!track) continue;
        const time = fired ? track.time : clipTime(motion, event.tick, track.getClip().duration);
        const error = Math.abs(time - motion.marker);
        this.metrics.maxMarkerError = Math.max(
          this.metrics.maxMarkerError,
          error,
        );
      }
    }
  }

  private prepareCamera(frame: Frame, cinema: boolean, offset: Point) {
    const { width, height, projection } = frame.map;
    const viewWidth = width + 2 * fieldMargin;
    const viewHeight = (height + 2 * fieldMargin) * projection;
    let left = -viewWidth / 2 - offset.x, right = left + viewWidth;
    let top = viewHeight / 2 + offset.y * projection, bottom = top - viewHeight;
    if (this.overlay && !cinema) {
      // The overlay defines map coordinates. The 3D canvas may show more scenery
      // on any side, e.g. on a wide screen or when the workbench is panned.
      const hud = this.overlay.getBoundingClientRect(), scene = this.canvas.getBoundingClientRect();
      if (hud.width && hud.height && scene.width && scene.height) {
        left += (scene.left - hud.left) * viewWidth / hud.width;
        right = left + scene.width * viewWidth / hud.width;
        top -= (scene.top - hud.top) * viewHeight / hud.height;
        bottom = top - scene.height * viewHeight / hud.height;
      }
    }
    const w = Math.max(
      1,
      Math.round(this.canvas.clientWidth * Math.min(devicePixelRatio, 2)),
    );
    const h = Math.max(
      1,
      Math.round(this.canvas.clientHeight * Math.min(devicePixelRatio, 2)),
    );
    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      this.renderer.setSize(w, h, false);
    }
    if (this.camera.left !== left || this.camera.right !== right ||
        this.camera.top !== top || this.camera.bottom !== bottom || this.camera.far !== height * 5) {
      Object.assign(this.camera, {
        left, right, top, bottom,
        near: 1,
        far: height * 5,
      });
      this.camera.position.set(
        0,
        projection * height * 2,
        Math.sqrt(1 - projection ** 2) * height * 2,
      );
      this.camera.lookAt(0, 0, 0);
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();
    }
    if (cinema) {
      this.orbit ??= new ReplayCamera(this.scene, this.canvas, frame.map);
      this.orbit.resize(w,h);
    } else if (this.orbit) {
      this.orbit.dispose();
      this.orbit = undefined;
    }
    return this.orbit?.camera ?? this.camera;
  }

  private placeBodies(frame: Frame, deployed: Unit[], tick: number, deathTick: number) {
    const { width, height, projection } = frame.map;
    const visible = new Set<number>();
    const vertical = Math.sqrt(1 - projection ** 2) / projection;
    this.restoreBodies(frame, tick);
    for (const live of deployed) {
      const pose = live.frozenPose;
      const u = pose ? { ...live, ...pose, frozen: false } : live;
      const poseTick = pose?.tick ?? tick;
      const profile = profileFor(u, poseTick, this.me);
      if (!profile) continue;
      if (this.pendingMotion[u.id]) continue;
      const actor = this.actorFor(u.id, profile, u.skill ?? visibleSkill(live));
      if (!actor) continue;
      const lift = this.place(actor, u, frame, poseTick);
      if (u.kind === "sun_disc")
        actor.placeRuin(
          !!frame.ruinedTowers?.some((r) => r.x === u.x && r.y === u.y),
          u.team === this.me,
        );
      actor.passiveSword?.update(poseTick / ticksPerSecond, !!u.visual?.deathbringerReady);
      if (actor.worldEnder) {
        const window = u.visual?.worldEnder;
        const end = window?.[1] ?? u.visual?.formStart ?? Infinity;
        actor.worldEnder.update(window ? (poseTick - window[0]) / ticksPerSecond : 2, (end - poseTick) / ticksPerSecond, poseTick / ticksPerSecond);
      }
      actor.lastUnit = u;
      visible.add(u.id);
      this.bars.set(u.id, actor.head(u, projection) + lift * vertical);
    }

    const falling = new Set<number>();
    for (const spell of frame.spells) {
      if (spell.key !== "airdrop_bear" || tick >= spell.impact) continue;
      const profile = profileFor({ kind: "tibbers", team: spell.team }, tick, this.me);
      if (!profile) continue;
      this.load(profile);
      const progress = bearFallProgress(spell, tick);
      if (progress < 0) continue;
      // The descent has no combat body. The host spawns the troop on impact.
      const id = -spell.id;
      const actor = this.actorFor(id, profile);
      if (!actor) continue;
      falling.add(id);
      const sign = this.me ? -1 : 1;
      actor.root.position.set(sign * (spell.position.x - width / 2),
        actor.elevation + 320 * (1 - progress * progress), sign * (spell.position.y - height / 2));
      actor.root.rotation.y = spell.team === this.me ? Math.PI : 0;
      actor.sample({ clip: profile.idle, key: "fall", start: 0 }, 2, false);
    }

    for (const path of frame.effectPaths ?? []) {
      const stage = path.kind === "tower_break_1" ? 1 : path.kind === "tower_break_2" ? 2 : path.kind === "princess_tower" ? 3 : 0;
      if (!stage || !path.pose || deathTick < path.start) continue;
      const profile = profileFor({kind: "princess_tower", team: Number(path.team === "Red")}, tick, this.me)!;
      this.actorFor(path.owner, profile)?.restoreTowerBreak(stage, path.start, deathTick);
    }
    const ruins = new Set<number>();
    for (const ruin of frame.ruinedTowers ?? []) {
      const profile = profileFor({ kind: "princess_tower", team: ruin.team }, tick, this.me)!;
      const actor = this.actorFor(ruin.id, profile);
      if (!actor) continue;
      ruins.add(ruin.id);
      const sign = this.me ? -1 : 1;
      actor.root.position.set(
        sign * (ruin.x - width / 2),
        actor.elevation,
        sign * (ruin.y - height / 2),
      );
      actor.root.rotation.y = ruin.team === this.me ? Math.PI : 0;
      actor.sampleTower(
        {
          clip: profile.death.clip,
          key: "ruin",
          start: tick - 1,
          end: tick,
          blend: 0,
        },
        deathTick,
        false,
      );
    }
    return { visible, falling, ruins };
  }

  private bindDeath(actor: ActorModel, unit: Unit, start: number) {
    const { asset, death } = actor.profile;
    const clip = actor.actions.get(death.clip)?.getClip();
    if (!clip) return;
    const binding = deathBinding(unit, asset, start, death.ticks, clip, actor.root, actor.effectBody,
      name => actor.socket(name));
    if (binding) this.deaths.set(unit.id, binding);
  }

  private sampleBodies(frame: Frame, units: ReadonlyMap<number, Unit>, deployed: Unit[],
    tick: number, deathTick: number, bodies: ReturnType<BattleModels["placeBodies"]>) {
    const { visible, falling, ruins } = bodies;
    const { width, height } = frame.map;
    let discBases: Pick<Unit, "x" | "y">[] | undefined;
    let standards: Unit[] | undefined;
    let pillars: { unit: Unit; death?: number; useModel: boolean }[] | undefined;
    let tentacles: { unit: Unit; death?: number; ticks: number }[] | undefined;
    for (const path of frame.effectPaths ?? []) {
      if (!["apex_turret", "voidmite", "gold_ward", "powder_keg", "inhibitor", "nexus", "sun_disc"].includes(path.kind) ||
          !path.pose || tick < path.start || (path.kind !== "nexus" && tick >= path.pose.cast_end)) continue;
      // After the model and its base leave together, only detached dust remains.
      // At match end deathTick can keep advancing while the last frame is held.
      if (path.kind === "sun_disc" && deathTick >= path.pose.cast_end) continue;
      const profile = profileFor({kind: path.kind, team: Number(path.team === "Red")}, tick, this.me);
      const actor = profile && this.actorFor(path.owner, profile);
      if (!actor) continue;
      actor.resize({ kind: path.kind, radius: path.pose.radius });
      const sign = this.me ? -1 : 1, origin = path.path[0], facing = path.pose.facing;
      actor.root.position.set(sign*(origin.x-width/2), actor.elevation, sign*(origin.y-height/2));
      actor.root.rotation.y = (profile.fixedFacing
        ? Number(path.team === "Red") === this.me ? Math.PI : 0
        : Math.atan2(sign*facing.x, sign*facing.y)) + (profile.yaw ?? 0);
      if (path.kind === "sun_disc") {
        // The combat unit is gone, but the death clip still shows its foundation.
        // A tower ruin or a replacement disc already supplies its own opening.
        const shared = frame.ruinedTowers?.some(r => r.x === origin.x && r.y === origin.y) ||
          deployed.some(u => u.kind === "sun_disc" && u.x === origin.x && u.y === origin.y) ||
          discBases?.some(p => p.x === origin.x && p.y === origin.y);
        actor.placeRuin(!!shared, Number(path.team === "Red") === this.me);
        if (!shared) (discBases ??= []).push(origin);
      }
      actor.death = path.start;
    }
    const leaps = new Map(
      (frame.effectPaths ?? [])
        .filter((p) => p.kind === "sacrifice")
        .map((p) => [p.owner, p]),
    );
    for (const p of leaps.values()) {
      if (!this.actors.has(p.owner)) {
        const profile = profileFor({
          kind: "void_spawn",
          team: p.team === "Blue" ? 0 : 1,
        });
        if (profile) this.actorFor(p.owner, profile);
      }
    }
    for (const [id, current] of this.actors) {
      if (falling.has(id)) continue;
      let actor = current;
      const leap = leaps.get(id);
      const live = leap || ruins.has(id) || actor.death !== undefined ? undefined : units.get(id);
      // Let final hits settle while the last simulation step is held.
      actor.updateSurface(deathTick, live, this.me, this.effects.quality !== "off");
      if (leap) {
        if (leap.pose) this.resizeBody(actor, id, { kind: leap.sourceKind ?? "void_spawn", radius: leap.pose.radius });
        actor.root.visible = tick < leap.impact;
        actor.death = undefined;
        const a = leap.path[0],
          b = leap.path[1],
          sign = this.me ? -1 : 1;
        const progress = Math.min(
          1,
          Math.max(0, (tick - leap.start) / (leap.impact - leap.start)),
        );
        actor.root.rotation.y =
          Math.atan2(sign * (b.x - a.x), sign * (b.y - a.y)) +
          (actor.profile.yaw ?? 0);
        const motion = {
          key: "sacrifice",
          clip: actor.profile.attacks[0].clip,
          start: leap.start,
          end: leap.impact,
          clipEnd: voidImpact.seconds,
          blend: 0,
        };
        const offset = this.vector.copy(actor.sacrificeOffset!).multiplyScalar(actor.root.scale.x * progress)
          .applyQuaternion(actor.root.quaternion);
        actor.root.position.set(
          sign * (a.x + (b.x - a.x) * progress - width / 2) - offset.x,
          actor.elevation,
          sign * (a.y + (b.y - a.y) * progress - height / 2) - offset.z,
        );
        actor.sample(motion, tick, false);
        continue;
      }
      if (actor.profile.asset === "voidfish" || actor.profile.asset === "voidfish_ranged")
        actor.root.visible = actor.death !== undefined || !this.effects.hidesVoidfishBody(units.get(id), deathTick, actor.root);
      if (ruins.has(id)) continue;
      if (actor.death !== undefined) actor.passiveSword?.update(deathTick / ticksPerSecond, false);
      const follow = actor.profile.followup;
      if (actor.death !== undefined && follow && !actor.deathFollow) {
        const start =
          actor.death + (follow.immediate ? 0 : actor.profile.death.ticks);
        if (deathTick >= start) {
          const next = followupProfile(actor.profile)!;
          const body = this.load(next);
          if (!body) continue;
          const replacement = new ActorModel(next, body);
          replacement.root.position.copy(actor.root.position);
          replacement.root.position.y = replacement.elevation;
          replacement.root.rotation.copy(actor.root.rotation);
          replacement.death = start;
          replacement.deathFollow = {
            clip: follow.clip,
            blend: 0,
            ticks:
              follow.ticks ??
              replacement.actions.get(follow.clip)!.getClip().duration * ticksPerSecond,
          };
          actor.dispose();
          this.field.add(replacement.root);
          this.actors.set(id, replacement);
          // A seek may land anywhere in (or past) the follow-up clip.
          // Sample the replacement immediately, including its first frame.
          actor = replacement;
          actor.updateSurface(deathTick, undefined, this.me, this.effects.quality !== "off");
        }
      }
      actor.nexusTrails?.update(actor.root, actor.death === undefined || this.effects.quality === "off"
        ? -1 : (deathTick - actor.death) / ticksPerSecond, this.effects.root);
      if (actor.profile.asset === "pillar_of_ice") {
        // Keep the GLB as a fallback until the native mesh actually draws.
        const preview = actor.root.getObjectByName("IcePillar");
        if (preview) preview.visible = true;
        if (actor.lastUnit && (live || (actor.death !== undefined && deathTick < actor.death + actor.profile.death.ticks)))
          (pillars ??= []).push({ unit: live ?? actor.lastUnit, death: actor.death, useModel: actor.hasSurfaceOverride });
      }
      if (actor.profile.asset === "demacian_standard") {
        // The GLB also serves model-only previews, where there is no particle pass.
        if (actor.previewBanner) actor.previewBanner.visible = this.effects.quality === "off";
        if (actor.root.visible && actor.lastUnit) (standards ??= []).push(actor.lastUnit);
      }
      const death = actor.deathFollow ?? actor.profile.death;
      if (actor.profile.asset === "soul_tentacle" && actor.lastUnit &&
          (live || (actor.death !== undefined && deathTick < actor.death + death.ticks)))
        (tentacles ??= []).push({ unit: live ?? actor.lastUnit, death: actor.death, ticks: death.ticks });
      const u = units.get(id);
      if (
        actor.death !== undefined &&
        (deathTick < actor.death + death.ticks || !!actor.profile.intro)
      ) {
        // A unit killed during placement must not hang at the last live height.
        if (actor.lastUnit && idlePlacements.has(actor.lastUnit.kind))
          actor.root.position.y = actor.elevation + placementLift(actor.lastUnit, deathTick);
        actor.sample(
          {
            key: "death",
            clip: death.clip,
            blend: death.blend,
            clipEnd: death.clipEnd,
            start: actor.death,
            end:
              actor.death +
              (death.holdEnd
                ? actor.actions.get(death.clip)!.getClip().duration * ticksPerSecond
                : death.ticks),
          },
          deathTick,
          false,
        );
        if (actor.lastUnit && animationClipEffects(actor.profile.asset, death.clip) && !this.deaths.has(id))
          this.bindDeath(actor, actor.lastUnit, actor.death);
        if (actor.kayleWings) {
          const binding = this.deaths.get(id);
          const dissolve = binding?.events.find(e => e.mark.system === "kayle/dissolve");
          actor.kayleWings.dissolve(!!binding && !!dissolve &&
            this.effects.quality !== "off" && this.effects.tracks.has(dissolve.mark.system) &&
            (deathTick - binding.start) * binding.secondsPerTick >= dissolve.first);
        }
        if (actor.profile.asset === "aurelionsol") {
          // Skin0 Death hides both body groups *before* sampling attached
          // meshes. Otherwise a seek shows an extra ShinyAvatar for one step.
          actor.showDragonBody(this.effects.quality === "off" || !this.effects.tracks.has("aurelionsol/death"));
        }
      } else if (u && visible.has(id)) {
        actor.kayleWings?.dissolve(false);
        const ended = !!frame.result && (u.kind === "aatrox" || u.kind === "pantheon");
        const sampleTick = ended ? deathTick : u.frozenPose?.tick ?? tick;
        const frozen = !ended && (u.frozen || u.controls.includes("Stasis"));
        // The first paint of a step may land between snapshots. Seed the
        // same socket pose as a seek, then restore the interpolated body.
        const awaken = u.visual?.formStart !== undefined && frame.tick <= u.visual.formStart + 1 &&
          !this.awakenOrigins.has(id);
        const drain = !!u.visual?.drainTargets?.length;
        if ((u.kind === "fiddlesticks" || u.kind === "scarecrow") && u.stepOrigin && !frozen &&
            (actor.sampledTick ?? -Infinity) < frame.tick && (awaken || drain || walking(u))) {
          const step = { ...u, ...u.stepOrigin };
          const pose = actor.sequence.resolve(motionFor(step, actor.profile, frame.tick), frame.tick);
          actor.sample(pose, frame.tick, false);
          if (awaken || drain || pose.key === "run") {
            this.place(actor, step, frame, frame.tick);
            actor.applyHitRoll(frame.tick, step);
            this.captureBirth(actor, id, frame.tick, pose.start, awaken ? "awaken" : drain ? "drain" : "scrape");
            this.place(actor, u, frame, sampleTick);
            actor.applyHitRoll(deathTick, u);
          }
        }
        const motion = motionFor(actor.lastUnit ?? u, actor.profile, sampleTick, ended ? frame.tick : undefined);
        if (actor.profile.surfaceMode === "tower")
          actor.sampleTower(motion, tick, frozen, sampleTick);
        else
          actor.sample(
            actor.sequence.resolve(motion, sampleTick, frozen),
            sampleTick,
            frozen,
          );
      } else {
        actor.dispose();
        this.actors.delete(id);
        if (actor.castsStructureShadow) this.renderer.shadowMap.needsUpdate = true;
      }
    }
    if (this.terrain instanceof LowtideTerrain) {
      for (const actor of this.actors.values()) {
        if (actor.structureShadowChanged()) this.renderer.shadowMap.needsUpdate = true;
      }
    }
    return { discBases, standards, pillars, tentacles };
  }

  private updateLaunches(frame: Frame, units: ReadonlyMap<number, Unit>, tick: number) {
    const { width, height } = frame.map;
    // Keep each release point available to both the native particle and 2D view.
    // On seek, moving weapons need their release pose instead of the current pose.
    const anchoredShots = new Set<number>();
    const tails = frame.presentation.shotTails;
    const shots = tails?.length ? frame.shots.concat(tails.map(t => t.shot)) : frame.shots;
    for (const shot of shots) {
      const tower = shot.sourceKind === "princess_tower";
      if (!tower && !animatedMuzzles.has(shot.sourceKind)) continue;
      anchoredShots.add(shot.id);
      if (this.launches.has(shot.id)) continue;
      let world: Vector3 | undefined;
      if (tower) {
        world = this.actors.get(shot.owner)?.hands[0]?.getWorldPosition(new Vector3());
      } else {
        const profile = profileFor({kind: shot.sourceKind, team: shot.team}, tick, this.me)!;
        const volley = shot.volley && rigFor(profile.asset).volley;
        const asset = this.load(profile, volley ? volley.skill : undefined);
        if (!asset) continue;
        const segment = shot.cycle ? shot.cycle - 1 : shot.segment ?? 0;
        const owner = units.get(shot.owner);
        const sockets = asset.releaseSockets?.attacks;
        let local: Vector3 | undefined;
        if (volley) {
          local = asset.volleySocket;
        } else if (shot.sourceKind === "sun_disc") {
          if (shot.releaseReadyTick === undefined || !shot.releaseFacing) continue;
          local = discReleaseSocket(profile, asset, segment, shot.born - shot.releaseReadyTick);
        } else if (shot.sourceKind === "apex_turret" && shot.empowered) {
          local = asset.releaseSockets?.beam;
        } else {
          local = sockets?.[segment % sockets.length];
        }
        if (!local) continue;
        const facing = shot.releaseFacing ?? owner?.facing ?? {
          x: shot.position.x - shot.origin.x, y: shot.position.y - shot.origin.y,
        };
        const sign = this.me ? -1 : 1;
        const yaw = Math.atan2(sign * facing.x, sign * facing.y) + (profile.yaw ?? 0);
        const growth = bodyGrowth({kind: shot.sourceKind, radius: shot.releaseRadius ?? owner?.radius ?? 0});
        const scale = profile.scale * growth;
        const release = frame.presentation.shotPaths?.[shot.id]?.[0]?.[3];
        const [center, hit] = release ?? [shot.origin, null];
        world = new Vector3(local.x * Math.cos(yaw) + local.z * Math.sin(yaw), local.y,
          local.z * Math.cos(yaw) - local.x * Math.sin(yaw)).multiplyScalar(scale);
        if (hit != null && !profile.events?.hit)
          world.applyAxisAngle(this.vector.set(0, 0, 1), hitRoll(shot.owner, shot.born - hit));
        world.x += sign * (center.x - width / 2);
        world.y += modelElevation(profile, asset.bodyRange.center, asset.flightBaseY ?? asset.bounds.min.y, scale);
        world.z += sign * (center.y - height / 2);
      }
      if (world) this.launches.set(shot.id, { world, tick: shot.born, ...projectBattlePoint(world, frame.map) });
    }
    for (const [id, launch] of this.launches)
      if (tick - launch.tick > 3 && !anchoredShots.has(id)) this.launches.delete(id);
  }

  private updateAttachments(frame: Frame, deployed: Unit[], deathTick: number, { standards, pillars, tentacles }: Pick<EffectModels, "standards" | "pillars" | "tentacles">) {
    // HUD marks sample the same pose as their 3D contact effects.
    for (const u of deployed) {
      if (!u.visual?.blind) continue;
      const actor = this.actors.get(u.id);
      if (actor) this.controlPoints.set(u.id, {
        head: projectBattlePoint(actor.bodyPoint("head", this.vector), frame.map),
      });
    }
    for (const [id, binding] of this.deaths) if (deathTick >= binding.until) this.deaths.delete(id);
    this.effects.render(frame, deathTick, {
      deaths: this.deaths,
      standards, pillars, tentacles,
      scrapeTrails: this.scrapeTrails,
      idleTrails: this.idleTrails,
      clipHistory: this.clipHistory,
      drainChests: this.drainChests,
      awakenOrigins: this.awakenOrigins,
      launches: this.launches,
      bars: this.bars,
      unitBodies: this.effectBodies,
      resized: this.resized,
      anchor: (id, hand) => {
        const actor = this.actors.get(id);
        return hand
          ? actor?.hands[0]?.getWorldPosition(this.vector)
          : actor?.root.position;
      },
      skin: (id) => this.actors.get(id)?.skinMeshes(),
      skinFade: (id) => this.actors.get(id)?.fade,
      deathClip: profile => this.load(profile)?.animations.find(c => c.name === profile.death.clip),
      socket: (id, name) => this.actors.get(id)?.socket(name),
      model: (id) => this.actors.get(id)?.root,
      playing: (id) => this.actors.get(id)?.playing(),
      modelPoint: (id, slot, out) => {
        const actor = this.actors.get(id);
        if (actor) return actor.bodyPoint(slot, out);
        // A contact can outlive the victim's short Death animation. Rebuild
        // its reference centre from the last public body without reviving it.
        const body = frame.presentation.motion?.[id]?.death?.[1];
        if (!body || slot !== "center") return;
        const profile = profileFor(body, deathTick, this.me);
        const asset = profile && this.load(profile);
        if (!profile || !asset) return;
        const range = profile.air ? asset.airBodyRange ?? asset.bodyRange : asset.bodyRange;
        const scale = profile.scale * bodyGrowth(body);
        const floor = modelElevation(profile, range.center, asset.flightBaseY ?? asset.bounds.min.y, scale);
        const sign = this.me ? -1 : 1;
        return out.set(sign * (body.x - frame.map.width / 2), floor + range.center * scale,
          sign * (body.y - frame.map.height / 2));
      },
      entrancePath: (unit, name) => {
        const actor = this.actors.get(unit.id);
        const profile = actor?.profile;
        if (!profile?.deploy) return;
        const asset = this.load(profile);
        const socket = asset?.scene.getObjectByName(name);
        const clip = asset?.animations.find(a => a.name === profile.deploy);
        if (!asset || !socket || !clip) return;
        const gate = unit.visual?.voidGateOrigin;
        const landing = unit.visual?.voidBirthOrigin ?? unit;
        const first = asset.releaseSockets?.thorax;
        const sign = this.me ? -1 : 1;
        const { width, height } = frame.map;
        const forward = this.effects.facing(unit.team);
        const scale = profile.scale * voidBirthGrowth(unit);
        const elevation = groundElevation(profile, scale);
        return entrancePath(clip, asset.scene, socket, (progress, matrix) => {
          const exit = gate && first && gateExit(gate, landing, first, scale, progress);
          const { x, y } = exit ?? landing;
          const face = exit?.facing ?? forward;
          matrix.makeRotationY(Math.atan2(sign * face.x, sign * face.y) + (profile.yaw ?? 0));
          matrix.scale(this.vector.setScalar(scale));
          matrix.setPosition(sign * (x - width / 2), elevation, sign * (y - height / 2));
        });
      },
      leapImpact: (source) => {
        const profile = profileFor(source)!;
        const asset = this.load(profile);
        const impact = asset?.releaseSockets?.impact;
        if (!asset || !impact) return;
        const growth = bodyGrowth(source);
        const body = effectBody(profile.asset, asset.bounds.max.y - asset.bounds.min.y, profile.scale, growth);
        const height = groundElevation(profile) + impact.point.y * profile.scale * growth;
        return { body, height, rotation: impact.rotation };
      },
      releasedBody: shot => {
        if (shot.releaseRadius === undefined) return;
        const source = { kind: shot.sourceKind, team: shot.team, alternateForm: shot.form, radius: shot.releaseRadius };
        const profile = profileFor(source, deathTick, this.me);
        const bounds = profile && this.load(profile)?.bounds;
        if (profile && bounds) return effectBody(profile.asset, bounds.max.y - bounds.min.y, profile.scale, bodyGrowth(source));
      },
    });
    this.clearPoseSamples();
    for (const { unit } of tentacles ?? []) {
      const skin = this.effects.instances.get("unit/" + unit.id + "/soul_tentacle/avatar")?.actor;
      this.actors.get(unit.id)?.useTentacleAvatar(!!skin?.drawn);
    }
    for (const [id, death] of this.deaths) {
      if (death.unit.kind !== "aurelionsol") continue;
      // Keep the model on the first empty frame or while loading.
      const actor = this.actors.get(id);
      if (!actor) continue;
      const avatar = death.events.find(e => e.mark.system === "aurelionsol/death");
      if (avatar && this.effects.instances.get(avatar.key)?.actor?.drawn) continue;
      actor.showDragonBody(true);
    }
    for (const id of this.effectBodies.keys()) if (!this.actors.has(id)) this.effectBodies.delete(id);
  }

  // Pose order matters. Bind live rigs before cues and read sockets only after
  // the final sample. A settled game may still advance its death clock.
  render(frame: Frame, tick: number, deathTick = tick, cinema = false, placement?: Placement, offset = { x: 0, y: 0 }) {
    this.resized.clear();
    this.placeGhosts(frame, placement);
    this.metrics.previewModels = this.ghosts.length;
    this.metrics.hitFrames.length = 0;
    const { width, height } = frame.map;
    const camera = this.prepareCamera(frame, cinema, offset);
    const groundSpells = spellsWithGroundWarnings(frame, tick);
    let markCapacity = frame.units.length + groundSpells.length;
    for (const unit of frame.units) if (unit.kind === "pillar_of_ice") markCapacity++;
    if (markCapacity > this.ground.capacity) {
      this.ground.dispose();
      this.ground = new GroundMarks(
        2 ** Math.ceil(Math.log2(markCapacity)),
      );
      this.scene.add(this.ground.mesh);
    }
    const deployed = frame.units.filter(u=>(u.deployStart??0)<=tick);
    this.ground.update(deployed, groundSpells, this.me, width, height, tick);
    this.controlPoints.clear();
    this.bars.clear();
    const bodies = this.placeBodies(frame, deployed, tick, deathTick);
    const { visible, ruins } = bodies;
    const units = new Map(frame.units.map((u) => [u.id, u]));
    this.consumeEvents(frame, tick, units);
    const attachments = this.sampleBodies(frame, units, deployed, tick, deathTick, bodies);
    const visuals = withBeamTails(frame, deathTick);
    this.updateLaunches(visuals, units, tick);
    this.updateAttachments(visuals, deployed, deathTick, attachments);
    const { discBases } = attachments;
    // Do not cut a hole before the backing mesh has actually arrived.
    const complete = visible.size === frame.units.length && ruins.size === (frame.ruinedTowers?.length ?? 0);
    const terrainFrame = complete ? frame : {
      ...frame,
      units: deployed.filter(u => visible.has(u.id) &&
        !(u.kind === "sun_disc" && frame.ruinedTowers?.some(r => r.x === u.x && r.y === u.y))),
      ruinedTowers: frame.ruinedTowers?.filter(r => ruins.has(r.id)),
    };
    this.terrain.update(discBases ? { ...terrainFrame, discBases } : terrainFrame, this.me);
    // Some effect passes hide the actors. Refresh the cached objective shadows
    // in the final, fully visible scene rather than in a terrain-only pass.
    const refreshShadows = this.renderer.shadowMap.enabled && this.renderer.shadowMap.needsUpdate;
    if (refreshShadows) this.renderer.shadowMap.needsUpdate = false;
    this.effects.backdrop.capture(
      this.renderer,
      this.scene,
      camera,
      this.effects.root,
      this.effects.needsBackdrop,
      [this.field, this.ground.mesh],
      this.effects.hitReceivers,
    );
    if (refreshShadows) this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, camera);
    this.metrics.actors = this.actors.size;
    this.metrics.calls = this.renderer.info.render.calls;
    this.metrics.triangles = this.renderer.info.render.triangles;
  }
  dispose() {
    this.disposed = true;
    this.reset();
    this.terrain.dispose();
    if (this.ownsResources) this.resources.dispose();
    this.assets.clear();
    this.orbit?.dispose();
    this.ground.dispose();
    this.effects.dispose();
    this.renderer.dispose();
  }
}
