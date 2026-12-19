import {
  AdditiveAnimationBlendMode,
  AnimationClip,
  AnimationMixer,
  VectorKeyframeTrack,
  RepeatWrapping,
  SRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  TextureLoader,
  type Object3D,
  type Texture,
} from "three";

// Aatrox_ULT.anm is a constant additive pose on the Ult mask. Blade1 has
// an identity delta. The remaining four authored offsets extend the sword.
const bladePose = new AnimationClip("Aatrox_ULT", 1, [
  -10.051034, -13.876918, -15.022853, -21.965450,
].map((offset, i) => new VectorKeyframeTrack(
  "Weapon_Blade" + (i + 2) + ".position", [0], [offset, 0, 0],
)), AdditiveAnimationBlendMode);

export function applyWorldEnderBlade(mixer: AnimationMixer) {
  return mixer.clipAction(bladePose).play();
}

export async function loadPassiveSwordMask() {
  const mask = await new TextureLoader().loadAsync("/play/media/models/aatrox-materials/aatrox_base_p_sword_mask.png");
  mask.flipY = false;
  mask.wrapS = mask.wrapT = RepeatWrapping;
  return mask;
}

// Sword_inst -> 0xdbac9a0a, permutation 10 (additive, no dissolve).
export function passiveSwordMaterial(root: Object3D, mask: Texture, clone: boolean) {
  const clock = { value: 0 }, intensity = { value: 0 };
  const owned = new Set<MeshBasicMaterial>();
  root.traverse(mesh => {
    if (!(mesh instanceof Mesh) || !(mesh.material instanceof MeshBasicMaterial) || mesh.material.name !== "Sword") return;
    const material = clone ? mesh.material.clone() : mesh.material;
    if (clone) owned.add(material);
    mesh.material = material;
    material.customProgramCacheKey = () => "aatrox-passive-sword";
    material.onBeforeCompile = shader => {
      shader.uniforms.swordMask = { value: mask };
      shader.uniforms.swordTime = clock;
      shader.uniforms.swordIntensity = intensity;
      shader.fragmentShader = "uniform sampler2D swordMask; uniform float swordTime, swordIntensity;\n" +
        shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
          float flow = texture2D(swordMask, vMapUv).r * texture2D(swordMask, vMapUv - vec2(0.0, swordTime)).g;
          vec3 color = sRGBTransferOETF(diffuseColor).rgb + vec3(1.0, 0.3019608, 0.02745098) * flow * swordIntensity;
          diffuseColor.rgb = sRGBTransferEOTF(vec4(clamp(color, 0.0, 1.0), 1.0)).rgb;`);
    };
  });
  let wasReady = false, release = -Infinity;
  return {
    update(seconds: number, ready: boolean) {
      if (seconds < clock.value) release = -Infinity;
      else if (wasReady && !ready) release = seconds;
      clock.value = seconds;
      wasReady = ready;
      intensity.value = 0.75 * (ready ? 1 : Math.max(0, 1 - (seconds - release) / 0.2));
    },
    dispose() { for (const material of owned) material.dispose(); },
  };
}

// ULT_out submesh event ends at event frame 11 at 32 Hz.
export const worldEnderWingHideTime = 11 / 32;
export function isWorldEnderExit(clip: string) {
  return clip === "ULT_out" || clip === "ULT_out_to_passive_idle";
}

// Skin0 Wing_inst and Aatrox_VFXBase_inst. Masks use the same UV transform as
// the native diffuse texture, including gltfpack's quantized UV correction.
export async function loadWorldEnderMaps() {
  const names = ["aatrox_base_r_body_mask", "gradient_test_01", "aatrox_base_r_wing_mask", "aatrox_base_r_mat_gradient"];
  const loader = new TextureLoader();
  const loaded = await Promise.allSettled(names.map((name) =>
    loader.loadAsync("/play/media/models/aatrox-materials/" + name + ".png")));
  const maps: Texture[] = [];
  for (const result of loaded) {
    if (result.status === "fulfilled") {
      result.value.flipY = false;
      if (maps.length === 2) result.value.wrapS = result.value.wrapT = RepeatWrapping;
      if (maps.length === 1) result.value.colorSpace = SRGBColorSpace;
      maps.push(result.value);
    }
  }
  const failure = loaded.find((result) => result.status === "rejected");
  if (failure) {
    for (const map of maps) map.dispose();
    throw failure.reason;
  }
  return maps;
}

export function worldEnderMaterial(root: Object3D, maps: Texture[], clone: boolean) {
  const time = { value: 0 }, bias = { value: -1 };
  const active = { value: true };
  const owned = new Set<MeshBasicMaterial>();
  root.traverse((mesh) => {
    if (!(mesh instanceof Mesh) || !(mesh.material instanceof MeshBasicMaterial)) return;
    const wing = mesh.material.name === "Wings";
    if (!wing && !["Body", "Shoulder"].includes(mesh.material.name)) return;
    const material = clone ? mesh.material.clone() : mesh.material;
    if (clone) owned.add(material);
    if (wing) {
      material.transparent = true;
      material.depthWrite = false;
    }
    mesh.material = material;
    material.customProgramCacheKey = () => wing ? "aatrox-r-wing" : "aatrox-r-body";
    material.onBeforeCompile = (shader) => {
      shader.uniforms.rTime = time;
      shader.uniforms.rActive = active;
      shader.uniforms.rBias = bias;
      shader.uniforms.rMask = { value: maps[wing ? 2 : 0] };
      shader.uniforms.rGradient = { value: maps[wing ? 3 : 1] };
      shader.fragmentShader = "uniform bool rActive; uniform float rTime, rBias; uniform sampler2D rMask, rGradient;\n" +
        shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
          if (rActive) {
          vec4 mask = texture2D(rMask, vMapUv);
          ${wing ? `
          // Wing_inst (0xa20e9b12) binds Scrolling_ColorDodge_Masked
          // (0xdbac9a0a), DX11 pixel permutation 26.
          float dissolve = smoothstep(0.0, 0.5, 1.0 - clamp(mask.b + rBias, 0.0, 1.0));
          if (dissolve <= 0.0) discard;
          diffuseColor.a *= pow(dissolve, 0.001);
          float blend = dissolve * dissolve;
          vec3 edge = texture2D(rGradient, vec2(blend, 0.1)).rgb;
          float flow = mask.r * 0.94 * texture2D(rMask, vMapUv - vec2(0.5 * rTime)).g;
          // The native pass adds the encoded orange tint to the sampled color
          // bytes. Three has already decoded the GLB diffuse texture to linear.
          vec3 base = sRGBTransferOETF(diffuseColor).rgb;
          vec3 albedo = base + vec3(1.0, 0.2509804, 0.0) * flow;
          vec3 color = mix(edge, albedo, blend);
          // SV_Target contains surface color. The separate bloom target is
          // input to a later screen pass, not light to add back into the albedo.
          diffuseColor.rgb = sRGBTransferEOTF(vec4(clamp(color, 0.0, 1.0), 1.0)).rgb;
          ` : `
          // Aatrox_VFXBase, DX11 pixel permutation 9, living R pose.
          float dissolve = smoothstep(0.0, 0.15, 1.0 - clamp(mask.g - 0.2, 0.0, 1.0));
          float blend = sqrt(dissolve);
          float pulse = clamp(mask.r * (sin(5.0 * rTime) * 0.4 + 0.3), 0.0, 1.0);
          vec3 albedo = mix(diffuseColor.rgb, min(diffuseColor.rgb / (1.0 - pulse), vec3(1.0)), pulse);
          vec3 edge = texture2D(rGradient, vec2(blend, 0.1)).rgb;
          diffuseColor.rgb = mix(edge, albedo, blend) * (1.0 + 10.0 * (1.0 - blend));
          `} }`);
    };
  });
  return {
    setActive(value: boolean) { active.value = value; },
    update(seconds: number, left = Infinity, sceneSeconds = seconds) {
      time.value = sceneSeconds;
      // Skin0 drives Dissolve_Bias from +1 to -1 over two seconds. Most
      // of the blue mask crosses the shader threshold in the first half second.
      const entry = 1 - Math.min(2, Math.max(0, seconds));
      // AatroxRFX lasts 0.6 s beyond the form and starts turning off 1 s early.
      const fold = Math.min(1, Math.max(0, 0.4 - left));
      bias.value = Math.max(entry, 2 * fold - 1);
    },
    dispose() { for (const material of owned) material.dispose(); },
  };
}
