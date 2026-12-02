import {
  Color,
  DoubleSide,
  Group,
  MathUtils,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
} from "three";

// The reference tombstone wrapper specifies two horizontal layers and three vertical plumes.
const fragmentShader = `
varying vec2 fogUV;
uniform vec3 fogColor, innerColor;
uniform float clock, visibility, disperse, density, shape, seed;
float random_value(vec2 point) {
    return fract(sin(dot(point, vec2(127.1, 311.7))) * 43758.5453);
}

float value_noise(vec2 point) {
    vec2 cell = floor(point);
    vec2 fraction = fract(point);
    fraction = fraction * fraction * (3.0 - 2.0 * fraction);
    float a = random_value(cell);
    float b = random_value(cell + vec2(1.0, 0.0));
    float c = random_value(cell + vec2(0.0, 1.0));
    float d = random_value(cell + vec2(1.0, 1.0));
    return mix(mix(a, b, fraction.x), mix(c, d, fraction.x), fraction.y);
}

float fog_noise(vec2 point) {
    float result = 0.0;
    float amplitude = 0.55;
    for (int octave = 0; octave < 4; octave++) {
        result += value_noise(point) * amplitude;
        point = point * 2.03 + vec2(4.2, 1.7);
        amplitude *= 0.48;
    }
    return result;
}

void main() {
    vec2 centered = fogUV * 2.0 - vec2(1.0);
    float ground_mask = 1.0 - smoothstep(0.50, 1.0, length(centered * vec2(1.0, 0.88)));
    float vertical_sides = 1.0 - smoothstep(0.42, 1.0, abs(centered.x));
    float vertical_bottom = smoothstep(-1.08, -0.55, centered.y);
    float vertical_top = 1.0 - smoothstep(0.28, 1.0, centered.y);
    float vertical_mask = vertical_sides * vertical_bottom * vertical_top;
    float shape_mask = mix(ground_mask, vertical_mask, shape);

    vec2 drift = vec2(clock * (0.045 + shape * 0.035), -clock * (0.09 + shape * 0.08));
    vec2 noise_uv = fogUV * mix(vec2(3.0), vec2(3.6, 2.5), shape) + drift + seed;
    float broad_noise = fog_noise(noise_uv);
    float fine_noise = value_noise(noise_uv * 3.7 - drift * 1.8);
    float tendrils = smoothstep(0.20, 0.82, broad_noise + fine_noise * 0.20);
    float solid_core = mix(0.76, 0.34, shape);
    float alpha = shape_mask * (solid_core + tendrils * mix(0.28, 0.56, shape));
    alpha *= density * visibility * (1.0 - disperse * 0.20);

    vec3 color = mix(fogColor, innerColor, broad_noise * 0.48 + fine_noise * 0.10);
    color = mix(color, vec3(0.025, 0.040, 0.045), disperse * 0.34);
    color += vec3(0.008, 0.018, 0.020) * tendrils;
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.96));
    #include <colorspace_fragment>
}
`;

export function tombstoneFog() {
  const root = new Group();
  // The GLB root uses a 0.004 model scale inside the authored fog wrapper.
  root.scale.setScalar(1 / 0.004);
  root.position.y = -0.0778 / 0.004;
  const clock = { value: 0 },
    visibility = { value: 0 },
    disperse = { value: 0 };
  const layers = [
    {
      size: [2.24, 2.24],
      at: [0, 0.032, 0],
      yaw: 0,
      ground: true,
      density: 1.18,
      color: [0.002, 0.003, 0.008],
      inner: [0.012, 0.042, 0.052],
    },
    {
      size: [1.84, 1.84],
      at: [0.08, 0.046, -0.04],
      yaw: 0.62,
      ground: true,
      density: 0.78,
      color: [0.004, 0.005, 0.012],
      inner: [0.018, 0.06, 0.07],
    },
    ...[
      { size: [1.72, 1.42], at: [0, 0.52, 0.18], yaw: 0.58 },
      { size: [1.72, 1.42], at: [-0.05, 0.49, -0.08], yaw: -0.72 },
      { size: [1.18, 1.78], at: [0.03, 0.68, 0.08], yaw: -0.18 },
    ].map((layer) => ({
      ...layer,
      ground: false,
      density: 0.78,
      color: [0.002, 0.003, 0.008],
      inner: [0.014, 0.045, 0.055],
    })),
  ].map((layer, index) => {
    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      toneMapped: false,
      vertexShader:
        "varying vec2 fogUV; void main(){fogUV = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);}",
      fragmentShader,
      uniforms: {
        clock,
        visibility,
        disperse,
        density: { value: layer.density },
        shape: { value: layer.ground ? 0 : 1 },
        seed: { value: index * 2.173 + 0.41 },
        fogColor: { value: new Color().fromArray(layer.color) },
        innerColor: { value: new Color().fromArray(layer.inner) },
      },
    });
    const mesh = new Mesh(
      new PlaneGeometry(layer.size[0], layer.size[1]),
      material,
    );
    mesh.position.fromArray(layer.at);
    mesh.rotation.order = "YXZ";
    mesh.rotation.set(layer.ground ? -Math.PI / 2 : 0, layer.yaw, 0);
    root.add(mesh);
    return mesh;
  });
  return {
    root,
    update(age: number, death: number, show: boolean) {
      root.visible = show && death < 1;
      clock.value = age;
      disperse.value = Math.min(1, Math.max(0, death));
      visibility.value =
        MathUtils.smoothstep(age, 0, 0.42) *
        (1 - MathUtils.smoothstep(disperse.value, 0.12, 1));
      for (const mesh of layers)
        mesh.scale.set(
          1 + disperse.value * 0.34,
          1 + disperse.value * (mesh.rotation.x ? 0.34 : 0.12),
          1,
        );
    },
    dispose() {
      for (const mesh of layers) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      root.removeFromParent();
    },
  };
}
