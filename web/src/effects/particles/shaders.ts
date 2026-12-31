import { hitOcclusionShader } from "./hit-occlusion";
import { flowVertex, flowFragment } from "../special/body-fade";

export const vertex = /* glsl */ `
attribute vec4 p0,p1,p2,p3,p4,p5,p6,p7,p8,p9;
#ifdef BARD_WARP_RADIUS
varying vec2 bardWarpScale;
#endif
uniform vec4 flags, uvInfo, uv2Info;
uniform vec2 cells,cells2;
uniform float reach,pivot,beamLength,directed,channelMeshLength;
uniform vec2 beamMeshZ;
uniform vec3 beamStart,beamEnd,cableStart,cableEnd;uniform float cable;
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
   vec3 side=cross(eye-start,delta);float t=position.y+0.5;
   if(dot(side,side)<1e-12) { gl_Position=vec4(2.,2.,2.,1.);return; }
   side=normalize(side);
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
   // A camera quad has two sized axes. Rotate those axes together, or
   // every long spark gets stretched vertically regardless of its spin.
   vec2 sized=corner*size.xy;
   vec2 off=vec2(c*sized.x-s*sized.y,s*sized.x+c*sized.y);
   if(directed>.5){
     vec2 v=(mat3(modelViewMatrix)*axes[1]).xy;
     vec2 up=length(v)>.0001?normalize(v):vec2(0.,1.);
     off=vec2(up.y,-up.x)*sized.x+up*sized.y;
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
 // MakerTrench strips are already reconstructed in local space from
 // their birth poses. Project the finished ribbon onto the lane once.
 vec3 world=(modelMatrix*vec4(position,1.)).xyz;
 world.y=1.8;
 gl_Position=projectParticle(viewMatrix*vec4(world,1.));
#endif
#ifdef DECAL
 decalCenter=(modelMatrix*vec4(center,1.)).xyz;
 float ca=cos(p2.w),sa=sin(p2.w);
 vec2 rightXZ=modelMatrix[0].xz,forwardXZ=modelMatrix[2].xz;
 // A horizontal +Y missile pitches local Z straight up. The projector
 // inherits the full position but its footprint keeps yaw and X/Z size.
 float zSize=length(modelMatrix[2].xyz);
 if(length(forwardXZ)<.0001*zSize && length(rightXZ)>.00001)
   forwardXZ=normalize(vec2(-rightXZ.y,rightXZ.x))*zSize;
 mat2 footprint=mat2(rightXZ,forwardXZ);
 decalAxes=vec4(footprint*vec2(-ca,sa)*size.x,footprint*vec2(sa,ca)*size.z);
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

 // distortion_mesh_vs takes position and UV, with colour from the particle.
 #ifdef QUAD_DISTORTION
   tint=vec4(p1.w,p2.xyz)*(flags.z>.5 ? vec4(1.) : color);
 #else
   tint=vec4(p1.w,p2.xyz)*color;
 #endif
 lookup=vec2(p8.w,p9.x); erosion=p9.y;
}
`;
export const skinVertex =
  vertex
    .slice(0, vertex.indexOf("void main()"))
    .replace("attribute vec4 p0", "uniform vec4 p0") +
  `
#include <common>
#include <skinning_pars_vertex>
#ifdef NATIVE_REFLECTION
 uniform vec3 reflectionParams;
 varying float reflected;
#endif
#ifdef CUBE_REFLECTION
 varying vec3 cubeDirection;
#endif
#ifdef BODY_FADE
 ${flowVertex}
#endif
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
 #ifdef BODY_FADE
   locateFlow(transformed);
 #endif
 nativeScale=length(modelMatrix[0].xyz);
 vec4 mv=modelViewMatrix*vec4(transformed,1.);
 #ifdef SKIN_DRIFT
   mv.xyz+=mat3(viewMatrix)*skinDrift;
 #endif
 #ifdef ATTACHED_FRESNEL
   #include <beginnormal_vertex>
   #include <skinnormal_vertex>
   vec3 eye=isOrthographic?vec3(0.,0.,1.):normalize(-mv.xyz);
   vec3 viewNormal=normalize(normalMatrix*objectNormal);
   float facing=clamp(dot(viewNormal,eye),0.,1.);
   rimColor=sphereRim.rgb*(1.-pow(facing,sphereRim.w));
   #ifdef NATIVE_REFLECTION
     reflected=mix(reflectionParams.y,reflectionParams.z,1.-pow(facing,reflectionParams.x));
   #endif
   #ifdef CUBE_REFLECTION
     // Undo the view and the model importer's X reflection once, after skinning.
     cubeDirection=(reflect(-eye,viewNormal)*mat3(viewMatrix))*vec3(-1.,1.,1.);
   #endif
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
 #ifdef SKIN_TRANSITION
   at=skinUV;
 #else
   at=sampleUV(skinUV,uvInfo,p5.y,p5.zw,p6.xy);
 #endif
 at2=sampleUV(skinUV,uv2Info,p7.x,p7.yz,vec2(p7.w,p8.x));
 tint=vec4(p1.w,p2.xyz);lookup=vec2(p8.w,p9.x);erosion=p9.y;
}`;
export const fragment = /* glsl */ `
#include <packing>
#ifdef BODY_FADE
 uniform vec3 hitColor;
 uniform float hitStrength;
 ${flowFragment}
#endif
#ifdef PULSE_COLOR
 uniform bool enemyPulse;
#endif
uniform sampler2D image,map2,ramp,mask,normalMap,backdrop;
#ifdef SKIN_TRANSITION
 uniform vec2 transition;
#endif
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
#ifdef NATIVE_REFLECTION
uniform vec3 reflectionTint;
varying float reflected;
#endif
#ifdef CUBE_REFLECTION
uniform samplerCube reflectionMap;
varying vec3 cubeDirection;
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
 vec4 lifetimeColor=vec4(1.);
#ifdef SKIN_TRANSITION
 // These host overlays carry the timing curve in RGB. The blue override
 // has zero texture alpha, so derive coverage from the transition mask.
 float level=texture2D(ramp,vec2(transition.x,.5)).r;
 float noise=texture2D(map2,uv).r;
 float width=transition.y;
 v.a=smoothstep(noise-width,noise+width,mix(-width,1.+width,level));
#else
 v*=c;
 if(has.y>.5)lifetimeColor=texture2D(ramp,clamp(has.x>.5?frameUV.zw+at2*cells2:lookup,0.,1.));
 v*=lifetimeColor;
 if(has.x>.5)v*=sampleCell(map2,at2,cells2,frameUV.zw,address.y,beam);
#endif
 #ifdef ATTACHED_FRESNEL
 // SkinnedMesh/Particle adds the cube and the rim with texture alpha,
 // independent of tint alpha. Preserve negative direct terms until saturation.
 rim=rimColor;
 #ifdef NATIVE_REFLECTION
   vec3 env=vec3(1.);
   #ifdef CUBE_REFLECTION
     env=textureCube(reflectionMap,cubeDirection).rgb;
   #endif
   rim+=env*reflected*mix(vec3(1.),reflectionTint,reflected);
 #endif
 rim*=attachedTextureAlpha*lifetimeColor.a;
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
 #if !defined(QUAD_DISTORTION) && !defined(WALL_GROUND_GLOW)
 if(v.a<=alphaRef)discard;
 #endif
 if(blendMode==3.)v.a=1.;
#ifdef WARP
 {
   if(hasBackdrop<.5)discard;
   vec4 normal=sampleCell(normalMap,at,cells,frameUV.xy,address.x,beam);
   #ifdef QUAD_DISTORTION
   // distortion_ps and distortion_mesh_ps mask with normal alpha and the lifetime ramp.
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
 v.rgb=sRGBTransferEOTF(v).rgb;
 #ifdef BODY_FADE
   vec2 current=bodyFlow();
   v.rgb=bodySheen(mix(v.rgb,hitColor,hitStrength),current.y);
   v.a*=current.x;
 #endif
 v=linearToOutputTexel(v);
#endif
 gl_FragColor=v;
}
`;
