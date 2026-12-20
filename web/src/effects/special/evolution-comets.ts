import art from "../../model-art-scales.json" with { type: "json" };
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
} from "three";

// H-28G's project-authored comet.gdshader, in battle units.
const scale = art.evolution_turret * 40,
  capacity = 32,
  lengthLimit = 85 * scale;
const colors = `varying vec2 tex;
void main() {
#ifdef HEAD
  float r=length((tex-.5)*2.);
  float alpha=exp(-r*r*4.)*(1.-smoothstep(.7,1.,r));
  vec3 color=mix(vec3(1,.58,.025),vec3(1,.97,.63),1.-smoothstep(0.,.6,r));
#else
  float edge=abs(tex.x*2.-1.);
  float alpha=pow(1.-edge,1.5)*pow(tex.y,.7);
  vec3 color=mix(vec3(1,.32,.015),vec3(1,.85,.15),smoothstep(0.,.8,tex.y));
  color=mix(color,vec3(1,.96,.55),smoothstep(.8,1.,tex.y)*(1.-edge));
#endif
  gl_FragColor=vec4(color,alpha);
  #include <colorspace_fragment>
}`;
const vertex = `varying vec2 tex;
#ifndef HEAD
attribute vec3 pathTangent;
#endif
void main() {
  tex=uv;
#ifdef HEAD
  vec4 mv=modelViewMatrix*vec4(0.,0.,0.,1.);
  mv.xy+=position.xy;
#else
  vec4 mv=modelViewMatrix*vec4(position,1.);
  vec3 forward=mat3(modelViewMatrix)*pathTangent;
  vec2 edge=vec2(-forward.y,forward.x)/max(length(forward.xy),.00001);
  mv.xy+=edge*(uv.x*2.-1.)*${7 * scale}*pow(uv.y,.65);
#endif
  gl_Position=projectionMatrix*mv;
}`;
function material(head: boolean) {
  return new ShaderMaterial({
    defines: head ? { HEAD: 1 } : {},
    vertexShader: vertex,
    fragmentShader: colors,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
}
function ribbon() {
  const geometry = new BufferGeometry();
  for (const [key, size] of [
    ["position", 3],
    ["pathTangent", 3],
    ["uv", 2],
  ] as const)
    geometry.setAttribute(
      key,
      new BufferAttribute(new Float32Array(capacity * 2 * size), size),
    );
  const indices: number[] = [];
  for (let i = 0; i < capacity - 1; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
  geometry.setIndex(indices);
  return geometry;
}
type Comet = {
  head: Mesh;
  tail: Mesh;
  origin: Vector3;
  points: Vector3[];
  lastTick: number;
  tip: boolean;
};
export class EvolutionComets {
  private readonly head = new PlaneGeometry(22 * scale, 22 * scale);
  private readonly glow = material(true);
  private readonly gradient = material(false);
  private readonly views = new Map<number, Comet>();
  private readonly delta = new Vector3();
  constructor(private readonly root: Group) {}
  show(
    id: number,
    origin: Vector3,
    target: Vector3,
    progress: number,
    born: number,
    tick: number,
  ) {
    let view = this.views.get(id);
    if (!view) {
      view = {
        head: new Mesh(this.head, this.glow),
        tail: new Mesh(ribbon(), this.gradient),
        origin: origin.clone(),
        points: [origin.clone()],
        lastTick: born,
        tip: false,
      };
      view.head.position.copy(origin);
      view.tail.frustumCulled = false;
      this.root.add(view.head, view.tail);
      this.views.set(id, view);
    }
    const previous = this.delta.copy(view.head.position);
    const head = view.head.position.lerpVectors(view.origin, target, progress),
      points = view.points;
    if (view.tip) points.pop();
    // Sample at 60 Hz in simulation time. Upon joining in flight the only known
    // previous point is the muzzle, so the missing section is a straight chord.
    const lastStep = Math.floor(tick * 3);
    const firstStep = Math.max(
      lastStep - capacity + 1,
      Math.floor(view.lastTick * 3) + 1,
    );
    for (let step = firstStep; step <= lastStep; step++) {
      const u = (step / 3 - view.lastTick) / (tick - view.lastTick);
      const sample = previous.clone().lerp(head, u);
      if (points.at(-1)!.distanceTo(sample) > 0.015 * 40) points.push(sample);
    }
    view.tip = points.at(-1)!.distanceTo(head) > 0.015 * 40;
    if (view.tip) points.push(head.clone());
    view.lastTick = tick;
    if (points.length > capacity) points.splice(0, points.length - capacity);
    let length = 0;
    for (let i = points.length - 1; i > 0; i--) {
      const segment = points[i].distanceTo(points[i - 1]);
      if (length + segment > lengthLimit) {
        points[i - 1].lerp(points[i], 1 - (lengthLimit - length) / segment);
        points.splice(0, i - 1);
        length = lengthLimit;
        break;
      }
      length += segment;
    }
    const geometry = view.tail.geometry;
    const positions = geometry.getAttribute("position"),
      tangents = geometry.getAttribute("pathTangent"),
      uv = geometry.getAttribute("uv");
    let distance = 0;
    points.forEach((p, i) => {
      if (i) distance += p.distanceTo(points[i - 1]);
      this.delta.subVectors(
        points[Math.min(points.length - 1, i + 1)],
        points[Math.max(0, i - 1)],
      );
      for (const side of [0, 1]) {
        const n = i * 2 + side;
        positions.setXYZ(n, p.x, p.y, p.z);
        tangents.setXYZ(n, this.delta.x, this.delta.y, this.delta.z);
        uv.setXY(n, side, distance / Math.max(length, 0.001));
      }
    });
    positions.needsUpdate = tangents.needsUpdate = uv.needsUpdate = true;
    geometry.setDrawRange(0, (points.length - 1) * 6);
  }
  retain(alive: ReadonlySet<number>) {
    for (const [id, comet] of this.views)
      if (!alive.has(id)) {
        this.root.remove(comet.head, comet.tail);
        comet.tail.geometry.dispose();
        this.views.delete(id);
      }
  }
  dispose() {
    this.retain(new Set());
    this.head.dispose();
    this.glow.dispose();
    this.gradient.dispose();
  }
}
