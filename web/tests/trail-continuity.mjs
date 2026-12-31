// Exercise the published definitions and the same simulation used by the browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { prepareLive } from "../src/generated/ltk-particles.js";
import catalog from "../src/battle-effect-assets.json" with { type: "json" };

let systems = 0, layers = 0, segments = 0;
const inactive = [];
// Independent native scroll rates. A constant offset could also pass a
// continuity check, so verify both phases modulo one on actual wrap frames.
function checkPhase(name, layer, rows, start, end, time, id) {
  const suction = name === "stellar_convergence/suction";
  const pan = suction ? (layer.name === "DarkTrailFlat" ? -0.8 : -1.2) * time : 0;
  const speed = suction ? 1 : layer.name === "Trail" ? -0.1 : -0.5;
  for (let k = start; k < end; k++) {
    const row = k * 40, age = time - rows[row + 38];
    const delta = rows[row + 24] - (pan + speed * age);
    assert(Math.abs(delta - Math.round(delta)) < 1e-5, id + " primary phase");
    if (suction) {
      const second = rows[row + 31] - (pan + 0.5 * age);
      assert(Math.abs(second - Math.round(second)) < 1e-5, id + " secondary phase");
    }
  }
}

for (const [name, asset] of Object.entries(catalog.systems)) {
  const data = gunzipSync(readFileSync(new URL("../public/media/vfx/" + asset.file, import.meta.url)));
  const h = JSON.parse(data.subarray(12, 12 + data.readUInt32LE(8)));
  const trails = h.layers.flatMap((l, i) => [4, 5].includes(l.quadType) ? [i] : []);
  if (!trails.length) continue;
  systems++;
  layers += trails.length;
  // Sett's two swipe trails emit by speed. Supply synthetic travel only in
  // this fixture so they can produce adjacent knots without an animated rig.
  const motion = name === "sett/anim_w_max_swipe" || name === "sett/anim_w_min_swipe"
    ? { ...h, missileSpeed: 100 } : h;
  const makeLive = prepareLive(h.definition, h.layers, motion, asset.sizeLayers);
  const live = makeLive(345);
  if (name === "status/move_slow") {
    const stopped = makeLive(345);
    const newest = column => stopped.rows[(stopped.offsets[1]-1)*h.width + column];
    stopped.advanceTo(2);
    stopped.advanceTo(3, 2);
    assert.equal(newest(38), 2, "last birth stayed on the final active frame");
    assert(Math.abs(newest(10) - .666) < .005, "native SeparateLingerColor after one second");
    live.advanceTo(3);
    assert.equal(live.rows[(live.offsets[1]-1)*h.width+38], 3, "stopping one wearer affected another");
    stopped.advanceTo(4, 2);
    assert(stopped.offsets[1] < 2, "expired wake still forms a strip");
    stopped.advanceTo(3);
    assert.equal(newest(38), 3, "seek to active loop after decay");
  }
  const seen = new Set(), multi = new Set();
  for (let frame = 0; frame <= Math.ceil(h.liveHz * h.duration); frame++) {
    live.advanceTo(frame / h.liveHz);
    const { rows, offsets, trailEnds } = live;
    for (const i of trails) {
      const l = h.layers[i], id = name + "/" + l.name + " #" + i + " frame " + frame;
      let start = offsets[i];
      const ends = trailEnds[i] ?? [offsets[i + 1]];
      if ((name === "stellar_convergence/suction" || name.endsWith("minionsiege/bolt")) &&
          [12, 28, 52, 58, 86, 90].includes(frame))
        checkPhase(name, l, rows, start, offsets[i + 1], frame / h.liveHz, id);
      if (ends.length > 1) multi.add(i);
      for (const end of ends) {
        assert(end >= start && end <= offsets[i + 1], id);
        for (let k = start + 1; k < end; k++) {
          const b = k * h.width, a = b - h.width;
          assert(rows[a + 38] < rows[b + 38] ||
            (rows[a + 38] === rows[b + 38] && rows[a] < rows[b]), id + " birth order");
          for (const channel of [0, 1]) {
            if (channel && !l.multFile) continue;
            const mode = (channel ? l.multUv : l.uv).addressMode;
            if (mode !== 0 && mode !== 1) continue;
            const uv = channel ? 31 : 24;
            for (let c = uv; c <= uv + 1; c++)
              assert(Math.abs(rows[a + c] - rows[b + c]) <= (mode + 1) / 2 + 1e-5, id + " UV " + c);
          }
          segments++;
          seen.add(i);
        }
        start = end;
      }
      assert.equal(start, offsets[i + 1], id);
    }
  }
  for (const i of trails) if (!seen.has(i)) inactive.push(name + "/" + h.layers[i].name);
  if (name.startsWith("stellar_convergence/core")) assert.equal(multi.size, 3, name);
}
console.log({ systems, layers, segments, inactive });
assert.deepEqual(inactive, []);
