import {
  CanvasTexture,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  PlaneGeometry,
  ShaderMaterial,
} from "three";
import type { Frame, Unit } from "../battle/frame";
import { bodyOpacity, bodyHudVisible } from "../battle/status-effects";
import { profileFor } from "../motion/profiles";
import { teamDiskExemptions } from "../motion/registry";
import { pillarRims, rimDiameter, rimTile } from "../effects/special/pillar-rim";
import { pillarFieldRadius, pillarRingOpacity } from "../bindings/pillar-of-ice";
import { visualRadius } from "./health-bars";
import { bearFallProgress, freezeTicks, groundWarningOpacity, lightningPhase, lightningStrikes, spellRadii } from "../battle/deployment-preview";

// Three tapered cuts. Local +y follows the swipe down and to the left.
// The burning edge advances with simulation time, including after a seek.
const bearShader = /* glsl */ `
  vec4 bearClaws(vec2 p, float r, float aa, float fall, bool enhanced, float ally) {
    vec2 q=mat2(.8,-.6,.6,.8)*p;
    float x=q.x+.055-.24*q.y*q.y;
    float cut=clamp(floor(x/.33+.5),-1.,1.);
    float u=x-cut*.33;
    float v=(q.y-.055*cut)/(.81-.16*abs(cut));
    float taper=max(0.,1.-v*v);
    float width=.076*taper*(1.-.36*v);
    float time=fall*5.5+cut*2.;
    float fire=0.;
    if(enhanced) {
      float wave=sin(v*13.+time*2.+sin(v*7.+time)-u*13.)+.5*sin(v*27.+time*3.-u*21.);
      fire=smoothstep(-.55,1.4,wave);
    }
    float edge=max(max(u-width,-u-width-.084*fire*taper),abs(v)-1.);
    float stroke=1.-smoothstep(-aa,aa,edge);
    vec3 pigment=mix(vec3(1.,.025,.055),vec3(.12,.57,1.),ally);
    vec3 ink=pigment;
    if(enhanced) {
      vec3 core=mix(vec3(1.,.77,.18),vec3(.53,1.,1.),ally);
      float hot=1.-smoothstep(.0,.047+.043*fire,abs(u+.038*fire));
      ink=mix(pigment,core,hot*(.56+.44*fire));
    }
    float heat=smoothstep(.93,1.10,r+fall);
    float flash=smoothstep(.78,.98,fall);
    ink=mix(ink,vec3(1.,.96,.84),.22*heat+.67*flash);
    float shade=.54*(1.-smoothstep(0.,.082,edge));
    vec3 border=enhanced ? pigment*.77 : vec3(.08,.035,.04);
    return vec4(mix(border,ink,stroke),mix(shade,.91+.06*heat+.03*flash,stroke));
  }
`;

// One sector for each scheduled target selection. A spent rune stays dark even
// if no target was found. Only the strike event creates a bolt on a unit.
const lightningShader = /* glsl */ `
  float triangle(vec2 p, vec2 a, vec2 b, vec2 c) {
    vec2 u=normalize(b-a), v=normalize(c-b), w=normalize(a-c);
    return min(dot(vec2(-u.y,u.x),p-a),min(dot(vec2(-v.y,v.x),p-b),dot(vec2(-w.y,w.x),p-c)));
  }
  vec4 lightning(vec2 p, float r, float aa, float phase, bool enhanced, vec3 team) {
    float strikes=enhanced ? ${lightningStrikes(true).toFixed(1)} : ${lightningStrikes(false).toFixed(1)};
    float sector=6.28318531/strikes;
    float angle=atan(p.x,-p.y+0.00001);
    float slot=mod(floor(angle/sector+.5),strikes);
    float delta=phase-slot;
    float sectorFade=1.-smoothstep(.39153,.5,abs(mod(angle/sector+.5,1.)-.5));
    float flash=1.-smoothstep(0.,.18,abs(delta));
    float charge=smoothstep(-.5,0.,delta)*(1.-smoothstep(0.,.18,delta));
    float strength=enhanced ? 1.+slot*.32 : 1.;
    float activeGlow=strength*(.45*charge+.55*flash)*sectorFade;
    vec2 center=.80*vec2(sin(slot*sector),-cos(slot*sector));
    vec2 q=p-center;
    float bolt=max(
      triangle(q,vec2(-.102,-.018),vec2(.008,-.018),vec2(.052,.157)),
      triangle(q,vec2(-.052,-.157),vec2(.102,.018),vec2(-.008,.018)));
    float rune=smoothstep(-aa*.68,aa*.68,bolt);
    float halo=1.-smoothstep(0.,.18,length(q));
    float lit=mix(.82,.08,smoothstep(.0,.12,delta));
    float rim=1.-smoothstep(.011-aa,.011+aa,abs(r-1.));
    float edge=1.-smoothstep(0.,.10,abs(r-.975));
    float band=1.-smoothstep(.76,.96,r);
    float cloud=sin(p.x*7.+phase*2.+sin(p.y*8.))*sin(p.y*6.-phase*3.+p.x*4.);
    float mist=band*(.18+.065*cloud);
    // Brief discharge along the inside of the rim, never a second boundary.
    float wave=sin(11.*angle+phase*9.)*.045+sin(27.*angle-phase*16.)*.022;
    float spark=(1.-smoothstep(0.,.013+aa,abs(r-.83-wave)))*smoothstep(.13,.23,length(q));
    float arc=spark*activeGlow*(.6+.4*sin(6.*angle-phase*16.));
    float glow=(.22+.35*activeGlow)*edge+(.12+.42*activeGlow)*halo;
    float light=max(rune*(lit+activeGlow),arc);
    float alpha=max(mist,max(glow,max(rim*.94,light)));
    vec3 ink=mix(vec3(.055,.045,.12),team,clamp((glow+rim+light)*3.,0.,1.));
    ink=mix(ink,vec3(1.),clamp(.16*rim+light*(.22+activeGlow*.5),0.,.94));
    return vec4(ink,clamp(alpha,0.,1.));
  }
`;

function deployProgress(u: Unit, tick: number) {
  const start = u.deployStart ?? u.since;
  const end = u.readyTick ?? 0;
  if (
    end <= tick ||
    end <= start ||
    tick < start ||
    u.bar?.recoveryTicks
  )
    return -1;
  return Math.max(0, Math.min(1, (tick - start) / (end - start)));
}

export function usesTeamDisk(u: Pick<Unit, "kind" | "team" | "alternateForm" | "visual">, tick?: number) {
  if (teamDiskExemptions.has(u.kind)) return false;
  // Hold the form and tick fixed. Only the viewer's side changes.
  return profileFor(u, tick, 0)?.asset === profileFor(u, tick, 1)?.asset;
}

// One ground pass for both affiliations and deployment arcs, depth-tested
// against the actual posed meshes. Grow only if the live actor count needs it.
export class GroundMarks {
  readonly mesh: InstancedMesh;
  private readonly pillarAtlas = { value: null as CanvasTexture | null };
  private data: InstancedBufferAttribute;
  private spellStyle: InstancedBufferAttribute;
  private transform = new Matrix4();
  constructor(readonly capacity: number) {
    const ground = new PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    this.data = new InstancedBufferAttribute(
      new Float32Array(capacity * 4),
      4,
    ).setUsage(DynamicDrawUsage);
    ground.setAttribute("mark", this.data);
    // x: 0/-1 = ordinary/enhanced bear, 1 = ice, 2/3 = ordinary/enhanced lightning.
    // y: fall progress, ice style (0 freeze, 1 pillar), or elapsed strike intervals.
    this.spellStyle = new InstancedBufferAttribute(new Float32Array(capacity * 2), 2).setUsage(DynamicDrawUsage);
    ground.setAttribute("spellStyle", this.spellStyle);
    const material = new ShaderMaterial({
      uniforms: { pillarAtlas: this.pillarAtlas },
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      vertexShader: `attribute vec4 mark;
        attribute vec2 spellStyle;
        varying vec2 effect;
        varying vec4 style;
        varying vec2 offset;
        void main() {
          style = mark;
          effect = spellStyle;
          offset = position.xz * max(mark.x+8.,18.);
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.);
        }`,
      fragmentShader: `uniform sampler2D pillarAtlas;
        varying vec4 style;
        varying vec2 effect;
        varying vec2 offset;
        ${bearShader}
        ${lightningShader}
        void main() {
          float d=length(offset);
          float aa=max(fwidth(d),0.05);
          if(style.w < 0.) {
            vec3 team=mix(vec3(1.,.34,.24),vec3(.28,.68,1.),style.z);
            if(effect.x>1.5) {
              vec4 field=lightning(offset/style.x,d/style.x,aa/style.x,effect.y,effect.x>2.5,team);
              gl_FragColor=vec4(field.rgb,field.a*(-style.w));
              return;
            }
            if(effect.x>.5) {
              if(effect.y>.5) {
                vec2 uv=.5+offset/style.x*${rimDiameter / (2 * rimTile)};
                uv.x=.5*(uv.x+1.-style.z);
                vec4 texel=texture2D(pillarAtlas,uv);
                gl_FragColor=vec4(texel.rgb/max(texel.a,.001),texel.a*(-style.w));
                return;
              }
              // Signed distance to the nearer freeze boundary keeps the frost on its inside.
              float delta=d-style.x;
              if(style.y>0. && abs(d-style.y)<abs(delta)) delta=d-style.y;
              if(style.z>.5) {
                float rim=1.-smoothstep(.9-aa,.9+aa,abs(delta));
                gl_FragColor=vec4(team,.85*rim);
              } else {
                // Keep the outer red edge fixed. Fade the pale inner edge into the ice.
                float inward=clamp(-delta/(3.55+.45*aa),0.,1.);
                float edgeFrost=1.-smoothstep(-1.33-.28*aa,-.08+.25*aa,max(delta,0.));
                float frost=mix(edgeFrost,1.,smoothstep(0.,.85,inward));
                float cover=(1.-smoothstep(.9-aa,.9+aa,delta))*(1.-smoothstep(0.,1.,inward));
                vec3 iceRed=mix(vec3(255.,82.,117.),vec3(255.,237.,244.),.78*frost);
                gl_FragColor=vec4(iceRed/255.,.89*cover);
              }
              return;
            }
            float rim=1.-smoothstep(.9-aa,.9+aa,abs(d-style.x));
            float fill=.08*(1.-smoothstep(style.x-aa,style.x+aa,d));
            float sweep=0.;
            if(style.y>0.) {
              float edge=abs(d-style.y);
              sweep=1.-smoothstep(1.6-aa,1.6+aa,edge);
              sweep=max(sweep,.35*(1.-smoothstep(0.,7.,edge)));
            }
            vec4 claws=bearClaws(offset/style.x,d/style.x,aa/style.x,effect.y,effect.x<-.5,style.z);
            float alpha=max(max(max(fill,.85*rim),sweep),claws.a)*(-style.w);
            if(alpha<=0.) discard;
            vec3 ink=mix(team,claws.rgb,smoothstep(0.,.10,claws.a));
            gl_FragColor=vec4(mix(ink,mix(team,vec3(1.),.45),sweep),alpha);
            return;
          }
          float disk=style.w*(1.-smoothstep(max(style.x,16.8)-aa,max(style.x,16.8)+aa,d));
          float angle=mod(atan(offset.x,-offset.y)+6.2831853,6.2831853);
          float arc=(angle < style.y*6.2831853 ? 1. : 0.) *
            (1.-smoothstep(1.5-aa,1.5+aa,abs(d-style.x-6.)));
          float alpha=max(arc,disk*0.72);
          if(alpha<=0.) discard;
          vec3 tint=mix(vec3(1.,0.24,0.18),vec3(0.20,0.55,1.),style.z);
          gl_FragColor=vec4(mix(tint,vec3(1.),arc),alpha);
        }`,
    });
    this.mesh = new InstancedMesh(ground, material, capacity);
    this.mesh.renderOrder = -100;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.count = 0;
  }
  update(
    units: Unit[],
    spells: Frame["spells"],
    me: number,
    width: number,
    height: number,
    tick: number,
  ) {
    let count = 0;
    for (const u of units) {
      if (!bodyHudVisible(u, tick)) continue;
      const opacity = pillarRingOpacity(u, tick);
      if (opacity > 0) {
        const sign = me ? -1 : 1;
        this.iceRing(count++, pillarFieldRadius(u, tick), 0, me === u.team,
          sign * (u.x - width / 2), sign * (u.y - height / 2), "pillar", opacity);
      }
      // The deployment arc is independent of the team disk.
      const disk = usesTeamDisk(u, tick);
      const progress = deployProgress(u, tick);
      if (!disk && progress < 0) continue;
      const radius = visualRadius(u),
        sign = me ? -1 : 1,
        extent = Math.max(radius + 8, 18);
      this.transform
        .makeScale(extent, 1, extent)
        .setPosition(sign * (u.x - width / 2), 0.4, sign * (u.y - height / 2));
      this.mesh.setMatrixAt(count, this.transform);
      this.data.setXYZW(
        count++,
        radius,
        progress,
        Number(me === u.team),
        disk ? bodyOpacity(u) : 0,
      );
    }
    // One mark per cast, even with two freeze boundaries or successive strikes.
    for (const spell of spells) {
      const ice = spell.key === "freeze", lightning = spell.key === "lightning";
      const opacity = ice
        ? Number(tick >= spell.impact && tick < spell.end)
        : groundWarningOpacity(spell, tick);
      if (!opacity || !spell.radius) continue;
      const sign = me ? -1 : 1;
      const x = sign * (spell.position.x - width / 2), z = sign * (spell.position.y - height / 2);
      if (ice) {
        const { outer, inner } = spellRadii(spell);
        this.iceRing(count++, outer, tick < spell.impact + freezeTicks ? inner : 0, me === spell.team, x, z);
        continue;
      }
      const extent = Math.max(spell.radius + 8, 18);
      this.transform.makeScale(extent, 1, extent).setPosition(x, .4, z);
      this.mesh.setMatrixAt(count, this.transform);
      const fall = spell.key === "airdrop_bear" ? bearFallProgress(spell, tick) : -1;
      const inner = fall < 0 ? 0 : spell.radius * (1 - fall);
      if (lightning) this.spellStyle.setXY(count, spell.enhanced ? 3 : 2, lightningPhase(spell, tick));
      else this.spellStyle.setXY(count, spell.enhanced ? -1 : 0, fall);
      this.data.setXYZW(count++, spell.radius, inner, Number(me === spell.team), -opacity);
    }
    this.commit(count);
  }
  private iceRing(index: number, outer: number, inner: number, ally: boolean, x: number, z: number, kind: "freeze" | "pillar" = "freeze", opacity = 1) {
    if (kind === "pillar" && !this.pillarAtlas.value) {
      const texture = new CanvasTexture(pillarRims());
      texture.flipY = false;
      texture.premultiplyAlpha = true;
      this.pillarAtlas.value = texture;
    }
    const extent = Math.max(outer + 8, 18);
    this.transform.makeScale(extent, 1, extent).setPosition(x, .4, z);
    this.mesh.setMatrixAt(index, this.transform);
    this.spellStyle.setXY(index, 1, Number(kind === "pillar"));
    this.data.setXYZW(index, outer, inner, Number(ally), -opacity);
  }
  previewIce(outer: number, inner: number, ally: boolean, kind: "freeze" | "pillar" = "freeze", opacity = 1) {
    if (opacity > 0) this.iceRing(0, outer, inner, ally, 0, 0, kind, opacity);
    this.commit(opacity > 0 ? 1 : 0);
  }
  private commit(count: number) {
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.data.needsUpdate = true;
    this.spellStyle.needsUpdate = true;
  }
  dispose() {
    this.pillarAtlas.value?.dispose();
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as ShaderMaterial).dispose();
  }
}
