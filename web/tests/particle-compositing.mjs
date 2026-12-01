// Compare the browser-composited battlefield with the same native emitter drawn
// over opaque terrain. A draw-call or geometry-count check misses black quads.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

function installFixture(T, ParticleLibrary, ParticleActor, ParticleBackdrop) {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setSize(256, 256);
  document.body.append(renderer.domElement);
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-155, 155, 155, -155, 1, 4000);
  camera.position.set(0, 810, 588);
  camera.lookAt(0, 0, 0);
  const library = new ParticleLibrary();
  const backdrop = new ParticleBackdrop(library);
  const swatch = document.createElement("canvas");
  swatch.width = swatch.height = 8;
  const ctx = swatch.getContext("2d");
  ctx.fillStyle = "#688060";
  ctx.fillRect(0, 0, 8, 8);
  const flatTerrain = swatch.toDataURL();
  const ground = new T.Color(ctx.fillStyle);
  let actor;

  // Skin0 selects a random yaw over a full turn and aims every streak along
  // its velocity. The first visible sample must already reflect that direction.
  window.fearStreaks = async () => {
    const track = await library.load("aatrox/r_fear");
    const run = track.createLive(79), slot = track.layers.findIndex(l => l.name === "Shockwave");
    run.advanceTo(1 / 30);
    const angles = [];
    for (let row = run.offsets[slot]; row < run.offsets[slot + 1]; row++) {
      const at = row * track.width, x = run.rows[at + 1], z = run.rows[at + 3];
      angles.push((x * run.rows[at + 13] + z * run.rows[at + 19]) / Math.hypot(x, z));
    }
    const frame = run.rows.slice(0, run.offsets.at(-1) * track.width);
    run.advanceTo(0.7);
    run.advanceTo(1 / 30);
    if (!frame.every((v, i) => v === run.rows[i])) throw Error("rewound burst differs");
    const other = track.createLive(80);
    other.advanceTo(1 / 30);
    if (frame.every((v, i) => v === other.rows[i])) throw Error("casts share a random stream");
    return angles;
  };

  window.jinxStreakTurn = async () => {
    const name = "jinx/passive_buff", track = await library.load(name);
    const speedLines = new ParticleActor(name, track);
    const sample = age => speedLines.sample(age, "high", new Set(), true);
    sample(0);
    sample(0.1);
    const axes = () => {
      const geo = speedLines.root.getObjectByName("Streaks").geometry;
      const ids = geo.getAttribute("p0"), p3 = geo.getAttribute("p3"), p4 = geo.getAttribute("p4");
      const result = new Map();
      for (let i = 0; i < geo.instanceCount; i++)
        result.set(ids.getX(i), new T.Vector3(p3.getX(i), p3.getW(i), p4.getZ(i)).applyQuaternion(speedLines.root.quaternion));
      return result;
    };
    const [first, before] = axes().entries().next().value;
    speedLines.root.rotation.y = Math.PI / 2;
    sample(0.2);
    const turn = before.angleTo(axes().get(first));
    speedLines.dispose();
    return turn;
  };

  // A packed skin and a skin with the original UVs must sample the same Bard texels.
  // Use one mesh and one live instance so only the host UV encoding changes.
  window.stasisSkinUv = async () => {
    const name = "stasis/native/body", track = await library.load(name);
    const effect = new ParticleActor(name, track);
    const geometry = new T.PlaneGeometry(2, 2);
    const host = new T.Mesh(geometry, new T.MeshBasicMaterial());
    effect.sources = [host];
    const probe = new T.Scene(), eye = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 5);
    eye.position.z = 2;
    probe.add(effect.root);
    const target = new T.WebGLRenderTarget(32, 32);
    renderer.setRenderTarget(target);
    const draw = () => {
      effect.sample(0.75, "high", new Set(), false);
      renderer.render(probe, eye);
      const pixels = new Uint8Array(32 * 32 * 4);
      renderer.readRenderTargetPixels(target, 0, 0, 32, 32, pixels);
      return pixels;
    };
    const original = draw(), uv = geometry.getAttribute("uv");
    const map = new T.Texture();
    map.offset.set(0.125, 0.25);
    map.repeat.set(16, 8);
    host.material.map = map;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (uv.getX(i) - map.offset.x) / map.repeat.x, (uv.getY(i) - map.offset.y) / map.repeat.y);
    }
    uv.needsUpdate = true;
    const packed = draw();
    renderer.setRenderTarget(null);
    target.dispose(); effect.dispose(); geometry.dispose(); map.dispose(); host.material.dispose();
    const greens = new Set(original.filter((_value, i) => i % 4 === 1));
    return { shades: greens.size, different: packed.filter((v, i) => Math.abs(v - original[i]) > 1).length };
  };

  // Feed one known index texel to the production fragment shader. Read back
  // the RGB sampled from Skin0's palette and check the untouched source alpha.
  window.swordPalette = async () => {
    const index = new T.DataTexture(new Uint8Array([198, 168, 33, 155]), 1, 1);
    index.needsUpdate = true;
    const probe = new T.Scene(), geometry = new T.PlaneGeometry(2, 2);
    const mesh = new T.Mesh(geometry);
    probe.add(mesh);
    const target = new T.WebGLRenderTarget(2, 2);
    target.texture.colorSpace = T.SRGBColorSpace;
    const pixel = new Uint8Array(4);
    const results = {};
    for (const name of ["aa_trail_01", "aa_trail_02", "aa_trail_03", "r_attack_01", "r_attack_02",
      "passive_trail", "passive_ready", "passive_hit"]) {
      const track = await library.load("aatrox/" + name);
      const rows = [];
      for (const [i, source] of track.materials.entries()) {
        if (!source.defines.NATIVE_PALETTE) continue;
        const material = source.clone();
        material.uniforms.paletteMap.value = source.uniforms.paletteMap.value;
        material.uniforms.image.value = index;
        material.uniforms.has.value.set(0, 0, 0, 0);
        material.uniforms.blendMode.value = 1;
        material.defines = { NATIVE_PALETTE: 1 };
        material.blending = T.NoBlending;
        material.vertexShader = `varying vec2 at,at2,lookup; varying vec4 tint,frameUV;
          varying float nativeScale,erosion;
          void main(){at=at2=lookup=vec2(.5);tint=vec4(1.);frameUV=vec4(0.);
          nativeScale=1.;erosion=0.;gl_Position=vec4(position.xy,0.,1.);}`;
        mesh.material = material;
        renderer.setRenderTarget(target);
        renderer.render(probe, camera);
        renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
        rows.push({ layer: track.layers[i].name, pixel: [...pixel] });
        material.dispose();
      }
      results[name] = rows;
    }
    renderer.setRenderTarget(null);
    target.dispose(); index.dispose(); geometry.dispose();
    return results;
  };

  // The reference camera puts the outer edges of these quads on known
  // terrain pixels. Their bright or subtractive centers must still render.
  window.edgePixels = async (name, frame, probes) => {
    actor?.dispose();
    renderer.setSize(152, 132);
    Object.assign(camera, { left: -380, right: 380, top: 330, bottom: -330 });
    camera.position.set(0, 3240, 2351);
    camera.far = 13000;
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    scene.background = new T.Color(0x78857c);
    const track = await library.load(name);
    actor = new ParticleActor(name, track);
    scene.add(actor.root);
    actor.sample(frame / track.liveHz, "high", new Set(), false);
    backdrop.capture(renderer, scene, camera, actor.root, actor.inputs);
    renderer.render(scene, camera);
    const canvas = document.createElement("canvas");
    canvas.width = 152;
    canvas.height = 132;
    const pixels = canvas.getContext("2d");
    pixels.drawImage(renderer.domElement, 0, 0);
    const read = ([x, y]) =>
      Array.from(pixels.getImageData(x, y, 1, 1).data).slice(0, 3);
    return {
      edge: probes.map(read),
      corner: read([0, 0]),
      center: read([76, 66]),
    };
  };
  window.draw = async (name, layer, frame, mode) => {
    actor?.dispose();
    const track = await library.load(name);
    actor = new ParticleActor(name, track);
    scene.add(actor.root);
    const muted = new Set(
      track.layers.map((l) => l.name).filter((n) => n !== layer),
    );
    actor.sample((frame + 0.5) / track.liveHz, "high", muted, false);
    if (!actor.drawn) throw Error("No visible geometry for " + layer);
    actor.root.visible = mode !== "bare";
    scene.background = mode === "reference" ? ground : null;
    renderer.setClearColor(0, 0);
    if (["terrain", "rift", "bare"].includes(mode)) {
      const texture = await new T.TextureLoader().loadAsync(
        mode === "terrain" ? flatTerrain : "/play/media/battle/rift-arena.webp",
      );
      texture.colorSpace = T.SRGBColorSpace;
      scene.background = texture;
    }
    backdrop.capture(
      renderer,
      scene,
      camera,
      actor.root,
      actor.root.visible ? actor.inputs : 0,
    );
    renderer.render(scene, camera);
  };
}

const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    contents: `import * as T from "three";
      import {ParticleLibrary, ParticleActor, ParticleBackdrop} from "./src/native-particles";
      (${installFixture.toString()})(T, ParticleLibrary, ParticleActor, ParticleBackdrop);`,
  },
  bundle: true,
  write: false,
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.route("http://vfx.test/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/")
      return r.fulfill({
        contentType: "text/html",
        body: '<style>*{margin:0}body{background:#688060}canvas{display:block}</style><script defer src="/test.js"></script>',
      });
    if (path === "/test.js")
      return r.fulfill({
        contentType: "text/javascript",
        body: bundle.outputFiles[0].text,
      });
    if (path === "/play/media/battle/rift-arena.webp")
      return r.fulfill({
        path: fileURLToPath(
          new URL("../public/media/battle/rift-arena.webp", import.meta.url),
        ),
      });
    if (!/^\/play\/media\/vfx\/[a-f0-9]+\.(png|mesh\.json|vfx\.gz)$/.test(path))
      return r.abort();
    return r.fulfill({
      path: fileURLToPath(
        new URL("../public/" + path.slice(6), import.meta.url),
      ),
    });
  });
  await page.goto("http://vfx.test/");
  const streaks = await page.evaluate(() => window.fearStreaks());
  assert.equal(streaks.length, 35);
  assert.ok(streaks.every(cosine => cosine > 0.99), "misaligned Skin0 fear streaks");
  assert.ok(await page.evaluate(() => window.jinxStreakTurn()) < 0.001, "released speed line rotated with Jinx");
  const stasis = await page.evaluate(() => window.stasisSkinUv());
  assert.ok(stasis.shades > 20 && stasis.different === 0, "Bard skin UV decode " + JSON.stringify(stasis));
  const colors = await page.evaluate(() => window.swordPalette());
  for (const [name, rows] of Object.entries(colors)) {
    // Reference bytes sampled from Aatrox_Base_AA_Gradient_RGB.tex.
    const expected = {
      passive_ready: [[255, 219, 0]], passive_hit: [[255, 162, 0]], passive_trail: [[214, 0, 0]],
    }[name] ?? [[230, 0, 0], [255, 175, 0]];
    assert.equal(rows.length, expected.length, name);
    rows.forEach(({ layer, pixel }, i) => assert.ok(
      [...expected[i], 155].every((v, j) => Math.abs(v - pixel[j]) <= 2),
      name + "/" + layer + " palette pixel " + pixel,
    ));
  }
  const results = [];
  for (const [name, layer, frame, mode, reference = "reference"] of [
    ["aatrox/passive_hit", "flash", 2, "transparent"],
    ["lightning_spells/stormsurge", "Flash", 2, "transparent"],
    ["void_summoning", "Shockwaves1", 227, "terrain"],
    ["event_horizon/impact", "Distort1", 8, "terrain"],
    ["event_horizon/impact", "Distort1", 17, "rift", "bare"],
  ]) {
    const photos = [];
    for (const background of [mode, reference]) {
      await page.evaluate(
        (args) => window.draw(...args),
        [name, layer, frame, background],
      );
      photos.push((await page.screenshot()).toString("base64"));
    }
    const stats = await page.evaluate(async (frames) => {
      const images = await Promise.all(
        frames.map(async (src) => {
          const image = new Image();
          image.src = "data:image/png;base64," + src;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 256;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(image, 0, 0);
          return ctx.getImageData(0, 0, 256, 256).data;
        }),
      );
      let different = 0,
        shaded = 0,
        lit = 0;
      for (let i = 0; i < images[0].length; i += 4) {
        const [a, b] = images;
        if ([0, 1, 2].some((k) => Math.abs(a[i + k] - b[i + k]) > 2))
          different++;
        if (b[i] < 101 || b[i + 1] < 125 || b[i + 2] < 93) shaded++;
        if (b[i] > 107 || b[i + 1] > 131 || b[i + 2] > 99) lit++;
      }
      return { different, shaded, lit };
    }, photos);
    results.push({ name, layer, ...stats });
  }
  console.table(results);
  assert.deepEqual(errors, []);
  for (const item of results.slice(0, 4))
    assert.equal(item.different, 0, item.name);
  assert.ok(
    results[0].lit > 50 && results[1].lit > 50,
    "native flashes must remain visible",
  );
  assert.ok(results[2].shaded > 50, "native subtract must darken the ground");
  assert.equal(
    results[3].shaded + results[3].lit,
    0,
    "refraction of flat terrain preserves its color",
  );
  assert.ok(
    results[4].different > 50 && results[4].different < (256 * 256) / 2,
    "refraction must visibly distort a bounded part of the textured map",
  );
  for (const [id, frame, probes] of [
    [
      "ashe/hit",
      1,
      [
        [57, 57],
        [75, 84],
        [94, 75],
      ],
    ],
    [
      "kayle/native/sword",
      12,
      [
        [53, 52],
        [53, 110],
        [98, 97],
      ],
    ],
    [
      "corrosion/area",
      48,
      [
        [34, 9],
        [76, 9],
        [144, 116],
      ],
    ],
  ]) {
    const result = await page.evaluate(
      (args) => window.edgePixels(...args),
      [id, frame, probes],
    );
    for (const pixel of result.edge)
      assert.ok(
        pixel.every((v, i) => Math.abs(v - result.corner[i]) <= 2),
        id + " has a visible quad seam",
      );
    assert.notDeepEqual(
      result.center,
      result.corner,
      id + " must retain its center",
    );
  }
} finally {
  await browser.close();
}
