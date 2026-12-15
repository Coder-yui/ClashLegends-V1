import { loadNexusTrails, NexusTrails } from "./nexus-trails";
import { modelBytes } from "./game-startup";
import { weaponFormsForAsset } from "./unit-presentation";
import { applyHammerPose } from "./jayce-weapon";
import { visibleSkill } from "./battle-loadout";
import { loadPassiveSwordMask, passiveSwordMaterial, worldEnderWingHideTime, applyWorldEnderBlade, loadWorldEnderMaps, worldEnderMaterial } from "./aatrox-materials";
import { frostFlakes } from "./control-frost";
import { tombstoneFog } from "./tombstone-fog";
import { voidHornLight } from "./void-empowerment";
import { bodyGrowth, effectBody, type EffectBody } from "./effect-size";
import {
  AdditiveAnimationBlendMode,
  AnimationAction,
  AnimationClip,
  AnimationMixer,
  Box3,
  CircleGeometry,
  Color,
  Plane,
  Material,
  Group,
  Mesh,
  MeshBasicMaterial,
  Matrix4,
  Object3D,
  OrthographicCamera,
  Scene,
  SkinnedMesh,
  Vector3,
  WebGLRenderer,
} from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { jinxWeapon, jinxShotForm } from "./jinx-effects";
import { JinxWeaponPose } from "./jinx-weapon";
import { BattleEffects, type Launch } from "./battle-effects";
import { bearFallProgress, spellsWithGroundWarnings, states as placementStates, type Placement } from "./deployment-preview";
import { anchorBone, homingPosition, projectBattlePoint, resolveTargetPoint, type BodyAnchor } from "./battle-anchors";
import { measureBody, type BodyRange } from "./model-body";
export { reviewMesh } from "./model-body";
import { flightRules, groundElevation, modelElevation } from "./model-height";
import { airborneCenterHeight, fieldMargin } from "./battle-geometry";
import { ReplayCamera } from "./replay-camera";
import { LowtideTerrain } from "./lowtide-terrain";
import { applyDockStructureMaterials } from "./lowtide-structures";
import { BattleTerrain, openingRadius } from "./battle-terrain";
import { GroundMarks } from "./unit-ground-marks";
import { applyCrystalWell } from "./crystal-well";
import { visualRadius, type ControlPoints } from "./health-bars";
import type { Frame, Unit } from "./battle-field";
import {
  castPack,
  attackClipMarker,
  skillPacks,
  sharedBody,
  followupProfile,
  modelProfiles,
  clipTime,
  clipRoles,
  MotionSequence,
  motionBlendTicks,
  motionFor,
  profileFor,
  alternateProfile,
  type ModelProfile,
  type Motion,
} from "./battle-motion";

// Each instance owns its mesh visibility. Materials and textures stay shared.
export function modelSurfaces(root: Object3D, profile: ModelProfile) {
  if (profile.asset === "aurelionsol") {
    // Skin0 hides this shell. Only Avatar's draw-always material renders its skinned geometry.
    root.traverse(o => {
      if (o instanceof Mesh && [o.material].flat().every(m => m.name === "AurelionSolFX")) o.visible = false;
    });
    return;
  }
  if (profile.asset === "gnar-alt") {
    const rocks: Mesh[] = [];
    root.traverse(o => {
      if (o instanceof Mesh && [o.material].flat().some(m => m.name === "GnarBig_Rock")) rocks.push(o);
    });
    return (clip: string) => {
      // Skin0 hides the boulder by default. The model library also exposes its Q rock poses.
      for (const rock of rocks) rock.visible = /Spell1/i.test(clip);
    };
  }
  if (profile.asset === "gnar") {
    type Visibility = { startFrame?: number; endFrame?: number; hideSubmeshList?: number[]; showSubmeshList?: number[] };
    const graph: Record<string, Visibility[]> = root.getObjectByName("Skeleton")?.userData.submeshVisibilityEvents ?? {};
    const props: [Mesh, boolean][] = [];
    root.traverse(o => {
      if (!(o instanceof Mesh)) return;
      const material = [o.material].flat()[0].name;
      if (material === "Gnar_Weapon" || material === "Gnar_Boomerang") props.push([o, material === "Gnar_Weapon"]);
    });
    return (clip: string, time: number) => {
      const frame = time * 30;
      // Both normal attack nodes have the frame-7 hide, including Attack2
      // whose ANM has no event metadata in the prepared reference scene.
      const attack = /^(Gnar_Attack[12]_anm|Attack[12]_(BASE|UPPER))$/.test(clip);
      const events = graph[clip.replace(/_anm$/, ".anm")] ?? [];
      for (const [prop, weapon] of props) {
        const triggered = events.some(e => frame >= (e.startFrame ?? 0) && frame <= (e.endFrame ?? Infinity) &&
          (weapon ? e.hideSubmeshList?.includes(3120080224) : e.showSubmeshList?.includes(1923235508)));
        prop.visible = weapon ? !(triggered || (attack && frame >= 7)) : triggered;
      }
    };
  }
  if (profile.asset === "aatrox" || profile.asset === "aatrox-alt") {
    const weapon = root.getObjectByName("Weapon"),
      anchor = root.getObjectByName("Weapon_World");
    const snap = new Set([
      "Aatrox_sheath_run01_anm",
      "Unsheath_to_Passive",
      "Attack_INTO_Run",
      "Aatrox_Passive_Q1_INTO_Run1_anm",
      "Aatrox_ReSheath_fullbody_anm",
      "Run_Base",
      "Run_Ult",
      "Passive_Attack",
      "Passive_Attack_Ult",
      "Passive_Idle",
      "Passive_Run",
      "Passive_Attack_out",
      "Spell4",
      "Aatrox_ULT_into_anm",
      "ULT_out",
    ]);
    if (weapon?.parent && anchor) {
      const local = new Matrix4();
      const wings: Mesh[] = [], shoulders: Mesh[] = [];
      root.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        for (const material of [o.material].flat()) {
          if (material.name === "Wings") wings.push(o);
          if (material.name === "Shoulder") shoulders.push(o);
        }
      });
      return (clip: string, time: number, airborne = profile.asset === "aatrox-alt") => {
        const folding = clip === "ULT_out" && time < worldEnderWingHideTime;
        for (const wing of wings) wing.visible = airborne && clip !== "Death" && (clip !== "ULT_out" || folding);
        for (const shoulder of shoulders) shoulder.visible = !folding;
        if (!snap.has(clip) && !(clip === "Resheath_To_Idle" && time >= 29 / 30)) return;
        anchor.updateWorldMatrix(true, false);
        weapon.parent!.updateWorldMatrix(true, false);
        local
          .copy(weapon.parent!.matrixWorld)
          .invert()
          .multiply(anchor.matrixWorld);
        local.decompose(weapon.position, weapon.quaternion, weapon.scale);
        weapon.updateMatrix();
      };
    }
  }
  if (!profile.surfaceMode) return undefined;
  const meshes: Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof Mesh) meshes.push(o);
  });
  return (clip: string, time: number) => {
    for (const mesh of meshes) {
      const material = Array.isArray(mesh.material)
        ? mesh.material[0].name
        : mesh.material.name;
      if (profile.surfaceMode === "tower") {
        const stage = clip.startsWith("NativeBreak")
          ? Number(clip.slice(-1))
          : clip === "Destroyed"
            ? 3
            : clip === "State3"
              ? 2
              : clip === "State2"
                ? 1
                : 0;
        mesh.visible =
          material === "InnerFoundation" ||
          material === ["Base", "Stage1", "Stage2", "Rubble"][stage] ||
          (clip.startsWith("NativeBreak") && material === "Broken" + stage);
      } else if (profile.surfaceMode === "crystal") {
        const broken =
          clip === profile.death.clip ||
          clip.toLowerCase().includes("idle_death");
        mesh.visible = (material === "Destroyed") === broken;
      } else if (
        ["R_Demon_Arm", "L_Demon_Arm", "Tongue", "Lantern"].includes(material)
      ) {
        const frame = Math.floor(time * 30);
        const idle = clip === "fiddlesticks_idle1";
        const start =
          clip === "fiddlesticks_respawn"
            ? [91, 99]
            : clip === "fiddlesticks_idlein1"
              ? [29, 61]
              : clip === "fiddlesticks_spell2_channel_toidle"
                ? [25, 58]
                : undefined;
        mesh.visible =
          material === "Tongue"
            ? idle && frame >= 64 && frame < 91
            : material === "L_Demon_Arm"
              ? false
              : idle ||
                (!!start && frame >= start[material === "Lantern" ? 1 : 0]);
      }
    }
  };
}
// Only the solid parts of each native objective should shade the dock floor.
export function enableStructureShadows(root: Object3D) {
  root.traverse((child) => {
    if (child instanceof Mesh) {
      child.castShadow = [child.material].flat().every(
        (material) => !material.transparent && material.name !== "InnerFoundation",
      );
    }
  });
}

type ModelAsset = GLTF & {
  bounds: Box3;
  bodyRange: BodyRange;
  releaseSockets?: Vector3[];
  nexusTrails?: Awaited<ReturnType<typeof loadNexusTrails>>;
  airBounds?: Box3;
  airBodyRange?: BodyRange;
  flightBaseY?: number;
  swordMask?: Awaited<ReturnType<typeof loadPassiveSwordMask>>;
  worldEnderMaps?: Awaited<ReturnType<typeof loadWorldEnderMaps>>;
};


export function referenceAnchorHeight(slot: "modelBase" | "head" | "center", bounds: Box3, centerY: number) {
  if (slot === "modelBase") return bounds.min.y;
  if (slot === "head") return bounds.min.y + 0.85 * (bounds.max.y - bounds.min.y);
  return centerY;
}

// The two native Disk attacks contain only the masked tracks. Keep Default
// running on every other channel without averaging the firing bones with idle.
const discBodies = new WeakMap<AnimationClip, AnimationClip>();
export function discBodyClip(idle: AnimationClip, attack: AnimationClip) {
  let body = discBodies.get(idle);
  if (!body) {
    const mask = new Set(attack.tracks.map(track => track.name));
    body = new AnimationClip(idle.name + ":body", idle.duration,
      idle.tracks.filter(track => !mask.has(track.name)));
    discBodies.set(idle, body);
  }
  return body;
}

export class ActorModel {
  readonly root: Object3D;
  readonly mixer: AnimationMixer;
  readonly nexusTrails?: NexusTrails;
  hands: (Object3D | undefined)[] = [];
  private bounds: Box3;
  private readonly baseBodyHeight: number;
  private lastHit = -Infinity;
  private flashStart = -Infinity;
  private surface: "normal" | "hit" | "freeze" | "stasis" | "empowered" = "normal";
  private voidTime = { value: -1 };
  private hornLight?: ReturnType<typeof voidHornLight>;
  private tombFog?: ReturnType<typeof tombstoneFog>;
  private controlSurface = { value: 0 };
  private white = { value: 0 };
  private frostTime = { value: 0 };
  private flakes?: ReturnType<typeof frostFlakes>;
  private surfaceMeshes?: {
    mesh: Mesh;
    normal: Mesh["material"];
    effect: Mesh["material"];
    attached: boolean;
    flashes: boolean;
  }[];
  private surfaceMaterials = new Map<Material, Material>();
  private dockMaterials: Material[];
  readonly passiveSword?: ReturnType<typeof passiveSwordMaterial>;
  worldEnder?: ReturnType<typeof worldEnderMaterial>;
  hit(eventTick: number, displayTick: number) {
    if (eventTick - this.lastHit < 3.6 || displayTick - eventTick > 3) return;
    this.lastHit = eventTick;
    this.flashStart = displayTick;
  }
  updateSurface(tick: number, unit: Unit | undefined, showEffects: boolean, pixelScale = 1, flashStart = this.flashStart) {
    if (this.profile.asset === "tombstone" && this.lastUnit) {
      if (showEffects && !this.tombFog) {
        this.tombFog = tombstoneFog();
        this.root.add(this.tombFog.root);
      }
      this.tombFog?.update((tick - (this.lastUnit.deployStart ?? 0)) / 20,
        this.death === undefined ? 0 : (tick - this.death) / this.profile.death.ticks,
        showEffects && !unit?.controls.includes("Stasis"));
    }
    const age = tick - flashStart;
    const voidStart = unit?.visual?.voidEmpowerStart;
    this.voidTime.value = voidStart !== undefined && showEffects ? (tick - voidStart) / 20 : -1;
    if (this.voidTime.value >= 0 && !this.hornLight) {
      const horn = this.socket("Horn");
      if (horn) horn.add(this.hornLight = voidHornLight());
    }
    if (this.hornLight) {
      this.hornLight.visible = this.voidTime.value >= 0 && !unit?.controls.includes("Stasis");
      this.hornLight.material.opacity = .85 * (.94 + .06 * Math.sin(this.voidTime.value * 2.7));
    }
    const next = !unit ? "normal" : unit.controls.includes("Stasis") ? "stasis"
      : unit.controls.includes("Freeze") ? "freeze" : age >= 0 && age < 1 ? "hit"
      : this.voidTime.value >= 0 ? "empowered" : "normal";
    const tower = this.profile.surfaceMode === "tower" || !!this.profile.intro;
    this.white.value = age >= 0 && age < 1 && (next === "hit" || next === "freeze") ? 0.22 * (tower ? 1 - age : 1) : 0;
    this.controlSurface.value = next === "freeze" ? 1 : 0;
    if (next === "freeze" && unit) {
      this.frostTime.value = Math.max(0, tick - (unit.visual?.controlStarts?.Freeze ?? 0)) / 20;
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
    if (next === this.surface) return;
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
          shader.uniforms.hitWhite = source.name === "Yorick_Cape" ? { value: 0 } : this.white;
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
            "varying vec3 surfaceViewPos; varying vec2 surfaceUV; uniform float hitWhite, controlSurface, frostTime, voidTime;\n" +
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
               outgoingLight = mix(outgoingLight, vec3(1.), hitWhite);
               #include <opaque_fragment>`,
            );
        };
        this.surfaceMaterials.set(source, m);
        return m;
      };
      const debris = new Set([...this.debris.values()].map(layer => layer.mesh));
      this.root.traverse(o => {
        if (!(o instanceof Mesh) || o.parent === this.tombFog?.root) return;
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
      const active = next === "hit" ? item.flashes : (next === "freeze" || next === "empowered") && item.attached;
      item.mesh.material = active ? item.effect : item.normal;
    }
  }
  private effectMeshes?: Mesh[];
  skinMeshes() {
    if (!this.effectMeshes) {
      this.effectMeshes = [];
      this.root.traverse((o) => {
        if (o instanceof Mesh && o.parent !== this.tombFog?.root && ![...this.debris.values()].some(layer => layer.mesh === o) && o.geometry.getAttribute("uv"))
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
    if (slot === "shieldBone" || slot === "shieldRest") {
      if (slot === "shieldRest" && this.shieldRest)
        return this.root.localToWorld(out.copy(this.shieldRest));
      if (this.shieldBone) return this.shieldBone.getWorldPosition(out);
      out.copy(this.root.position);
      out.y += (this.bounds.min.y + this.bounds.max.y) * 0.5 * this.root.scale.y;
      return out;
    }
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
    this.effectBody = effectBody(asset, this.baseBodyHeight, scale, growth);
    this.root.scale.setScalar(scale * growth);
    this.headOffset = undefined;
  }
  private headOffset?: number;
  private surfaces?: ReturnType<typeof modelSurfaces>;
  readonly actions = new Map<string, AnimationAction>();
  sequence: MotionSequence;
  private bladePose?: AnimationAction;
  private towerStage?: number;
  castsStructureShadow = false;
  private shadowPose = "";
  structureShadowChanged() {
    if (!this.castsStructureShadow) return false;
    const action = this.active;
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
  private blendTicks = 2;
  private changedJayceWeapon = false;
  private outgoing = new Map<AnimationAction, number>();
  private active?: AnimationAction;
  private key = "";
  private baseMeshes: Mesh[] = [];
  private readonly headBone?: Object3D;
  private readonly shieldBone?: Object3D;
  private readonly shieldRest?: Vector3;
  private sockets = new Map<string, Object3D>();
  socket(name: string) { return this.sockets.get(name.toLowerCase()); }
  private additive?: AnimationAction;
  private gait?: AnimationAction;
  private discBody?: AnimationAction;
  private weaponPose?: JinxWeaponPose;
  private transition = 0;
  private loopTime = 0;
  sacrificeOffset?: Vector3;
  lastUnit?: Unit;
  private previousTick?: number;
  death?: number;
  deathFollow?: ModelProfile["death"];

  constructor(
    public profile: ModelProfile,
    asset: ModelAsset,
    dock = false,
  ) {
    this.root = clone(asset.scene);
    if (asset.nexusTrails) this.nexusTrails = new NexusTrails(asset.nexusTrails);
    if (asset.swordMask) this.passiveSword = passiveSwordMaterial(this.root, asset.swordMask, true);
    this.dockMaterials = dock ? applyDockStructureMaterials(this.root, profile) : [];
    const aatrox = profile.asset === "aatrox" || profile.asset === "aatrox-alt";
    this.root.traverse((o) => {
      if (o.type === "Bone") this.sockets.set(o.name.toLowerCase(), o);
      // Respawn starts far below and behind the landing point. Its first-pose
      // bounding spheres can stay outside the camera even after the rig lands.
      if (aatrox && o instanceof SkinnedMesh) o.frustumCulled = false;
    });
    this.headBone = anchorBone("head", name => this.socket(name));
    this.shieldBone = anchorBone("center", name => this.socket(name));
    if (profile.asset === "sivir") {
      const center = this.socket("C_Buffbone_Glb_Center_Loc");
      if (center) this.shieldRest = this.root.worldToLocal(center.getWorldPosition(new Vector3()));
    }
    this.surfaces = modelSurfaces(this.root, profile);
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
    this.mixer = new AnimationMixer(this.root);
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
    this.bodyRange = profile.air ? asset.airBodyRange ?? asset.bodyRange : asset.bodyRange;
    this.bounds = profile.asset === "aatrox-alt" && asset.airBounds ? asset.airBounds : asset.bounds;
    this.flightBaseY = asset.flightBaseY ?? this.bounds.min.y;
    this.headOffset = undefined;
    this.effectBody = effectBody(profile.asset, this.baseBodyHeight,
      profile.scale, this.effectBody.growth);
    this.root.scale.setScalar(profile.scale * this.effectBody.growth);
    this.worldEnder?.setActive(profile.asset === "aatrox-alt");
    if (this.bladePose) this.bladePose.enabled = !!profile.actions?.transform_active;
    return new MotionSequence(profile, clip => this.actions.get(clip)?.getClip().duration ?? 0);
  }

  switchForm(profile: ModelProfile, asset: ModelAsset) {
    if (weaponFormsForAsset(profile.asset)?.mergeStanceClips) {
      this.changedJayceWeapon = true;
      // Each stance file supplies different body clips for the same Skin0 rig.
      for (const clip of asset.animations) {
        if (!this.actions.has(clip.name)) this.actions.set(clip.name, this.mixer.clipAction(clip));
      }
    }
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
    const animation = this.additive ?? this.active;
    const duration = animation?.getClip().duration;
    return {
      profileAsset: this.profile.asset,
      motionKey: this.key,
      clip: animation?.getClip().name,
      time: animation?.time,
      cycle: duration && this.key === "run" ? Math.floor(this.loopTime / duration) : 0,
      ...(trace && this.profile.asset === "sun_disc" && {
        rootY: this.socket("Root")?.getWorldPosition(new Vector3()).y,
        foundation: this.baseMeshes.filter(mesh => this.root.visible && mesh.visible)
          .flatMap(mesh => mesh.material).map(material => material.name),
      }),
      ...(trace && this.gait && { gait: this.gait.getClip().name, gaitTime: this.gait.time }),
      ...(trace && this.weaponPose?.time !== undefined && {
        weapon: this.weaponPose.clip.name, weaponTime: this.weaponPose.time,
      }),
      ...(trace && { outgoing: [...this.outgoing.keys()].map(a => ({
        clip: a.getClip().name, weight: a.getEffectiveWeight(),
      })) }),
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

  private maskedAction(clip: string, legs: boolean) {
    const name = clip + (legs ? ":legs" : ":upper");
    let action = this.actions.get(name);
    if (!action) {
      const full = this.actions.get(clip)!.getClip();
      const lower = /^(Root|Pelvis|[LR]_(Hip|KneeUpper|KneeLower|Foot|Toe|Buffbone_Glb_Foot_Loc))\./i;
      const tracks = full.tracks.filter(track => lower.test(track.name) === legs);
      action = this.mixer.clipAction(new AnimationClip(name, full.duration, tracks));
      this.actions.set(name, action);
    }
    return action;
  }

  sample(motion: Motion, tick: number, freeze: boolean) {
    if (freeze && this.active && this.previousTick === tick) return;
    if (motion.clip === this.profile.additive) {
      const layer = this.actions.get(motion.clip)!;
      if (layer !== this.additive) {
        this.additive = layer.reset().play();
        layer.paused = true;
      }
      layer.time = clipTime(motion, tick, layer.getClip().duration);
      motion = {
        clip: this.profile.idle,
        key: "idle",
        start: this.lastUnit?.since ?? tick,
      };
    } else if (this.additive) {
      this.additive.stop();
      this.additive = undefined;
    }
    if (!this.actions.has(motion.clip)) {
      const moving =
        this.lastUnit?.activity === "March" ||
        this.lastUnit?.activity === "Chase";
      motion = {
        clip: moving ? this.profile.run : this.profile.idle,
        key: moving ? "run" : "idle",
        start: this.lastUnit?.since ?? tick,
      };
    }
    const gait = motion.gait && this.actions.has(motion.gait)
      ? this.maskedAction(motion.gait, true) : undefined;
    const action = gait ? this.maskedAction(motion.clip, false) : this.actions.get(motion.clip)!;
    const duration = action.getClip().duration;
    // Release events sample the motion before the sequence derives the end
    // from clip length. A swing with an explicit clock is already a one-shot.
    const looping = motion.end === undefined && !motion.playback;
    const sameTick = this.previousTick === tick;
    const delta = Math.max(0, tick - (this.previousTick ?? tick));
    this.previousTick = tick;

    const swap = this.lastUnit?.visual?.weaponSwapStart;
    const weaponTime = swap !== undefined && this.death === undefined &&
      tick >= swap && tick < swap + 20 ? (tick - swap) / 20 : undefined;
    const weaponClip = weaponTime === undefined ? undefined :
      this.actions.get(this.profile.roles?.weapon_swap?.[0] ?? "")?.getClip();
    // A release event can arrive after interpolation has passed its tick.
    // Resample that exact pose before reading the muzzle's world transform.
    if (
      sameTick &&
      this.active === action &&
      motion.key === this.key &&
      this.weaponPose?.time === weaponTime &&
      (!weaponClip || weaponClip === this.weaponPose?.clip) &&
      (looping || action.time === clipTime(motion, tick, duration))
    )
      return;
    this.weaponPose?.restore();
    const changed = motion.key !== this.key || this.active !== action;
    if (changed) {
      const landing = this.lastUnit?.visual?.swordLanding;
      const firstGroundPose = this.profile.asset === "aatrox" && landing &&
        (!this.active || this.active.getClip().name.startsWith("ULT_out")) &&
        tick >= landing && tick < landing + 2;
      if (firstGroundPose) {
        // Finish the exit exactly at the boundary, even on a sparse frame or seek.
        const exit = this.actions.get("ULT_out");
        if (exit) {
          exit.reset().setEffectiveWeight(1).play();
          exit.paused = true;
          exit.time = exit.getClip().duration - 1e-6;
          this.active = exit;
        }
      }
      this.outgoing.clear();
      for (const previous of this.actions.values()) {
        if (
          previous !== this.additive &&
          !previous.getClip().name.startsWith("NativeBreak") &&
          previous !== action && previous !== gait &&
          previous.isScheduled() &&
          previous.getEffectiveWeight() > 0
        ) {
          this.outgoing.set(previous, previous.getEffectiveWeight());
        }
      }
      this.blendTicks = this.changedJayceWeapon ? 0 : motionBlendTicks(this.profile, this.active?.getClip().name, motion);
      this.transition = firstGroundPose ? landing : tick;
      // Carry the normalized stride into the other weapon's run cycle and
      // back out of the masked swap without replaying either run entrance.
      const oldRun = this.gait ?? (this.key === "run" ? this.active : undefined);
      const nextRun = gait ?? (motion.key === "run" ? action : undefined);
      this.loopTime = oldRun && nextRun && (gait || this.gait || this.changedJayceWeapon)
        ? (oldRun.time / oldRun.getClip().duration) * nextRun.getClip().duration + delta * (motion.rate ?? 1) / 20
        : gait ? clipTime({ ...motion, start: this.lastUnit?.since ?? tick, end: undefined }, tick, gait.getClip().duration)
        : clipTime(motion, tick, duration);
      this.changedJayceWeapon = false;
      this.gait = gait;
      if (gait) {
        gait.reset().play();
        gait.paused = true;
      }
      this.key = motion.key;
      this.active = action;
      action.reset().play();
      action.paused = true;
    } else {
      this.loopTime += (delta * (motion.rate ?? 1)) / 20;
    }
    action.time =
      looping
        ? duration > 0
          ? this.loopTime % duration
          : 0
        : clipTime(motion, tick, duration);
    // A new attack must have full weight by the contact frame, even at high attack speed.
    const blend = Math.min(
      this.blendTicks,
      Math.max(0, (motion.release ?? Infinity) - this.transition),
    );
    const weight =
      this.outgoing.size && blend > 0
        ? Math.min(1, (tick - this.transition) / blend)
        : 1;
    let remaining = 0;
    for (const [old, from] of this.outgoing) {
      if (!old.getClip().name.endsWith(":legs")) remaining += from;
      old.setEffectiveWeight(from * (1 - weight));
      if (weight === 1) old.stop();
    }
    if (weight === 1) this.outgoing.clear();
    action.setEffectiveWeight(1 - (1 - weight) * remaining);
    if (gait) {
      gait.time = this.loopTime % gait.getClip().duration;
      gait.setEffectiveWeight(action.getEffectiveWeight());
    }
    if (this.profile.asset === "sun_disc") {
      const part = this.profile.attacks.some(a => a.clip === motion.clip)
        ? this.sequence.cycleAt(this.profile.idleCycle!, tick - (this.lastUnit?.readyTick ?? 0))
        : undefined;
      const body = part && this.mixer.clipAction(discBodyClip(
        this.actions.get(part.clip)!.getClip(), action.getClip()));
      if (body !== this.discBody) {
        this.discBody?.stop();
        this.discBody = body?.play();
      }
      if (body && part) {
        body.paused = true;
        body.time = part.phase / 20;
      }
    }
    this.mixer.update(0);
    if (weaponClip && weaponTime !== undefined) {
      if (this.weaponPose?.clip !== weaponClip)
        this.weaponPose = new JinxWeaponPose(weaponClip, this.root);
      this.weaponPose.sample(weaponTime);
    }
    this.applyClipVisibility(motion.clip, action.time);
  }

  applyClipVisibility(clip: string, seconds: number) {
    this.surfaces?.(clip, seconds, this.profile.asset === "aatrox-alt");
  }

  restoreTowerBreak(stage: number, start: number, tick: number) {
    const layer = this.debris.get(stage);
    if (!layer || tick >= start + layer.action.getClip().duration * 20 || layer.start === start) return;
    layer.start = start;
    layer.action.reset().play();
    layer.action.paused = true;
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
      const age = (tick - layer.start) / 20;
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
    this.tombFog?.dispose();
    this.flakes?.geometry.dispose();
    this.passiveSword?.dispose();
    this.worldEnder?.dispose();
    for (const mat of this.surfaceMaterials.values()) mat.dispose();
    for (const mat of this.dockMaterials) mat.dispose();
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.root.traverse((o) => {
      if (o instanceof SkinnedMesh) o.skeleton.dispose();
    });
  }
}

export function releaseAsset(asset: GLTF) {
  (asset as ModelAsset).nexusTrails?.dispose();
  (asset as ModelAsset).swordMask?.dispose();
  for (const texture of (asset as ModelAsset).worldEnderMaps ?? []) texture.dispose();
  asset.scene.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.geometry.dispose();
    for (const material of [object.material].flat() as MeshBasicMaterial[]) {
      if (material.map) {
        if (
          typeof ImageBitmap !== "undefined" &&
          material.map.source.data instanceof ImageBitmap
        )
          material.map.source.data.close();
        material.map.dispose();
      }
      material.dispose();
    }
    if (object instanceof SkinnedMesh) object.skeleton.dispose();
  });
}

async function glb(file: string, version?: string, path = "/play/media/models/") {
  let bytes = await modelBytes(file, version, path);
  if (file.endsWith(".gz") && new DataView(bytes).getUint16(0) === 0x1f8b) {
    const stream = new Blob([bytes])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    bytes = await new Response(stream).arrayBuffer();
  }
  const asset = await new GLTFLoader()
    .setMeshoptDecoder(MeshoptDecoder)
    .parseAsync(bytes, path);
  // Skin0 always plays BaseBuffPose with its BUFFBONE mask. Its sole bone
  // stays at the exported bind pose while BodyRoot carries it through each clip.
  if (/^aatrox[.-]/.test(file)) {
    for (const clip of asset.animations) {
      // The exit holds its final 30 Hz sample for one more frame.
      if (clip.name === "ULT_out") clip.duration = 23 / 30;
      clip.tracks = clip.tracks.filter(
        (track) => !track.name.startsWith("C_Buffbone_Glb_Center_Loc."),
      );
    }
  }
  return asset;
}
async function animationPack(name: string, version?: string) {
  const data = await glb(name + ".glb", version);
  return data.animations;
}
// Sample at load time, keeping a single root correction across motion changes.
function measureFlightBase(asset: GLTF, profile: ModelProfile, mixer: AnimationMixer,
  clips: AnimationClip[], idleBounds: Box3) {
  const rule = flightRules[profile.asset];
  const joints = rule?.support;
  const soles: Object3D[] = [];
  const surfaces: { mesh: Mesh; vertices: number[] }[] = [];
  asset.scene.traverseVisible(mesh => {
    if (rule?.soles && mesh.type === "Bone" && rule.support.test(mesh.name)) soles.push(mesh);
    if (!(mesh instanceof Mesh) || ![mesh.material].flat().some(material => material.visible)) return;
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    const support = joints && mesh instanceof SkinnedMesh
      ? mesh.skeleton.bones.map(bone => joints.test(bone.name)) : undefined;
    if (joints && !support?.some(Boolean)) return;
    const vertices: number[] = [];
    for (let i = 0; i < position.count; i++) {
      if (support) {
        let weight = 0;
        for (let j = 0; j < 4; j++)
          if (support[skinIndex.getComponent(i, j)]) weight += skinWeight.getComponent(i, j);
        if (weight < .5) continue;
      }
      vertices.push(i);
    }
    if (vertices.length) surfaces.push({ mesh, vertices });
  });
  const point = new Vector3();
  let base = Infinity;
  for (const clip of new Set(clips)) {
    mixer.stopAllAction();
    const action = mixer.clipAction(clip).reset().play();
    for (let i = 0; i < 16; i++) {
      action.time = clip.duration * i / 16;
      mixer.update(0);
      asset.scene.updateMatrixWorld(true);
      for (const foot of soles) base = Math.min(base, foot.getWorldPosition(point).y);
      for (const { mesh, vertices } of surfaces) for (const i of vertices) {
        mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
        base = Math.min(base, point.y);
      }
    }
  }
  return Number.isFinite(base) ? base : idleBounds.min.y;
}

export async function loadModel(
  profile: ModelProfile,
  mode: "body" | "review" = "body",
  version?: string,
) {
  const asset = await glb(sharedBody(profile.asset) + ".glb", version);
  if (profile.asset === "ranged-chaos") {
    // The export kept SKL joint 36 on R_Staff, but its animation channels carry
    // joint 46's local poses. Neither socket has skin weights. Restore the
    // left parent and bind pose so the existing clips animate the named socket.
    const weapon = asset.scene.getObjectByName("Buffbone_Glb_Weapon_1")!;
    const staff = asset.scene.getObjectByName("L_Staff")!;
    staff.add(weapon);
    weapon.position.set(3.5101967, 0, 50.415989);
    weapon.quaternion.set(0, 0.70710677, -0.70710671, 0).normalize();
  }
  const castNames = profile.packs
    ? Object.values(profile.packs).flat()
    : Object.values(profile.casts ?? {}).map((a) => a.clip);
  if (mode === "review") {
    try {
      const { default: index } = await import("./model-review.json");
      const library = index[profile.asset as keyof typeof index];
      if (!library) throw Error("缺少模型动作目录 " + profile.asset);
      const packs = await Promise.all([
        ...library.packs.map((name) => animationPack(name, version)),
        ...library.review.map(async (name) => {
          const pack = await glb(name + ".glb.gz", undefined, "/play/review-animations/");
          return pack.animations;
        }),
      ]);
      const clips = new Map(asset.animations.map((c) => [c.name, c]));
      for (const pack of packs)
        for (const clip of pack) {
          if (!clips.has(clip.name)) clips.set(clip.name, clip);
        }
      for (const [name, source] of Object.entries(library.aliases)) {
        const clip = clips.get(source);
        if (!clip) throw Error("缺少原生动作 " + source);
        clips.set(
          name,
          new AnimationClip(name, clip.duration, clip.tracks, clip.blendMode),
        );
      }
      asset.animations = [...clips.values()];
    } catch (error) {
      releaseAsset(asset);
      throw error;
    }
  }
  if (profile.asset === "jayce-alt") applyHammerPose(asset.animations, profile);
  const overlay = asset.animations.find(
    (clip) => clip.name === profile.additive,
  );
  if (overlay) overlay.blendMode = AdditiveAnimationBlendMode;
  const idle = asset.animations.find((c) => c.name === profile.idle);
  const missing = [...clipRoles(profile).keys()].find(
    (name) =>
      !(mode === "body" && castNames.includes(name)) &&
      !asset.animations.some((clip) => clip.name === name),
  );
  if (!idle || missing) {
    releaseAsset(asset);
    throw Error("缺少已绑定的动作片段 " + (missing ?? profile.idle));
  }
  const mixer = new AnimationMixer(asset.scene);
  mixer.clipAction(idle).play();
  mixer.update(0);
  modelSurfaces(asset.scene, profile)?.(idle.name, 0);
  asset.scene.updateMatrixWorld(true);
  const bounds = new Box3();
  const clipAtGround =
    profile.surfaceMode === "tower" ||
    profile.surfaceMode === "crystal" ||
    profile.asset === "sun_disc";
  if (clipAtGround) {
    const planes = [new Plane(new Vector3(0, 1, 0), 0)];
    asset.scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const ruin =
        profile.asset === "sun_disc" &&
        [o.material].flat().some((m) => m.name === "RuinBase");
      if (
        profile.surfaceMode === "crystal" ||
        profile.surfaceMode === "tower" ||
        ruin
      ) {
        const nexus = profile.asset.startsWith("nexus-");
        const radius = openingRadius(profile);
        applyCrystalWell(
          o,
          radius / profile.scale,
          nexus ? 400 / 54 : 1e6,
        );
      } else {
        for (const material of [o.material].flat())
          material.clippingPlanes = planes;
      }
    });
  }
  if (
    profile.surfaceMode === "tower" ||
    profile.asset === "sun_disc"
  ) {
    // The source plinth is open at the bottom. Draw its stone backing before
    // the meshes, without writing depth, so the underground native surfaces
    // remain visible and empty gaps never reveal the baked grass.
    const stone = new MeshBasicMaterial({
      color: new Color(0.13, 0.15, 0.16),
      depthWrite: false,
    });
    stone.name = "InnerFoundation";
    const floor = new Mesh(
      new CircleGeometry(openingRadius(profile) / profile.scale, 32).rotateX(-Math.PI / 2),
      stone,
    );
    floor.renderOrder = -101;
    asset.scene.add(floor);
  }
  let bodyRange = measureBody(asset.scene, profile, bounds);
  // Keep the library's own framing, but match the shared battle rig's target.
  if (profile.asset === "jinx-alt") {
    mixer.stopAllAction();
    const base = profileFor({ kind: "jinx", team: 0 })!;
    mixer.clipAction(asset.animations.find(c => c.name === base.idle)!).play();
    mixer.update(0);
    asset.scene.updateMatrixWorld(true);
    bodyRange = measureBody(asset.scene, base, new Box3());
  }
  if (clipAtGround) bounds.min.y = Math.max(0, bounds.min.y);
  const flightBaseY = profile.air
    ? measureFlightBase(asset, profile, mixer, [idle, asset.animations.find(c => c.name === profile.run)!], bounds)
    : undefined;
  mixer.stopAllAction();
  // Cache the weapon position at each attack marker for snapshots that arrive
  // without the fired event. Sample on the shared source before cloning actors.
  let releaseSockets: Vector3[] | undefined;
  const releaseHands = profile.asset === "gnar" ? profile.hands :
    /^(ranged|siege)-(order|chaos)$/.test(profile.asset) && profile.hand ? [profile.hand] : undefined;
  if (releaseHands?.length) {
    releaseSockets = profile.attacks.map(({clip}, i) => {
      const bone = asset.scene.getObjectByName(releaseHands[i % releaseHands.length])!;
      const action = mixer.clipAction(asset.animations.find(a => a.name === clip)!);
      action.play();
      action.time = attackClipMarker(profile, clip)!;
      mixer.update(0);
      const point = asset.scene.worldToLocal(bone.getWorldPosition(new Vector3()));
      mixer.stopAllAction();
      return point;
    });
  }
  mixer.uncacheRoot(asset.scene);
  try {
    const model = Object.assign(asset, { bounds, bodyRange, flightBaseY, releaseSockets }) as ModelAsset;
    if (profile.asset.startsWith("nexus-"))
      model.nexusTrails = await loadNexusTrails(asset.scene, asset.animations.find(c => c.name === profile.death.clip)!, profile.asset === "nexus-red");
    if (profile.asset === "aatrox" || profile.asset === "aatrox-alt") model.swordMask = await loadPassiveSwordMask();
    model.worldEnderMaps = mode === "review" && model.swordMask ? await loadWorldEnderMaps() : undefined;
    if (mode === "review" && profile.asset === "aatrox")
      Object.assign(model, measureWorldEnder(asset, asset.animations));
    return model;
  } catch (error) {
    releaseAsset(asset);
    throw error;
  }
}

// A review library can contain both stances in one scene. Measure the same
// winged reference as a match that loads the skill pack separately.
function measureWorldEnder(body: GLTF, extra: AnimationClip[]) {
  const air = alternateProfile("aatrox")!;
  const mixer = new AnimationMixer(body.scene);
  mixer.clipAction(extra.find(c => c.name === air.idle)!).play();
  mixer.update(0);
  const surfaces = modelSurfaces(body.scene, air);
  surfaces?.(air.idle, 0, true);
  body.scene.updateMatrixWorld(true);
  const airBounds = new Box3();
  const airBodyRange = measureBody(body.scene, air, airBounds);
  const flightBaseY = measureFlightBase(body, air, mixer, extra.filter(c => c.name === air.idle || c.name === air.run), airBounds);
  mixer.stopAllAction();
  mixer.uncacheRoot(body.scene);
  surfaces?.(profileFor({ kind: "aatrox", team: 0 })!.idle, 0, false);
  return { airBounds, airBodyRange, flightBaseY };
}

// One owner per match or lab. Bodies are shared by skilled and unskilled actors.
export class ModelResources {
  private disposed = false;
  constructor(private version?: string) {}
  private bodies = new Map<string, Promise<ModelAsset>>();
  private packs = new Map<string, ReturnType<typeof animationPack>>();
  private winged?: Promise<ModelAsset>;

  worldEnder() {
    return this.winged ??= this.loadWorldEnder().catch(error => {
      this.winged = undefined;
      throw error;
    });
  }

  private async loadWorldEnder(): Promise<ModelAsset> {
    const ground = profileFor({ kind: "aatrox", team: 0 })!;
    const [body, extra] = await Promise.all([this.body(ground), this.pack(castPack(ground, "aatrox.world-ender")!)]);
    const worldEnderMaps = await loadWorldEnderMaps();
    return { ...body, animations: [...body.animations, ...extra], ...measureWorldEnder(body, extra), worldEnderMaps };
  }
  body(profile: ModelProfile) {
    const body = sharedBody(profile.asset);
    if (profile.asset !== body) profile = profileFor({ kind: body, team: 0 })!;
    let task = this.bodies.get(profile.asset);
    if (!task) {
      task = loadModel(profile, "body", this.version).catch((error) => {
        this.bodies.delete(profile.asset);
        throw error;
      });
      this.bodies.set(profile.asset, task);
    }
    return task;
  }
  pack(name: string) {
    let task = this.packs.get(name);
    if (!task) {
      task = animationPack(name, this.version).catch((error) => {
        this.packs.delete(name);
        throw error;
      });
      this.packs.set(name, task);
    }
    return task;
  }
  async prepare(names: string[], progress?: (completed: number) => void) {
    const allowed = new Set(names);
    const prepared = new Set<string>();
    function mark(name: string) {
      if (prepared.has(name)) return;
      prepared.add(name);
      progress?.(prepared.size);
    }
    const followups = modelProfiles
      .map(followupProfile)
      .filter((p): p is ModelProfile => !!p);
    await Promise.all(
      [...modelProfiles, ...followups]
        .filter((p) => allowed.has(p.asset))
        .map(async (profile) => {
          const body = await this.body(profile);
          mark(profile.asset);
          for (const skill of skillPacks(profile)) {
            if (this.disposed) return;
            const pack = castPack(profile, skill)!;
            if (!allowed.has(pack)) continue;
            if (profile.asset === "aatrox") {
              await this.worldEnder();
              mark(pack);
              continue;
            }
            const extra = await this.pack(pack);
            mark(pack);
            if (!body.animations.includes(extra[0]))
              body.animations.push(...extra);
          }
        }),
    );
    if (!this.disposed && prepared.size !== allowed.size)
      throw new Error("模型清单与当前客户端不匹配");
  }
  dispose() {
    this.disposed = true;
    void this.winged?.then(asset => asset.worldEnderMaps?.forEach(t => t.dispose()), () => {});
    for (const task of this.bodies.values())
      void task.then(releaseAsset, () => {});
    this.bodies.clear();
    this.packs.clear();
  }
}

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
    const pack = castPack(profile, skill);
    const clips =
      skill &&
      (profile.packs?.[skill] ??
        (profile.casts?.[skill] ? [profile.casts[skill].clip] : []));
    const bodyName = profile.asset === "jinx-alt" ? "jinx" : profile.asset;
    const prepared = this.assets.get(bodyName);
    if (
      clips &&
      prepared &&
      clips.every((c) => prepared.animations.some((a) => a.name === c))
    )
      return prepared;
    const key = pack ? bodyName + "/" + pack : bodyName;
    if (this.assets.has(key)) return this.assets.get(key);
    this.assets.set(key, null);
    const body = this.resources.body(profile);
    const task = pack === "aatrox-world-ender" ? this.resources.worldEnder() : pack
      ? Promise.all([body, this.resources.pack(pack)]).then(
          ([asset, extra]) => ({
            ...asset,
            animations: [...new Set([...asset.animations, ...extra])],
          }),
        )
      : body;
    void task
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
      const profile = profileFor({ kind: member.kind, team: this.me });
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
    const forms = weaponFormsForAsset(profile.asset);
    const kind = profile.asset.replace(/-alt$/, "");
    if (forms?.mergeStanceClips && !actor) {
      const other = profile.asset === kind ? alternateProfile(kind) : profileFor({ kind, team: 0 });
      this.load(other!, skill);
    }
    if (!asset) {
      // A manual workbench transform can request the skill pack after deployment.
      if (forms?.keepModel && actor?.lastUnit?.kind === kind) return actor;
      if (actor?.passiveSword && (profile.asset === "aatrox" || profile.asset === "aatrox-alt")) return actor;
      return;
    }
    if (actor && asset.worldEnderMaps && !actor.worldEnder) actor.equipWorldEnder(asset.worldEnderMaps);
    if (actor && actor.profile !== profile && (
      (actor.worldEnder && sharedBody(profile.asset) === "aatrox") ||
      (forms?.keepModel && actor.lastUnit?.kind === kind)
    )) {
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

  private place(actor: ActorModel, u: Unit, frame: Frame, tick: number) {
    const { width, height } = frame.map;
    const sign = this.me ? -1 : 1;
    actor.resize(u);
    if (this.effectBodies.get(u.id) !== actor.effectBody) {
      this.effectBodies.set(u.id, actor.effectBody);
      this.resized.add(u.id);
    }
    actor.placeFlight(u, tick);
    actor.root.visible=true;
    actor.root.position.set(
      sign * (u.x - width / 2),
      actor.elevation,
      sign * (u.y - height / 2),
    );
    actor.root.rotation.y =
      (actor.profile.fixedFacing
        ? u.team === this.me
          ? Math.PI
          : 0
        : Math.atan2(sign * u.facing.x, sign * u.facing.y)) +
      (actor.profile.yaw ?? 0);
  }

  // The particle-off view draws the same flight path with a simple 2D glyph.
  homingOverlay(shot: Frame["shots"][number], frame: Frame, tick: number) {
    if (shot.direction) return;
    const model = this.actors.get(shot.target);
    const target = frame.units.find(u => u.id === shot.target);
    if (!target) return;
    const aim = resolveTargetPoint(target, "center", frame.map, this.me,
      (_id, part, out) => model?.bodyPoint(part, out), new Vector3());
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

  reset(cursor = 0) {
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
  render(frame: Frame, tick: number, deathTick = tick, cinema = false, placement?: Placement) {
    this.resized.clear();
    this.placeGhosts(frame, placement);
    this.metrics.previewModels = this.ghosts.length;
    this.metrics.hitFrames.length = 0;
    const { width, height, projection } = frame.map;
    const viewWidth = width + 2 * fieldMargin;
    const viewHeight = (height + 2 * fieldMargin) * projection;
    let left = -viewWidth / 2, right = viewWidth / 2;
    let top = viewHeight / 2, bottom = -viewHeight / 2;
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
    const camera = this.orbit?.camera ?? this.camera;
    const groundSpells = spellsWithGroundWarnings(frame, tick);
    const markCapacity = frame.units.length + groundSpells.length;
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
    const visible = new Set<number>();
    for (const live of deployed) {
      const pose = live.frozenPose;
      const u = pose ? { ...live, ...pose, frozen: false } : live;
      const poseTick = pose?.tick ?? tick;
      const profile = profileFor(u, poseTick);
      if (!profile) continue;
      const actor = this.actorFor(u.id, profile, u.skill ?? visibleSkill(live));
      if (!actor) continue;
      this.place(actor, u, frame, poseTick);
      if (u.kind === "sun_disc")
        actor.placeRuin(
          !!frame.ruinedTowers?.some((r) => r.x === u.x && r.y === u.y),
          u.team === this.me,
        );
      actor.passiveSword?.update(poseTick / 20, !!u.visual?.deathbringerReady);
      if (actor.worldEnder) {
        const window = u.visual?.worldEnder;
        const end = window?.[1] ?? u.visual?.formStart ?? Infinity;
        actor.worldEnder.update(window ? (poseTick - window[0]) / 20 : 2, (end - poseTick) / 20, poseTick / 20);
      }
      actor.lastUnit = u;
      visible.add(u.id);
      this.bars.set(u.id, actor.head(u, projection));
    }

    const falling = new Set<number>();
    for (const spell of frame.spells) {
      if (spell.key !== "airdrop_bear" || tick >= spell.impact) continue;
      const profile = profileFor({ kind: "tibbers", team: spell.team });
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
      const profile = profileFor({kind: "princess_tower", team: Number(path.team === "Red")})!;
      this.actorFor(path.owner, profile)?.restoreTowerBreak(stage, path.start, deathTick);
    }
    const ruins = new Set<number>();
    for (const ruin of frame.ruinedTowers ?? []) {
      const profile = profileFor({ kind: "princess_tower", team: ruin.team })!;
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
    const units = new Map(frame.units.map((u) => [u.id, u]));
    for (const event of frame.cues ?? []) {
      if (event.seq <= this.seq || event.tick > tick) continue;
      this.seq = event.seq;
      if (event.fact.kind === "died") {
        const actor = this.actors.get(Number(event.fact.data));
        if (actor) actor.death = event.tick;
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
        if (actor && hit.lost > 0 && !hit.killed && !units.get(hit.target)?.frozenPose)
          actor.sequence.trigger(
            actor.profile.events?.hit,
            event.tick,
            event.seq,
          );
      } else if (event.fact.kind === "summoned") {
        const actor = this.actors.get((data as { source: number }).source);
        if (actor && !units.get((data as { source: number }).source)?.frozenPose)
          actor.sequence.trigger(
            actor.profile.events?.summon,
            event.tick,
            event.seq,
          );
      }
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
      const jinxForm = fired && u.kind === "jinx"
        ? jinxShotForm(frame, data[2], u.alternateForm) : undefined;
      const hand = jinxForm !== undefined ? actor.socket(jinxWeapon(jinxForm).socket) : volley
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
      actor.sample(motion, event.tick, false);
      if (fired) {
        // A late cue has the right clip time but the shooter's newer position and facing.
        const useReleasePose = tick > event.tick && (u.kind === "gnar" || u.kind === "siege_minion" || u.kind === "ranged_minion") &&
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
        (tick - event.tick) * 50,
      );
      if (motion.marker !== undefined && motion.release === event.tick) {
        const error = Math.abs(
          actor.actions.get(motion.clip)!.time - motion.marker,
        );
        this.metrics.maxMarkerError = Math.max(
          this.metrics.maxMarkerError,
          error,
        );
      }
    }
    let discBases: Pick<Unit, "x" | "y">[] | undefined;
    for (const path of frame.effectPaths ?? []) {
      if (!["apex_turret", "voidmite", "gold_ward", "inhibitor", "nexus", "sun_disc"].includes(path.kind) ||
          !path.pose || tick < path.start || (path.kind !== "nexus" && tick >= path.pose.cast_end)) continue;
      // After the model and its base leave together, only detached dust remains.
      // At match end deathTick can keep advancing while the last frame is held.
      if (path.kind === "sun_disc" && deathTick >= path.pose.cast_end) continue;
      const profile = profileFor({kind: path.kind, team: Number(path.team === "Red")});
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
    for (const [id, actor] of this.actors) {
      if (falling.has(id)) continue;
      const leap = leaps.get(id);
      if (leap) {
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
          clipEnd: 23 / 30,
          blend: 0,
        };
        if (!actor.sacrificeOffset) {
          actor.sample(motion, leap.impact, false);
          actor.sacrificeOffset =
            actor
              .socket("Buffbone_Glb_Channel_Loc")
              ?.getWorldPosition(new Vector3())
              .sub(actor.root.position) ?? new Vector3();
        }
        actor.root.position.set(
          sign * (a.x + (b.x - a.x) * progress - width / 2) -
            actor.sacrificeOffset.x * progress,
          actor.elevation,
          sign * (a.y + (b.y - a.y) * progress - height / 2) -
            actor.sacrificeOffset.z * progress,
        );
        actor.sample(motion, tick, false);
        continue;
      }
      actor.updateSurface(tick, ruins.has(id) || actor.death !== undefined ? undefined : units.get(id), this.effects.quality !== "off");
      if (actor.profile.asset === "voidfish" || actor.profile.asset === "voidfish_ranged")
        actor.root.visible = actor.death !== undefined || !this.effects.hidesVoidfishBody(units.get(id), deathTick, actor.root);
      if (ruins.has(id)) continue;
      if (actor.death !== undefined) actor.passiveSword?.update(deathTick / 20, false);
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
              replacement.actions.get(follow.clip)!.getClip().duration * 20,
          };
          actor.dispose();
          this.field.add(replacement.root);
          this.actors.set(id, replacement);
          continue;
        }
      }
      actor.nexusTrails?.update(actor.root, actor.death === undefined || this.effects.quality === "off"
        ? -1 : (deathTick - actor.death) / 20, this.effects.root);
      const death = actor.deathFollow ?? actor.profile.death;
      const u = units.get(id);
      if (
        actor.death !== undefined &&
        (deathTick < actor.death + death.ticks || !!actor.profile.intro)
      ) {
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
                ? actor.actions.get(death.clip)!.getClip().duration * 20
                : death.ticks),
          },
          deathTick,
          false,
        );
      } else if (u && visible.has(id)) {
        const ended = !!frame.result && (u.kind === "aatrox" || u.kind === "pantheon");
        const sampleTick = ended ? deathTick : u.frozenPose?.tick ?? tick;
        const frozen = !ended && (u.frozen || u.controls.includes("Stasis"));
        const heldEvent = u.frozenPose?.bodyEvent;
        if (heldEvent && frozen) actor.sequence.heldEvent(actor.profile.events?.[heldEvent[0]], heldEvent[1], sampleTick);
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
    // Keep each release point available to both the native particle and 2D view.
    // On seek, moving weapons need their release pose instead of the current pose.
    const anchoredShots = new Set<number>();
    for (const shot of frame.shots) {
      const tower = shot.sourceKind === "princess_tower";
      if (!tower && shot.sourceKind !== "gnar" && shot.sourceKind !== "ranged_minion" && shot.sourceKind !== "siege_minion") continue;
      anchoredShots.add(shot.id);
      if (this.launches.has(shot.id)) continue;
      let world: Vector3 | undefined;
      if (tower) {
        world = this.actors.get(shot.owner)?.hands[0]?.getWorldPosition(new Vector3());
      } else {
        const profile = profileFor({kind: shot.sourceKind, team: shot.team})!;
        const sockets = this.load(profile)?.releaseSockets;
        if (!sockets?.length) continue;
        const segment = shot.cycle ? shot.cycle - 1 : shot.segment ?? 0;
        const local = sockets[segment % sockets.length];
        const owner = units.get(shot.owner);
        const facing = shot.releaseFacing ?? owner?.facing ?? {
          x: shot.position.x - shot.origin.x, y: shot.position.y - shot.origin.y,
        };
        const sign = this.me ? -1 : 1;
        const yaw = Math.atan2(sign * facing.x, sign * facing.y);
        const growth = bodyGrowth({kind: shot.sourceKind, radius: shot.releaseRadius ?? owner?.radius ?? 0});
        const scale = profile.scale * growth;
        world = new Vector3(
          sign * (shot.origin.x - width / 2) + scale * (local.x * Math.cos(yaw) + local.z * Math.sin(yaw)),
          groundElevation(profile, scale) + scale * local.y,
          sign * (shot.origin.y - height / 2) + scale * (local.z * Math.cos(yaw) - local.x * Math.sin(yaw)),
        );
      }
      if (world) this.launches.set(shot.id, { world, tick: shot.born, ...projectBattlePoint(world, frame.map) });
    }
    for (const [id, launch] of this.launches)
      if (tick - launch.tick > 3 && !anchoredShots.has(id)) this.launches.delete(id);
    // HUD marks sample the same pose as their 3D contact effects.
    for (const u of deployed) {
      if (!u.visual?.blind) continue;
      const actor = this.actors.get(u.id);
      if (actor) this.controlPoints.set(u.id, {
        head: projectBattlePoint(actor.bodyPoint("head", this.vector), frame.map),
      });
    }
    this.effects.render(
      frame,
      deathTick,
      this.launches,
      this.effectBodies,
      this.resized,
      (id, hand) => {
        const actor = this.actors.get(id);
        return hand
          ? actor?.hands[0]?.getWorldPosition(this.vector)
          : actor?.root.position;
      },
      (id) => this.actors.get(id)?.skinMeshes(),
      (id, name) => this.actors.get(id)?.socket(name),
      (id) => this.actors.get(id)?.root,
      (id) => this.actors.get(id)?.playing(),
      (id, slot, out) => this.actors.get(id)?.bodyPoint(slot, out),
      shot => {
        if (shot.releaseRadius === undefined) return;
        const source = { kind: shot.sourceKind, team: shot.team, alternateForm: shot.form, radius: shot.releaseRadius };
        const profile = profileFor(source);
        const bounds = profile && this.load(profile)?.bounds;
        if (profile && bounds) return effectBody(profile.asset, bounds.max.y - bounds.min.y, profile.scale, bodyGrowth(source));
      },
    );
    for (const id of this.effectBodies.keys()) if (!this.actors.has(id)) this.effectBodies.delete(id);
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
