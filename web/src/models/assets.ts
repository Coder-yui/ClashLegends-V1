import { loadNexusTrails } from "../nexus-trails";
import { modelBytes } from "../game-startup";
import { applyHammerPose } from "../jayce-weapon";
import { loadPassiveSwordMask, loadWorldEnderMaps } from "../aatrox-materials";
import { AdditiveAnimationBlendMode, AnimationClip, AnimationMixer, Box3, CircleGeometry, Color, Plane, Mesh, MeshBasicMaterial, Object3D, SkinnedMesh, Vector3 } from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { measureBody, type BodyRange } from "../model-body";
import { flightRules } from "../model-height";
import { openingRadius } from "../battle-terrain";
import { applyCrystalWell } from "../crystal-well";
import { clipRoles, castPack, attackClipMarker, skillPacks, sharedBody, followupProfile, modelProfiles, profileFor, alternateProfile, type ModelProfile } from "../battle-motion";
import { modelSurfaces } from "./surfaces.ts";

export type ModelAsset = GLTF & {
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
      const { default: index } = await import("../model-review.json");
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
