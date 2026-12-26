import art from "../../model-art-scales.json" with { type: "json" };
import { secondsAt } from "../../battle/time";
import {
  AnimationMixer,
  DoubleSide,
  Group,
  LoopOnce,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  SkinnedMesh,
  SRGBColorSpace,
  TextureLoader,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import assets from "../../reksai-rock-assets.json" with { type: "json" };
import type { Track } from "../particles/index";
import type { LiveParticles } from "../../generated/ltk-particles";
import type { EffectPath, Frame } from "../../battle/frame";

const dir = "/play/media/arrival/";
async function load() {
  const [body, texture] = await Promise.all([
    new GLTFLoader().loadAsync(dir + assets.files.mesh),
    new TextureLoader().loadAsync(dir + assets.files.texture),
  ]);
  texture.flipY = false;
  texture.colorSpace = SRGBColorSpace;
  return { body, texture };
}
let shared: ReturnType<typeof load> | undefined;
type Shard = {
  body: Object3D;
  mixer: AnimationMixer;
  material: MeshBasicMaterial;
};
export class BurrowRocks {
  static readonly layer = assets.layer;
  readonly root = new Group();
  loading = false;
  private data?: Awaited<ReturnType<typeof load>>;
  private retry = 0;
  private owners = new Map<
    number,
    { root: Group; shards: Map<number, Shard>; run: LiveParticles; impact: number }
  >();
  prepare() {
    if (this.loading || this.data || performance.now() < this.retry) return;
    this.loading = true;
    (shared ??= load())
      .then((data) => (this.data = data))
      .catch((error) => {
        shared = undefined;
        this.retry = performance.now() + 10000;
        console.warn("雷克塞出土资源载入失败", error);
      })
      .finally(() => (this.loading = false));
  }
  show(p: EffectPath, tick: number, f: Frame, seat: number, track?: Track) {
    const pos = p.path[p.path.length - 1], sign = seat ? -1 : 1;
    this.sample(p.owner, p.impact, secondsAt(tick - p.impact), track, art.reksai * 40,
      sign * (pos.x - f.map.width / 2), sign * (pos.y - f.map.height / 2),
      (p.team === "Blue") === (seat === 0) ? Math.PI : 0);
  }
  preview(age: number, track: Track, scale: number) {
    return this.sample(1, 0, age, track, scale, 0, 0, 0);
  }
  private sample(id: number, impact: number, age: number, track: Track | undefined,
    scale: number, x: number, z: number, yaw: number) {
    this.prepare();
    if (!this.data || !track?.createShards || age < 0) return 0;
    let owner = this.owners.get(id);
    if (!owner) {
      owner = { root: new Group(), shards: new Map(), impact, run: track.createShards(id ^ impact) };
      this.owners.set(id, owner);
      this.root.add(owner.root);
    }
    owner.root.position.set(x, 0, z);
    owner.root.rotation.y = yaw;
    owner.root.scale.setScalar(scale);
    for (const s of owner.shards.values()) s.body.visible = false;
    if (age > track.duration) return 0;
    if (owner.impact !== impact) {
      owner.impact = impact;
      owner.run = track.createShards(id ^ impact);
    }
    owner.run.advanceTo(age);
    for (let i = 0; i < owner.run.offsets[1]; i++) {
      const r = owner.run.rows.subarray(i * track.width, (i + 1) * track.width);
      let shard = owner.shards.get(r[0]);
      if (!shard) {
        const body = clone(this.data.body.scene),
          material = new MeshBasicMaterial({
            map: this.data.texture,
            side: DoubleSide,
            transparent: true,
            depthWrite: false,
          });
        body.traverse((o) => {
          if (o instanceof Mesh) {
            o.material = material;
            o.frustumCulled = false;
          }
        });
        const mixer = new AnimationMixer(body),
          action = mixer.clipAction(this.data.body.animations[0]);
        action.clampWhenFinished = true;
        action.setLoop(LoopOnce, 1).play();
        shard = { body, mixer, material };
        owner.root.add(body);
        owner.shards.set(r[0], shard);
      }
      const { body, material, mixer } = shard;
      body.visible = true;
      body.position.set(r[1], r[2], r[3]);
      body.scale.set(r[4], r[5], r[6]);
      body.quaternion.setFromRotationMatrix(
        new Matrix4().set(
          r[12],
          r[13],
          r[14],
          0,
          r[15],
          r[16],
          r[17],
          0,
          r[18],
          r[19],
          r[20],
          0,
          0,
          0,
          0,
          1,
        ),
      );
      material.color.setRGB(r[7], r[8], r[9]);
      material.opacity = r[10];
      mixer.setTime(Math.max(0, age - r[38]));
    }
    return owner.run.offsets[1];
  }
  retain(live: Set<number>) {
    for (const [id, o] of this.owners)
      if (!live.has(id)) {
        for (const s of o.shards.values()) {
          s.mixer.stopAllAction();
          s.mixer.uncacheRoot(s.body);
          s.material.dispose();
          const rigs = new Set<SkinnedMesh["skeleton"]>();
          s.body.traverse((obj) => {
            if (obj instanceof SkinnedMesh) rigs.add(obj.skeleton);
          });
          for (const rig of rigs) rig.dispose();
        }
        o.root.removeFromParent();
        this.owners.delete(id);
      }
  }
}
