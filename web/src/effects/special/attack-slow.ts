import {
  DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, ShaderMaterial,
} from "three";
import { attackSlowDrop, rainCapacity, rainCount } from "../../battle/status-effects";

// One depth-tested draw per wearer. The cylinder only defines the volume:
// no shell, top cap or floor is rendered. Only stroke width faces the camera.
export class AttackSlow {
  private geometry = new InstancedBufferGeometry();
  readonly drops = new InstancedBufferAttribute(new Float32Array(rainCapacity * 4), 4).setUsage(DynamicDrawUsage);
  readonly root: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  drawn = 0;

  constructor() {
    const quad = new PlaneGeometry(2, 1);
    this.geometry.setIndex(quad.index);
    this.geometry.setAttribute("position", quad.getAttribute("position"));
    this.geometry.setAttribute("drop", this.drops);
    const material = new ShaderMaterial({
      transparent: true, depthTest: true, depthWrite: false, toneMapped: false,
      vertexShader: `
        attribute vec4 drop;
        varying vec3 coord;
        void main() {
          float y = clamp(drop.y + (position.y + .5) * drop.w, -.5, .5);
          vec4 centre = modelViewMatrix * vec4(drop.x, y, drop.z, 1.);
          float width = clamp(length(modelMatrix[0].xyz) * .056, 1.8, 4.1);
          centre.x += position.x * width;
          gl_Position = projectionMatrix * centre;
          coord = vec3(position.x, (y - drop.y) / drop.w, y);
        }
      `,
      fragmentShader: `
        varying vec3 coord;
        void main() {
          float x = coord.x, t = coord.y;
          float fade = smoothstep(0., .13, t) * (1. - smoothstep(.24, 1., t));
          float edge = 1. - smoothstep(.38, .5, abs(coord.z));
          float soot = exp2(-5.5 * x * x / (.75 + .55 * t));
          float streak = exp2(-35. * x * x / (.08 + fade));
          float glint = exp2(-105. * (x + .105) * (x + .105));
          vec3 color = mix(vec3(.065,.072,.09), vec3(.26,.285,.32), streak);
          color += vec3(.22,.23,.24) * glint * fade;
          gl_FragColor = vec4(color, edge * fade * (.53 * soot + .44 * streak));
        }
      `,
    });
    this.root = new Mesh(this.geometry, material);
    this.root.renderOrder = 100;
    this.root.frustumCulled = false;
  }

  sample(id: number, tick: number, height: number, radius: number) {
    this.root.scale.set(radius, height, radius);
    this.drawn = this.geometry.instanceCount = rainCount(radius);
    for (let i = 0; i < this.drawn; i++) {
      const {x, z, tip, length} = attackSlowDrop(tick, id, i);
      this.drops.setXYZW(i, x, tip, z, length);
    }
    this.drops.needsUpdate = true;
    return this.drawn;
  }
  dispose() {
    this.root.removeFromParent();
    this.geometry.dispose();
    this.root.material.dispose();
  }
}
