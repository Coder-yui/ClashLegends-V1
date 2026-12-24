// Model-only views need an inspectable GLB for structures whose body is a VFX layer.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { prepareLive } from "../../web/src/generated/ltk-particles.js";

const isPillar = process.argv[2] === "pillar_of_ice";
const system = isPillar ? "pillar_of_ice/pillar" : "demacian_standard/flag";
const media = new URL("../../web/public/media/vfx/", import.meta.url);
const index = JSON.parse(
  readFileSync(
    new URL("../../web/src/battle-effect-assets.json", import.meta.url),
  ),
);
const bytes = gunzipSync(
  readFileSync(new URL(index.systems[system].file, media)),
);
const h = JSON.parse(bytes.subarray(12, 12 + bytes.readUInt32LE(8)));
const layer = h.layers.find(
  (l) => l.name === (isPillar ? "ice_pillar" : "flag"),
);
const run = prepareLive(h.definition, [layer], h)(79);
const body = { mesh: layer.meshFile, texture: layer.textureFile };
if (isPillar) {
  body.clips = {};
  for (const [name, start, end] of [
    ["Rise", 0, 0.36],
    ["Idle", 0.36, 0.36],
    ["Death", 5.625, 6.425],
  ]) {
    const keys = (body.clips[name] = []);
    const steps = Math.ceil((end - start) * h.liveHz);
    for (let i = 0; i <= steps; i++) {
      const t = Math.min(end, start + i / h.liveHz);
      run.advanceTo(t);
      if (run.offsets[1]) {
        // Mesh axes occupy p3.xyz, (p3.w,p4.xy), (p4.zw,p5.x) in the particle shader.
        const basis = Array.from(run.rows.subarray(12, 21));
        body.basis ??= basis;
        if (basis.some((value, j) => Math.abs(value - body.basis[j]) > 1e-5))
          throw Error("Animated ice_pillar orientation requires a rotation track");
      }
      keys.push([
        t - start,
        ...(run.offsets[1] ? run.rows.slice(1, 4) : [0, -340, 0]),
      ]);
    }
  }
} else {
  run.advanceTo(2);
  body.ribbon = Array.from({ length: run.offsets[1] }, (_, i) =>
    Array.from(run.rows.slice(i * h.width, i * h.width + 5)),
  ).sort((a, b) => b[0] - a[0]);
}
process.stdout.write(JSON.stringify(body));
