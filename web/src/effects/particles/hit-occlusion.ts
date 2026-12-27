// A pixel needs the nearest blocker other than its own receiver. With several
// receivers the first pass identifies the nearest receiver. The second keeps
// everything except that receiver at that pixel, including another overlapping
// receiver or terrain between the receiver's surface and the particle.
import * as T from "three";
import type { GroundIntersection } from "../../terrain/ground-intersection";

type Slots = T.Material | T.Material[];
type Receiver = { slot: { value: number }; variants: Map<T.Material, [T.Material, T.Material]> };
const idLayer = 30;
const readSlot = `float readSlot(vec3 rgb){
  return dot(floor(rgb*255.+.5),vec3(1.,256.,65536.));
}`;
export const hitOcclusionShader = `
uniform sampler2D blockerDepth, receiverIds, receiverDepth;
uniform float receiverSlot, multipleReceivers;
${readSlot}
float hitBlockerDepth(vec2 uv) {
  float limit = texture2D(blockerDepth,uv).r;
  #ifdef HIT_TEST_TERRAIN
  limit = min(limit, texture2D(terrainDepth,uv).r);
  #endif
  if (multipleReceivers > .5 && readSlot(texture2D(receiverIds,uv).rgb) != receiverSlot)
    limit = min(limit, texture2D(receiverDepth,uv).r);
  return limit;
}
bool hitOccluded(vec2 uv, float z) {
  return z > hitBlockerDepth(uv) + 1./16777215.;
}`;

function buffer() {
  const target = new T.WebGLRenderTarget(1, 1, { minFilter: T.NearestFilter, magFilter: T.NearestFilter });
  target.depthTexture = new T.DepthTexture(1, 1, T.UnsignedIntType);
  return target;
}

// The passes below share live depth and backdrop inputs. ShaderMaterial.clone()
// tries to clone those render targets before the caller replaces the uniforms.
export function sharedUniformMaterial(source: T.ShaderMaterial) {
  const view = Object.create(source, { uniforms: { value: {} } });
  const material = new T.ShaderMaterial().copy(view);
  material.uniforms = { ...source.uniforms };
  return material;
}

export class HitOcclusion {
  groundIntersection?: GroundIntersection;
  readonly blockerDepth = { value: null as T.DepthTexture | null };
  readonly receiverDepth = { value: null as T.DepthTexture | null };
  readonly receiverIds = { value: null as T.Texture | null };
  readonly multipleReceivers = { value: 0 };
  readonly slots = new Map<number, number>();
  private particles = new WeakMap<T.ShaderMaterial, T.ShaderMaterial>();
  material(source: T.ShaderMaterial) {
    let m = this.particles.get(source);
    if (m) return m;
    m = sharedUniformMaterial(source);
    Object.assign(m.uniforms, { receiverSlot: { value: 0 }, blockerDepth: this.blockerDepth,
      receiverIds: this.receiverIds, receiverDepth: this.receiverDepth, multipleReceivers: this.multipleReceivers });
    m.defines.HIT_OCCLUSION = 1;
    m.transparent = true;
    m.depthTest = m.depthWrite = false;
    this.particles.set(source, m);
    source.addEventListener("dispose", () => m.dispose());
    return m;
  }

  bindSprite(sprite: T.Sprite) {
    const slot = { value: 0 };
    const material = sprite.material;
    material.depthTest = material.depthWrite = false;
    material.customProgramCacheKey = () => "receiver-hit-sprite";
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, { receiverSlot: slot, blockerDepth: this.blockerDepth,
        receiverIds: this.receiverIds, receiverDepth: this.receiverDepth, multipleReceivers: this.multipleReceivers });
      shader.fragmentShader = hitOcclusionShader + shader.fragmentShader.replace("#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>
         if(hitOccluded(gl_FragCoord.xy/vec2(textureSize(blockerDepth,0)),gl_FragCoord.z)) discard;`);
    };
    sprite.onBeforeRender = () => { slot.value = this.slots.get(sprite.userData.hitReceiver) ?? 0; };
  }

  private receivers = new Map<T.Object3D, Receiver>();
  private blockers?: T.WebGLRenderTarget;
  private front?: T.WebGLRenderTarget;

  private materials(source: T.Material, receiver: Receiver) {
    let pair = receiver.variants.get(source);
    if (!pair) {
      const variant = (identify: boolean) => {
        const m = source.clone();
        m.blending = T.NoBlending;
        m.colorWrite = identify;
        m.customProgramCacheKey = () => source.customProgramCacheKey() + "/receiver/" + identify;
        m.onBeforeCompile = (shader, renderer) => {
          source.onBeforeCompile(shader, renderer);
          shader.uniforms.receiverSlot = receiver.slot;
          shader.uniforms.receiverIds = this.receiverIds;
          const end = shader.fragmentShader.lastIndexOf("}");
          const fragment = identify
            ? "gl_FragColor = vec4(mod(receiverSlot,256.), mod(floor(receiverSlot/256.),256.), floor(receiverSlot/65536.),255.)/255.;"
            : "if(readSlot(texelFetch(receiverIds,ivec2(gl_FragCoord.xy),0).rgb)==receiverSlot) discard;";
          shader.fragmentShader = "uniform float receiverSlot;\nuniform sampler2D receiverIds;\n" + readSlot + "\n" +
            shader.fragmentShader.slice(0,end) + fragment + shader.fragmentShader.slice(end);
        };
        return m;
      };
      pair = [variant(true), variant(false)];
      receiver.variants.set(source, pair);
    }
    for (const m of pair) m.visible = source.visible && source.depthWrite;
    return pair;
  }

  capture(renderer: T.WebGLRenderer, scene: T.Scene, camera: T.Camera, effects: T.Object3D,
    hits: ReadonlyMap<number, T.Object3D | undefined>, size: T.Vector2) {
    this.slots.clear();
    const active = new Set<T.Object3D>();
    for (const [id, root] of hits) {
      if (!root?.visible) continue;
      this.slots.set(id, active.size + 1);
      active.add(root);
    }
    for (const [root, receiver] of this.receivers) {
      if (active.has(root)) continue;
      for (const pair of receiver.variants.values()) pair.forEach(m => m.dispose());
      this.receivers.delete(root);
    }
    const blockers = this.blockers ??= buffer();
    blockers.setSize(size.x, size.y);
    const previous = renderer.getRenderTarget(), mask = camera.layers.mask;
    const background = scene.background;
    const hidden: T.Object3D[] = [];
    const meshes: { mesh: T.Mesh; original: Slots; layers: number; peel: Slots }[] = [];
    const only = active.size === 1 ? active.values().next().value : undefined;
    this.multipleReceivers.value = Number(active.size > 0 && hits.size > 1);
    try {
      effects.traverseVisible(node => {
        if ((node instanceof T.Mesh || node instanceof T.Sprite) && ![node.material].flat().some(m => m.visible && m.depthWrite)) {
          hidden.push(node);
          node.visible = false;
        }
      });
      if (this.multipleReceivers.value) {
        const front = this.front ??= buffer();
        front.setSize(size.x, size.y);
        this.receiverDepth.value = front.depthTexture;
        this.receiverIds.value = front.texture;
        for (const [id, root] of hits) {
          const slot = this.slots.get(id);
          if (!root || slot === undefined) continue;
          let receiver = this.receivers.get(root);
          if (!receiver) this.receivers.set(root, receiver = { slot: { value: slot }, variants: new Map() });
          receiver.slot.value = slot;
          root.traverseVisible(node => {
            if (!(node instanceof T.Mesh) || !camera.layers.test(node.layers)) return;
            const original = node.material as Slots;
            const pairs = [original].flat().map(m => this.materials(m, receiver));
            meshes.push({ mesh: node, original, layers: node.layers.mask,
              peel: Array.isArray(original) ? pairs.map(p => p[1]) : pairs[0][1] });
            node.material = Array.isArray(original) ? pairs.map(p => p[0]) : pairs[0][0];
            node.layers.enable(idLayer);
          });
        }
        camera.layers.set(idLayer);
        scene.background = null;
        renderer.setRenderTarget(front);
        renderer.render(scene, camera);
        camera.layers.mask = mask;
        scene.background = background;
        for (const entry of meshes) entry.mesh.material = entry.peel;
      } else if (only) only.visible = false;
      renderer.setRenderTarget(blockers);
      const drawBlockers = () => renderer.render(scene, camera);
      if (this.groundIntersection) this.groundIntersection.withoutGround(drawBlockers);
      else drawBlockers();
      this.blockerDepth.value = blockers.depthTexture;
    } finally {
      for (const entry of meshes) {
        entry.mesh.material = entry.original;
        entry.mesh.layers.mask = entry.layers;
      }
      if (only) only.visible = true;
      camera.layers.mask = mask;
      scene.background = background;
      for (const node of hidden) node.visible = true;
      renderer.setRenderTarget(previous);
    }
  }

  idle() {
    this.slots.clear();
    for (const receiver of this.receivers.values())
      for (const pair of receiver.variants.values()) pair.forEach(m => m.dispose());
    this.receivers.clear();
  }

  dispose() {
    this.idle();
    this.front?.dispose();
    this.blockers?.dispose();
  }
}
