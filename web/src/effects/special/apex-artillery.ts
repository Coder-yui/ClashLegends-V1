import {
  DoubleSide, Group, Mesh, PlaneGeometry,
  ShaderMaterial, Vector3, type Quaternion, type AnimationClip,
} from "three";
import { ticksPerSecond } from "../../battle/time";
import type { FlightPath } from "../particles/index";
import type { Frame } from "../../battle/frame";
import rules from "../../../../content/battle_rules.json" with { type: "json" };

// The shell and the rising sparks face the camera. Only the shock front is
// projected on the ground, in the same units as the damage disc.
const vertex = `
varying vec2 p;
uniform vec3 aim;
uniform float travel;
void main() {
  p = position.xy;
  vec4 mv = modelViewMatrix * vec4(0.,0.,0.,1.);
#ifdef SHELL
  vec2 d = (viewMatrix * vec4(aim,0.)).xy;
  d = length(d) > .001 ? normalize(d) : vec2(0.,1.);
  mv.xy += mat2(d,vec2(-d.y,d.x)) * p;
#elif defined(GROUND)
  mv = modelViewMatrix * vec4(p.x,0.,p.y,1.);
#else
  mv.xy += p * length(modelMatrix[0].xyz);
#endif
  gl_Position = projectionMatrix * mv;
}`;

const fragment = `
varying vec2 p;
uniform float t;
uniform float seed;
uniform float travel;
float hash21(vec2 u) {
  vec3 h = fract(u.xyx * vec3(.1031,.11369,.13787));
  h += dot(h, h.yzx + 19.19);
  return fract((h.x + h.y) * h.z);
}
float emberNoise(vec2 u) {
  vec2 i = floor(u), f = fract(u);
  f = f*f*(3.-2.*f);
  return mix(mix(hash21(i),hash21(i+vec2(1,0)),f.x),
             mix(hash21(i+vec2(0,1)),hash21(i+1.),f.x),f.y);
}
float roil(vec2 u) {
  return emberNoise(u)*.64+emberNoise(u*2.06+17.)*.36-.5;
}
vec3 fire(float heat) {
  vec3 c = mix(vec3(.16,.008,.002),vec3(.94,.044,.002),smoothstep(0.,.27,heat));
  c = mix(c,vec3(1.,.39,.006),smoothstep(.25,.52,heat));
  c = mix(c,vec3(1.,.85,.085),smoothstep(.50,.78,heat));
  return mix(c,vec3(1.,1.,.80),smoothstep(.76,1.,heat));
}
float glow(float x) { return exp(-x*x); }
void main() {
  vec3 color;
  float alpha;
#ifdef SHELL
  // Local +X points downrange. Advect a turbulent plume behind a dense coal.
  float back = max(-p.x,0.);
  float phase = travel*.078+seed*31.;
  float fade = 1.-smoothstep(14.,62.,back);
  vec2 u = vec2(p.x*.056+phase,p.y*.18+seed*42.);
  float n = roil(u);
  float r = length(p*vec2(.92,1.));
  float y = p.y + fade*(sin(back*.18-phase)*1.6 + 5.5*n);
  float ball = 1.23-r*.119 + .4*roil(p*.18+vec2(phase,0.));
  float tongue = .93-back*.019-abs(y)*.082+.62*n;
  float split = .52-back*.01-abs(abs(y)-7.+.092*back)*.145 + .43*roil(u+7.);
  float hot = max(ball, min(max(tongue,split), .75-p.x*.135));
  float tail = smoothstep(-travel-4.,-travel+1.,p.x);
  float aura = max(glow(r/14.),glow(y/10.)*fade*step(p.x,0.));
  color = mix(vec3(1.,.084,.003),fire(hot),smoothstep(-.14,.05,hot));
  alpha = tail*max(.56*aura,smoothstep(-.12,.11,hot));
  float cinders = 0.;
  for (int i=0; i<8; ++i) {
    float k=float(i);
    float a=fract(k*.38196 + phase*.08);
    float s=mod(k,2.)*2.-1.;
    vec2 q=p+vec2(8.+a*50.,s*(6.+a*(6.+5.*fract(k*.37))+sin(a*7.+k)*2.));
    cinders=max(cinders,glow(length(q*vec2(.36,1.2)))*sin(3.14159*a));
  }
  color=mix(color,vec3(1.,.73,.045),cinders);
  alpha=max(alpha,tail*cinders);
#elif defined(GROUND)
  // The outer pressure front stops at the actual splash radius.
  float r=length(p);
  float front=1.-.84*pow(max(0.,1.-t*2.1),3.);
  float n=roil(p*6.+seed*31.);
  float crest=glow((r-front+.036+.05*n)/.043);
  float heat=clamp(1.-t*2.1-.65*r+.8*n,0.,1.);
  float disc=1.-smoothstep(front-.27,front+.01,r);
  color=mix(vec3(.092,.016,.006),fire(heat),smoothstep(.04,.37,heat));
  color=mix(color,vec3(1.,.36,.012),crest);
  alpha=max(disc*.82*(1.-smoothstep(.28,.98,t)),crest*(1.-smoothstep(.15,.72,t)));
#else
  // A crown of rolling fire expands first, then rises and breaks into embers.
  float bloom=1.-pow(max(0.,1.-3.*t),3.);
  float rise=.78*t;
  vec2 q=(p-vec2(0.,rise-.21))/.88;
  vec2 uv=q*4.7+vec2(31.*seed,-t*4.);
  float n=roil(uv);
  float radius=.17+.36*bloom-.30*t;
  float dist=length(q)-radius;
  for (int i=0;i<8;++i) {
    float k=float(i);
    float a=k*.785398+seed*6.28+.12*sin(k*34.);
    vec2 dir=vec2(cos(a),sin(a));
    float v=.34+.29*hash21(vec2(k,seed));
    vec2 center=dir*v*bloom;
    center.y+=t*t*(.25+.62*fract(k*.37+seed));
    float lobe=length(q-center)-radius*(.72+.25*sin(3.*k+seed));
    dist=min(dist,lobe);
  }
  float field=-dist+.21*n;
  float heat=.43+field*1.58+.24*(1.-bloom)-t*.71+.52*roil(uv*1.4+seed);
  float cover=smoothstep(-.058,.024,field-.09*t);
  float core=glow(length(q)/(.2+.50*bloom))*(1.-smoothstep(.16,.51,t));
  color=fire(max(heat,core*1.25));
  alpha=max(.42*glow(length(q)/.88),cover)*(1.-smoothstep(.24,.85,t));
  float sparks=0.;
  for (int i=0;i<19;++i) {
    float k=float(i);
    float f=hash21(vec2(seed+31.,k));
    float a=k*2.4+seed*6.28+f*.72;
    vec2 v=vec2(cos(a),sin(a))*(.85+2.1*f)+vec2(0.,1.45);
    vec2 delta=p-vec2(0.,-.22)-t*v+vec2(0.,2.28*t*t);
    vec2 dir=normalize(v-vec2(0.,4.56*t));
    float line=length(vec2(dot(delta,dir)/(.022+.115*f*(1.-t)),
      dot(delta,vec2(-dir.y,dir.x))/(.012+.015*f)));
    sparks=max(sparks,glow(line)*smoothstep(.04,.19,t)*(1.-smoothstep(.19+.38*f,.82+.17*f,t)));
  }
  color=mix(color,fire(1.-t*.65),smoothstep(.02,.46,sparks));
  alpha=max(alpha,min(1.,sparks*1.8));
#endif
  gl_FragColor=vec4(color,alpha);
  #include <colorspace_fragment>
}
`;

const radius = rules.apex_turret.splash_radius;
// Charged_Mis first emits on its first native 30 Hz update.
export const beamWarmup = 1 / 30;
export const blastHeight = radius * .58;
const beam = rules.apex_turret.active_skills[0];
const beamStep = beam.projectile_speed / ticksPerSecond;
export const beamTravelTime = (Math.ceil(beam.length / beamStep) - 1) / ticksPerSecond;

// 2D sweeps the first segment on the launch tick. Match the weapon exactly
// at birth. The next step and all later samples use the swept front.
export function apexBeamFlight(muzzle: Vector3, origin: Vector3, axis: Vector3, rotation: Quaternion): FlightPath {
  return {
    seconds: beamWarmup + beamTravelTime,
    pose(age, position, orientation) {
      const step = Math.max(0, (age - beamWarmup) * ticksPerSecond);
      position.copy(origin).addScaledVector(axis, Math.min(beam.length, (step + 1) * beamStep))
        .lerp(muzzle, Math.max(0, 1 - step));
      orientation.copy(rotation);
    },
  };
}

// Unbound death particles keep the pose of Root at birth. Sample the actual
// clip independently of the live mixer so seeks also work after the rig leaves.
export function apexDeathPath(clip: AnimationClip, seconds: number, scale: number,
  origin: Vector3, facing: Quaternion): FlightPath {
  const translation = clip.tracks.find(t => t.name === "Root.position")!.InterpolantFactoryMethodLinear();
  const rotation = clip.tracks.find(t => t.name === "Root.quaternion")!.InterpolantFactoryMethodLinear();
  return {
    seconds,
    pose(age, position, orientation) {
      const at = Math.min(1, age / seconds) * clip.duration;
      position.fromArray(translation.evaluate(at));
      orientation.fromArray(rotation.evaluate(at));
      // The imported Skeleton mirrors X. Reflect both the point and its basis.
      position.x *= -1;
      orientation.y *= -1;
      orientation.z *= -1;
      position.multiplyScalar(scale).applyQuaternion(facing).add(origin);
      orientation.premultiply(facing).normalize();
    },
  };
}

// The host retires a ray on its last collision step. Feed this visual-only
// sample to the release-socket and particle code, never to combat, HUD or audio.
export function withBeamTails(frame: Frame, tick: number): Frame {
  let shots: Frame["shots"] | undefined;
  for (const path of frame.effectPaths ?? []) {
    if (path.kind !== "apex_beam_tail" || !path.pose || tick >= path.end) continue;
    (shots ??= frame.shots.slice()).push({
      born: path.start, id: path.owner, owner: 0, target: 0, team: Number(path.team === "Red"),
      sourceKind: "apex_turret", empowered: true, origin: path.path[0], position: path.path[1],
      releaseRadius: path.pose.radius, releaseFacing: path.pose.facing, direction: path.pose.facing,
    });
  }
  return shots ? { ...frame, shots } : frame;
}

export class ApexArtillery {
  readonly root = new Group();
  private readonly uniforms = {
    t: { value: 0 }, seed: { value: 0 },
    aim: { value: new Vector3() }, travel: { value: 0 },
  };
  readonly system: string;
  seen = true;
  constructor(readonly start: number, shell: boolean, id: number) {
    this.system = shell ? "apex_turret/shell" : "apex_turret/blast";
    this.uniforms.seed.value = (id * .618034) % 1;
    if (shell) {
      this.add("SHELL", new PlaneGeometry(88, 46).translate(-21, 0, 0));
    } else {
      this.add("GROUND", new PlaneGeometry(2.6, 2.6)).position.y = .8;
      this.add("BURST", new PlaneGeometry(4, 4)).position.y = blastHeight / radius;
      this.root.scale.setScalar(radius);
    }
  }
  private add(layer: string, geometry: PlaneGeometry) {
    const mesh = new Mesh(geometry, new ShaderMaterial({
      uniforms: this.uniforms, defines: { [layer]: 1 },
      vertexShader: vertex, fragmentShader: fragment,
      transparent: true, depthWrite: false,
      depthTest: layer === "GROUND", side: DoubleSide, forceSinglePass: true,
    }));
    mesh.renderOrder = layer === "GROUND" ? 95 : 101;
    mesh.frustumCulled = false;
    mesh.name = layer;
    this.root.add(mesh);
    return mesh;
  }
  fly(origin: Vector3, target: Vector3) {
    this.uniforms.travel.value = this.root.position.distanceTo(origin);
    this.uniforms.aim.value.subVectors(target, origin);
  }
  burst(progress: number) {
    this.uniforms.t.value = progress;
  }
  dispose() {
    this.root.removeFromParent();
    for (const mesh of this.root.children as Mesh<PlaneGeometry, ShaderMaterial>[]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
