import { HitOcclusion, hitOcclusionShader } from "./hit-occlusion";
import { loadEffectTexture } from "./effect-texture";
import { sourceSize, warningCenterReference } from "./spell-size-references";
// Materials and geometry are shared. Live particle pools belong to individual effects.
import type { EmissionSampler, LiveParticles, prepareLive } from "./generated/ltk-particles";
import * as T from "three";
import { MeshSurfaceSampler } from "three/examples/jsm/math/MeshSurfaceSampler.js";

// three's sampler exposes this method before its companion type declarations do.
declare module "three/examples/jsm/math/MeshSurfaceSampler.js" {
  interface MeshSurfaceSampler {
    setRandomGenerator(random: () => number): this;
  }
}
import { continuousEmission, electrocute, phaseScales, pillarLayerAge, pillarLayerScale, stormsurge, stormsurgeRayScale, voidfishBirth } from "./effect-calibration";
import { usesNativeBoundSize, isStaffCrystalGlow, layerSizeFactor, lightningShieldBirthSize, nativeBoundSizeFactor, referenceHeight, type LayerSizeRule } from "./effect-size";
import index from "./battle-effect-assets.json";
import { jinxMinigun, jinxParticleScale, jinxRocket } from "./jinx-effects";
import { jinx, medium_lightning as thunder } from "../../content/battle_rules.json";

const base = "/play/media/vfx/";
export const systems: Record<
  string,
  { file: string; duration: number; layers: number; sizeLayers?: Record<number, LayerSizeRule> }
> = index.systems;

// Avatar and LANDINGfLASH (indices 0 and 1) already follow the skinned receiver.
// Scale only particle birth sizes, including the two child systems. Leave offsets unchanged.
const lightningShieldSizes: Record<number, LayerSizeRule> = Object.fromEntries(
  Array.from({length: systems["medium_lightning/shield"].layers - 2}, (_, i) =>
    [i + 2, {size: lightningShieldBirthSize}]),
);

export function particleSizeRules(name: string): Record<number, LayerSizeRule> | undefined {
  if (name === "medium_lightning/shield") return lightningShieldSizes;
  const rules = systems[name]?.sizeLayers;
  // Staff glows share a physical mesh size. Only the offset channel uses the individual host.
  if (rules && isStaffCrystalGlow(name)) return { 0: { offset: rules[0]?.offset } };
  return rules;
}

type UV = {
  center?: number[];
  flipU?: boolean;
  flipV?: boolean;
  addressMode?: number;
};
const arrivalGround: Record<string, Record<string, number>> = {
  comet: { Aura2: 1, Temp_GroundGlow4: 1 },
  slide: { MakerTrench1: 1, MakerTrench2: 1, MakerTrench3: 1, MakerTrench4: 1 },
  damage: {
    Temp_GroundGlow: 1,
    Temp_GroundGlow1: 2,
    "Dark ground wave'": 2,
    Temp_Trail9: 1,
    Temp_Trail10: 1,
  },
  landing: {
    Groundhole_LIGHT: 3,
    groundcrack: 3,
    dustRing3: 4,
    dustRing4: 4,
    dustRing5: 4,
    dustRing6: 4,
  },
  aftershock: { Temp_GroundGlow: 2, Temp_GroundGlow1: 2, Temp_GroundGlow2: 2 },
};
interface Layer {
  emitterKey?: string;
  name: string;
  worldAligned?: boolean;
  birthOrientation?: boolean;
  quadType: number;
  rank: number;
  pass: number;
  groundLayer: boolean;
  phases: {
    colour: "under" | "over" | null;
    warpsEarly: boolean;
    warpsLate: boolean;
  };
  depthBias: [number, number];
  depthPushPull: number;
  soft: {
    beginIn: number;
    deltaIn: number;
    beginOut: number;
    deltaOut: number;
    target: number;
  } | null;
  projection: { yRange: number; fading: number } | null;
  blendMode: number;
  fixedAlphaUV?: boolean;
  screenUV?: boolean;
  miscRenderFlags: number;
  bind: number;
  billboard: boolean;
  meshDraw: boolean;
  cameraFacingMesh?: boolean;
  meshFace?: "front" | "back";
  meshPivot?: [number, number, number];
  attachedMaterial?: boolean;
  hostMeshes?: number[];
  alwaysMeshes?: number[];
  attachedFresnel?: [number, number, number, number];
  meshFresnel?: [number, number, number, number];
  sphereRim?: [number, number, number, number];
  ray: boolean;
  reach: number;
  pivotUp: boolean;
  directionOriented: boolean;
  cell: number[];
  cellMult: number[];
  uv: UV;
  multUv: UV;
  alphaRef: number;
  textureFile?: string;
  meshFile?: string;
  emissionMeshFile?: string;
  multFile?: string;
  colorFile?: string;
  paletteFile?: string;
  palette?: { mix: number[]; row: number; address: number; shift: number[]; animated?: boolean };
  erosionFile?: string;
  normalFile?: string;
  beam?: { sourceOffset: number[]; targetOffset: number[] };
  trail?: {
    smoothing: number;
    mode: number;
    cutoff: number;
    tiling: { constant: number[] };
  };
  erosion?: {
    mixer: { constant: number[] };
    addressMode?: number;
    sliceWidth: number;
    featherIn: number;
    featherOut: number;
  };
  distortion?: { strength: number };
}
type Header = {
  version: number;
  missileSpeed?: number;
  hostDrivenWake?: boolean;
  width: number;
  duration: number;
  liveHz: number;
  layers: Layer[];
};
// The impact composition reads emitter names, spawn offsets and lifetime from the packed BIN.
type PackedField<T> = { hash: string; value: T };
type PackedValue = {
  type: string;
  value?: unknown;
  values?: number[];
  fields?: PackedField<PackedValue>[];
};
type PackedEmitter = { fields: PackedField<PackedValue>[] };

function spawnOffset(emitter?: PackedEmitter) {
  const shape = emitter?.fields.find(f => f.hash === "0x3bf0b4ed")?.value;
  const translation = shape?.fields?.find(f => f.hash === "0xe5f268dd")?.value;
  return translation?.fields?.find(f => f.hash === "0xb4b427aa")?.value.values;
}
type PackedHeader = Header & {
  definition: { root: { fields: PackedField<{ items?: PackedEmitter[] }>[] } };
};

export interface Track extends Header {
  createLive: ReturnType<typeof prepareLive>;
  createShards?: ReturnType<typeof prepareLive>;
  definitionBytes: number;
  streakCenters: Map<number, number>;
  lateScreen: { value: T.Texture | null };
  lateScreenEncoded: { value: number };
  materials: T.ShaderMaterial[];
  shapes: T.BufferGeometry[];
}

const sceneDepthInput = 1,
  terrainInput = 2,
  lateColorInput = 4;
// These audited hits keep the receiver exemption but retain each emitter's terrain test.
// The two tower PoolGlow layers have a separately accepted walking-surface exemption.
export const nativeHitTerrain: ReadonlySet<string> = new Set(["aatrox/passive_hit", "baron/siege_hit",
  "explosive_cask/hit", "mega_inferno_bomb/hit", "severing_bolt/hit", "severing_bolt/passive_hit",
  "final_spark/hit", "tidal_wave/hit",
  "solar_flare/consume", "stellar_convergence/execute", "stellar_convergence/suction", "lightning_spells/electrocute",
  "medium_lightning/tower_hit", "medium_lightning/tower_crack",
  "jinx/rocket_hit", "jinx/rocket_ground", "jayce/first_hit_m", "jayce/first_hit_r", "jayce/field_hit", "gnar/slam"]);
function testsHitTerrain(system: string, l: Layer) {
  return nativeHitTerrain.has(system) && !(l.miscRenderFlags & 1);
}
function inputMask(l: Layer, receiver: boolean, system: string) {
  return (
    (l.soft && !receiver
      ? l.groundLayer || l.phases.warpsEarly
        ? terrainInput
        : sceneDepthInput
      : 0) |
    (l.phases.warpsEarly || l.projection || (receiver && testsHitTerrain(system, l)) ? terrainInput : 0) |
    (l.phases.warpsLate ? lateColorInput : 0)
  );
}
// Keep pass signed across systems. Rank breaks ties within the source definition.
function orderOf(l: Layer, early = l.phases.warpsEarly) {
  if (early) return -1_500_000_000;
  const priority =
    l.pass * 4096 + (l.groundLayer ? l.rank + 1_000_000 : l.rank);
  if (l.groundLayer) return -1_000_000_000 + priority;
  if (l.phases.warpsLate) return 400_000_000 + priority;
  return (l.phases.colour === "under" ? 200_000_000 : 650_000_000) + priority;
}
const vertex = /* glsl */ `
attribute vec4 p0,p1,p2,p3,p4,p5,p6,p7,p8,p9;
#ifdef BARD_WARP_RADIUS
varying vec2 bardWarpScale;
#endif
uniform vec4 flags, uvInfo, uv2Info;
uniform vec2 cells,cells2;
uniform float reach,pivot,beamLength,directed,channelMeshLength;
uniform vec2 beamMeshZ;
uniform vec3 beamStart,beamEnd,cableStart,cableEnd;uniform float cable;
#ifdef ARRIVAL_GROUND
uniform vec3 arrivalForward;
#endif
#ifdef SPHERE_RIM
uniform vec4 sphereRim;
varying vec3 rimColor;
#endif
uniform float pushPull;
varying float nativeScale;
#ifdef ELECTROCUTE_COLUMN
 varying float impactY;
#endif
#ifdef LANE_FLOOR_DEPTH
 varying vec2 laneFloorZW;
#endif
#ifdef DECAL
varying vec3 decalCenter;
varying vec4 decalAxes;
#endif
vec4 projectParticle(vec4 mv){
  vec3 ray=isOrthographic?vec3(0.,0.,-1.):normalize(mv.xyz);
  mv.xyz+=ray*pushPull*length(modelMatrix[0].xyz);
  return projectionMatrix*mv;
}
varying vec2 at,at2,lookup;
#ifdef SCREEN_UV
 varying float screenW;
#endif
varying vec4 frameUV;
varying vec4 tint;
varying float erosion;
#if defined(CAMERA_FACING_MESH) || defined(MODEL_SCALED_BILLBOARD)
 // Remove only the view and model rotation. The host still scales each axis.
 mat3 viewToModelRotation(){
   return transpose(mat3(normalize(modelViewMatrix[0].xyz),normalize(modelViewMatrix[1].xyz),normalize(modelViewMatrix[2].xyz)));
 }
#endif
#ifdef FIXED_ALPHA_UV
 varying vec2 alphaUV;
 // The mesh shader multiplies UV by the two linear columns of its UV
 // transform. The separate alpha lookup omits scroll and pivot translation.
 vec2 unscrolledMeshUV(vec2 uv) {
   vec2 v = uv * p5.zw;
   float c = cos(p5.y), s = sin(p5.y);
   return vec2(c*v.x-s*v.y, s*v.x+c*v.y) * (1.-2.*uvInfo.zw) * cells;
 }
#endif
vec2 sampleUV(vec2 v,vec4 info,float angle,vec2 scale,vec2 scroll){
 vec2 a=(v-info.xy)*scale;
 float c=cos(angle),s=sin(angle);
 a=vec2(c*a.x-s*a.y,s*a.x+c*a.y)+info.xy+scroll;
 return mix(a,1.-a,info.zw);
}
void main(){
 vec3 center=p0.yzw,size=p1.xyz;
#ifdef BARD_WARP_RADIUS
 // Express Bard's two displacement strengths in projected ring radii.
 // A screen-width offset pulls a second silhouette across the small arena ring.
 float clipW=(projectionMatrix*modelViewMatrix*vec4(0.,0.,0.,1.)).w;
 float radius=float(BARD_WARP_RADIUS)*length(modelMatrix[0].xyz);
 bardWarpScale=0.5*radius*vec2(projectionMatrix[0][0],projectionMatrix[1][1])
     /max(clipW,0.0001);
#endif
 mat3 axes=mat3(vec3(p3.x,p3.w,p4.z),vec3(p3.y,p4.x,p4.w),vec3(p3.z,p4.y,p5.x));
 vec2 coord=uv; vec3 local=center;
 if(flags.w>0.5){local=position;}
 else if(flags.x==6.){
   vec3 start=cable>.5?cableStart:beamStart;vec3 end=cable>.5?cableEnd:beamEnd+vec3(0.,0.,beamLength), delta=end-start;
   vec3 eye=(inverse(modelMatrix)*vec4(cameraPosition,1.)).xyz;
   vec3 side=normalize(cross(eye-start,delta));float t=position.y+0.5;
   if(flags.z>.5){
     float along=(beamMeshZ.y-position.z)/max(beamMeshZ.y-beamMeshZ.x,.00001);
     vec3 vertical=normalize(cross(delta,side));
     local=mix(start,end,along)+side*position.x*size.x*.5+vertical*position.y*size.y;
   }else{
     local=mix(end-delta*size.z,start+delta*size.y,t)+side*position.x*size.x;
     coord=vec2(t,position.x+.5);
   }
 }else if(flags.z>.5){
   #ifdef CAMERA_FACING_MESH
     // SCB meshes face away from the eye in the authored look-at basis.
     // Apply the particle's own spin inside that basis.
     vec3 eye=normalize(-(modelViewMatrix*vec4(center,1.)).xyz);
     vec3 right=cross(vec3(0.,1.,0.),eye);
     if(dot(right,right)>0.000001){
       right=normalize(right);
       mat3 facing=mat3(-right,cross(eye,right),-eye);
       axes=viewToModelRotation()*facing*axes;
     }
   #endif
   local+=axes*(position*size);
   if(channelMeshLength>0.)local.z*=beamLength/channelMeshLength;
 }
 else if(flags.y>.5){
   vec2 corner=(position.xy+vec2(0.,pivot))*reach;
   float c=cos(p2.w),s=sin(p2.w);
   vec2 off=vec2(c*corner.x-s*corner.y,s*corner.x+c*corner.y)*size.xy;
   if(directed>.5){
     vec2 v=(mat3(modelViewMatrix)*axes[1]).xy;
     vec2 up=length(v)>.0001?normalize(v):vec2(0.,1.);
     off=vec2(up.y,-up.x)*corner.x*size.x+up*corner.y*size.y;
   }
   vec4 mv=modelViewMatrix*vec4(center,1.);
   #ifdef MODEL_SCALED_BILLBOARD
   mv.xyz+=mat3(modelViewMatrix)*viewToModelRotation()*vec3(off,0.);
   #else
   mv.xy+=off*length(modelMatrix[0].xyz);
   #endif
   gl_Position=projectParticle(mv);
   coord=vec2(position.x+.5,.5-position.y);
 }else if(flags.x==7.){
   local.xz+=vec2(position.x*size.x,position.y*size.z)*reach;
   coord=vec2(position.x+.5,.5-position.y);
 }else if(flags.x==2.){
   vec3 forward=axes[2],eye=(inverse(modelMatrix)*vec4(cameraPosition,1.)).xyz;
   vec3 side=-normalize(cross(forward,eye-center));
   local+=forward*(size.z+(position.y+.5)*size.y)+side*position.x*size.x;
   coord=vec2(position.x+.5,.5-position.y);
 }else{
   local+=(axes[0]*position.x*size.x+axes[1]*(position.y+pivot)*size.y)*reach;
   coord=position.yx+.5;
 }
 #ifdef ELECTROCUTE_COLUMN
   impactY=local.y;
 #endif
 if(flags.y<.5 || flags.z>.5 || flags.w>.5 || flags.x==6.)gl_Position=projectParticle(modelViewMatrix*vec4(local,1.));
#ifdef SPHERE_RIM
 #ifdef MESH_FRESNEL
   vec3 surface=normalize(normalMatrix*axes*(normal*size));
 #else
   vec3 surface=normalize(normalMatrix*axes*(position/max(abs(size),vec3(.0001))));
 #endif
 vec3 eye=isOrthographic?vec3(0.,0.,1.):normalize(-(modelViewMatrix*vec4(local,1.)).xyz);
 float facing=clamp(dot(surface,eye),0.,1.);
 rimColor=sphereRim.rgb*(1.-pow(facing,sphereRim.w));
#endif
 nativeScale=length(modelMatrix[0].xyz);
#ifdef ARRIVAL_GROUND
 vec3 worldCenter=(modelMatrix*vec4(center,1.)).xyz;
 vec3 f=normalize(mat3(modelMatrix)*arrivalForward), Y=vec3(0.,1.,0.);
 f=normalize(vec3(f.x,0.,f.z));
 vec3 across=normalize(cross(f,Y));
 vec3 world;
 #if ARRIVAL_GROUND == 4
   world=worldCenter+mat3(f,Y,across)*(position*size)*nativeScale;
 #else
   worldCenter.y=1.8;
   if(flags.w>.5){ world=(modelMatrix*vec4(position,1.)).xyz;world.y=1.8; }
   else{
     // Ground-facing adaptations use the old actor's QuadMesh UVs. The
     // source plane's transposed UVs would turn the wavefront along its side.
     if(flags.z<.5)coord=vec2(position.x+.5,.5-position.y);
     vec3 horizontal=mat3(modelMatrix)*axes[0];horizontal.y=0.;
     if(length(horizontal)>.0001 && ARRIVAL_GROUND==1)across=normalize(horizontal);
     if(ARRIVAL_GROUND==3)across=-across;
     world=worldCenter+(across*position.x*size.x+cross(Y,across)*(position.y+pivot)*size.y)*reach*nativeScale;
   }
 #endif
 gl_Position=projectParticle(viewMatrix*vec4(world,1.));
#endif
#ifdef DECAL
 decalCenter=(modelMatrix*vec4(center,1.)).xyz;
 float ca=cos(p2.w),sa=sin(p2.w);
 decalAxes=vec4((mat3(modelMatrix)*vec3(-ca,0.,sa)).xz*size.x,
               (mat3(modelMatrix)*vec3(sa,0.,ca)).xz*size.z);
 gl_Position=vec4(position.xy*2.,0.,1.);
#endif
 #ifdef LANE_FLOOR_DEPTH
   // Use the same 0.4-unit lane surface allowance as BattleTerrain.
   // Only the tested depth changes; screen position stays at the attachment.
   vec4 floorPlane=vec4(viewMatrix[1].xyz,cameraPosition.y-0.4)*inverse(projectionMatrix);
   float w=gl_Position.w;
   float floorZ=floorPlane.z < -0.00001
     ? -(dot(floorPlane.xy,gl_Position.xy)+floorPlane.w*w)/floorPlane.z : w;
   laneFloorZW=vec2(floorZ,w);
 #endif
 frameUV=vec4(p6.zw,p8.yz);
 #ifdef FIXED_ALPHA_UV
   alphaUV = flags.z>.5 ? unscrolledMeshUV(coord) : coord;
 #endif
 #ifdef SCREEN_UV
   // MESH_VS transforms projected NDC for the primary texture only. Keep
   // the authored mesh UV on the secondary ice mask under camera movement.
   screenW=gl_Position.w;
   at=screenW*sampleUV(gl_Position.xy/screenW,uvInfo,p5.y,p5.zw,p6.xy);
 #elif defined(CONTINUOUS_TRAIL_U)
   // texDiv scales WAKE travel. Scroll is already in whole texture cycles.
   at=sampleUV(vec2(coord.x*cells.x,coord.y),uvInfo,p5.y,p5.zw,p6.xy);
 #else
   at=sampleUV(coord,uvInfo,p5.y,p5.zw,p6.xy);
 #endif
 at2=sampleUV(coord,uv2Info,p7.x,p7.yz,vec2(p7.w,p8.x));

 tint=vec4(p1.w,p2.xyz)*color;
 lookup=vec2(p8.w,p9.x); erosion=p9.y;
}
`;
const skinVertex =
  vertex
    .slice(0, vertex.indexOf("void main()"))
    .replace("attribute vec4 p0", "uniform vec4 p0") +
  `
#include <common>
#include <skinning_pars_vertex>
#ifdef SKIN_DRIFT
 uniform vec3 skinDrift;
#endif
#ifdef STASIS_SKIN
 uniform vec3 skinAnchor;
#endif
#ifdef DECODE_SKIN_UV
 uniform mat3 skinUvTransform;
#endif
void main(){
 #include <skinbase_vertex>
 #include <begin_vertex>
 #include <skinning_vertex>
 nativeScale=length(modelMatrix[0].xyz);
 vec4 mv=modelViewMatrix*vec4(transformed,1.);
 #ifdef SKIN_DRIFT
   mv.xyz+=mat3(viewMatrix)*skinDrift;
 #endif
 #ifdef ATTACHED_FRESNEL
   #include <beginnormal_vertex>
   #include <skinnormal_vertex>
   vec3 eye=isOrthographic?vec3(0.,0.,1.):normalize(-mv.xyz);
   float facing=clamp(dot(normalize(normalMatrix*objectNormal),eye),0.,1.);
   rimColor=sphereRim.rgb*(1.-pow(facing,sphereRim.w));
 #endif
 #ifdef STASIS_SKIN
   // Scale the posed host, after the mesh's quantized positions have been decoded.
   vec3 anchor=(viewMatrix*vec4(skinAnchor,1.)).xyz;
   mv.xyz=anchor+(mv.xyz-anchor)*p1.xyz;
 #endif
 gl_Position=projectParticle(mv);
 frameUV=vec4(p6.zw,p8.yz);
 vec2 skinUV=uv;
 #ifdef DECODE_SKIN_UV
   skinUV=(skinUvTransform*vec3(uv,1.)).xy;
 #endif
 #ifdef FIXED_ALPHA_UV
   alphaUV = unscrolledMeshUV(skinUV);
 #endif
 at=sampleUV(skinUV,uvInfo,p5.y,p5.zw,p6.xy);
 at2=sampleUV(skinUV,uv2Info,p7.x,p7.yz,vec2(p7.w,p8.x));
 tint=vec4(p1.w,p2.xyz);lookup=vec2(p8.w,p9.x);erosion=p9.y;
}`;
const fragment = /* glsl */ `
#include <packing>
#ifdef PULSE_COLOR
 uniform bool enemyPulse;
#endif
uniform sampler2D image,map2,ramp,mask,normalMap,backdrop;
#ifdef BARD_WARP_RADIUS
varying vec2 bardWarpScale;
#endif
varying float nativeScale;
#ifdef NATIVE_PALETTE
uniform sampler2D paletteMap;
uniform vec4 paletteMix;
uniform vec2 paletteShift;
uniform float paletteRow,paletteAddress;
#endif
#if defined(DECAL) || defined(HIT_TEST_TERRAIN)
uniform sampler2D terrainDepth;
#endif
#ifdef HIT_OCCLUSION
${hitOcclusionShader}
#endif
#ifdef SOFT_DEPTH
uniform sampler2D sceneDepth;
uniform vec2 cameraRange;
uniform vec4 softRange;
uniform vec2 softChannels;
float viewZ(float depth){return isOrthographic ? orthographicDepthToViewZ(depth,cameraRange.x,cameraRange.y) : perspectiveDepthToViewZ(depth,cameraRange.x,cameraRange.y);}
#endif
#ifdef DECAL
uniform mat4 unproject;
uniform vec2 heightFade;
varying vec3 decalCenter;
varying vec4 decalAxes;
#endif
uniform vec4 has,erosionMixer;
uniform vec3 band;
uniform vec2 address,screenSize,cells,cells2;
uniform vec4 flags;
uniform float alphaRef,warp,hasBackdrop,blendMode,erosionAddress,backdropEncoded;
varying vec2 at,at2,lookup;
#ifdef SCREEN_UV
 varying float screenW;
#endif
#ifdef SPHERE_RIM
varying vec3 rimColor;
#endif
varying vec4 frameUV;
varying vec4 tint; varying float erosion;
#ifdef FIXED_ALPHA_UV
 varying vec2 alphaUV;
#endif
// Keep the continuous derivatives. Differentiating fract(uv) across a tile
// boundary selects the smallest mip there and outlines otherwise clear quads.
vec4 sampleCell(sampler2D tex,vec2 uv,vec2 cell,vec2 origin,float mode,bool transposeUV){
 vec2 dx=dFdx(uv)*cell,dy=dFdy(uv)*cell;
 if(mode==3. && (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))))return vec4(0.);
 vec2 local=mode>=2.?clamp(uv,0.,1.):mode==1.?1.-abs(mod(uv,2.)-1.):fract(uv);
 vec2 inset=min(.5*cell,.5/vec2(textureSize(tex,0)));
 vec2 offset=local*cell;
 // Full wrap textures should filter across the seam. Clamp and atlas
 // cells use only their own edge texels, even with a repeat sampler.
 if(mode!=0. || cell.x<1.)offset.x=clamp(offset.x,inset.x,cell.x-inset.x);
 if(mode!=0. || cell.y<1.)offset.y=clamp(offset.y,inset.y,cell.y-inset.y);
 vec2 pos=origin+offset;
 return transposeUV?textureGrad(tex,pos.yx,dx.yx,dy.yx):textureGrad(tex,pos,dx,dy);
}
#ifdef LANE_FLOOR_DEPTH
 varying vec2 laneFloorZW;
#endif
#ifdef ELECTROCUTE_COLUMN
 varying float impactY;
#endif
void main(){
 #ifdef ELECTROCUTE_COLUMN
   if(impactY<0.)discard;
 #endif
 float testedDepth=gl_FragCoord.z;
 #ifdef LANE_FLOOR_DEPTH
   // A single gl_FragDepth covers every MSAA sample. The nearest sample on
   // a sloping lane can be closer than the pixel centre, especially zoomed out.
   float laneDepth=0.5+0.5*laneFloorZW.x/laneFloorZW.y;
   testedDepth=min(testedDepth,laneDepth-0.5*fwidth(laneDepth));
   gl_FragDepth=testedDepth;
 #endif
 #if defined(HIT_OCCLUSION) && !defined(DECAL)
   if(hitOccluded(gl_FragCoord.xy/screenSize, testedDepth)) discard;
 #endif
 vec4 c=tint;
 if(warp==0.&&(blendMode==0.||blendMode==2.)){c.rgb*=c.a;c.a=1.;}
 vec2 uv=at;
#ifdef SCREEN_UV
 uv/=screenW;
#endif
#ifdef DECAL
 vec2 screen=gl_FragCoord.xy/screenSize;
 float surface=texture2D(terrainDepth,screen).r;
 if(surface>=1.)discard;
 #ifdef HIT_OCCLUSION
 if(hitOccluded(screen,surface))discard;
 #endif
 vec4 point=unproject*vec4(vec3(screen,surface)*2.-1.,1.);
 vec3 ground=point.xyz/point.w;
 vec2 dx=ground.xz-decalCenter.xz;
 mat2 axes=mat2(decalAxes.xy,decalAxes.zw);
 if(abs(determinant(axes))<.0001)discard;
 uv=(inverse(axes)*dx)*vec2(.5,-.5)+.5;
 if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))discard;
 c.a*=1.-clamp((abs(ground.y-decalCenter.y)/max(nativeScale,.00001)-heightFade.x)/max(heightFade.y,.00001),0.,1.);
 gl_FragDepth=surface;
#endif
 bool beam=flags.x==6. && flags.z<.5;
#ifdef CONTINUOUS_TRAIL_U
 vec4 v=sampleCell(image,uv,vec2(1.,cells.y),frameUV.xy,address.x,beam);
#else
 vec4 v=sampleCell(image,uv,cells,frameUV.xy,address.x,beam);
#endif
#ifdef FIXED_ALPHA_UV
 v.a=sampleCell(image,alphaUV,vec2(1.),vec2(0.),address.x,false).a;
#endif
#ifdef NATIVE_PALETTE
 vec2 paletteUV=vec2(clamp(dot(v,paletteMix),0.,1.),paletteRow)+paletteShift;
 v.rgb=sampleCell(paletteMap,paletteUV,vec2(1.),vec2(0.),paletteAddress,false).rgb;
#endif
#ifdef SPHERE_RIM
 vec3 rim=rimColor*v.a*c.a;
#endif
 #ifdef ATTACHED_FRESNEL
 float attachedTextureAlpha=v.a;
 #endif
 v*=c;
 vec4 lifetimeColor=vec4(1.);
 if(has.y>.5)lifetimeColor=texture2D(ramp,clamp(has.x>.5?frameUV.zw+at2*cells2:lookup,0.,1.));
 v*=lifetimeColor;
 if(has.x>.5)v*=sampleCell(map2,at2,cells2,frameUV.zw,address.y,beam);
 #ifdef ATTACHED_FRESNEL
 rim=rimColor*attachedTextureAlpha*lifetimeColor.a;
 #endif
 #ifdef MESH_FRESNEL
 rim=rimColor*v.a;
 #endif
 if(has.z>.5){float m=clamp(dot(sampleCell(mask,frameUV.xy+at*cells,vec2(1.),vec2(0.),erosionAddress,beam),erosionMixer),0.,1.);v.a*=clamp((erosion-m+band.x)*band.y,0.,1.)-clamp((erosion-m)*band.z,0.,1.);}
#ifdef SOFT_DEPTH
 #ifdef HIT_OCCLUSION
 float previous=hitBlockerDepth(gl_FragCoord.xy/screenSize);
 #else
 float previous=texture2D(sceneDepth,gl_FragCoord.xy/screenSize).r;
 #endif
 float gap=(viewZ(gl_FragCoord.z)-viewZ(previous))/max(nativeScale,.00001);
 vec2 eased=smoothstep(vec2(0.),vec2(1.),(gap-softRange.xy)*softRange.zw);
 float fade=eased.x-eased.y;
 v*=vec4(vec3(mix(1.,fade,softChannels.x)),mix(1.,fade,softChannels.y));
#endif
#ifdef SPHERE_RIM
 v.rgb=clamp(v.rgb+rim,0.,1.);
#endif
#ifdef PULSE_COLOR
 // Include the sampled ramps and the orb's Fresnel rim. Leave warm sparks,
 // black shadows and neutral highlights alone, including their alpha.
 if(enemyPulse){
   float cool=smoothstep(.01,.16,v.b-v.r);
   v.rgb=mix(v.rgb,vec3(v.b,.06*v.g+.05*v.r,.19*v.b+.08*v.r),cool);
 }
#endif
 #ifndef QUAD_DISTORTION
 if(v.a<=alphaRef)discard;
 #endif
 if(blendMode==3.)v.a=1.;
#ifdef WARP
 {
   if(hasBackdrop<.5)discard;
   vec4 normal=sampleCell(normalMap,at,cells,frameUV.xy,address.x,beam);
   #ifdef QUAD_DISTORTION
   // Original distortion_ps masks with normal alpha and the lifetime ramp.
   // DX back-buffer UV points down; the WebGL render target points up.
   float coverage=normal.a*lifetimeColor.a;
   if(coverage<alphaRef || coverage<=0.)discard;
   vec2 delta=(normal.rg*2.-1.)*vec2(1.,-1.)*warp*lifetimeColor.a;
   #ifdef BARD_WARP_RADIUS
   delta*=bardWarpScale;
   #endif
   #else
   float coverage=v.a*normal.a;
   if(coverage<=0.)discard;
   #ifdef CASK_DISTORT_FAST
   // R_End uses the lifetime ramp for displacement. The normal map alpha
   // covers the displaced background once at compositing.
   vec2 delta=(normal.rg*2.-1.)*warp*v.a;
   #else
   vec2 delta=(normal.rg*2.-1.)*warp*coverage*vec2(screenSize.y/screenSize.x,1.);
   #endif
   #endif
   vec4 ground=texture2D(backdrop,clamp(gl_FragCoord.xy/screenSize+delta,0.,1.));
   if(ground.a<=0.)discard;
   ground.rgb/=ground.a;
   if(backdropEncoded>.5)ground.rgb=sRGBTransferEOTF(ground).rgb;
   #ifdef QUAD_DISTORTION
   ground.rgb*=v.rgb;
   #endif
   v=linearToOutputTexel(vec4(ground.rgb,coverage*ground.a));
 }
#else
 v=linearToOutputTexel(vec4(sRGBTransferEOTF(v).rgb,v.a));
#endif

 gl_FragColor=v;
}
`;
function uvInfo(uv: UV) {
  return new T.Vector4(
    ...([
      ...(uv.center ?? [0.5, 0.5]),
      Number(!!uv.flipU),
      Number(!!uv.flipV),
    ] as [number, number, number, number]),
  );
}
function quad() {
  const g = new T.PlaneGeometry(1, 1);
  const color = new Uint8Array(g.attributes.position.count * 4).fill(255);
  g.setAttribute("color", new T.Uint8BufferAttribute(color, 4, true));
  return g;
}
export class ParticleLibrary {
  readonly hitOcclusion = new HitOcclusion();
  private readonly plane = quad();
  private readonly white = new T.DataTexture(
    new Uint8Array([255, 255, 255, 255]),
    1,
    1,
  );
  private readonly textures = new Map<string, Promise<T.Texture>>();
  private readonly shapes = new Map<string, Promise<T.BufferGeometry>>();
  private readonly tracks = new Map<string, Promise<Track>>();
  private siegeGlow?: ReturnType<ParticleLibrary["readDefinition"]>;
  private controller = new AbortController();
  private alive = true;
  readonly earlyScreen = { value: null as T.Texture | null };
  readonly sceneDepth = { value: null as T.DepthTexture | null };
  readonly terrainDepth = { value: null as T.DepthTexture | null };
  readonly unproject = { value: new T.Matrix4() };
  readonly cameraRange = { value: new T.Vector2() };
  readonly screen = { value: null as T.Texture | null };
  readonly screenEncoded = { value: 0 };
  readonly size = { value: new T.Vector2(1, 1) };
  readonly hasScreen = { value: 0 };
  constructor() {
    this.white.needsUpdate = true;
  }
  private texture(file?: string) {
    if (!file) return Promise.resolve(this.white);
    let promise = this.textures.get(file);
    if (!promise) {
      promise = loadEffectTexture("vfx/" + file)
        .then((tex) => {
          tex.flipY = false;
          tex.wrapS = tex.wrapT = T.RepeatWrapping;
          if (!this.alive) tex.dispose();
          return tex;
        })
        .catch((e) => {
          this.textures.delete(file);
          throw e;
        });
      this.textures.set(file, promise);
    }
    return promise;
  }
  private async read(file: string) {
    const response = await fetch(base + file, {
      signal: this.controller.signal,
    });
    if (!response.ok)
      throw Error("VFX resource " + file + " HTTP " + response.status);
    return response;
  }
  private shape(file?: string, pivot?: Layer["meshPivot"], mirrorX = true): Promise<T.BufferGeometry> {
    if (!file) return Promise.resolve(this.plane);
    const key = (mirrorX ? "" : "native-x/") + file + (pivot ? "/" + pivot.join(",") : "");
    let promise = this.shapes.get(key);
    if (!promise) {
      const geometry = pivot
        ? this.shape(file, undefined, mirrorX).then(base => {
            const g = base.clone();
            g.translate(mirrorX ? pivot[0] : -pivot[0], -pivot[1], -pivot[2]);
            if (!this.alive) g.dispose();
            return g;
          })
        : this.read(file)
        .then((r) => r.json())
        .then((d) => {
          const g = new T.BufferGeometry();
          const xyz = new Float32Array(d.vertices);
          if (mirrorX) for (let j = 0; j < xyz.length; j += 3) xyz[j] *= -1;
          g.setAttribute("position", new T.BufferAttribute(xyz, 3));
          if (d.indices) g.setIndex(d.indices);
          if (d.poses) {
            g.userData.poseTimes = d.times;
            g.morphAttributes.position = d.poses.map((pose: number[]) =>
              new T.Float32BufferAttribute(pose.map((v, n) => mirrorX && n % 3 === 0 ? -v : v), 3));
          }
          g.setAttribute("uv", new T.Float32BufferAttribute(d.uv, 2));
          g.setAttribute(
            "color",
            new T.Uint8BufferAttribute(
              d.colors ?? new Uint8Array((xyz.length / 3) * 4).fill(255),
              4,
              true,
            ),
          );
          if (!this.alive) g.dispose();
          return g;
        });
      promise = geometry.catch((e) => {
        this.shapes.delete(key);
        throw e;
      });
      this.shapes.set(key, promise);
    }
    return promise;
  }
  private async material(l: Layer, system: string) {
    // QUAD_PS_FixedAlphaUV has no ALPHA_EROSION permutation. A mesh with
    // separate alpha UVs still uses MESH_PS, which can sample its erosion map.
    const fixedAlphaQuad = l.fixedAlphaUV && !l.meshFile && l.quadType !== 11;
    const erosion = fixedAlphaQuad ? undefined : l.erosion;
    const [image, map2, ramp, mask, normal, paletteMap] = await Promise.all(
      [l.textureFile, l.multFile, l.colorFile, erosion ? l.erosionFile : undefined, l.normalFile, l.paletteFile].map(
        (f) => this.texture(f),
      ),
    );
    const beam = l.beam;
    const rim = l.attachedFresnel ?? l.meshFresnel ?? l.sphereRim;
    const soft = l.soft;
    const warps = l.phases.warpsEarly || l.phases.warpsLate;
    // Only verified strips span multiple WAKE tiles. A divided sprite atlas
    // still needs to wrap within the selected frame.
    const continuousTrailU = l.trail?.mode === 1 && l.cell[0] < 1 && (
      system === "turret/blue_bolt" || system === "turret/red_bolt" ||
      (system === "explosive_cask/flight" && (l.name === "Trail_Boost" || l.name === "Trail_Glow")) ||
      (system === jinxMinigun.flight && l.name === "Trail_Darkness") ||
      (l.name === "SparklesTrail" && l.cell[0] === 1 / 24)
    );
    const pulseColor = !warps && (system === "convergent_pulse/pulse" || system === "convergent_pulse/ball");
    const bias = l.depthBias.some(Boolean)
      ? l.depthBias
      : l.projection || l.quadType === 11
        ? [-1, -1]
        : [0, 0];
    const m = new T.ShaderMaterial({
      defines: {
        ...(testsHitTerrain(system, l) ? { HIT_TEST_TERRAIN: 1 } : {}),
        ...(warps ? { WARP: 1 } : {}),
        ...(pulseColor && { PULSE_COLOR: 1 }),
        ...(continuousTrailU ? { CONTINUOUS_TRAIL_U: 1 } : {}),
        ...(rim ? { SPHERE_RIM: 1 } : {}),
        ...(l.attachedFresnel ? { ATTACHED_FRESNEL: 1 } : {}),
        ...(l.meshFresnel ? { MESH_FRESNEL: 1 } : {}),
        ...(l.cameraFacingMesh ? { CAMERA_FACING_MESH: 1 } : {}),
        ...(system === voidfishBirth.system && l.billboard ? { MODEL_SCALED_BILLBOARD: 1 } : {}),
        ...(l.screenUV ? { SCREEN_UV: 1 } : {}),
        ...(l.fixedAlphaUV ? { FIXED_ALPHA_UV: 1 } : {}),
        ...(l.paletteFile ? { NATIVE_PALETTE: 1 } : {}),
        ...(soft ? { SOFT_DEPTH: 1 } : {}),
        ...(l.projection ? { DECAL: 1 } : {}),
      },
      polygonOffset: bias.some(Boolean),
      polygonOffsetFactor: bias[0],
      polygonOffsetUnits: bias[1],
      vertexShader: vertex,
      fragmentShader: fragment,
      vertexColors: true,
      transparent: true,
      // Culled SCBs use the mirrored X basis, reversing their winding.
      side: l.meshFace === "back" ? T.FrontSide : l.meshFace === "front" || l.sphereRim ? T.BackSide : T.DoubleSide,
      forceSinglePass: true,
      depthWrite: false,
      depthTest: !(l.miscRenderFlags & 1),
      uniforms: {
        ...(pulseColor && { enemyPulse: { value: false } }),
        ...(rim && { sphereRim: { value: new T.Vector4(...rim) } }),
        flags: {
          value: new T.Vector4(
            l.quadType,
            Number(!!l.billboard),
            Number(!!l.meshFile),
            Number([4, 5].includes(l.quadType)),
          ),
        },
        uvInfo: { value: uvInfo(l.uv) },
        uv2Info: { value: uvInfo(l.multUv) },
        cells: { value: new T.Vector2().fromArray(l.cell ?? [1, 1]) },
        cells2: { value: new T.Vector2().fromArray(l.cellMult ?? [1, 1]) },
        reach: { value: l.reach ?? 2 },
        pivot: { value: l.pivotUp ? 0.5 : 0 },
        cable: { value: 0 },
        cableStart: { value: new T.Vector3() },
        cableEnd: { value: new T.Vector3() },
        beamStart: {
          value: new T.Vector3()
            .fromArray(beam?.sourceOffset ?? [0, 0, 0])
            .multiply(new T.Vector3(-1, 1, 1)),
        },
        beamEnd: {
          value: new T.Vector3()
            .fromArray(beam?.targetOffset ?? [0, 0, 0])
            .multiply(new T.Vector3(-1, 1, 1)),
        },
        beamLength: { value: 3410 },
        beamMeshZ: { value: new T.Vector2(-10, 10) },
        channelMeshLength: { value: 0 },
        directed: { value: Number(!!l.directionOriented) },
        image: { value: image },
        map2: { value: map2 },
        ramp: { value: ramp },
        ...(l.palette && {
          paletteMap: { value: paletteMap },
          paletteMix: { value: new T.Vector4().fromArray(l.palette.mix) },
          paletteRow: { value: l.palette.row },
          paletteAddress: { value: l.palette.address },
          paletteShift: { value: new T.Vector2().fromArray(l.palette.shift) },
        }),
        mask: { value: mask },
        normalMap: { value: normal },
        has: {
          value: new T.Vector4(
            Number(!!l.multFile),
            Number(!!l.colorFile && !erosion && !(fixedAlphaQuad && l.multFile)),
            Number(!!erosion),
            0,
          ),
        },
        erosionMixer: {
          value: new T.Vector4().fromArray(
            erosion?.mixer.constant ?? [0, 0, 0, 1],
          ),
        },
        erosionAddress: { value: erosion?.addressMode ?? l.uv.addressMode ?? 0 },
        band: {
          value: new T.Vector3(
            erosion?.sliceWidth ?? 0,
            1 / Math.max(1e-8, erosion?.featherIn ?? 1),
            1 / Math.max(1e-8, erosion?.featherOut ?? 1),
          ),
        },
        address: {
          value: new T.Vector2(
            l.uv.addressMode ?? 0,
            l.multUv.addressMode ?? 0,
          ),
        },
        alphaRef: { value: l.alphaRef ?? 0 },
        warp: { value: warps ? (l.distortion?.strength ?? 0) : 0 },
        pushPull: { value: l.depthPushPull },
        sceneDepth:
          l.groundLayer || l.phases.warpsEarly
            ? this.terrainDepth
            : this.sceneDepth,
        terrainDepth: this.terrainDepth,
        unproject: this.unproject,
        cameraRange: this.cameraRange,
        heightFade: {
          value: new T.Vector2(l.projection?.yRange, l.projection?.fading),
        },
        softRange: {
          value: soft
            ? new T.Vector4(
                soft.beginIn,
                soft.beginOut > 0 ? soft.beginOut : 1e8,
                1 / Math.max(soft.deltaIn, 1e-8),
                1 / Math.max(soft.deltaOut, 1e-8),
              )
            : new T.Vector4(),
        },
        softChannels: {
          value: new T.Vector2(
            Number(soft?.target !== 2),
            Number(soft?.target !== 1),
          ),
        },
        blendMode: { value: l.blendMode },
        backdrop: l.phases.warpsEarly ? this.earlyScreen : this.screen,
        backdropEncoded: l.phases.warpsEarly ? { value: 0 } : this.screenEncoded,
        screenSize: this.size,
        hasBackdrop: this.hasScreen,
      },
    });
    if (!warps) {
      m.blending = T.CustomBlending;
      m.blendSrc =
        l.blendMode === 2
          ? T.ZeroFactor
          : l.blendMode === 8
            ? T.OneMinusDstAlphaFactor
            : [1, 4].includes(l.blendMode)
              ? T.SrcAlphaFactor
              : T.OneFactor;
      m.blendDst =
        l.blendMode === 2
          ? T.OneMinusSrcColorFactor
          : l.blendMode === 8
            ? T.DstAlphaFactor
            : [1, 5].includes(l.blendMode)
              ? T.OneMinusSrcAlphaFactor
              : T.OneFactor;
      m.blendEquation =
        l.blendMode === 6
          ? T.MinEquation
          : l.blendMode === 7
            ? T.MaxEquation
            : T.AddEquation;
      // Light and modulation change destination RGB without covering the terrain.
      const keepCoverage = [0, 2, 4].includes(l.blendMode);
      m.blendSrcAlpha = keepCoverage ? T.ZeroFactor : T.OneFactor;
      m.blendDstAlpha =
        keepCoverage || l.blendMode === 8
          ? T.OneFactor
          : T.OneMinusSrcAlphaFactor;
      m.blendEquationAlpha = T.AddEquation;
      if (l.blendMode === 3) {
        m.blending = T.NoBlending;
        m.transparent = false;
        m.depthWrite = true;
      }
    }
    if (l.groundLayer) m.transparent = false;
    if (l.phases.warpsEarly) {
      m.transparent = false;
      m.blending = T.CustomBlending;
      m.blendSrc = T.SrcAlphaFactor;
      m.blendDst = T.OneMinusSrcAlphaFactor;
      m.blendSrcAlpha = T.OneFactor;
      m.blendDstAlpha = T.OneMinusSrcAlphaFactor;
    }
    m.userData.beforeLate =
      l.groundLayer ||
      l.phases.warpsEarly ||
      l.phases.colour === "under" ||
      l.blendMode === 3;
    if (!this.alive) m.dispose();
    return m;
  }
  load(name: string) {
    let promise = this.tracks.get(name);
    if (!promise) {
      promise = this.decode(name).catch((e) => {
        this.tracks.delete(name);
        throw e;
      });
      this.tracks.set(name, promise);
    }
    return promise;
  }
  release(name: string) {
    const track = this.tracks.get(name);
    this.tracks.delete(name);
    if (track)
      void track.then(
        (t) => t.materials.forEach((m) => m.dispose()),
        () => {},
      );
  }
  private async readDefinition(name: string) {
    const res = await this.read(systems[name].file);
    // Static hosts serve either a gzip file or an HTTP gzip response which
    // fetch has already decoded. Inspect the payload before unpacking it.
    const file = await res.blob();
    const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    const buf =
      signature[0] === 0x1f && signature[1] === 0x8b
        ? await new Response(
            file.stream().pipeThrough(new DecompressionStream("gzip")),
          ).arrayBuffer()
        : await file.arrayBuffer();
    const view = new DataView(buf),
      n = view.getUint32(8, true);
    const version = view.getUint32(4, true);
    if (view.getUint32(0) !== 0x43564658 || version !== 2 || buf.byteLength !== 12 + Math.ceil(n / 4) * 4)
      throw Error("Invalid particle definition: " + name);
    const header: PackedHeader = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, n)));
    return { header, bytes: n };
  }

  private siegeGlowDefinition() {
    return this.siegeGlow ??= this.readDefinition("baron/siege_glow").catch(error => {
      this.siegeGlow = undefined;
      throw error;
    });
  }

  private async decode(name: string): Promise<Track> {
    const { header, bytes } = await (name === "baron/siege_glow"
      ? this.siegeGlowDefinition() : this.readDefinition(name));
    const { definition, ...h } = header;
    // The trail emitter measures distance in source units, before the actor scales it.
    if (name === jinxRocket.flight) h.missileSpeed = jinx.projectile_speed / jinxParticleScale;
    if (name === jinxMinigun.flight) h.missileSpeed = jinx.transformed_stats.projectile_speed / jinxParticleScale;
    if (name === "baron/siege_hit") {
      // Compose the white flash into the splash instance before simulation, including in previews.
      const glow = (await this.siegeGlowDefinition()).header;
      const emitters = (source: typeof header) => source.definition.root.fields
        .find(f => f.hash === "0x868eb76a")?.value.items; // complexEmitterDefinitionData
      const hit = emitters(header);
      const named = (emitters: PackedEmitter[] | undefined, name: string) =>
        emitters?.find(e => e.fields.some(f => f.hash === "0x3d25b8ce" && f.value.value === name));
      const flash = structuredClone(named(emitters(glow), "handglow"));
      const flashOffset = spawnOffset(flash);
      const coreOffset = spawnOffset(named(hit, "Glow"));
      const layer = glow.layers.find(l => l.name === "handglow");
      if (!hit || !flash || !layer || flashOffset?.length !== 3 || coreOffset?.length !== 3)
        throw Error("Missing Baron impact emitter or spawn offset");
      // The impact copy inherits the purple core's height. The shared glow keeps its native offset.
      flashOffset[1] = coreOffset[1];
      h.layers.push({ ...layer, emitterKey: String(hit.length) });
      // Emit for a short impact pulse. Born particles retain their native lifetime and colour curve.
      hit.push({ ...flash, fields: [...flash.fields.filter(f => f.hash !== "0x5212abee"),
        {hash: "0x5212abee", value: {type: "number", value: .15}}] }); // lifetime
    }
    const { prepareLive } = await import("./generated/ltk-particles");
    const emissionMeshes = new Map<number, EmissionSampler>();
    await Promise.all(h.layers.map(async (layer, index) => {
      if (!layer.emissionMeshFile) return;
      const geometry = await this.shape(layer.emissionMeshFile);
      const sampler = new MeshSurfaceSampler(new T.Mesh(geometry)).build();
      const point = new T.Vector3(), normal = new T.Vector3();
      let random: { unitFloat(): number };
      sampler.setRandomGenerator(() => random.unitFloat());
      emissionMeshes.set(index, {
        sample(_time, rng, out) {
          random = rng;
          sampler.sample(point, normal);
          // shape() mirrors X for Three. Simulation births use the original
          // SCB basis; the reflection also reverses triangle winding.
          point.setX(-point.x).toArray(out.position);
          normal.set(normal.x, -normal.y, -normal.z).toArray(out.normal);
          return true;
        },
      });
    }));
    const createLive = prepareLive(definition, h.layers, h, particleSizeRules(name), emissionMeshes);
    const createShards = name === "reksai/knockup"
      ? prepareLive(definition, [{ name: "rockShard_Spike", bind: 0 }], h) : undefined;
    const streakCenters = new Map<number, number>();
    // Tibbers' GLB retains the SKL's X axis. Both double-sided swipe meshes
    // are authored in that same space, including attack2's 180° birth yaw.
    const mirrorX = name !== "airdrop_bear/swipe1" && name !== "airdrop_bear/swipe2";
    const shapes = await Promise.all(
      h.layers.map((l) => this.shape(l.meshFile, l.meshPivot, mirrorX)),
    );
    const materials = await Promise.all(h.layers.map((l) => this.material(l, name)));
    // Native columns span -500..1500. Stop at the hit plane even when it is
    // airborne, without stretching the texture or clipping the impact sparks.
    if (name === electrocute) {
      for (const [i, layer] of h.layers.entries())
        if (["Bolt", "Bolt1", "boltSmokeStag"].includes(layer.name))
          materials[i].defines.ELECTROCUTE_COLUMN = 1;
    }
    if (name === "mega_inferno_bomb/missile" || name === "mega_inferno_bomb/impact" ||
        name === "severing_bolt/warning" || name.startsWith("stasis/native/") ||
        name === "heal/impact" || name === "heal/impact_red")
      for (const [i, l] of h.layers.entries())
        if (l.distortion) {
          materials[i].defines.QUAD_DISTORTION = 1;
          // The shader multiplies this by the stage scale to recover the battle radius.
          if (name === "stasis/native/impact")
            materials[i].defines.BARD_WARP_RADIUS = sourceSize.stasisImpact.value;
          else if (name.startsWith("stasis/native/landing"))
            materials[i].defines.BARD_WARP_RADIUS = sourceSize.stasisRing.value;
        }
    // On small recipients the shell, initial flash and child sparks cross the lane.
    // Preserve the model overlays and lightning strikes at their original depth.
    if (name === "medium_lightning/shield") {
      for (const [i, layer] of h.layers.entries())
        if (materials[i].depthTest && ["StartWipe", "darkBubbleBack", "etheralWaves", "edgeGlow", "flash", "spark", "spark1"].includes(layer.name))
          materials[i].defines.LANE_FLOOR_DEPTH = 1;
    }
    if (name === "sun_disc/shield" || name === "sun_disc/pop" ||
        name === "pool_of_reflection/shield" || name === "pool_of_reflection/break") {
      for (const material of materials)
        if (material.depthTest) material.defines.LANE_FLOOR_DEPTH = 1;
    }
    if (name === "explosive_cask/native_end") {
      const warp = h.layers.findIndex(l => l.name === "DistortFAST");
      if (warp >= 0) materials[warp].defines.CASK_DISTORT_FAST = 1;
    }
    if (name.startsWith("pantheon/")) {
      const part = name.slice(9);
      for (const [i, l] of h.layers.entries()) {
        const mat = materials[i];
        const projection = arrivalGround[part]?.[l.name];
        if (projection) {
          mat.defines.ARRIVAL_GROUND = projection;
          mat.uniforms.arrivalForward = {
            value:
              part === "landing"
                ? new T.Vector3(0, 0, 1)
                : part === "aftershock"
                  ? new T.Vector3(1, 0, 0)
                  : new T.Vector3(0, 1, 0),
          };
        }
        if (
          part === "damage" &&
          (l.name === "Air Streak 1" || l.name === "Air Streak 2")
        ) {
          const geom = shapes[i];
          geom.computeBoundingBox();
          streakCenters.set(i, geom.boundingBox!.getCenter(new T.Vector3()).z);

        }
      }
    }
    return { ...h, createLive, createShards, definitionBytes: bytes, streakCenters, lateScreen: this.screen,
      lateScreenEncoded: this.screenEncoded, shapes, materials };
  }
  dispose() {
    this.alive = false;
    this.controller.abort();
    for (const p of this.tracks.values())
      void p.then(
        (t) => t.materials.forEach((m) => m.dispose()),
        () => {},
      );
    for (const p of this.shapes.values())
      void p.then(
        (g) => g.dispose(),
        () => {},
      );
    for (const p of this.textures.values())
      void p.then(
        (t) => t.dispose(),
        () => {},
      );
    this.hitOcclusion.dispose();
    this.white.dispose();
    this.plane.dispose();
    this.tracks.clear();
    this.siegeGlow = undefined;
    this.shapes.clear();
    this.textures.clear();
  }
}

function writeTrailIndices(indices: { [i: number]: number }, offset: number, first: number, end: number) {
  for (let k = first + 2; k < end; k += 2) {
    indices[offset++] = k - 2;
    indices[offset++] = k - 1;
    indices[offset++] = k;
    indices[offset++] = k;
    indices[offset++] = k - 1;
    indices[offset++] = k + 1;
  }
  return offset;
}

interface Batch {
  mesh: T.Mesh;
  secondWarp?: T.ShaderMaterial;
  data: T.InterleavedBuffer;
  capacity: number;
}
type Pose = { age: number; distance: number; position: T.Vector3; orientation: T.Quaternion };
export type FlightPath = {
  seconds: number;
  pose(age: number, position: T.Vector3, orientation: T.Quaternion): void;
};
export type ArcSpell = "stasis" | "mega_inferno_bomb" | "explosive_cask";
export function spellFlightPath(kind: ArcSpell, x: number, z: number, dx: number, dz: number, seconds: number, heightScale = 1): FlightPath {
  const cask = kind === "explosive_cask", sine = kind !== "mega_inferno_bomb";
  const launch = (cask ? 45 : sine ? 60 : 100) * heightScale;
  const peak = (cask ? 140 : sine ? 160 : 230) * heightScale;
  const aim = new T.Matrix4(), tangent = new T.Vector3(), zero = new T.Vector3(), up = new T.Vector3(0, 1, 0);
  return {
    seconds,
    pose(age, position, orientation) {
      const f = T.MathUtils.clamp(age / seconds, 0, 1);
      const arc = sine ? Math.sin(Math.PI * f) : 4 * f * (1 - f);
      const slope = sine ? Math.PI * Math.cos(Math.PI * f) : 4 * (1 - 2 * f);
      position.set(x + dx * f, launch * (1 - f) + peak * arc + (cask ? 2.4 : 0), z + dz * f);
      tangent.set(dx, peak * slope - launch, dz);
      orientation.setFromRotationMatrix(aim.lookAt(zero, tangent, up));
    },
  };
}
export const missileOrientation = new T.Quaternion(
  0,
  Math.SQRT1_2,
  Math.SQRT1_2,
  0,
);
const beamFilter = new Set(["Left_outline", "Left_outline1", "Right_outline1"]);
const hiddenSlot = new T.Material();
hiddenSlot.visible = false;
const nameEncoder = new TextEncoder();
// GLB material slots preserve the original LoL submesh names.
function surfaceHash(name: string) {
  let hash = 0x811c9dc5;
  for (const byte of nameEncoder.encode(name.toLowerCase())) hash = Math.imul(hash ^ byte, 16777619);
  return hash >>> 0;
}
function overlaySlots(layer: Layer, source: T.Mesh, material: T.ShaderMaterial) {
  const slots = Array.isArray(source.material) ? source.material : [source.material];
  const filtered = !!(layer.hostMeshes || layer.alwaysMeshes);
  const always = slots.map(slot => !!layer.alwaysMeshes?.includes(surfaceHash(slot.name)));
  const allowed = slots.map((slot, i) =>
    !filtered || always[i] || !!layer.hostMeshes?.includes(surfaceHash(slot.name)));
  if (!allowed.some(Boolean)) return;
  const selection = (mask: boolean[]) => Array.isArray(source.material) ?
    mask.map(draw => draw ? material : hiddenSlot) : material;
  return { source, visible: selection(allowed), hidden: selection(always), showHidden: always.some(Boolean) };
}
export type ParticleQuality = "high" | "low" | "off";
export type PreviewFlight = { x: number; y?: number; z: number; angle: number; distance: number; seconds: number };

export class ParticleActor {
  hitReceiver?: number;
  hitOcclusion?: HitOcclusion;
  private readonly live: LiveParticles;
  private readonly seed: number;
  private readonly timedRuns = new Map<string, LiveParticles>();
  private readonly paletteShifts: (number[] | undefined)[] = [];
  private rows: Float32Array;
  private birthPositions: Float32Array;
  private streakCenter?: number;
  private height = NaN;
  private readonly birthSizes: number[] = [];
  private readonly offsetDeltas: number[] = [];
  get boundHeight() { return this.height; }
  set boundHeight(value: number) {
    if (value === this.height) return;
    this.height = value;
    const factor = this.name.startsWith("baron/") || usesNativeBoundSize(this.name) ? nativeBoundSizeFactor : layerSizeFactor;
    for (const [index, rule] of Object.entries(this.sizeRules ?? {})) {
      this.birthSizes[+index] = factor(value, rule.size);
      this.offsetDeltas[+index] = factor(value, rule.offset) - 1;
    }
  }
  private readonly sizeRules?: Record<number, LayerSizeRule>;
  onlyLayers?: ReadonlySet<string>;
  enemyTint = false;
  innerFraction?: number;
  lingerAtRest = false;
  fieldRadius?: number;
  deathAge?: number;
  overlayTime?: number;
  readonly root = new T.Group();
  private overlays = new Map<
    string,
    { material: T.ShaderMaterial; meshes: T.Mesh[]; sources: readonly T.Mesh[]; hosts: NonNullable<ReturnType<typeof overlaySlots>>[] }
  >();
  sources?: readonly T.Mesh[];
  private batches = new Map<number, Batch>();
  private path: Pose[] = [];
  private knownPath = false;
  private lastAge = -1;
  private birthPosition = new T.Vector3();
  private birthRotation = new T.Quaternion();
  private rotationInverse = new T.Quaternion();
  private relativeRotation = new T.Quaternion();
  private blendedRotation = new T.Quaternion();
  private axis = new T.Vector3();
  readonly viewDirection = new T.Vector3(0, -0.809, -0.588);
  private cameraLocal = new T.Vector3();
  private oldest = 0;
  emissionFrom = -Infinity;
  inputs = 0;
  cableStart?: T.Vector3;
  cableEnd?: T.Vector3;
  beamLength = 3410;
  drawn = 0;
  constructor(
    readonly name: string,
    readonly track: Track,
    eventKey?: string,
  ) {
    let seed = 79;
    for (const char of eventKey ?? "") seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
    this.seed = seed >>> 0;
    this.live = track.createLive(this.seed);
    this.rows = this.live.rows;
    this.birthPositions = this.live.birthPositions;
    this.sizeRules = particleSizeRules(name);
    this.boundHeight = referenceHeight;
    this.root.name = name;
  }
  setFlightPath(flight: FlightPath) {
    // Particle births can precede the first displayed frame (seek, late load).
    // Include half steps so cumulative distance also follows the turning arc.
    const steps = Math.max(1, Math.ceil(flight.seconds * this.track.liveHz * 2));
    this.path = [];
    for (let i = 0; i <= steps; i++) {
      const age = flight.seconds * i / steps, position = new T.Vector3(), orientation = new T.Quaternion();
      flight.pose(age, position, orientation);
      const last = this.path.at(-1);
      const distance = last ? last.distance + last.position.distanceTo(position) : 0;
      this.path.push({ age, position, orientation, distance });
    }
    this.knownPath = true;
    this.oldest = 0;
  }
  previewMotion(age: number, flight?: PreviewFlight, speed = this.track.missileSpeed) {
    if (flight) {
      const { x, z, angle, distance, seconds } = flight;
      const orientation = this.root.quaternion.setFromAxisAngle(this.axis.set(0, 1, 0), angle).multiply(missileOrientation);
      this.path = [0, Math.min(age, seconds), age].map(t => {
        const travel = distance * Math.min(t / seconds, 1);
        return { age: t, distance: travel, orientation,
          position: new T.Vector3(x + travel * Math.sin(angle), flight.y ?? (this.name === "sona/wave" ? 0 : referenceHeight), z + travel * Math.cos(angle)) };
      });
      this.root.position.copy(this.path[2].position);
      this.oldest = 0;
      this.lastAge = age;
      return;
    }
    // Keep the preview camera on the missile, with its travelled path behind it.
    // The wave instead crosses the preview and stops after half a second.
    const zAt = speed !== undefined
      ? (t: number) => (t - age) * speed
      : (t: number) => 1280 * Math.min(0.5, t) - 320;
    this.root.quaternion.copy(missileOrientation);
    const height = speed === undefined ? 0 : referenceHeight;
    this.root.position.set(0, height, zAt(age));
    this.oldest = 0;
    this.lastAge = age;
    this.path = [0, Math.min(age, 0.5), age].map((t) => ({
      age: t,
      distance: Math.abs(zAt(t) - zAt(0)),
      position: new T.Vector3(0, height, zAt(t)),
      orientation: missileOrientation,
    }));
  }
  private batch(i: number, size: number, trail: boolean) {
    const old = this.batches.get(i);
    if (old && old.capacity >= size) return old;
    if (old) {
      old.mesh.removeFromParent();
      old.mesh.geometry.dispose();
      old.secondWarp?.dispose();
    }
    const capacity = 2 ** Math.ceil(Math.log2(Math.max(size, 1)));
    const geo = trail
      ? new T.BufferGeometry()
      : new T.InstancedBufferGeometry();
    if (trail) {
      geo.setAttribute(
        "position",
        new T.Float32BufferAttribute(
          new Float32Array(capacity * 3),
          3,
        ).setUsage(T.DynamicDrawUsage),
      );
      geo.setAttribute(
        "uv",
        new T.Float32BufferAttribute(
          new Float32Array(capacity * 2),
          2,
        ).setUsage(T.DynamicDrawUsage),
      );
      geo.setAttribute(
        "color",
        new T.Uint8BufferAttribute(
          new Uint8Array(capacity * 4).fill(255),
          4,
          true,
        ),
      );
      const triangles: number[] = [];
      writeTrailIndices(triangles, 0, 0, capacity);
      geo.setIndex(triangles);
      if (this.live.trailEnds[i]) geo.index!.setUsage(T.DynamicDrawUsage);
    } else {
      const source = this.track.shapes[i];
      // Three releases the GPU buffers of a disposed geometry, including
      // its attributes. Each live batch needs its own handles when another
      // batch expires or grows. The immutable CPU arrays can stay shared.
      if (source.index) geo.setIndex(new T.BufferAttribute(source.index.array, 1));
      for (const attr of ["position", "color", "uv"]) {
        const { array, itemSize, normalized } = source.getAttribute(attr);
        const animated = attr === "position" && source.morphAttributes.position;
        geo.setAttribute(attr, new T.BufferAttribute(animated ? array.slice() : array, itemSize, normalized));
      }
      if (this.track.layers[i].meshFresnel) {
        geo.computeVertexNormals();
        // Positions have already been mirrored in X. Restore the native
        // outward normal without reversing the mesh's authored winding.
        const normals = geo.getAttribute("normal");
        for (let n = 0; n < normals.count; n++)
          normals.setXYZ(n, -normals.getX(n), -normals.getY(n), -normals.getZ(n));
      }
    }
    const data = trail
      ? new T.InterleavedBuffer(new Float32Array(capacity * 40), 40)
      : new T.InstancedInterleavedBuffer(new Float32Array(capacity * 40), 40);
    data.setUsage(T.DynamicDrawUsage);
    for (let j = 0; j < 10; j++)
      geo.setAttribute(
        "p" + j,
        new T.InterleavedBufferAttribute(data, 4, j * 4),
      );
    const layer = this.track.layers[i];
    const original = this.track.materials[i];
    const material = this.hitOcclusion?.material(original) ?? original;
    const mesh = new T.Mesh(geo, material);
    mesh.name = layer.name;
    // Materials are shared across casts. Bind the viewing side per draw.
    if (material.uniforms.enemyPulse) mesh.onBeforeRender = () => {
      material.uniforms.enemyPulse.value = this.enemyTint;
      material.uniformsNeedUpdate = true;
    };
    // Veigar offsets the warning ring and orbit by +20. Anchor their shared
    // boundary at the formed cage's ground plane in both camera views.
    const warning = this.name === "event_horizon/warning" || this.name === "event_horizon/warning_red";
    if (warning && ["GroundRing", "Orbit", "SparklesTrail"].includes(layer.name)) mesh.position.y = -20;
    mesh.frustumCulled = false;
    mesh.renderOrder = orderOf(layer);
    // The gate draws both BirthSpit layers above the idle ball (native pass 999).
    if (this.name === "void_gate/spit") mesh.renderOrder += 1000 * 4096;
    let secondWarp: T.ShaderMaterial | undefined;
    if (layer.phases.warpsEarly && layer.phases.warpsLate) {
      secondWarp = material.clone();
      secondWarp.uniforms = {
        ...material.uniforms,
        backdrop: this.track.lateScreen,
        backdropEncoded: this.track.lateScreenEncoded,
      };
      secondWarp.transparent = true;
      secondWarp.userData.beforeLate = false;
      const late = new T.Mesh(geo, secondWarp);
      late.frustumCulled = false;
      late.renderOrder = orderOf(layer, false);
      mesh.add(late);
    }
    const boundMesh = this.name === "aurelionsol_q" && !!layer.meshFile;
    if (layer.quadType === 6 && layer.meshFile) {
      const shape = this.track.shapes[i];
      shape.computeBoundingBox();
      this.track.materials[i].uniforms.beamMeshZ.value.set(
        shape.boundingBox!.min.z,
        shape.boundingBox!.max.z,
      );
    }
    if (boundMesh || layer.quadType === 6)
      mesh.onBeforeRender = () => {
        const m = this.track.materials[i];
        m.uniforms.cable.value = this.cableStart ? 1 : 0;
        if (this.cableStart && this.cableEnd) {
          m.uniforms.cableStart.value.copy(this.cableStart);
          m.uniforms.cableEnd.value.copy(this.cableEnd);
        }
        m.uniforms.beamLength.value = this.beamLength;
        m.uniforms.channelMeshLength.value = boundMesh ? 350 : 0;
        m.uniformsNeedUpdate = true;
      };
    if (layer.palette?.animated) {
      this.animatePalette(mesh, i);
      for (const child of mesh.children) if (child instanceof T.Mesh) this.animatePalette(child, i);
    }
    this.bindHitMaterial(mesh);
    for (const child of mesh.children) if (child instanceof T.Mesh) this.bindHitMaterial(child);
    this.root.add(mesh);
    const batch = { mesh, data, capacity, secondWarp };
    this.batches.set(i, batch);
    return batch;
  }
  private bindHitMaterial(mesh: T.Mesh) {
    const occlusion = this.hitOcclusion;
    if (!occlusion) return;
    const previous = mesh.onBeforeRender;
    mesh.onBeforeRender = (...args) => {
      previous.apply(mesh, args);
      const material = args[4] as T.ShaderMaterial;
      material.uniforms.receiverSlot.value = occlusion.slots.get(this.hitReceiver!) ?? 0;
      material.uniformsNeedUpdate = true;
    };
  }
  private animatePalette(mesh: T.Mesh, layer: number) {
    const previous = mesh.onBeforeRender;
    mesh.onBeforeRender = (...args) => {
      previous.apply(mesh, args);
      const material = mesh.material as T.ShaderMaterial;
      const shift = this.paletteShifts[layer];
      if (shift) material.uniforms.paletteShift.value.fromArray(shift);
      material.uniformsNeedUpdate = true;
    };
  }
  private overlay(layer: number, particle: number, row: number) {
    const sources = this.sources;
    if (!sources?.length) return;
    const key = layer + "/" + particle;
    let group = this.overlays.get(key);
    if (group && group.sources !== sources) {
      group.meshes.forEach((m) => m.removeFromParent());
      group.material.dispose();
      this.overlays.delete(key);
      group = undefined;
    }
    if (!group) {
      const original = this.hitOcclusion?.material(this.track.materials[layer]) ?? this.track.materials[layer],
        material = original.clone();
      material.uniforms = { ...original.uniforms };
      material.vertexColors = false;
      material.vertexShader = skinVertex;
      if (this.name === "tidal_wave/haste" && this.track.layers[layer].name === "GhostImages1") {
        material.defines.SKIN_DRIFT = 1;
        material.uniforms.skinDrift = { value: new T.Vector3() };
      }
      if (this.name === "stasis/native/body") {
        material.defines.STASIS_SKIN = 1;
        material.uniforms.skinAnchor = { value: this.root.position };
      }
      const decodeUV = this.name === "stasis/native/body" || this.track.layers[layer].fixedAlphaUV || this.track.layers[layer].attachedMaterial;
      if (decodeUV) {
        material.defines.DECODE_SKIN_UV = 1;
        material.uniforms.skinUvTransform = { value: new T.Matrix3() };
      }
      for (let j = 0; j < 10; j++)
        material.uniforms["p" + j] = { value: new T.Vector4() };
      const hosts = sources.flatMap(source => {
        const slots = overlaySlots(this.track.layers[layer], source, material);
        return slots ? [slots] : [];
      });
      const meshes = hosts.map(({ source }) => {
        // The unlit tower and Sun Disc GLBs omit normals. Build the missing
        // channel once in bind pose; the attached shader skins it per frame.
        if (this.track.layers[layer].attachedFresnel && !source.geometry.hasAttribute("normal"))
          source.geometry.computeVertexNormals();
        const mesh =
          source instanceof T.SkinnedMesh
            ? new T.SkinnedMesh(source.geometry, material)
            : new T.Mesh(source.geometry, material);
        if (mesh instanceof T.SkinnedMesh) {
          const skinned = source as T.SkinnedMesh;
          mesh.bind(skinned.skeleton, skinned.bindMatrix);
          // The renderer recomputes bindMatrixInverse from this mode on every draw.
          mesh.bindMode = skinned.bindMode;
        }
        if (decodeUV) {
          // gltfpack stores the UV decode in each primitive's base-color texture transform.
          // Restore the source UVs before sampling the particle texture and mask.
          mesh.onBeforeRender = (_renderer, _scene, _camera, _geometry, _material, group) => {
            const slot = (group as { materialIndex?: number } | null)?.materialIndex ?? 0;
            const host = Array.isArray(source.material) ? source.material[slot] : source.material;
            const map = (host as T.MeshBasicMaterial | undefined)?.map;
            const transform: T.Matrix3 = material.uniforms.skinUvTransform.value;
            if (map) {
              if (map.matrixAutoUpdate) map.updateMatrix();
              transform.copy(map.matrix);
            } else transform.identity();
            material.uniformsNeedUpdate = true;
          };
        }
        mesh.matrixAutoUpdate = false;
        mesh.matrixWorldAutoUpdate = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = orderOf(this.track.layers[layer]);
        if (this.track.layers[layer].palette?.animated) this.animatePalette(mesh, layer);
        this.bindHitMaterial(mesh);
        this.root.add(mesh);
        return mesh;
      });
      group = { material, meshes, sources, hosts };
      this.overlays.set(key, group);
    }
    for (let j = 0; j < 10; j++)
      group.material.uniforms["p" + j].value.fromArray(
        this.rows,
        row + j * 4,
      );
    if (
      this.overlayTime !== undefined &&
      this.track.layers[layer].name === "Additive_Tent_Lines"
    )
      group.material.uniforms.p8.value.x +=
        0.1 * Math.max(0, this.overlayTime - 1);
    const drift = group.material.uniforms.skinDrift;
    if (drift) this.tidalDrift(drift.value, this.rows[row + 38], this.track.layers[layer].bind);
    group.meshes.forEach((mesh, j) => {
      const host = group.hosts[j], source = host.source;
      source.updateWorldMatrix(true, false);
      mesh.matrixWorld.copy(source.matrixWorld);
      mesh.visible = source.visible || host.showHidden;
      mesh.material = source.visible ? host.visible : host.hidden;
      if (mesh instanceof T.SkinnedMesh)
        mesh.bindMatrixInverse.copy(
          (source as T.SkinnedMesh).bindMatrixInverse,
        );
    });
    if (group.meshes.some((mesh) => mesh.visible)) {
      this.inputs |= inputMask(this.track.layers[layer], !!this.hitOcclusion, this.name);
      this.drawn++;
    }
  }
  // Nami_Base_P_buf / GhostImages1. The skin already follows the entire
  // host translation. Subtract the share left behind by each simulation step
  // after skinning, so an attached skeleton's inverse bind cannot cancel it.
  private tidalDrift(out: T.Vector3, birth: number, initial: number) {
    out.set(0, 0, 0);
    if (this.path.length < 2) return;
    const hz = this.track.liveHz;
    const later = this.axis.copy(this.root.position);
    for (let end = this.lastAge; end > birth + 1e-6;) {
      const start = Math.max(birth, (Math.ceil(end * hz - 1e-6) - 1) / hz);
      this.birthPose(start);
      // Linear bindWeight 0.5 -> 0 over particleLifetime 0.23 s.
      const weight = initial * Math.max(0, 1 - (end - birth) / 0.23);
      out.addScaledVector(later.sub(this.birthPosition), weight - 1);
      later.copy(this.birthPosition);
      end = start;
    }
  }
  private birthPose(age: number) {
    let hi = this.path.length - 1,
      lo = 0;
    while (lo < hi) {
      const mid = (hi + lo) >> 1;
      if (this.path[mid].age < age) lo = mid + 1;
      else hi = mid;
    }
    const b = this.path[lo],
      a = this.path[Math.max(0, lo - 1)];
    const t =
      b.age > a.age
        ? T.MathUtils.clamp((age - a.age) / (b.age - a.age), 0, 1)
        : 1;
    this.birthPosition.lerpVectors(a.position, b.position, t);
    this.birthRotation.slerpQuaternions(a.orientation, b.orientation, t);
    return T.MathUtils.lerp(a.distance, b.distance, t);
  }
  private localPoint(
    row: number,
    bind: number,
    moving: boolean,
    out: T.Vector3,
    offsetDelta: number,
  ) {
    const a = this.rows;
    out.set(a[row + 1], a[row + 2], a[row + 3]);
    if (this.streakCenter !== undefined) {
      const center = a[row + 6] * this.streakCenter;
      out.x += 125 - a[row + 14] * center;
      out.y -= a[row + 17] * center;
      out.z -= a[row + 20] * center;
    }
    if (offsetDelta) {
      const start = row / this.track.width * 3;
      out.x += this.birthPositions[start] * offsetDelta;
      out.y += this.birthPositions[start + 1] * offsetDelta;
      out.z += this.birthPositions[start + 2] * offsetDelta;
    }
    if (moving && bind < 1) {
      this.birthPose(a[row + 38]);
      this.birthPosition
        .sub(this.root.position)
        .applyQuaternion(this.rotationInverse)
        .divideScalar(this.root.scale.x);
      this.relativeRotation.multiplyQuaternions(
        this.rotationInverse,
        this.birthRotation,
      );
      this.blendedRotation.identity().slerp(this.relativeRotation, 1 - bind);
      out
        .applyQuaternion(this.blendedRotation)
        .addScaledVector(this.birthPosition, 1 - bind);
    }
    return out;
  }
  sample(
    age: number,
    quality: ParticleQuality,
    muted: ReadonlySet<string>,
    moving: boolean,
    cutoff = Infinity,
    preview = false,
  ) {
    const t = this.track;
    if (!this.knownPath && age < this.lastAge) {
      this.path = [];
      this.oldest = age;
    }
    const lastPose = this.path.at(-1);
    if (moving && !this.knownPath && lastPose?.age !== age) {
      this.path.push({
        age,
        distance: lastPose ? lastPose.distance + lastPose.position.distanceTo(this.root.position) : 0,
        position: this.root.position.clone(),
        orientation: this.root.quaternion.clone(),
      });
      while (this.path.length > 2 && this.path[1].age < age - 4)
        this.path.shift();
      if (this.lastAge < 0) this.oldest = age;
    }
    this.lastAge = age;
    this.rotationInverse.copy(this.root.quaternion).invert();
    this.cameraLocal
      .copy(this.viewDirection)
      .applyQuaternion(this.rotationInverse);
    this.drawn = 0;
    this.inputs = 0;
    const endTime = continuousEmission(this.name) ? Infinity : t.duration;
    this.live.advanceTo(Math.min(age, endTime));
    const point = new T.Vector3(),
      prev = new T.Vector3(),
      side = new T.Vector3(),
      previousSide = new T.Vector3();
    for (const group of this.overlays.values())
      for (const mesh of group.meshes) mesh.visible = false;
    const towerDisable = !preview && this.name === "medium_lightning/disabled";
    const recovered = towerDisable && age >= thunder.stun_duration;
    // Suction has its own +Z velocity. On a seek, birthPose can use the
    // first known receiver pose for older live points, even at rest.
    const trailFrom = this.oldest > 0.09 && this.name !== "stellar_convergence/suction" ? this.oldest : 0;
    for (let i = 0; i < t.layers.length; i++) {
      const layer = t.layers[i],
        trail = [4, 5].includes(layer.quadType);
      const pillar =
        this.fieldRadius !== undefined && this.name === "pillar_of_ice/pillar";
      let run = this.live;
      if (pillar) {
        const time = pillarLayerAge(layer.name, age, this.deathAge);
        if (time !== age) {
          const group = layer.name === "ice_pillar" ? "body" : "ground";
          if (!this.timedRuns.has(group)) this.timedRuns.set(group, t.createLive(this.seed));
          run = this.timedRuns.get(group)!;
          run.advanceTo(Math.min(time, t.duration));
        }
      }
      // Volibear R's 5.9 s EndFlash_A is authored for a six-second disable.
      // The card uses two seconds. Keep the other seven emitter clocks intact.
      if (towerDisable && layer.name === "EndFlash_A" && age >= thunder.stun_duration - 0.1) {
        let flash = this.timedRuns.get("endFlash");
        if (!flash) this.timedRuns.set("endFlash", flash = t.createLive(this.seed));
        flash.advanceTo(age + 6 - thunder.stun_duration);
        run = flash;
      }
      const { offsets, rows } = run;
      const start = offsets[i], end = offsets[i + 1];
      const hostTrail = t.hostDrivenWake && moving && trail;
      this.rows = rows;
      this.birthPositions = run.birthPositions;
      this.paletteShifts[i] = run.paletteShifts[i];
      this.streakCenter = t.streakCenters.get(i);
      const emissionEnd = recovered ? Math.min(cutoff, thunder.stun_duration) : cutoff;
      const hide =
        (recovered && (layer.name === "Temp_Avatar" || layer.name === "Darkening_B")) ||
        quality === "off" ||
        age > endTime ||
        muted.has(layer.name) ||
        (!preview && this.name === "sona/wave" && beamFilter.has(layer.name)) ||
        (quality === "low" && !!layer.distortion);
      const old = this.batches.get(i);
      if (old) old.mesh.visible = false;
      if (
        hide ||
        (this.onlyLayers && !this.onlyLayers.has(layer.name)) ||
        end === start ||
        (Number.isFinite(cutoff) && !this.lingerAtRest && layer.bind >= 1 && !trail && !this.name.startsWith("jayce/stance_"))
      )
        continue;
      if (layer.quadType === 11) {
        for (let p = start; p < end; p++)
          if (rows[p * t.width + 38] <= cutoff)
            this.overlay(i, p - start, p * t.width);
        continue;
      }
      const batch = this.batch(i, (end - start) * (trail ? 2 : 1), trail),
        geo = batch.mesh.geometry;
      const shape = t.shapes[i];
      const poses = shape.morphAttributes.position;
      if (poses) {
        const times: number[] = shape.userData.poseTimes;
        const seconds = age - rows[start * t.width + 38];
        const next = times.findIndex(time => time >= seconds);
        const hi = next < 0 ? times.length - 1 : next, lo = Math.max(0, hi - 1);
        const blend = T.MathUtils.clamp((seconds - times[lo]) / (times[hi] - times[lo] || 1), 0, 1);
        const dst = geo.getAttribute("position");
        const a = poses[lo].array, b = poses[hi].array;
        for (let j = 0; j < a.length; j++) dst.array[j] = a[j] + (b[j] - a[j]) * blend;
        dst.needsUpdate = true;
      }
      if (layer.worldAligned) batch.mesh.quaternion.copy(this.rotationInverse);
      if (this.name === stormsurge && layer.ray) {
        // The root fits the ground ring. Give the four aerial rays their own uniform scale.
        const battlefieldScale = preview ? phaseScales[this.name] : this.root.scale.y;
        batch.mesh.scale.setScalar(stormsurgeRayScale / battlefieldScale);
      }
      if (pillar)
        batch.mesh.scale.setScalar(
          pillarLayerScale(layer.name, this.fieldRadius!),
        );
      const offsetDelta = this.offsetDeltas[i] ?? 0;
      let sizeMultiplier = this.name === "jax/cas" ? 2 : 1;
      if (this.innerFraction !== undefined) {
        const inner = warningCenterReference(this.name, layer.name);
        if (inner) {
          const outer = inner === "solarFlareInner" ? "solarFlare" : "megaInferno";
          sizeMultiplier = this.innerFraction * sourceSize[outer].value / sourceSize[inner].value;
        }
      }
      const redVoid = this.enemyTint && this.name === "void_summoning";
      const redZap = this.enemyTint && this.name === stormsurge;
      const particleSize = (this.birthSizes[i] ?? 1) * sizeMultiplier;
      let count = 0;
      if (trail) {
        // Child systems share a material, but not a path. Keep their smoothing,
        // distance cutoff, tangents and triangle indices inside each source.
        const ends = run.trailEnds[i];
        const reverse = layer.trail?.smoothing !== 2;
        const from = moving && trailFrom > 0 ? Math.max(this.emissionFrom, trailFrom) : this.emissionFrom;
        let indexCount = 0;
        for (let strip = 0; strip < (ends?.length ?? 1); strip++) {
          let start = ends && strip ? ends[strip - 1] : offsets[i];
          let end = ends?.[strip] ?? offsets[i + 1];
          while (start < end && rows[start * t.width + 38] < from) start++;
          while (end > start && rows[(end - 1) * t.width + 38] > emissionEnd) end--;
          if (end - start < 2) continue;
          const stride = quality === "low" && !hostTrail && end - start > 8 ? 2 : 1;
          const base = count;
          let distance = 0;
          for (let j = 0; j < end - start; j += stride) {
            const row = (reverse ? end - 1 - j : start + j) * t.width;
            const born = rows[row + 38];
            this.localPoint(row, 0, moving, point, offsetDelta);
            const smoothing = layer.trail?.smoothing ?? 0;
            if (smoothing && count > base && j + stride < end - start) {
              const center = reverse ? end - 1 - j : start + j;
              point.set(0, 0, 0);
              const first = Math.max(start, center - 3),
                last = Math.min(end - 1, center + 3);
              for (let k = first; k <= last; k++)
                point.add(this.localPoint(k * t.width, 0, moving, this.axis, offsetDelta));
              point.divideScalar(last - first + 1);
            }
            if (count > base) distance += prev.distanceTo(point);
            if (layer.trail && layer.trail.cutoff > 0 && distance >= layer.trail.cutoff) break;
            side.set(-rows[row + 12], -rows[row + 15], -rows[row + 18]);
            let odometer = rows[row + 39];
            if (moving) {
              const travelled = this.birthPose(born);
              // Convert the actual battle path back to native texture-tiling units.
              if (hostTrail) odometer = travelled / this.root.scale.x;
              side
                .applyQuaternion(this.birthRotation)
                .applyQuaternion(this.rotationInverse);
            }
            if (layer.quadType === 4) {
              const other =
                j + stride < end - start
                  ? reverse
                    ? end - 1 - j - stride
                    : start + j + stride
                  : Math.max(
                      start,
                      Math.min(
                        end - 1,
                        reverse ? end - 1 - j + stride : start + j - stride,
                      ),
                    );
              if (hostTrail && count > base) this.axis.subVectors(point, prev);
              else this.localPoint(other * t.width, 0, moving, this.axis, offsetDelta).sub(point);
              if (this.axis.lengthSq() > 0.000001) {
                side.crossVectors(this.axis, this.cameraLocal).normalize();
                if (count > base && side.dot(previousSide) < 0) side.negate();
                if (hostTrail && count > base && !side.lengthSq()) side.copy(previousSide);
              } else if (hostTrail && count > base) {
                side.copy(previousSide);
              }
            }
            this.axis.copy(side);
            if (smoothing && count > base) side.add(previousSide).normalize();
            previousSide.copy(this.axis);
            prev.copy(point);
            const tile = layer.trail?.tiling.constant ?? [1, 0],
              width = rows[row + 4] * particleSize;
            const u = t.hostDrivenWake && tile[0] <= 0 ? 0 :
              (layer.trail?.mode === 1 && odometer >= 0 ? odometer : distance) /
              (tile[0] || 1);
            const v = tile[1] > 0 ? width / tile[1] : Math.abs(tile[1]) || 1;
            for (let edge = 0; edge < 2; edge++) {
              const sign = edge ? -1 : 1;
              geo.attributes.position.setXYZ(
                count,
                point.x + side.x * width * sign,
                point.y + side.y * width * sign,
                point.z + side.z * width * sign,
              );
              geo.attributes.uv.setXY(count, u, 0.5 - (sign * v) / 2);
              batch.data.array.set(rows.subarray(row, row + 38), count++ * 40);
            }
          }
          if (count - base < 4) {
            count = base;
            continue;
          }
          if (ends) indexCount = writeTrailIndices(geo.index!.array, indexCount, base, count);
        }
        if (ends) {
          geo.index!.needsUpdate = true;
        } else indexCount = Math.max(0, (count / 2 - 1) * 6);
        geo.setDrawRange(0, indexCount);
        geo.attributes.position.needsUpdate = true;
        geo.attributes.uv.needsUpdate = true;
      } else {
        const stride = quality === "low" && end - start > 8 ? 2 : 1;
        for (let j = start; j < end; j += stride) {
          const row = j * t.width, born = rows[row + 38];
          if (born < this.emissionFrom || born > emissionEnd) continue;
          this.localPoint(row, this.name === "sivir/shield" ? 1 : layer.bind, moving, point, offsetDelta);
          batch.data.array.set(rows.subarray(row, row + 38), count * 40);
          const offset = count++ * 40;
          // Only touch the submitted instance. Opposing spells share materials
          // and textures, and the simulation's RGBA must survive a replay seek.
          const draw = batch.data.array;
          if (redVoid) {
            // Retain some of the native violet in the enemy field.
            const red = rows[row + 7], blue = rows[row + 9];
            draw[offset + 7] = red * .35 + blue * .65;
            draw[offset + 8] = rows[row + 8] * .72;
            draw[offset + 9] = blue * .35 + red * .18;
          } else if (redZap) {
            draw[offset + 7] = rows[row + 9];
            draw[offset + 8] = rows[row + 8] * .28;
            draw[offset + 9] = rows[row + 7] * .42;
          }
          batch.data.array[offset + 1] = point.x;
          batch.data.array[offset + 2] = point.y;
          batch.data.array[offset + 3] = point.z;
          // Unbound meshes keep their birth axes as the attachment turns.
          if (moving && layer.bind === 0 && layer.birthOrientation && !layer.cameraFacingMesh) {
            for (let c = 0; c < 3; c++) {
              const at = row + 12 + c;
              this.axis.set(rows[at], rows[at + 3], rows[at + 6]).applyQuaternion(this.blendedRotation);
              batch.data.array[offset + 12 + c] = this.axis.x;
              batch.data.array[offset + 15 + c] = this.axis.y;
              batch.data.array[offset + 18 + c] = this.axis.z;
            }
          }
          if (particleSize !== 1) {
            for (let axis = 4; axis < 7; axis++)
              batch.data.array[offset + axis] *= particleSize;
          }
          // The shared glow mesh has a 0.5 birth length on blue and 0.34 on red.
          // Match the red length in particle-local space before the animated socket rotates.
          if (this.name === "baron/blue_ranged_glow" && layer.name === "HitBubble")
            batch.data.array[offset + 6] *= .34 / .5;
          if (this.deathAge !== undefined)
            batch.data.array[offset + 10] *= Math.max(
              0,
              1 - this.deathAge / 0.8,
            );
        }
        (geo as T.InstancedBufferGeometry).instanceCount = count;
      }
      batch.mesh.visible = trail ? count >= 4 : count > 0;
      if (batch.mesh.visible) {
        this.inputs |= inputMask(layer, !!this.hitOcclusion, this.name);
        batch.data.clearUpdateRanges();
        batch.data.addUpdateRange(0, count * 40);
        batch.data.needsUpdate = true;
        this.drawn += trail ? count / 2 : count;
      }
    }
  }
  dispose() {
    this.root.removeFromParent();
    for (const group of this.overlays.values()) group.material.dispose();
    this.overlays.clear();
    for (const batch of this.batches.values()) {
      batch.mesh.geometry.dispose();
      batch.secondWarp?.dispose();
    }
    this.batches.clear();
    this.path = [];
  }
}

// Snapshot terrain alone for projectors and early distortion, opaque scene depth
// for soft particles, and the scene with its under-layers for late distortion.
export class ParticleBackdrop {
  private targets = new Map<number, T.WebGLRenderTarget>();
  private canvasColor?: T.FramebufferTexture;
  constructor(private library: ParticleLibrary) {}
  capture(
    renderer: T.WebGLRenderer,
    scene: T.Scene,
    camera: T.Camera,
    effects: T.Object3D,
    needs: number,
    characters: readonly T.Object3D[] = [],
    hitReceivers?: ReadonlyMap<number, T.Object3D | undefined>,
  ) {
    const lib = this.library;
    lib.hasScreen.value = 0;
    if (hitReceivers && !hitReceivers.size && lib.hitOcclusion.slots.size) lib.hitOcclusion.idle();
    if (!needs && !hitReceivers?.size) return;
    const size = renderer.getDrawingBufferSize(lib.size.value);
    const view = camera as T.OrthographicCamera | T.PerspectiveCamera;
    lib.cameraRange.value.set(view.near, view.far);
    camera.updateMatrixWorld();
    lib.unproject.value.multiplyMatrices(
      camera.matrixWorld,
      camera.projectionMatrixInverse,
    );
    const previous = renderer.getRenderTarget();
    const hidden: T.Object3D[] = [];
    const hide = (o: T.Object3D) => {
      if (o.visible) {
        hidden.push(o);
        o.visible = false;
      }
    };
    const restore = () => {
      for (const o of hidden) o.visible = true;
      hidden.length = 0;
    };
    const capture = (key: number) => {
      let target = this.targets.get(key);
      if (!target) {
        target = new T.WebGLRenderTarget(size.x, size.y, {
          colorSpace: T.SRGBColorSpace,
        });
        if (key !== lateColorInput)
          target.depthTexture = new T.DepthTexture(
            size.x,
            size.y,
            T.UnsignedIntType,
          );
        this.targets.set(key, target);
      }
      target.setSize(size.x, size.y);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      return target;
    };
    try {
      if (needs & terrainInput) {
        hide(effects);
        characters.forEach(hide);
        const terrain = capture(terrainInput);
        lib.terrainDepth.value = terrain.depthTexture;
        lib.earlyScreen.value = terrain.texture;
        restore();
      }
      if (needs & sceneDepthInput) {
        effects.traverse((o) => {
          if (
            (o instanceof T.Mesh || o instanceof T.Sprite) &&
            (!o.material.depthWrite || o.material.defines?.SOFT_DEPTH)
          )
            hide(o);
        });
        lib.sceneDepth.value = capture(sceneDepthInput).depthTexture;
        restore();
      }
      lib.hasScreen.value = 1;
      if (hitReceivers?.size) lib.hitOcclusion.capture(renderer, scene, camera, effects, hitReceivers, size);
      if (needs & lateColorInput) {
        effects.traverse((o) => {
          if ((o instanceof T.Mesh || o instanceof T.Sprite) && !o.material.userData.beforeLate) hide(o);
        });
        if (previous) {
          lib.screen.value = capture(lateColorInput).texture;
          lib.screenEncoded.value = 0;
        } else {
          // The canvas blends particles in output space. A separate linear
          // render target changes the rune brightness even at zero displacement.
          if (this.canvasColor?.image.width !== size.x || this.canvasColor?.image.height !== size.y) {
            this.canvasColor?.dispose();
            this.canvasColor = new T.FramebufferTexture(size.x, size.y);
            this.canvasColor.minFilter = this.canvasColor.magFilter = T.LinearFilter;
          }
          renderer.setRenderTarget(null);
          renderer.render(scene, camera);
          renderer.copyFramebufferToTexture(this.canvasColor);
          lib.screen.value = this.canvasColor;
          lib.screenEncoded.value = Number(renderer.outputColorSpace === T.SRGBColorSpace);
        }
      }
    } finally {
      restore();
      renderer.setRenderTarget(previous);
    }
  }
  dispose() {
    this.canvasColor?.dispose();
    for (const target of this.targets.values()) target.dispose();
    this.targets.clear();
  }
}
