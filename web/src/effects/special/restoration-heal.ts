import { BodyGlyphs } from "./body-glyphs";

function particleNoise(seed: number) {
  let bits = Math.imul(seed ^ (seed >>> 16), 0x21f0aaad);
  bits = Math.imul(bits ^ (bits >>> 15), 0x735a2d97);
  return ((bits ^ (bits >>> 15)) >>> 0) / 0x100000000;
}

export const restorationSystem = "heal/restoration";
export const restorationDuration = 0.8;

// Distinct XZ origins and end heights in an 80-unit reference body.
const paths = [
  { x: -14, z: 6, from: 10, to: 58, size: 4.3 },
  { x: 4, z: -16, from: 15, to: 74, size: 4.6 },
  { x: 12, z: 10, from: 7, to: 42, size: 4.5 },
];
const delays = [.015, .145, .30];
const lifetimes = [.55, .60, .50];
const smooth = (v: number) => { const t = Math.max(0, Math.min(1, v)); return t * t * (3 - 2 * t); };

export class RestorationHeal extends BodyGlyphs {
  private first = 0;
  private order = 1;
  constructor() {
    super(4, `
      vec4 glyph() {
        if (slot == 0) {
          vec2 d = p * vec2(2.2, 1.7);
          return vec4(.18, .97, .42, exp2(-2.3 * dot(d,d)) * (1. - smoothstep(.85, 1., length(p))));
        }
        vec2 d = abs(p);
        float edge = max(max(d.x,d.y) - .85, min(d.x,d.y) - .272);
        return vec4(.55, 1., .66, coverage(edge));
      }`);
  }
  begin(id: number, start: number, seat: number) {
    const seed = Math.imul(id, 65537) + start;
    this.first = Math.floor(3 * particleNoise(seed));
    this.order = particleNoise(seed + 1) < .5 ? 1 : 2;
    this.root.rotation.y = 2 * Math.PI * particleNoise(seed + 2) + seat * Math.PI;
  }
  sample(seconds: number) {
    const t = seconds / restorationDuration;
    this.set(0, 0, 9 + 34 * t, 0, 37, .48 * smooth(t / .15) * smooth((.98 - t) / .53));
    for (let i = 0; i < paths.length; i++) {
      const path = paths[(this.first + i * this.order) % paths.length];
      const age = Math.max(0, Math.min(1, (seconds - delays[i]) / lifetimes[i]));
      const rise = age * (1.4 - .4 * age);
      const spread = 1 + .25 * rise;
      this.set(i + 1, path.x * spread, path.from + (path.to - path.from) * rise,
        path.z * spread, path.size / .85, smooth(age / .12) * smooth((1 - age) / .38));
    }
    return this.update();
  }
}
