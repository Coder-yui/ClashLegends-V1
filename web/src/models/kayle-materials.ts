import {
  LinearFilter, Mesh, RepeatWrapping, SRGBColorSpace, TextureLoader, type Material, type Object3D,
} from "three";
import { ticksPerSecond } from "../battle/time";

export async function loadKayleMaps() {
  const loader = new TextureLoader();
  const images = await Promise.allSettled(["fire_tile", "wing_rage_gradient"].map(name =>
    loader.loadAsync("/play/media/models/kayle-materials/kayle_base_" + name + ".png")));
  const [fire, gradient] = images;
  if (fire.status === "rejected" || gradient.status === "rejected") {
    for (const image of images) if (image.status === "fulfilled") image.value.dispose();
    throw Error("正义天使翅膀材质加载失败");
  }
  fire.value.flipY = gradient.value.flipY = false;
  fire.value.colorSpace = gradient.value.colorSpace = SRGBColorSpace;
  fire.value.wrapS = fire.value.wrapT = RepeatWrapping;
  gradient.value.minFilter = LinearFilter;
  gradient.value.generateMipmaps = false;
  return [fire.value, gradient.value] as const;
}

// Skin0 Rage_Blend has independent 0.5 s on/off transitions. Dying during
// the rising edge fades from the current amount. Reconstruct either edge on seek.
export function enrageBlend(tick: number, span?: [number, number], death = Infinity) {
  if (!span) return 0;
  const stop = Math.min(span[1], death), duration = ticksPerSecond / 2;
  const reached = Math.min(1, (Math.min(tick, stop) - span[0]) / duration);
  return Math.max(0, reached - Math.max(0, tick - stop) / duration);
}

// Skin0 Kayle_Base_Death_Wings_Avatar_Dissolve replaces the diffuse map
// of these three slots with the fully transparent Kayle_Base_Z_Empty32.
const dissolveLayers: Record<string, string> = {
  wings_up: "Override", wings_mid: "Override1", wings_bot: "Override2",
};

export function enrageWings(root: Object3D, [fire, gradient]: Awaited<ReturnType<typeof loadKayleMaps>>) {
  const clock = { value: 0 }, strength = { value: 0 };
  const owned = new Map<Material, string>();
  root.traverse(mesh => {
    if (!(mesh instanceof Mesh) || Array.isArray(mesh.material)) return;
    const slot = mesh.material.userData.nativeSubmesh ?? mesh.material.name;
    const layer = dissolveLayers[slot];
    if (!layer) return;
    const material: Material = mesh.material = mesh.material.clone();
    owned.set(material, layer);
    material.customProgramCacheKey = () => "kayle-enrage";
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, {
        rageFire: { value: fire }, rageGradient: { value: gradient }, rageTime: clock, rageBlend: strength,
      });
      // Use the diffuse UV after the packer's texture transform, once.
      // Retain the project's bounded colour mix and the original feather mask.
      shader.fragmentShader = "uniform sampler2D rageFire, rageGradient; uniform float rageTime, rageBlend;\n" +
        shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
          if (rageBlend > 0.) {
            float flame = texture2D(rageFire, vMapUv * 2. + rageTime * vec2(-.4, .25)).r;
            float value = dot(diffuseColor.rgb, vec3(.2126, .7152, .0722));
            float u = clamp(.85 - value * .45 - flame * .25, .05, .95);
            vec3 rage = texture2D(rageGradient, vec2(u, .5)).rgb;
            diffuseColor.rgb = mix(diffuseColor.rgb, rage * (1. + flame * .3),
              diffuseColor.a * rageBlend * (.65 + flame * .35));
          }`);
    };
  });
  return {
    update(tick: number, span?: [number, number], death?: number) {
      strength.value = enrageBlend(tick, span, death);
      clock.value = tick / ticksPerSecond;
    },
    // Keep the skinned meshes available to the eroding overlays. Hold the
    // replacement until the frame 103 hide, even after the last particle.
    dissolve(active: boolean, muted?: ReadonlySet<string>) {
      for (const [material, layer] of owned) material.visible = !active || !!muted?.has(layer);
    },
    dispose() { for (const material of owned.keys()) material.dispose(); },
  };
}
