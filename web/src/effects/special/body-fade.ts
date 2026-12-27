import { Color, Vector4 } from "three";
import { flowMaxOpacity, flowMinOpacity } from "../../battle/status-effects";

// The model and any attached skin sample the same posed world position.
// Using rest height keeps the currents stable as the limbs fold or extend.
export function bodyFadeUniforms(hitColor = { value: new Color() }, hitStrength = { value: 0 }) {
  return {
    hitColor,
    hitStrength,
    bodyOpacity: { value: 1 },
    flowOrigin: { value: new Vector4() },
    flowPhase: { value: -1 },
  };
}
export type BodyFade = ReturnType<typeof bodyFadeUniforms>;

export const flowVertex = /* glsl */ `
uniform vec4 flowOrigin;
varying vec3 flowPoint;
void locateFlow(vec3 posed) {
  flowPoint = ((modelMatrix * vec4(posed, 1.)).xyz - flowOrigin.xyz) * flowOrigin.w;
}
`;

export const flowFragment = /* glsl */ `
uniform float bodyOpacity, flowPhase;
varying vec3 flowPoint;

// Opacity and a narrow, soft crest. All harmonics meet at the loop boundary.
vec2 bodyFlow() {
  if (flowPhase < 0.) return vec2(bodyOpacity, 0.);
  vec3 p = flowPoint;
  float t = 6.2831853 * flowPhase;
  float drift = .62*sin(5.*p.x + 2.8*p.z + t)
              + .34*sin(8.*p.z - 2.5*p.y - t);
  float wave = 7.4*(p.y + .38*p.x - .44*p.z) + drift - t;
  float veil = smoothstep(-1., .91, sin(wave) + .16*sin(2.*wave + 3.*p.x));
  float crest = smoothstep(.69, 1., cos(wave - .32));
  return vec2(mix(${flowMinOpacity}, ${flowMaxOpacity}, veil), crest);
}
vec3 bodySheen(vec3 color, float crest) {
  if (flowPhase < 0.) return color;
  vec3 normal = normalize(cross(dFdx(flowPoint), dFdy(flowPoint)));
  float edge = 1. - smoothstep(.05, .68, abs((mat3(viewMatrix) * normal).z));
  vec3 sheen = vec3(.22, .75, .96);
  return mix(color, sheen, .09 + .26*edge + .32*crest) + sheen * (.11*edge + .22*crest);
}
`;
