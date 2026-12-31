import { ticksAt, ticksPerSecond } from "../battle/time.ts";
import { bodyOpacity, flowPhase, showUntargetable } from "../battle/status-effects";
import { bodyFadeUniforms } from "../effects/special/body-fade";
import { NexusTrails } from "./nexus-trails";
import { rigFor } from "../motion/rig.ts";
import { passiveSwordMaterial, applyWorldEnderBlade, worldEnderMaterial } from "./aatrox-materials";
import { enrageWings } from "./kayle-materials";
import { frostFlakes } from "./control-frost";
import { voidHornLight } from "./void-empowerment";
import { voidEmpowerment } from "../bindings/void-spawn";
import { bodyGrowth, effectBody, type EffectBody } from "../effects/size/dimensions";
import { AnimationAction, Box3, Color, Material, Mesh, Object3D, SkinnedMesh, Vector3 } from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { anchorBone, type BodyAnchor } from "../geometry/anchors";
import { dynamicBodyPoint, shieldFits, type BodyRange } from "./model-body";
import { modelElevation } from "../geometry/model-height";
import { airborneCenterHeight } from "../battle/projection";
import { applyDockStructureMaterials } from "../terrain/lowtide-structures";
import { visualRadius } from "./health-bars";
import { type Unit } from "../battle/frame";
import { MotionSequence, type ModelProfile, type Motion } from "../motion/index";
import { fadedSurface, modelSurfaces } from "./surfaces.ts";
import { type ModelAsset } from "./assets.ts";
import { AnimationPlayer } from "./player.ts";

// The ground rings use these sRGB colours. Surface mixing happens in linear light.
const alliedHit = new Color(0x338cff);
const enemyHit = new Color(0xff3d2e);
const flashTicks = ticksAt(.1);
const shakeTicks = ticksAt(.15);
const shakeAngle = 3 * Math.PI / 180;

export function hitRoll(id: number, age: number) {
  if (age < 0 || age >= shakeTicks) return 0;
  return (id % 2 ? 1 : -1) * shakeAngle * Math.cos(Math.PI * age) * (1 - age / shakeTicks);
}

export function referenceAnchorHeight(slot: "modelBase" | "head" | "center", bounds: Box3, centerY: number) {
  if (slot === "modelBase") return bounds.min.y;
  if (slot === "head") return bounds.min.y + 0.85 * (bounds.max.y - bounds.min.y);
  return centerY;
}

// The two native Disk attacks contain only the masked tracks. Keep Default
// running on every other channel without averaging the firing bones with idle.
export class ActorModel {
  readonly root: Object3D;
  private readonly player: AnimationPlayer;
  get mixer() { return this.player.mixer; }
  get sampledTick() { return this.player.sampledTick; }
  get actions() { return this.player.actions; }
  readonly nexusTrails?: NexusTrails;
  hands: (Object3D | undefined)[] = [];
  private bounds: Box3;
  private baseBodyHeight: number;
  private lastHit = -Infinity;
  private hitStart = -Infinity;
  private shakeCancelled = false;
  get hasSurfaceOverride() { return this.surface !== "normal"; }
  private surface: "normal" | "hit" | "freeze" | "stasis" | "empowered" = "normal";
  private voidTime = { value: -1 };
  private hornLight?: ReturnType<typeof voidHornLight>;
  private controlSurface = { value: 0 };
  private hitColor = { value: alliedHit };
  private hitStrength = { value: 0 };
  readonly fade = bodyFadeUniforms(this.hitColor, this.hitStrength);
  private frostTime = { value: 0 };
  private flakes?: ReturnType<typeof frostFlakes>;
  private surfaceMeshes?: {
    mesh: Mesh;
    normal: Mesh["material"];
    effect: Mesh["material"];
    faded?: Mesh["material"];
    attached: boolean;
    flashes: boolean;
  }[];
  private surfaceMaterials = new Map<Material, Material>();
  private dockMaterials: Material[];
  readonly passiveSword?: ReturnType<typeof passiveSwordMaterial>;
  readonly kayleWings?: ReturnType<typeof enrageWings>;
  worldEnder?: ReturnType<typeof worldEnderMaterial>;
  hit(eventTick: number, displayTick: number) {
    if (eventTick - this.lastHit < ticksAt(.18) || displayTick - eventTick > 3) return;
    this.lastHit = eventTick;
    this.hitStart = displayTick;
    this.shakeCancelled = false;
  }
  private updateHit(age: number, unit: Unit | undefined, viewer: number) {
    const flash = !!unit && age >= 0 && age < flashTicks;
    if (flash) {
      this.hitColor.value = unit.team === viewer ? alliedHit : enemyHit;
      const tower = this.profile.surfaceMode === "tower" || !!this.profile.intro;
      this.hitStrength.value = tower ? .22 * (1 - age / flashTicks) : .32;
    } else this.hitStrength.value = 0;

    return flash;
  }

  // A detached particle must inherit the same roll on every replay, even
  // when the first paint of the hit happened partway through a step.
  applyHitRoll(tick: number, unit: Unit | undefined, start = this.lastHit) {
    const age = tick - start;
    // Roll after facing so the feet stay planted even when the unit turns.
    // Dummies (including the troop dummy) and kegs have their own hit clips.
    const roll = !this.shakeCancelled && unit && !unit.structure && !this.profile.events?.hit
      ? hitRoll(unit.id, age) : 0;
    if (this.root.rotation.z !== roll) this.root.rotation.set(0, this.root.rotation.y, roll, "ZXY");
  }

  private updateVoidHorn(age: number) {
    if (age >= 0 && !this.hornLight) {
      const horn = this.socket(voidEmpowerment.socket);
      if (horn) horn.add(this.hornLight = voidHornLight());
    }
    if (this.hornLight) {
      this.hornLight.visible = age >= 0;
      this.hornLight.material.opacity = .85 * (.94 + .06 * Math.sin(age * 2.7));
    }
  }

  previewVoidEmpowerment(age: number, rim: boolean, horn: boolean) {
    this.voidTime.value = rim ? age : -1;
    this.updateVoidHorn(horn ? age : -1);
    this.applySurface(rim ? "empowered" : "normal", 1);
    return Number(rim) + Number(this.hornLight?.visible ?? false);
  }

  updateSurface(tick: number, unit: Unit | undefined, viewer: number, showEffects: boolean, pixelScale = 1, previewHitStart?: number) {
    const stasis = unit?.controls.includes("Stasis");
    this.kayleWings?.update(tick, showEffects && !stasis
      ? (unit ?? this.lastUnit)?.visual?.kayleEnrage : undefined, this.death);
    const frozen = unit?.frozen || unit?.controls.includes("Freeze");
    // A thaw must not resume the previous shake. The workbench samples each preview independently.
    if (frozen) this.shakeCancelled = true;
    else if (previewHitStart !== undefined) this.shakeCancelled = false;
    const flash = this.updateHit(tick - (previewHitStart ?? this.hitStart), stasis ? undefined : unit, viewer);
    this.applyHitRoll(tick, stasis ? undefined : unit, previewHitStart);
    const voidStart = unit?.visual?.voidEmpowerStart;
    this.voidTime.value = voidStart !== undefined && showEffects ? (tick - voidStart) / ticksPerSecond : -1;
    this.updateVoidHorn(stasis ? -1 : this.voidTime.value);
    const next = !unit ? "normal" : stasis ? "stasis"
      : frozen ? "freeze" : flash ? "hit"
      : this.voidTime.value >= 0 ? "empowered" : "normal";
    this.controlSurface.value = next === "freeze" ? 1 : 0;
    if (next === "freeze" && unit) {
      this.frostTime.value = Math.max(0, tick - (unit.visual?.controlStarts?.Freeze ?? 0)) / ticksPerSecond;
      if (showEffects && !this.flakes) {
        this.flakes = frostFlakes(unit.id, this.frostTime);
        this.root.add(this.flakes);
      }
      if (this.flakes) {
        if (this.flakes.scale.y !== this.baseBodyHeight) this.flakes.scale.setScalar(this.baseBodyHeight);
        this.flakes.material.uniforms.bodyScale.value = this.effectBody.designScale * this.effectBody.growth;
        this.flakes.material.uniforms.pixelScale.value = pixelScale;
        this.flakes.position.y = this.bounds.min.y;
      }
    }
    if (this.flakes) this.flakes.visible = showEffects && next === "freeze";
    const opacity = unit ? bodyOpacity(unit) : 1;
    // Advance the surface even on a held pose. A seek must sample the same wave.
    if (unit && !stasis && showUntargetable(unit)) {
      const { x, y, z } = this.root.position;
      this.fade.flowOrigin.value.set(x, y, z, 1 / Math.max(1, this.effectBody.height));
      this.fade.flowPhase.value = flowPhase(tick);
    } else this.fade.flowPhase.value = -1;
    this.applySurface(next, opacity);
  }
  private applySurface(next: ActorModel["surface"], opacity: number) {
    if (next === this.surface && opacity === this.fade.bodyOpacity.value) return;
    this.fade.bodyOpacity.value = opacity;
    this.surface = next;
    if (!this.surfaceMeshes) {
      this.surfaceMeshes = [];
      const variant = (source: Material) => {
        let m = this.surfaceMaterials.get(source);
        if (m) return m;
        m = source.clone();
        m.customProgramCacheKey = () => source.customProgramCacheKey() + "/battle-surface";
        m.onBeforeCompile = (shader, renderer) => {
          source.onBeforeCompile(shader, renderer);
          shader.uniforms.hitColor = this.hitColor;
          shader.uniforms.hitStrength = source.name === "Yorick_Cape" ? { value: 0 } : this.hitStrength;
          shader.uniforms.controlSurface = this.controlSurface;
          shader.uniforms.frostTime = this.frostTime;
          shader.uniforms.voidTime = this.voidTime;
          shader.vertexShader = "varying vec3 surfaceViewPos; varying vec2 surfaceUV;\n" +
            shader.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
              surfaceViewPos = mvPosition.xyz;
              #ifdef USE_MAP
                surfaceUV = vMapUv;
              #else
                surfaceUV = uv;
              #endif`);
          shader.fragmentShader =
            "varying vec3 surfaceViewPos; varying vec2 surfaceUV; uniform vec3 hitColor; uniform float hitStrength, controlSurface, frostTime, voidTime;\n" +
            shader.fragmentShader.replace(
              "#include <opaque_fragment>",
              `if (voidTime >= 0.) {
                 vec3 face = cross(dFdx(surfaceViewPos), dFdy(surfaceViewPos));
                 float rim = pow(1. - clamp(abs(dot(face / max(length(face), .000001), normalize(surfaceViewPos))), 0., 1.), 2.2);
                 outgoingLight += vec3(.6,.08,1.) * (.8 + .2*sin(voidTime*3.3)) * (.035 + .5*rim);
               }
               if (controlSurface > 0.5) {
                 // Several unlit rigs omit normals. The posed triangle gives both skins and buildings a surface.
                 vec3 face = cross(dFdx(surfaceViewPos), dFdy(surfaceViewPos));
                 vec3 n = face / max(length(face), 0.000001);
                 float rim = 1. - smoothstep(0.08, 0.63, abs(n.z));
                 vec3 paint = sRGBTransferOETF(vec4(max(outgoingLight, vec3(0.)), 1.)).rgb;
                 float value = dot(paint, vec3(0.2126, 0.7152, 0.0722));
                 // A translucent blue glaze follows the painted shadows as well as the highlights.
                 vec3 ice = 1.10 * vec3(0.15, 0.31, 0.48) * (0.72 + 0.28 * value);
                 vec3 glazed = paint * vec3(0.94, 0.98, 1.) + (1. - paint) * ice;
                 outgoingLight = mix(sRGBTransferEOTF(vec4(glazed, 1.)).rgb,
                   vec3(0.30, 0.75, 0.96), (0.616 + 0.025 * sin(18. * surfaceUV.y - 2. * frostTime)) * rim);
               }
               outgoingLight = mix(outgoingLight, hitColor, hitStrength);
               #include <opaque_fragment>`,
            );
        };
        this.surfaceMaterials.set(source, m);
        return m;
      };
      const debris = new Set([...this.debris.values()].map(layer => layer.mesh));
      this.root.traverse(o => {
        if (!(o instanceof Mesh)) return;
        this.surfaceMeshes!.push({
          mesh: o,
          normal: o.material,
          effect: Array.isArray(o.material) ? o.material.map(variant) : variant(o.material),
          attached: !debris.has(o),
          flashes: ![o.material].flat().some(m => m.name === "Yorick_Cape"),
        });
      });
    }
    for (const item of this.surfaceMeshes) {
      if (opacity < 1 && item.attached) {
        item.faded ??= Array.isArray(item.effect)
          ? item.effect.map(m => fadedSurface(m, this.fade))
          : fadedSurface(item.effect, this.fade);
        item.mesh.material = item.faded;
        continue;
      }
      const active = next === "hit" ? item.flashes : (next === "freeze" || next === "empowered") && item.attached;
      item.mesh.material = active ? item.effect : item.normal;
    }
  }
  private effectMeshes?: Mesh[];
  showDragonBody(visible: boolean) {
    for (const mesh of this.skinMeshes())
      if (![mesh.material].flat().every(m => m.name === "AurelionSolFX")) mesh.visible = visible;
  }
  // IllaoiMinion's MatOverride is fully transparent. Keep the skinned
  // source available to attached particles even when its own draw is off.
  useTentacleAvatar(drawn: boolean) {
    if (this.profile.asset !== "soul_tentacle") return;
    for (const mesh of this.skinMeshes()) {
      if (drawn && (this.surface === "normal" || this.surface === "hit")) mesh.layers.disable(0);
      else mesh.layers.enable(0);
    }
  }
  skinMeshes() {
    if (!this.effectMeshes) {
      this.effectMeshes = [];
      this.root.traverse((o) => {
        if (o instanceof Mesh && ![...this.debris.values()].some(layer => layer.mesh === o) && o.geometry.getAttribute("uv"))
          this.effectMeshes!.push(o);
      });
    }
    return this.effectMeshes;
  }
  private bodyRange!: BodyRange;
  private flightBaseY = 0;
  private flightBlend = 1;
  private elevationAt(scale: number) {
    return modelElevation(this.profile, this.bodyRange.center, this.flightBaseY, scale, this.flightBlend);
  }

  get elevation() { return this.elevationAt(this.root.scale.y); }

  placeFlight(u: Unit, tick: number) {
    let blend = 1;
    // Spell4 and ULT_out already animate the lift. Blend the remaining
    // reference-pose correction in and out with the original movement.
    if (this.profile.asset === "aatrox-alt" && u.visual?.formStart !== undefined) {
      const t = Math.min(1, Math.max(0, (tick - u.visual.formStart) / (u.visual.formTicks || 6)));
      blend = u.alternateForm ? t : 1 - t;
    }
    if (blend !== this.flightBlend) this.headOffset = undefined;
    this.flightBlend = blend;
  }

  bodyPoint(slot: BodyAnchor, out: Vector3) {
    if (slot === "shieldRest" && this.shieldRest)
      return this.root.localToWorld(out.copy(this.shieldRest));
    if (slot === "dynamicCenter" || slot === "shieldRest")
      return dynamicBodyPoint(this.bodyRange, this.bodyJoint, this.root, out);
    if (slot === "baseOrigin") {
      out.copy(this.root.position);
      out.y += this.elevationAt(this.profile.scale) - this.elevation;
      return out;
    }
    if (slot === "head" && this.headBone) return this.headBone.getWorldPosition(out);
    out.copy(this.root.position);
    out.y += referenceAnchorHeight(slot, this.bounds, this.bodyRange.center) * this.root.scale.y;
    if (slot === "modelBase") out.y = Math.max(0, out.y);
    return out;
  }
  effectBody: EffectBody;

  private radiusSample?: { kind: string; radius: number; form?: boolean; scale: number };
  resize(u: Pick<Unit, "kind" | "radius" | "alternateForm">) {
    const last = this.radiusSample;
    const { scale } = this.profile;
    if (last && last.kind === u.kind && last.radius === u.radius &&
        last.form === u.alternateForm && last.scale === scale) return;
    this.radiusSample = { kind: u.kind, radius: u.radius, form: u.alternateForm, scale };
    this.setBodyGrowth(bodyGrowth(u));
  }
  setBodyGrowth(growth: number) {
    const { scale, asset } = this.profile;
    if (growth === this.effectBody.growth && this.effectBody.baseHeight === this.baseBodyHeight * scale) return;
    this.effectBody = effectBody(asset, this.baseBodyHeight, scale, growth, this.bodyRange.radius);
    this.root.scale.setScalar(scale * growth);
    this.headOffset = undefined;
  }
  private headOffset?: number;
  private surfaces?: ReturnType<typeof modelSurfaces>;
  sequence: MotionSequence;
  private bladePose?: AnimationAction;
  private towerStage?: number;
  castsStructureShadow = false;
  private shadowPose = "";
  structureShadowChanged() {
    if (!this.castsStructureShadow) return false;
    const action = this.player.current;
    const clip = action?.getClip().name ?? "";
    const animated = clip === this.profile.intro?.clip ||
      (clip === this.profile.death.clip && clip !== "Destroyed");
    const phase = animated && action ? Math.floor(action.time * 8) : 0;
    const debris = [...this.debris.values()].filter(layer => layer.start !== undefined)
      .map(layer => Math.floor(layer.action.time * 8)).join(",");
    const pose = [this.root.visible, clip, phase, this.towerStage, debris].join("/");
    if (this.shadowPose === pose) return false;
    this.shadowPose = pose;
    return true;
  }
  private debris = new Map<
    number,
    { mesh: Mesh; action: AnimationAction; start?: number }
  >();
  private baseMeshes: Mesh[] = [];
  previewBanner?: Mesh;
  private readonly headBone?: Object3D;
  readonly returningWeapon?: Object3D;
  private bodyJoint?: Object3D;
  private readonly shieldRest?: Vector3;
  private sockets = new Map<string, Object3D>();
  socket(name: string) { return this.sockets.get(name.toLowerCase()); }
  readonly sacrificeOffset?: Vector3;
  lastUnit?: Unit;
  death?: number;
  deathFollow?: ModelProfile["death"];

  constructor(
    public profile: ModelProfile,
    asset: ModelAsset,
    dock = false,
  ) {
    this.root = clone(asset.scene);
    this.sacrificeOffset = asset.releaseSockets?.impact?.point;
    if (asset.nexusTrails) this.nexusTrails = new NexusTrails(asset.nexusTrails);
    if (asset.swordMask) this.passiveSword = passiveSwordMaterial(this.root, asset.swordMask, true);
    this.dockMaterials = dock ? applyDockStructureMaterials(this.root, profile) : [];
    this.root.traverse((o) => {
      if (o.type === "Bone") this.sockets.set(o.name.toLowerCase(), o);
      if (profile.asset === "demacian_standard" && o instanceof Mesh && o.material.name === "Banner")
        this.previewBanner = o;
    });
    this.headBone = anchorBone("head", name => this.socket(name));
    if (profile.asset === "sivir") {
      this.returningWeapon = this.root.getObjectByName("ReturningWeapon");
      const center = this.socket("C_Buffbone_Glb_Center_Loc");
      if (center) this.shieldRest = this.root.worldToLocal(center.getWorldPosition(new Vector3()));
    }
    this.surfaces = modelSurfaces(this.root, profile);
    if (asset.kayleMaps) this.kayleWings = enrageWings(this.root, asset.kayleMaps);
    if (profile.asset === "sun_disc")
      this.root.traverse((o) => {
        if (
          o instanceof Mesh &&
          ["RuinBase", "InnerFoundation"].includes(o.material.name)
        )
          this.baseMeshes.push(o);
      });
    this.bounds = asset.bounds;
    this.baseBodyHeight = asset.bounds.max.y - asset.bounds.min.y;
    this.effectBody = effectBody(profile.asset, this.baseBodyHeight, profile.scale);
    this.root.scale.setScalar(profile.scale);
    this.player = new AnimationPlayer(this.root);
    if (asset.worldEnderMaps) this.equipWorldEnder(asset.worldEnderMaps);
    for (const clip of asset.animations)
      this.actions.set(clip.name, this.mixer.clipAction(clip));
    this.sequence = this.formSequence(profile, asset);
    if (profile.surfaceMode === "tower")
      this.root.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        const match = /^Broken([123])$/.exec(o.material.name);
        if (match)
          this.debris.set(Number(match[1]), {
            mesh: o,
            action: this.actions.get("NativeBreak" + match[1])!,
          });
      });
  }

  equipWorldEnder(maps: NonNullable<ModelAsset["worldEnderMaps"]>) {
    this.worldEnder = worldEnderMaterial(this.root, maps, true);
    this.bladePose = applyWorldEnderBlade(this.mixer);
    this.bladePose.enabled = !!this.profile.actions?.transform_active;
  }

  private formSequence(profile: ModelProfile, asset: ModelAsset) {
    this.profile = profile;
    this.hands = (profile.hands ?? (profile.hand ? [profile.hand] : [])).map(
      (name) => this.root.getObjectByName(name),
    );
    const range = profile.air ? asset.airBodyRange ?? asset.bodyRange : asset.bodyRange;
    // Forms can share a loaded GLB while using different shield calibrations.
    this.bodyRange = { ...range, ...shieldFits[profile.asset] };
    this.bodyJoint = this.bodyRange.joint ? this.socket(this.bodyRange.joint) : undefined;
    const rig = rigFor(profile.asset);
    const winged = rig.mode === "winged" && rig.alternate;
    // Shared geometry can have a different measured silhouette at rest.
    // Keep the winged correction separate from the reference body height.
    this.baseBodyHeight = asset.bounds.max.y - asset.bounds.min.y;
    this.bounds = winged && asset.airBounds ? asset.airBounds : asset.bounds;
    this.flightBaseY = asset.flightBaseY ?? this.bounds.min.y;
    this.headOffset = undefined;
    this.effectBody = effectBody(profile.asset, this.baseBodyHeight,
      profile.scale, this.effectBody.growth, this.bodyRange.radius);
    this.root.scale.setScalar(profile.scale * this.effectBody.growth);
    this.worldEnder?.setActive(winged);
    if (this.bladePose) this.bladePose.enabled = !!profile.actions?.transform_active;
    return new MotionSequence(profile, clip => this.actions.get(clip)?.getClip().duration ?? 0);
  }

  switchForm(profile: ModelProfile, asset: ModelAsset) {
    if (rigFor(profile.asset).mode === "merge-stances") this.player.weaponChanged();
    this.sequence = this.formSequence(profile, asset);
  }

  head(u: Unit, projection: number) {
    if (this.headOffset !== undefined) return this.headOffset;
    const lift = Math.sqrt(1 - projection ** 2) / projection;
    if (this.profile.barHeight !== undefined)
      return this.profile.barHeight * lift;
    // The head stays stable across animation frames. Include the model's depth
    // in the projection so back-facing units use their actual top silhouette.
    const sin = Math.sin(this.root.rotation.y),
      cos = Math.cos(this.root.rotation.y);
    const { min, max } = this.bounds;
    const back =
      -sin * (sin >= 0 ? max.x : min.x) + cos * (cos >= 0 ? min.z : max.z);
    const top =
      (max.y * lift - back) * this.root.scale.y + this.elevation * lift;
    const clearanceLift = this.profile.air
      ? Math.max(0, this.elevation + this.bodyRange.center * this.root.scale.y - airborneCenterHeight) : 0;
    this.headOffset = Math.max(
      0,
      Math.min(top, visualRadius(u) * this.effectBody.growth * 3.25 + (this.profile.air ? airborneCenterHeight + clearanceLift * lift : 0)),
    );
    return this.headOffset;
  }

  playing(trace = false) {
    return {
      profileAsset: this.profile.asset,
      ...this.player.playing(trace),
      ...(trace && this.profile.asset === "sun_disc" && {
        rootY: this.socket("Root")?.getWorldPosition(new Vector3()).y,
        foundation: this.baseMeshes.filter(mesh => this.root.visible && mesh.visible)
          .flatMap(mesh => mesh.material).map(material => material.name),
      }),
      layers: [...this.debris.values()]
        .filter((layer) => layer.start !== undefined)
        .map((layer) => layer.action.getClip().name),
    };
  }

  placeRuin(shared: boolean, allied: boolean) {
    // A replay can first show the disc mid-attack. Only the obelisk tracks the target.
    const yaw = allied ? Math.PI : 0;
    for (const mesh of this.baseMeshes) {
      mesh.visible = !shared;
      // gltfpack keeps the named foundation nodes above their quantized meshes.
      if (mesh.parent && mesh.parent !== this.root)
        mesh.parent.rotation.y = yaw - this.root.rotation.y;
    }
  }

  sample(motion: Motion, tick: number, freeze: boolean, facing?: Unit["facing"]) {
    this.player.sample(motion, tick, freeze, this, facing);
  }

  applyClipVisibility(clip: string, seconds: number) {
    this.surfaces?.(clip, seconds, this.profile.asset === "aatrox-alt");
  }

  restoreTowerBreak(stage: number, start: number, tick: number) {
    const layer = this.debris.get(stage);
    if (!layer || tick >= start + layer.action.getClip().duration * ticksPerSecond || layer.start === start) return;
    layer.start = start;
    layer.action.reset().play();
    layer.action.paused = true;
  }

  sampleDeath(start: number, tick: number) {
    const death = this.deathFollow ?? this.profile.death;
    const duration = death.holdEnd
      ? this.actions.get(death.clip)!.getClip().duration * ticksPerSecond : death.ticks;
    this.sample({
      key: "death", clip: death.clip, blend: death.blend, clipEnd: death.clipEnd,
      start, end: start + duration,
    }, tick, false);
  }

  sampleTower(body: Motion, tick: number, frozen: boolean, bodyTick = tick) {
    const stage =
      body.clip === "Destroyed"
        ? 3
        : body.clip === "State3"
          ? 2
          : body.clip === "State2"
            ? 1
            : 0;
    if (this.towerStage !== undefined && stage > this.towerStage && this.debris.get(stage)?.start === undefined) {
      const layer = this.debris.get(stage)!;
      layer.start = tick;
      layer.action.reset().play();
      layer.action.paused = true;
    }
    this.towerStage = stage;
    this.sample(body, bodyTick, frozen && stage !== 3);
    let animated = false;
    for (const layer of this.debris.values()) {
      if (layer.start === undefined) continue;
      const age = (tick - layer.start) / ticksPerSecond;
      layer.mesh.visible = age < layer.action.getClip().duration;
      if (layer.mesh.visible) {
        layer.action.time = age;
        animated = true;
      } else {
        layer.action.stop();
        layer.start = undefined;
      }
    }
    if (animated) this.mixer.update(0);
  }

  dispose() {
    this.nexusTrails?.dispose();
    this.flakes?.material.dispose();
    this.hornLight?.material.dispose();
    this.flakes?.geometry.dispose();
    this.passiveSword?.dispose();
    this.kayleWings?.dispose();
    this.worldEnder?.dispose();
    for (const item of this.surfaceMeshes ?? []) {
      if (item.faded) for (const mat of [item.faded].flat()) mat.dispose();
    }
    for (const mat of this.surfaceMaterials.values()) mat.dispose();
    for (const mat of this.dockMaterials) mat.dispose();
    this.root.removeFromParent();
    this.player.dispose();
    this.root.traverse((o) => {
      if (o instanceof SkinnedMesh) o.skeleton.dispose();
    });
  }
}
