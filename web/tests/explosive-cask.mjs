// Measure source vertex alpha through the actual particle shader, including Tar.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function probe(
  T,
  ParticleActor,
  ParticleLibrary,
  ParticleBackdrop,
  previewFloor,
  part,
) {
  const renderer = new T.WebGLRenderer({ antialias: true });
  renderer.setSize(420, 320);
  const name = "explosive_cask/" + part;
  const library = new ParticleLibrary(),
    backdrop = new ParticleBackdrop(library);
  const track = await library.load(name),
    actor = new ParticleActor(name, track);
  const scene = new T.Scene(),
    camera = new T.OrthographicCamera(-4.4625, 4.4625, 3.4, -3.4, 0.05, 200);
  camera.position.set(0, 13, 9.5);
  camera.lookAt(0, 0, 0);
  const floor = previewFloor(0, 15);
  floor.material.colorWrite = true;
  floor.material.color.setRGB(0.3, 0.45, 0.29, T.SRGBColorSpace);
  scene.add(floor, actor.root);
  actor.root.scale.setScalar(0.3 / 40);
  actor.root.position.y = 0.06;
  if (part === "flight") {
    // Use two host speeds so a nominal missile speed cannot pass as live travel.
    for (const [system, expected] of [
      [name, ["Trail_Boost", "Trail_Glow"]],
      ["mega_inferno_bomb/missile", ["TraiHelix", "TraiHelix1", "TrailCenter_Bright", "TrailCenter_Dark", "TrailCenter_Bright1"]],
      ["jinx/rocket", ["ORA_TRAILYUS"]],
      ["jinx/bullet", ["Trail_Darkness"]],
      ["jayce/bullet", ["Trail", "SmokeTrail"]],
      ["graves/missile", ["Trail4", "Trail5"]],
      ["kayle/native/sword", ["Trail"]],
      ["lulu/pix", ["Ribbon_", "Trail_Glow"]],
      ["turret/red_bolt", ["trail1"]],
      ["turret/blue_bolt", ["trail2", "trail3", "trail4", "trail5", "trail6"]],
    ]) {
      const missile = await library.load(system);
      for (const quality of ["high", "low"]) {
        const shot = new ParticleActor(system, missile);
        // Keep the test path inside the tower and shotgun trails’ 1000-unit cutoff.
        const scale = system.startsWith("turret/") || system === "graves/missile" ? 0.6 : 0.3;
        // The shotgun’s short Trail4 has already expired by half a second.
        const end = system === "graves/missile" ? 0.3 : 0.5;
        shot.root.scale.setScalar(scale);
        const travel = t => 700 * Math.min(t, 0.2) + 1100 * Math.max(0, Math.min(t, end) - 0.2);
        const seen = new Set();
        for (let frame = 0; frame < 45; frame++) {
          const age = frame / 60;
          shot.root.position.z = travel(age);
          shot.sample(age, quality, new Set(), true, age >= end ? end : Infinity);
          for (const [i, batch] of shot.batches) {
            const layer = missile.layers[i];
            if (!layer.trail || !batch.mesh.visible) continue;
            const geo = batch.mesh.geometry, knots = geo.drawRange.count / 6 + 1;
            // Depth sorting must use the current strip, including after
            // its storage has grown and the leading knots have expired.
            const bounds = new T.Box3();
            for (let j = 0; j < geo.drawRange.count; j++)
              bounds.expandByPoint(new T.Vector3().fromBufferAttribute(geo.attributes.position, geo.index.getX(j)));
            if (!geo.boundingSphere || !bounds.getCenter(new T.Vector3()).equals(geo.boundingSphere.center))
              throw Error(system + "/" + layer.name + " stale sorting centre at " + age);
            const run = shot.live;
            const births = new Map();
            for (let j = run.offsets[i]; j < run.offsets[i + 1]; j++)
              if (run.rows[j * 40 + 38] <= (age >= end ? end : Infinity))
                births.set(run.rows[j * 40], run.rows[j * 40 + 38]);
            if (knots !== births.size) throw Error(system + "/" + layer.name + " age " + age + " drew " + knots + " of " + births.size + " knots");
            let previous, lastCenter, walked = 0;
            for (let knot = 0; knot < knots; knot++) {
              const born = births.get(batch.data.array[knot * 80]);
              const u = geo.attributes.uv.getX(knot * 2);
              const tile = layer.trail.tiling.constant[0];
              let distance = travel(born) / scale;
              if (layer.trail.mode !== 1) {
                const position = geo.attributes.position;
                const center = new T.Vector3().fromBufferAttribute(position, knot * 2)
                  .lerp(new T.Vector3().fromBufferAttribute(position, knot * 2 + 1), 0.5);
                if (lastCenter) walked += center.distanceTo(lastCenter);
                lastCenter = center;
                distance = walked;
              }
              const expectedU = tile > 0 ? distance / tile : 0;
              if (born === undefined || Math.abs(u - expectedU) > 1e-4 ||
                  (previous !== undefined && (layer.trail.smoothing === 2 ? born < previous : born > previous)))
                throw Error(system + "/" + layer.name + " age " + age + " U " + u + " expected " + expectedU);
              previous = born;
            }
            if (age > end) seen.add(layer.name);
          }
        }
        if (expected.some(layer => !seen.has(layer))) throw Error(system + " missing impact tail");
        shot.dispose();
      }
    }
  }
  const gl = renderer.getContext();
  function draw(view = camera) {
    backdrop.capture(renderer, scene, view, actor.root, actor.inputs);
    renderer.render(scene, view);
    const pixels = new Uint8Array(420 * 320 * 4);
    gl.readPixels(0, 0, 420, 320, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  }
  const pictures = {};
  const liquidColors = {};
  if (part === "native_end") {
    for (const frame of [6, 18, 42, 84, 114, 162, 240]) {
      actor.sample(frame / 120, "high", new Set(), false);
      const pixels = draw();
      if (frame === 18 || frame === 42) {
        const rgb = [[], [], []];
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] - pixels[i + 1] <= 16 || pixels[i + 2] - pixels[i + 1] <= 8) continue;
          for (let c = 0; c < 3; c++) rgb[c].push(pixels[i + c]);
        }
        liquidColors[frame] = rgb.map(values => values.sort((a,b) => a-b)[Math.floor(values.length / 2)]);
      }
      pictures[frame] = renderer.domElement.toDataURL().split(",")[1];
    }
  }
  let liquidRadius;
  if (part === "native_end") {
    // Orthographic top view at 2.5 source units per pixel. Measure the outer
    // liquid body before the delayed stain takes over, excluding airborne debris.
    const unit = 2.5 * actor.root.scale.x;
    const top = new T.OrthographicCamera(-210 * unit, 210 * unit, 160 * unit, -160 * unit, 0.05, 200);
    top.up.set(0, 0, -1);
    top.position.set(0, 13, 0);
    top.lookAt(0, 0, 0);
    actor.onlyLayers = new Set(["Pool", "PoolDark", "Flame_Shockwave", "fireRing", "Ring_", "mesh"]);
    actor.sample(0.35, "high", new Set(), false);
    const pixels = draw(top);
    const radii = [];
    for (let degree = 0; degree < 360; degree += 2) {
      const angle = degree * Math.PI / 180;
      let edge = 0;
      for (let r = 1; r < 156; r++) {
        const x = Math.round(209.5 + r * Math.cos(angle));
        const y = Math.round(159.5 + r * Math.sin(angle));
        const offset = (420 * y + x) * 4;
        if ([0, 1, 2].some(c => Math.abs(pixels[offset + c] - pixels[c]) >= 16))
          edge = r * 2.5;
      }
      radii.push(edge);
    }
    liquidRadius = radii.sort((a, b) => a - b)[90];
  }
  let warpedPixels = 0;
  if (part === "native_end") {
    // The flat reference floor makes refraction invisible. Use a patterned
    // terrain to exercise the early pass at the same point on the lifetime ramp.
    const pixels = new Uint8Array(32 * 32 * 4);
    for (let i = 0; i < 32 * 32; i++) {
      const light = ((i % 32 + Math.floor(i / 32)) % 2) * 255;
      pixels.set([light, light, light, 255], i * 4);
    }
    const texture = new T.DataTexture(pixels, 32, 32);
    texture.needsUpdate = true;
    floor.material.map = texture;
    floor.material.needsUpdate = true;
    actor.onlyLayers = new Set(["DistortFAST"]);
    actor.sample(0.15, "high", new Set(), false);
    const refracted = draw();
    actor.sample(0.15, "low", new Set(), false);
    const plain = draw();
    for (let i = 0; i < plain.length; i += 4)
      if (Math.abs(refracted[i] - plain[i]) > 5) warpedPixels++;
    floor.material.map = null;
    floor.material.needsUpdate = true;
    texture.dispose();
  }
  const checks = [];
  for (const [i, layer] of track.layers.entries()) {
    if (!layer.meshFile) continue;
    actor.onlyLayers = new Set([layer.name]);
    actor.sample(part === "hit" ? 0.1 : 0.2, "high", new Set(), false);
    const colours = track.shapes[i].getAttribute("color");
    const channel = [];
    for (let j = 3; j < colours.array.length; j += 4)
      channel.push(colours.array[j]);
    const levels = [...new Set(channel)].sort((a, b) => a - b);
    const original = draw();
    const batch = actor.batches.get(i);
    let different = 0;
    if (batch && levels[0] < 255) {
      const attr = batch.mesh.geometry.getAttribute("color");
      const saved = attr.array.slice();
      for (let j = 3; j < attr.array.length; j += 4) attr.array[j] = 255;
      attr.needsUpdate = true;
      const solid = draw();
      for (let j = 0; j < solid.length; j += 4) {
        if ([0, 1, 2].some((c) => Math.abs(solid[j + c] - original[j + c]) > 2))
          different++;
      }
      attr.array.set(saved);
      attr.needsUpdate = true;
    }
    checks.push({
      layer: layer.name,
      levels,
      different,
      doubleSided: track.materials[i].side === T.DoubleSide,
    });
  }
  actor.dispose();
  backdrop.dispose();
  library.dispose();
  floor.material.dispose();
  floor.geometry.dispose();
  renderer.dispose();
  return { pictures, checks, warpedPixels, liquidRadius, liquidColors };
}

const web = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({
  stdin: {
    resolveDir: web,
    contents: `
import * as T from "three";
import {ParticleActor,ParticleLibrary,ParticleBackdrop} from "./src/effects/particles/index";
import {previewFloor} from "./src/terrain/terrain";
window.inspectCask=part=>(${probe.toString()})(T,ParticleActor,ParticleLibrary,ParticleBackdrop,previewFloor,part);
`,
  },
  bundle: true,
  write: false,
});
const browser = await chromium.launch({ channel: "chrome" });
const output = process.argv[2];
try {
  if (output) await mkdir(output, { recursive: true });
  const page = await browser.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.route("http://cask.test/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/")
      return r.fulfill({
        contentType: "text/html",
        body: '<script defer src="/app.js"></script>',
      });
    if (path === "/app.js")
      return r.fulfill({
        contentType: "text/javascript",
        body: bundle.outputFiles[0].text,
      });
    if (path.startsWith("/play/"))
      return r.fulfill({ path: join(web, "public", path.slice(6)) });
    return r.abort();
  });
  await page.goto("http://cask.test");
  const expected = {
    barrel: [255],
    PierceBubble: [0, 115, 255],
    Pool: [0, 12, 29, 69, 97, 136],
    PoolDark: [0, 12, 29, 69, 97, 136],
    Ring_: [255],
    mesh: [0, 72, 255],
    Shockwave: [0, 255],
  };
  const observed = [];
  for (const part of ["flight", "native_end", "hit"]) {
    const { pictures, checks, warpedPixels, liquidRadius, liquidColors } = await page.evaluate(
      (part) => window.inspectCask(part),
      part,
    );
    if (part === "native_end") {
      // Medians from the independent renderer using the original particle data.
      for (const [frame, ref] of [[18, [198, 95, 179]], [42, [151, 80, 123]]])
        assert(liquidColors[frame].every((v, c) => Math.abs(v - ref[c]) <= 12),
          "R_End liquid RGB at frame " + frame + ": " + liquidColors[frame]);
      assert(warpedPixels > 0, "DistortFAST must displace terrain");
      assert(Math.abs(liquidRadius - 350) <= 5, "R_End liquid radius " + liquidRadius);
    }
    if (output)
      for (const [frame, bytes] of Object.entries(pictures))
        await writeFile(
          join(output, frame + ".png"),
          Buffer.from(bytes, "base64"),
        );
    observed.push(...checks);
  }
  console.table(observed);
  assert.equal(observed.length, 7);
  for (const { layer, levels, different, doubleSided } of observed) {
    assert.deepEqual(levels, expected[layer], layer);
    if (levels[0] < 255)
      assert(different > 0, layer + " has lost its visible alpha gradient");
    if (layer === "mesh" || layer === "Pool")
      assert.equal(doubleSided, layer === "mesh", layer);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
