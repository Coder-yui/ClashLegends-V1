import {
  BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial,
} from "three";
import { WalkPath } from "../../battle/status-effects";

const curlSteps = 14;
const fragment = `
  varying vec3 coord;
  uniform float clock;
  float band(float d, float width) {
    float aa = max(.006, .65 * fwidth(d));
    return 1. - smoothstep(width-aa, width+aa, abs(d));
  }
  void main() {
    float x = coord.x, t = clamp(coord.y,0.,1.), s = coord.z;
    float width = abs(x);
    float glow, core, fade;
    if (s < 0.) {
      // A wind stroke around each ankle. These also identify haste at rest.
      core = band(x,.21);
      glow = exp2(-4.*x*x);
      fade = .85 * sin(t*3.14159);
    } else {
      fade = (1. - smoothstep(.2,1.,t)) * smoothstep(0.,.07,t);
      float outer = width - (.65 - .41*t + .057*sin(6.*t+clock*7.+x));
      float inner = x + .15*sin(5.*t+clock*6.);
      float pulse = .5+.5*cos(12.*t-clock*9.+4.*x);
      core = band(outer,.066) + band(inner,.035)*pulse;
      glow = exp2(-42.*outer*outer) + .45*exp2(-26.*inner*inner);
    }
    vec3 tint = vec3(.06,.88,.79);
    vec3 bright = vec3(.87,1.,.98);
    gl_FragColor = vec4(mix(tint,bright,min(1.,core)), fade*min(1.,.74*glow+core));
  }
`;

// One dynamic strip draw per wearer. The two independent wind curls use
// the same buffer and shader as the ground trail.
export class HasteWind {
  readonly path: WalkPath;
  readonly root: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly vertices: BufferAttribute;
  private readonly coords: BufferAttribute;
  private count = 0;
  drawn = 0;

  constructor() {
    this.path = new WalkPath("haste");
    const pairs = Math.ceil(this.path.duration) + 3 + 2*(curlSteps+1);
    this.vertices = new BufferAttribute(new Float32Array(pairs * 6), 3).setUsage(DynamicDrawUsage);
    this.coords = new BufferAttribute(new Float32Array(pairs * 6), 3).setUsage(DynamicDrawUsage);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", this.vertices);
    geometry.setAttribute("coordIn", this.coords);
    geometry.setIndex(new BufferAttribute(new Uint16Array(pairs * 6), 1).setUsage(DynamicDrawUsage));
    const material = new ShaderMaterial({
      transparent: true, depthWrite: false, toneMapped: false, side: DoubleSide,
      uniforms: { clock: { value: 0 } },
      vertexShader: `
        attribute vec3 coordIn;
        varying vec3 coord;
        void main() {
          coord = coordIn;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
        }`,
      fragmentShader: fragment,
    });
    material.forceSinglePass = true;
    this.root = new Mesh(geometry, material);
    this.root.frustumCulled = false;
    this.root.renderOrder = 80;
  }

  private pair(x: number, y: number, z: number, dx: number, dy: number, dz: number,
    t: number, s: number, first: boolean) {
    const i = this.count;
    this.vertices.setXYZ(i, x-dx, y-dy, z-dz);
    this.vertices.setXYZ(i+1, x+dx, y+dy, z+dz);
    this.coords.setXYZ(i, -1, t, s);
    this.coords.setXYZ(i+1, 1, t, s);
    if (first) this.drawn++;
    else {
      const j = 6 * (i/2 - this.drawn);
      const index = this.root.geometry.index!.array;
      index[j] = i-2; index[j+1] = i-1; index[j+2] = i;
      index[j+3] = i; index[j+4] = i-1; index[j+5] = i+1;
    }
    this.count += 2;
  }

  sample(seconds: number, radius: number, seat: number) {
    const { points, duration } = this.path;
    const sign = seat ? -1 : 1;
    const width = Math.max(14, Math.min(40, radius * 1.27));
    this.count = this.drawn = 0;
    const head = points.at(-1);
    if (head && points.length > 1) {
      for (let i = 0; i < points.length; i++) {
        // Average the tangent across adjacent steps so path corrections
        // don't flip a whole cross-section about a single subpixel sample.
        const p = points[i], a = points[Math.max(0, i-3)], b = points[Math.min(points.length-1, i+3)];
        const dx = b.x - a.x, dz = b.y - a.y;
        const t = Math.min(1, (head.tick - p.tick) / duration);
        const unit = sign / (Math.hypot(dx,dz) || 1);
        const scale = unit * width * (1 - .36*t*t);
        const back = unit * Math.min(head.distance, radius * .55);
        const y = 1.5 + width * .30*(1-t);
        this.pair(sign*(p.x-head.x) - dx*back, y, sign*(p.y-head.y) - dz*back, -dz*scale, 0, dx*scale,
          t, p.distance / (.52*width), !i);
      }
    }
    for (const side of [-1,1]) {
      for (let i = 0; i <= curlSteps; i++) {
        const t = i / curlSteps;
        const angle = seconds*5 + t*2.6;
        const r = side * width * (.75 + t*.24);
        const h = width*(.11 + t*t*.48);
        this.pair(r*Math.cos(angle), h, r*Math.sin(angle), 0, width*.14, 0, t, -1, !i);
      }
    }
    const { geometry, material } = this.root;
    this.root.visible = this.drawn > 0;
    material.uniforms.clock.value = seconds;
    geometry.setDrawRange(0, 6*(this.count/2 - this.drawn));
    this.vertices.needsUpdate = this.coords.needsUpdate = geometry.index!.needsUpdate = true;
    return this.drawn;
  }

  dispose() {
    this.root.removeFromParent();
    this.root.geometry.dispose();
    this.root.material.dispose();
  }
}
