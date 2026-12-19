import { nexusFragmentEvents as events } from "../effects/bindings/structure-effects";
import {
  AnimationClip, AnimationMixer, BufferGeometry, CustomBlending, DoubleSide,
  Float32BufferAttribute, Group, Mesh, Object3D, OneFactor, ShaderMaterial,
  SrcAlphaFactor, TextureLoader, Vector3, ZeroFactor,
} from "three";

const rate = 100, life = 1.3;

function ribbon(points: Vector3[]) {
  const positions = [], tangents = [], births = [], uv = [], indices = [];
  let distance = 0;
  const tangent = new Vector3();
  for (const [i, point] of points.entries()) {
    const step = i ? point.distanceTo(points[i - 1]) : 0;
    distance += step;
    tangent.subVectors(points[Math.min(points.length - 1, i + 1)], points[Math.max(0, i - 1)]).normalize();
    for (const v of [0, 1]) {
      positions.push(point.x, point.y, point.z);
      tangents.push(tangent.x, tangent.y, tangent.z);
      births.push(i / rate);
      uv.push(distance / 100, v);
    }
    const a = i * 2;
    if (i && step < 1000) indices.push(a - 2, a - 1, a, a, a - 1, a + 1);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("direction", new Float32BufferAttribute(tangents, 3));
  geometry.setAttribute("birth", new Float32BufferAttribute(births, 1));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  return geometry;
}

// Sample once per loaded model. Replay can enter the middle of a ribbon
// without advancing a live mixer or accumulating a render-frame history.
export async function loadNexusTrails(root: Object3D, death: AnimationClip, red: boolean) {
  const bones = events.map(([, name]) => {
    const bone = root.getObjectByName(name);
    if (!bone) throw Error("水晶死亡动作缺少 " + name);
    return bone;
  });
  const texture = await new TextureLoader().loadAsync(
    "/play/media/nexus/sru_" + (red ? "chaos" : "order") + "_trail.png");
  const mixer = new AnimationMixer(root);
  mixer.clipAction(death).play();
  const paths = events.map(([frame], index) => {
    const points = Array.from({ length: rate }, (_, i) => {
      mixer.setTime(frame / 30 + i / rate);
      return root.worldToLocal(bones[index].getWorldPosition(new Vector3()));
    });
    return ribbon(points);
  });
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
  return { texture, paths, dispose() {
    texture.dispose();
    for (const geometry of paths) geometry.dispose();
  } };
}

export class NexusTrails {
  readonly root = new Group();
  private ribbons: Mesh<BufferGeometry, ShaderMaterial>[];
  constructor(asset: Awaited<ReturnType<typeof loadNexusTrails>>) {
    this.root.matrixAutoUpdate = false;
    this.ribbons = asset.paths.map((geometry, i) => {
      const material = new ShaderMaterial({
        uniforms: { atlas: { value: asset.texture }, elapsed: { value: 0 } },
        transparent: true, side: DoubleSide, forceSinglePass: true, depthWrite: false,
        blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneFactor,
        blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
        vertexShader: `
          attribute vec3 direction;
          attribute float birth;
          uniform float elapsed;
          varying vec2 trailUv;
          varying float age;
          void main() {
            age = (elapsed - birth) / 1.3;
            trailUv = uv;
            vec4 p = modelViewMatrix * vec4(position, 1.);
            vec3 tangent = mat3(modelViewMatrix) * direction;
            vec3 sight = isOrthographic ? vec3(0., 0., 1.) : normalize(-p.xyz);
            vec3 side = cross(tangent, sight);
            float width = 30. * clamp((1. - age) / .9, 0., 1.);
            p.xyz += side / max(length(side), .00001) * length(modelViewMatrix[0].xyz)
                   * width * (2. * uv.y - 1.);
            gl_Position = projectionMatrix * p;
          }`,
        fragmentShader: `
          uniform sampler2D atlas;
          varying vec2 trailUv;
          varying float age;
          void main() {
            if (age < 0. || age >= 1.) discard;
            vec4 tint = age < .1 ? vec4(1., 1., 1., age / .1)
              : age < .3 ? mix(vec4(1.), vec4(.25, .25, 1., .2), (age - .1) / .2)
              : mix(vec4(.25, .25, 1., .2), vec4(0., 0., 1., 0.), (age - .3) / .7);
            vec4 texel = texture2D(atlas, vec2(fract(trailUv.x) / 6., trailUv.y)) * tint;
            gl_FragColor = linearToOutputTexel(vec4(sRGBTransferEOTF(texel).rgb, texel.a));
          }`,
      });
      const mesh = new Mesh(geometry, material);
      mesh.name = events[i][1];
      mesh.frustumCulled = false;
      mesh.renderOrder = 650_000_000 + 25 * 4096;
      this.root.add(mesh);
      return mesh;
    });
  }
  update(model: Object3D, age: number, effects: Object3D) {
    for (const [i, mesh] of this.ribbons.entries()) {
      const elapsed = age - events[i][0] / 30;
      mesh.visible = elapsed > 0 && elapsed < .99 + life;
      mesh.material.uniforms.elapsed.value = elapsed;
    }
    this.root.visible = this.ribbons.some(mesh => mesh.visible);
    if (!this.root.visible) return;
    if (!this.root.parent) effects.add(this.root);
    model.updateWorldMatrix(true, false);
    this.root.matrix.copy(model.matrixWorld);
    this.root.matrixWorldNeedsUpdate = true;
  }
  dispose() {
    this.root.removeFromParent();
    for (const mesh of this.ribbons) mesh.material.dispose();
  }
}
