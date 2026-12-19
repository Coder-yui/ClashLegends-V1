import { BufferGeometry, Float32BufferAttribute, Points, ShaderMaterial, Vector4 } from "three";

export function frostFlakes(unitId: number, seconds: { value: number }) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute([
    -0.31, 0.03, 0.07,  0.27, 0.42, 0.13,  -0.10, 0.71, 0.18,
     0.12, 0.21, 0.23,  0.35, 0.88, 0.04,
  ], 3));
  geometry.setAttribute("sizeRatio", new Float32BufferAttribute([0.78, 0.60, 0.78, 1, 0.60], 1));
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { seconds, bodyScale: { value: 1 }, pixelScale: { value: 1 },
      seed: { value: (unitId * 0.61803399) % 1 }, viewportHeight: { value: 1 } },
    vertexShader: `
      attribute float sizeRatio;
      uniform float seconds, seed, viewportHeight, bodyScale, pixelScale;
      varying float visibility, angle, diameter;
      void main() {
        float cycle = fract(position.y + seed + seconds * (0.52 + position.z));
        float phase = 6.28318 * (position.y + seed + cycle);
        float x = position.x + 0.09 * sin(phase);
        vec4 view = modelViewMatrix * vec4(0., 1.12 - cycle * 1.04, 0., 1.);
        float height = length(modelViewMatrix[1].xyz);
        view.xyz += vec3(x, 0., position.z) * height;
        gl_Position = projectionMatrix * view;
        float bodyPixels = 0.5 * viewportHeight * projectionMatrix[1][1] * height / gl_Position.w;
        // The original largest flake was on the track at z = 0.23, sized in framebuffer pixels.
        // Apply the battle pixel limits before zooming the inspection camera.
        float originalDiameter = clamp(bodyPixels / bodyScale * (0.092 + 0.23 * 0.20), 2.5 * pixelScale, 16. * pixelScale);
        diameter = originalDiameter * bodyScale * sizeRatio;
        gl_PointSize = diameter;
        visibility = smoothstep(0., 0.17, cycle) * (1. - smoothstep(0.70, 1., cycle));
        angle = phase * 0.32;
      }`,
    fragmentShader: `
      varying float visibility, angle, diameter;
      float segmentDistance(vec2 p, vec2 a, vec2 b) {
        vec2 along = b - a;
        return length(p - a - along * clamp(dot(p - a, along) / dot(along, along), 0., 1.));
      }
      void main() {
        vec2 p = gl_PointCoord * 2. - 1.;
        float direction = mod(atan(p.y, p.x + 0.00001) + angle + 0.523599, 1.047198) - 0.523599;
        vec2 arm = length(p) * vec2(cos(direction), abs(sin(direction)));
        // Leave air between the six spokes. At small sizes extra forks fill the gaps.
        float d = segmentDistance(arm, vec2(0.), vec2(0.90, 0.));
        if (diameter >= 11.) {
          float fork = segmentDistance(arm, vec2(0.36, 0.), vec2(0.65, 0.29));
          d = min(d, fork + 0.012);
        }
        float width = max(0.057, 1.05 / diameter);
        float aa = max(fwidth(d) * 0.5, 0.008);
        float coverage = 1. - smoothstep(width - aa, width + aa, d);
        if (coverage < 0.015) discard;
        gl_FragColor = vec4(mix(vec3(0.59, 0.85, 0.98), vec3(0.96, 0.99, 1.), arm.x),
                            visibility * coverage);
      }`,
  });
  const flakes = new Points(geometry, material);
  flakes.frustumCulled = false;
  const viewport = new Vector4();
  flakes.onBeforeRender = renderer => {
    material.uniforms.viewportHeight.value = renderer.getCurrentViewport(viewport).w;
  };
  return flakes;
}
