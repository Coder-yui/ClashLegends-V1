import {
  DynamicDrawUsage, GreaterDepth, Group, InstancedBufferAttribute,
  InstancedBufferGeometry, Mesh, PlaneGeometry, ShaderMaterial,
} from "three";
import { slowArrowHalfHeight, slowArrowHalfWidth, slowArrowStroke, slowRainColor } from "./slow-rain";

// Only the little sign faces the camera. Its centre, depth and motion are in model space.
// A subdued pass keeps signs inside an opaque torso legible.
export class BodyGlyphs {
  readonly root = new Group();
  readonly centers: InstancedBufferAttribute;
  readonly opacity: InstancedBufferAttribute;
  private geometry = new InstancedBufferGeometry();
  private material: ShaderMaterial;
  private occluded: ShaderMaterial;
  drawn = 0;

  constructor(count: number, paint: string) {
    const quad = new PlaneGeometry(2, 2);
    this.geometry.setIndex(quad.index);
    this.geometry.setAttribute("position", quad.getAttribute("position"));
    this.geometry.instanceCount = count;
    this.centers = new InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(DynamicDrawUsage);
    this.opacity = new InstancedBufferAttribute(new Float32Array(count), 1).setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("centerSize", this.centers);
    this.geometry.setAttribute("alpha", this.opacity);
    this.material = new ShaderMaterial({
      transparent: true, depthTest: true, depthWrite: false, toneMapped: false,
      uniforms: { visibility: { value: 1 } },
      vertexShader: `
        attribute vec4 centerSize;
        attribute float alpha;
        varying vec2 p;
        varying float fade;
        flat varying int slot;
        void main() {
          vec4 center = modelViewMatrix * vec4(centerSize.xyz, 1.);
          center.xy += position.xy * centerSize.w * length(modelMatrix[1].xyz);
          gl_Position = projectionMatrix * center;
          p = position.xy;
          fade = alpha;
          slot = gl_InstanceID;
        }
      `,
      fragmentShader: `
        varying vec2 p;
        varying float fade;
        flat varying int slot;
        uniform float visibility;
        float coverage(float edge) { return clamp(0.5 - edge / max(fwidth(edge), .0001), 0., 1.); }
        ${paint}
        void main() {
          vec4 color = glyph();
          gl_FragColor = vec4(color.rgb, color.a * fade * visibility);
        }
      `,
    });
    this.occluded = this.material.clone();
    this.occluded.depthFunc = GreaterDepth;
    this.occluded.uniforms.visibility.value = 0.52;
    for (const material of [this.occluded, this.material]) {
      const mesh = new Mesh(this.geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 100;
      this.root.add(mesh);
    }
  }
  set(slot: number, x: number, y: number, z: number, size: number, alpha: number) {
    this.centers.setXYZW(slot, x, y, z, size);
    this.opacity.setX(slot, alpha);
  }
  update() {
    this.centers.needsUpdate = true;
    this.opacity.needsUpdate = true;
    this.drawn = 0;
    for (let i = 0; i < this.opacity.count; i++) if (this.opacity.getX(i) > 0) this.drawn++;
    this.root.visible = this.drawn > 0;
    return this.drawn;
  }
  dispose() {
    this.root.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.occluded.dispose();
  }
}

// The glyph quad has a little padding around its round line caps.
export const slowArrowSize = slowArrowHalfHeight + slowArrowStroke;
const halfWidth = slowArrowHalfWidth / slowArrowSize, halfHeight = slowArrowHalfHeight / slowArrowSize;
const color = [1, 3, 5].map(i => parseInt(slowRainColor.slice(i, i + 2), 16) / 255);
export const slowArrowShader = `
  vec4 glyph() {
    vec2 arm = vec2(${halfWidth}, ${2 * halfHeight});
    vec2 offset = vec2(abs(p.x), p.y + ${halfHeight});
    float t = clamp(dot(offset, arm) / dot(arm, arm), 0., 1.);
    float edge = length(offset - t * arm) - ${slowArrowStroke / (2 * slowArrowSize)};
    return vec4(vec3(${color.join(", ")}), coverage(edge));
  }`;
