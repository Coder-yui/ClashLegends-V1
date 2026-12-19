// Check each muzzle variant against its own published Skin0 data. These are
// visual travel distances, not spell ranges or recovered client cutoffs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { prepareLive } from "../src/generated/ltk-particles.js";
import { jinxMinigunCast, jinxParticleScale } from "../src/effects/bindings/jinx-effects.ts";
import assets from "../src/battle-effect-assets.json" with { type: "json" };

const variants = [
  // system suffix, Skin0 suffix, axial speed, particle life, tracers per cast
  ["close", "PointBlank", 1200, 0.08, 2],
  ["short", "Short", 1400, 0.10, 2],
  ["medium", "Medium", 1450, 0.14, 3],
  ["long", "Long", 1680, 0.17, 2],
];
const system = suffix => "jinx/bullet_cast_" + suffix;
const scale = jinxParticleScale;
const results = variants.map(([suffix, native, speed, life, count]) => {
  const name = system(suffix);
  const { file } = assets.systems[name];
  const bytes = gunzipSync(readFileSync(new URL("../public/media/vfx/" + file, import.meta.url)));
  const h = JSON.parse(bytes.subarray(12, 12 + bytes.readUInt32LE(8)));
  assert.ok(h.definition.name.endsWith("/Jinx_Base_Q_Minigun_Cas_" + native));
  assert.equal(h.liveHz, 120);
  assert.deepEqual(h.layers.map(l => l.name), ["Muzzle_Flash", "Flash", "bullet", "bullet_Shell"]);
  assert.deepEqual(h.layers.map(l => l.bind), [1, 0, Number(native === "Long"), 0]);
  const create = prepareLive(h.definition, h.layers, h);
  const distances = [];
  for (let seed = 79; seed < 335; seed++) {
    const live = create(seed);
    const last = new Map();
    // Independent of muzzle motion. Particle slots can be reused, so use serial IDs.
    for (let frame = 0; frame <= h.liveHz / 2; frame++) {
      live.advanceTo(frame / h.liveHz);
      for (let j = live.offsets[2]; j < live.offsets[3]; j++) {
        const i = j * h.width;
        last.set(live.rows[i], -live.rows[i + 3] * scale);
      }
    }
    assert.equal(last.size, count, name + " seed " + seed);
    distances.push(...last.values());
  }
  const mean = distances.reduce((a, b) => a + b, 0) / distances.length;
  const nominal = speed * 1.75 * life * scale;
  assert.equal(jinxMinigunCast(mean), name);
  assert.equal(jinxMinigunCast(nominal), name);
  return { native, nominal, n: distances.length, min: Math.min(...distances), mean, max: Math.max(...distances) };
});
console.table(results);

// Existing project policy. Exact midpoint ties go to the shorter cast.
for (const [i, d] of [82.60, 120.05, 171.01].entries()) {
  assert.equal(jinxMinigunCast(d - 0.01), system(variants[i][0]));
  assert.equal(jinxMinigunCast(d), system(variants[i][0]));
  assert.equal(jinxMinigunCast(d + 0.01), system(variants[i + 1][0]));
}
