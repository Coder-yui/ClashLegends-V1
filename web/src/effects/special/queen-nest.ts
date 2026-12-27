import { MathUtils } from "three";
import type { Unit } from "../../battle/frame";
import { ticksPerSecond } from "../../battle/time";
import { BodyGlyphs } from "./body-glyphs";

export const nestSignSeconds = { "queen_nest/sleep": 2.5, "queen_nest/anger": .9 };
export const nestSignLayers = { "queen_nest/sleep": ["Z 1", "Z 2", "Z 3"], "queen_nest/anger": ["愤怒"] };
const sleepPeriod = nestSignSeconds["queen_nest/sleep"] * ticksPerSecond;
const angerDuration = nestSignSeconds["queen_nest/anger"] * ticksPerSecond;

export function nestSign(u: Unit, tick: number) {
  const ready = u.readyTick ?? 0;
  if (tick < ready || u.activity === "Deploying") return;
  if (!u.alternateForm) return "queen_nest/sleep";
  // The cast step stays in the snapshot after the short form change cue expires.
  if (u.castStart >= ready && tick >= u.castStart && tick < u.castStart + angerDuration)
    return "queen_nest/anger";
}

type Sign = NonNullable<ReturnType<typeof nestSign>>;

// Project signs above the tunnel, independent of the spawned queen and of camera side.
export class QueenNestSigns extends BodyGlyphs {
  system: Sign = "queen_nest/sleep";
  start = 0;

  constructor() {
    super(4, `
      float stroke(vec2 pos, vec2 a, vec2 b) {
        vec2 v = b - a;
        return length(pos - a - v * clamp(dot(pos - a, v) / dot(v, v), 0., 1.));
      }
      vec4 glyph() {
        vec2 q = mat2(.985, -.174, .174, .985) * p;
        if (slot < 3) {
          vec2 edge = vec2(.46, .55);
          float d = min(stroke(q, -edge, edge), stroke(vec2(q.x,abs(q.y)), vec2(-edge.x,edge.y), edge));
          vec3 ink = mix(vec3(.74,.49,1.), vec3(1.,.95,1.), q.y * .5 + .5);
          return vec4(mix(vec3(.16,.045,.27), ink, coverage(d - .155)), coverage(d - .25));
        }
        // Four curved strokes with rounded ends and a hollow centre.
        vec2 v = vec2(.76) - abs(q);
        float arc = abs(length(v) - .61);
        float d = min(v.x,v.y) < 0. ? length(vec2(min(v.x,v.y), max(v.x,v.y) - .61)) : arc;
        vec3 ink = mix(vec3(.32,.016,.12), vec3(1.,.15,.055), coverage(d - .133));
        return vec4(mix(ink, vec3(1.,.88,.55), coverage(d - .05)), coverage(d - .195));
      }`);
  }

  sample(system: Sign, start: number, tick: number, muted?: ReadonlySet<string>) {
    this.start = start;
    this.system = system;
    this.centers.array.fill(0);
    this.opacity.array.fill(0);
    if (system === "queen_nest/sleep") {
      for (let i = 0; i < 3; i++) {
        if (muted?.has(nestSignLayers[system][i])) continue;
        // Stagger the first births before looping each letter independently.
        const age = tick - start - i * sleepPeriod / 3;
        if (age < 0) continue;
        const t = (age % sleepPeriod) / sleepPeriod;
        const alpha = MathUtils.smoothstep(t, 0, .1) * (1 - MathUtils.smoothstep(t, .65, 1));
        this.set(i, 6 + 36 * t, 46 + 48 * t, 0, 15 * (.25 + .9 * t), alpha);
      }
    } else if (!muted?.has(nestSignLayers[system][0])) {
      const t = (tick - this.start) / angerDuration;
      const pop = 1 - .36 * Math.exp(-4 * t) * Math.cos(4 * Math.PI * t);
      this.set(3, 23, 61 + 13 * t, 0, 20 * pop, 1 - MathUtils.smoothstep(t, .68, 1));
    }
    return this.update();
  }
}
