import {
  AdditiveBlending,
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
} from "three";

import rules from "../../../../content/battle_rules.json" with { type: "json" };
import { secondsAt, ticksAt } from "../../battle/time.ts";

export const mirrorCharge = secondsAt(Math.max(1, Math.round(ticksAt(rules.mirror.spell_windup))));
export const mirrorTail = 0.45;
export const mirrorHeight = 140;
export const mirrorDiameter = 52;
const meshRadius = 51;
const sectors = 11;

// Each pane is cut at the same points it rejoins. Carry the four edge distances
// through triangulation so a fracture never lights a triangle's internal diagonal.
function cutGlass() {
  const pos: number[] = [],
    pivot: number[] = [],
    edge: number[] = [];
  const origin = new Vector2(4, -6);
  const inner: Vector2[] = [],
    outer: Vector2[] = [];
  for (let i = 0; i < sectors; ++i) {
    const a = ((i + 0.32 + 0.18 * Math.sin(i * 5)) * Math.PI * 2) / sectors;
    const r = 0.51 + 0.16 * Math.cos(i * 3);
    inner.push(
      new Vector2(meshRadius * r * Math.cos(a), meshRadius * r * Math.sin(a)),
    );
    const b = a + 0.15 * Math.cos(i * 4);
    outer.push(new Vector2(70 * Math.cos(b), 70 * Math.sin(b)));
  }
  function piece(points: Vector2[], id: number) {
    const center = new Vector2();
    for (const p of points) center.add(p);
    center.divideScalar(points.length);
    for (const n of points.length === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3]) {
      const v = points[n];
      pos.push(v.x, v.y, 0);
      pivot.push(center.x, center.y, id);
      for (let j = 0; j < points.length; ++j) {
        const a = points[j],
          b = points[(j + 1) % points.length];
        edge.push(
          Math.abs((b.x - a.x) * (v.y - a.y) - (b.y - a.y) * (v.x - a.x)) /
            a.distanceTo(b),
        );
      }
      if (points.length === 3) edge.push(100);
    }
  }
  for (let i = 0; i < sectors; ++i) {
    const j = (i + 1) % sectors;
    piece([origin, inner[i], inner[j]], i);
    piece([inner[i], outer[i], outer[j], inner[j]], i + sectors);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("pivot", new Float32BufferAttribute(pivot, 3));
  g.setAttribute("edge", new Float32BufferAttribute(edge, 4));
  return g;
}

const common = `
  uniform float form, burst, enemy, enhanced, tail;
  float spread() { return smoothstep(.24,.64,form); }
  float recoil() { return 1.-.07*smoothstep(.9,1.,form); }
  vec3 tint() { return mix(vec3(.28,.40,.51), vec3(.5,.27,.27),enemy); }
  vec3 edgeTint() { return mix(vec3(.58,.79,.91),vec3(.90,.57,.51),enemy); }
  mat2 turn(float a) { float s=sin(a),c=cos(a); return mat2(c,s,-s,c); }
  float noise1(float x) { return fract(sin(x*78.41+7.13)*2841.7); }
  float impact() { return step(0.,burst); }
  float flash() { return impact()*exp(-max(burst,0.)*23.); }
`;

const glassVertex =
  common +
  `
  uniform float echo, glassScale;
  attribute vec3 pivot;
  attribute vec4 edge;
  varying vec2 pane;
  varying vec4 seam;
  varying vec3 facing;
  varying float opacity;
  void main() {
    pane=position.xy;
    seam=edge;
    float n=noise1(pivot.z+70.*echo), m=noise1(pivot.z+34.+70.*echo);
    float t=max(burst,0.);
    // All pieces share the same surface until the impact. The liquid edge
    // is defined in pane space, so it crosses the future cuts continuously.
    vec3 p=position;
    facing=vec3(0.,0.,1.);
    opacity=(1.-echo*(1.-smoothstep(.29,.55,form)));
    if(burst>=0.) {
      float travel=1.-.945*exp(-t*6.4);
      float mass=clamp(length(pivot.xy)/65.+.21*m,0.,1.);
      float spin=t*(15.-6.*mass);
      mat2 yaw=turn(spin*(.54+n));
      mat2 pitch=turn(spin*(.5-m)*2.);
      mat2 roll=turn(spin*(n-.5));
      p-=vec3(pivot.xy,0.);
      p.xz=yaw*p.xz;
      facing.xz=yaw*facing.xz;
      p.yz=pitch*p.yz;
      facing.yz=pitch*facing.yz;
      p.xy=roll*p.xy;
      facing.xy=roll*facing.xy;
      p*=1.-smoothstep(.065,tail+.12*mass,t);
      p.xy+=pivot.xy+normalize(pivot.xy)*travel*(30.+42.*n+18.*(1.-mass));
      p.z+=travel*(m-.5)*79.;
      p.y+=t*(52.+n*86.)-t*t*595.;
      float life=tail*(.64+.36*mass);
      opacity=1.-smoothstep(life*.34,life,t);
      opacity*=1.-smoothstep(13.,48.,-p.y)*smoothstep(.012,.14,t)*.9;
      opacity*=1.-echo*smoothstep(.01,.13,t)*.53;
    }
    // The side turn lays the reflected strip across the pane after it fills.
    mat2 tilt=turn((1.-2.*echo)*(.285+.32*(1.-smoothstep(.62,.90,form))));
    mat2 lean=turn(.105);
    p.xz=tilt*p.xz;
    facing.xz=tilt*facing.xz;
    p.yz=lean*p.yz;
    facing.yz=lean*facing.yz;
    p*=recoil();
    p.xy+=enhanced*(2.*echo-1.)*vec2(-15.,6.4)*smoothstep(.32,.71,form);
    p.z-=echo*23.;
    vec4 center=modelViewMatrix*vec4(0.,0.,0.,1.);
    gl_Position=projectionMatrix*(center+vec4(p*glassScale,0.));
  }
`;

const glassFragment =
  common +
  `
  uniform float echo;
  varying vec2 pane;
  varying vec4 seam;
  varying vec3 facing;
  varying float opacity;
  float gaussian(float d,float width) { return exp2(-d*d/(width*width)); }

  // Analytic light cards in reflection space keep the silver readable without
  // adding a scene capture to every frame of a cast.
  vec3 silver(vec3 ray,vec3 body) {
    // Reflect a broad key, a narrow strip and the dark return between them.
    // The back pane turns towards the opposite side of the light rig.
    ray.x*=1.-echo*2.;
    float x=dot(ray,vec3(.83,-.45,.31))+.38;
    float y=dot(ray,vec3(-.21,.90,.38))-.32;
    float key=smoothstep(-.115,.035,x)*(1.-smoothstep(.033,.062,x));
    float strip=gaussian(x-.098,.012);
    float soft=gaussian(x+.23,.13);
    float base=.24+.35*smoothstep(-.31,.35,y)+.47*gaussian(y-.15,.105);
    vec3 glass=body*base+vec3(.05,.06,.078);
    glass*=1.-.51*gaussian(x+.108,.05);
    glass+=vec3(.83,.88,.93)*(.56*key+.48*strip+.18*soft);
    glass+=vec3(.64,.72,.82)*gaussian(x+.294,.013)*.35;
    glass+=body*.46*gaussian(y+.21,.08);
    return glass;
  }

  // Smooth union of a growing pool with four curved capillary streams.
  // The signed distance also drives the rounded, specular meniscus.
  float joinLiquid(float a,float b) {
    float h=max(.115-abs(a-b),0.);
    return min(a,b)-h*h/.46;
  }
  float liquidEdge(vec2 q,float r) {
    float size=.065+.17*smoothstep(0.,.24,form)+.765*spread();
    if(form>=.79)return r-1.;
    float a=atan(q.y,q.x);
    float ripple=.052*sin(5.*a-15.*form)+.034*sin(8.*a+11.*form)+.043*cos(3.*a-7.*form);
    float edge=r-size-ripple*(1.-smoothstep(.45,.79,form))*smoothstep(.03,.32,form);
    if(form<.45) {
      vec2 flow=turn(.78*r-2.1*form)*q;
      for(int i=0;i<4;i++){
        float k=float(i);
        float advance=smoothstep(0.,.255+.033*k,form);
        vec2 uv=turn(k*1.5708+.21*sin(4.*k))*flow;
        float x=uv.x-(1.-advance)*(.86+.052*k);
        float width=(.104+.023*sin(2.*k))*(1.-smoothstep(.24,.45,form));
        float strand=length(vec2(x*.53,uv.y)) - width*clamp(1.-x*2.2,.28,1.);
        float drop=length(vec2(x-.28,uv.y+.025))-.41*width;
        edge=joinLiquid(edge,min(strand,drop));
      }
    }
    return edge;
  }

  void main() {
    vec2 q=pane/${meshRadius.toFixed(1)};
    float r=length(q);
    float dist=liquidEdge(q,r);
    vec2 gradient=vec2(dFdx(dist),dFdy(dist));
    float aa=clamp(length(gradient),.003,.16);
    float mask=1.-smoothstep(-.55*aa,.55*aa,dist);
    if(mask<=0.)discard;
    vec2 outward=q/max(r,.001);
    float fluid=1.-smoothstep(.42,.79,form);
    vec2 lip=mix(outward,gradient/max(length(gradient),.0001),fluid);
    vec3 normal=gl_FrontFacing ? facing : -facing;
    vec3 body=mix(tint(),vec3(.63,.52,.38),echo);
    vec3 light=mix(edgeTint(),vec3(.98,.85,.68),echo);
    float bevel=smoothstep(-mix(.09-.032*echo,.18,fluid),0.,dist);
    float wave=.055*(1.-smoothstep(.42,.71,form))+.006*(1.-smoothstep(.62,.78,form));
    vec2 ripple=wave*vec2(sin(14.*r-form*18.+4.*q.y),cos(11.*r+form*13.-6.*q.x));
    vec3 slope=vec3(q*(.185+.024*r*r)+lip*bevel*.83+ripple,0.);
    vec3 n=normalize(normal+slope);
    vec3 ray=reflect(vec3(0.,0.,-1.),n);
    float fresnel=pow(1.-abs(n.z),4.);
    vec3 color=silver(ray,body);
    float rim=dot(lip,vec2(-.63,.776));
    float polish=gaussian(rim-.62,.26)+.78*gaussian(rim+.81,.18);
    color=mix(color,body*.23,.44*gaussian(dist+.096-.03*echo,.036));
    color=mix(color,light,bevel*.28+fresnel*.4);
    color+=light*(.10+.78*polish)*gaussian(dist+.035,max(.016,aa*.46));
    color+=light*.18*(1.-echo)*gaussian(dist+.08,max(.009,aa*.24));
    color+=vec3(.023)*(noise1(dot(floor(pane*2.),vec2(1.,.173)))-.5);

    // The two cut surfaces catch light differently. First a dark fissure
    // travels out from the impact point, then the exposed edge picks up light.
    float gap=min(min(seam.x,seam.y),min(seam.z,seam.w));
    float fracture=max(smoothstep(.9+.065*r,.936+.062*r,form),impact());
    float width=max(.28,aa*13.);
    float glint=.4+.6*abs(dot(ray,vec3(.39,.86,.32)));
    color*=1.-.65*fracture*gaussian(gap,width);
    color+=light*fracture*glint*gaussian(gap-width*1.36,width*.78)*(.63+.18*flash());
    color+=light*flash()*(.055+.09*gaussian(r,.59));
    float density=.74+.21*bevel+.10*fluid+.07*clamp(length(color)-.65,0.,1.);
    gl_FragColor=vec4(color,mask*opacity*min(.97,density)*(1.-echo*.36));
  }
`;

const lightVertex =
  common +
  `
  varying vec2 uvLocal;
  varying float power;
  flat varying int slot;
  void main() {
    slot=gl_InstanceID;
    uvLocal=position.xy;
    vec4 center=modelViewMatrix*vec4(0.,0.,0.,1.);
    float t=max(0.,burst);
    vec2 p=position.xy;
    if(slot==0){
      // A short, soft reflection at the point of release.
      p*=vec2(40.,30.);
      power=.10*(1.-smoothstep(0.,.27,form))+.12*flash();
    }else{
      float i=float(slot), n=noise1(i), m=noise1(i+34.);
      float a=i*2.39996;
      float arrival=smoothstep(0.,.30+.19*n,form);
      float radius=mix(35.+n*10.,8.,arrival)+(1.-exp(-t*6.))*(20.+43.*m);
      vec2 dir=vec2(cos(a),sin(a));
      float age=max(sin(arrival*3.14159),impact()*(1.-smoothstep(.045,.16+.21*m,t)));
      power=age*(.15+.31*m);
      p*=vec2(1.7+1.35*n+flash()*2.,.52+.66*m);
      p=turn(a+.4*arrival+t*5.)*p+turn((1.-arrival)*.61)*dir*radius;
      p.y+=t*(49.-180.*t);
    }
    gl_Position=projectionMatrix*(center+vec4(p,0.,0.));
  }
`;

const lightFragment =
  common +
  `
  varying vec2 uvLocal;
  varying float power;
  flat varying int slot;
  void main() {
    float d=dot(uvLocal,uvLocal);
    vec3 color=mix(edgeTint(),vec3(.94,.82,.67),enhanced*.23);
    gl_FragColor=vec4(color,power*exp2(-d*(slot==0?5.:2.6)));
  }
`;

const groundFragment =
  common +
  `
  varying vec2 local;
  void main() {
    float t=max(0.,burst);
    float r=length(local*vec2(1.,1.14));
    float d=r-(.19+.19*spread()+.22*(1.-exp(-9.*t)));
    float fade=1.-smoothstep(0.,.24,t);
    float sheen=exp2(-d*d*95.)*(.5+.5*sin(2.*atan(local.y,local.x)-form*2.));
    float pool=exp2(-8.*r*r);
    gl_FragColor=vec4(mix(tint(),edgeTint(),sheen),fade*(.24*pool+.2*sheen));
  }
`;

// View-facing glass and light share a world anchor. The reflection on the
// ground stays at the actual cell even when the replay camera changes pitch.
export class MirrorCast {
  readonly root = new Group();
  private uniforms = {
    glassScale: { value: mirrorDiameter / (2 * meshRadius) },
    tail: { value: mirrorTail },
    form: { value: 0 },
    burst: { value: -1 },
    enemy: { value: 0 },
    enhanced: { value: 0 },
  };
  private glass = new Mesh(
    cutGlass(),
    new ShaderMaterial({
      uniforms: { ...this.uniforms, echo: { value: 0 } },
      vertexShader: glassVertex,
      fragmentShader: glassFragment,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      forceSinglePass: true,
      toneMapped: false,
    }),
  );
  private echo = new Mesh(this.glass.geometry, this.glass.material.clone());
  private lights = new Mesh(
    new InstancedBufferGeometry(),
    new ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: lightVertex,
      fragmentShader: lightFragment,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      toneMapped: false,
    }),
  );
  private ground = new Mesh(
    new PlaneGeometry(82, 82).rotateX(-Math.PI / 2),
    new ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: `
      varying vec2 local;
      void main() {
        local=uv*2.-1.;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
      fragmentShader: groundFragment,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      toneMapped: false,
    }),
  );

  constructor() {
    const quad = new PlaneGeometry(2, 2);
    this.lights.geometry.setAttribute(
      "position",
      quad.getAttribute("position"),
    );
    this.lights.geometry.setIndex(quad.index);
    this.glass.position.y = this.lights.position.y = mirrorHeight;
    this.glass.frustumCulled = this.lights.frustumCulled = false;
    this.echo.material.uniforms = { ...this.uniforms, echo: { value: 1 } };
    this.echo.frustumCulled = false;
    this.echo.position.y = this.glass.position.y;
    this.echo.renderOrder = 99;
    this.ground.position.y = 1;
    this.ground.renderOrder = 95;
    this.glass.renderOrder = 100;
    this.lights.renderOrder = 101;
    this.root.add(this.ground, this.echo, this.glass, this.lights);
  }

  sample(seconds: number, enemy: boolean, enhanced: boolean, low = false, charge = mirrorCharge) {
    const u = this.uniforms;
    u.form.value = Math.min(1, seconds / charge);
    u.burst.value = seconds - charge;
    u.enemy.value = Number(enemy);
    u.enhanced.value = Number(enhanced);
    this.echo.visible = enhanced;
    this.ground.visible = u.burst.value < 0.24;
    this.lights.geometry.instanceCount = low ? 5 : 17;
    this.root.visible = seconds >= 0 && seconds < charge + mirrorTail;
  }

  get drawn() {
    return this.root.visible
      ? sectors * (this.echo.visible ? 4 : 2) +
          this.lights.geometry.instanceCount +
          Number(this.ground.visible)
      : 0;
  }

  dispose() {
    this.root.removeFromParent();
    this.echo.material.dispose();
    for (const mesh of [this.glass, this.lights, this.ground]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
