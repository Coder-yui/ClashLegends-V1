import { BodyGlyphs } from "./body-glyphs";

// The last Transform_Impact particle dies at 0.60 s. Everything after it is
// a game-owned status visual, sampled from the same cast clock even on seek.
export const impactSeconds = .6;
export const regenerationSystem = "status/void_regeneration";
const trail = 16;
const sparks = 4;
const tau = 2 * Math.PI;

export class VoidRegeneration extends BodyGlyphs {
  constructor() {
    super(2 * trail + sparks, `
      vec4 glyph() {
        float glow = exp2(-5.5 * dot(p,p));
        if (slot < ${2 * trail} && slot % ${trail} != 0)
          return vec4(.68, .27, 1., glow);
        float diamond = coverage(dot(abs(p), vec2(1.9, 1.15)) - .86);
        return vec4(mix(vec3(.59, .23, 1.), vec3(.95, .84, 1.), diamond),
                    max(diamond, .83 * glow));
      }`);
  }

  // Local lengths are fractions of the live model height. The two lights
  // orbit in world space, independently of the fish's attack and turn.
  sample(age: number, duration: number, height: number) {
    const t = age - impactSeconds;
    const fade = t < 0 ? 0 : Math.max(0, Math.min(1, .25 + t / .12, (duration - age) / .16));
    this.root.scale.setScalar(height);
    if (!fade) {
      this.root.visible = false;
      this.drawn = 0;
      return 0;
    }
    const angle = tau * t / 1.6;
    for (let i = 0; i < trail; i++) {
      const tail = i / trail, a = angle - 1.62 * tail;
      const x = .52 * Math.cos(a), z = .52 * Math.sin(a);
      const y = .16 * Math.cos(a + .55);
      const size = i ? .132 - .066 * tail : .155;
      const alpha = fade * (1 - tail) * (i ? .85 : 1);
      this.set(i, x, y, z, size, alpha);
      this.set(i + trail, -x, -y, -z, size, alpha);
    }
    for (let i = 0; i < sparks; i++) {
      const rise = (t / 1.1 + i / sparks) % 1;
      const a = i * tau / sparks + .85 * rise;
      this.set(2 * trail + i, .42 * Math.cos(a), rise - .43, .42 * Math.sin(a),
        .083, fade * Math.sin(Math.PI * rise));
    }
    return this.update();
  }
}
