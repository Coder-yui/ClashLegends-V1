// Exercise the depth buffer itself, not just flags or submitted draw counts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function check(
  T,
  BattleTerrain,
  ParticleLibrary,
  ParticleActor,
  ParticleBackdrop,
  maps,
) {
  const renderer = new T.WebGLRenderer({ antialias: false });
  renderer.setSize(192, 192);
  document.body.append(renderer.domElement);
  const gl = renderer.getContext();
  const scene = new T.Scene(),
    terrain = new BattleTerrain();
  scene.add(terrain.root);
  const frame = { map: maps[0], units: [] };
  terrain.update(frame, 0);
  const start = performance.now();
  while (
    terrain.root.children.length < 2 ||
    !terrain.root.children[0].material.uniforms.projected.value
  ) {
    if (performance.now() - start > 10000)
      throw Error("Failed to load actual Rift geometry");
    await new Promise(requestAnimationFrame);
  }
  const ortho = new T.OrthographicCamera(-40, 40, 40, -40, 1, 4000);
  const perspective = new T.PerspectiveCamera(35, 1, 1, 4000);
  const marker = new T.Mesh(
    new T.SphereGeometry(2, 16, 12),
    new T.MeshBasicMaterial({ color: 0xff00ff }),
  );
  scene.add(marker);
  function pixel(camera) {
    renderer.render(scene, camera);
    const bytes = new Uint8Array(4);
    gl.readPixels(96, 96, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    return [...bytes];
  }
  const magenta = (p) => p[0] > 245 && p[1] < 8 && p[2] > 245;
  const hits = [];
  // Sample the actual bridge, river and rocky bank. A single flat quad cannot pass.
  const ray = new T.Raycaster();
  terrain.root.updateMatrixWorld(true);
  for (const [x, z] of [
    [-220, 0],
    [0, 0],
    [425, 0],
    [425, 200],
  ]) {
    ray.set(new T.Vector3(x, 1500, z), new T.Vector3(0, -1, 0));
    const hit = ray
      .intersectObjects(terrain.root.children, false)
      .find(
        (i) => i.object.visible && !i.object.material.uniforms.cutoff.value,
      );
    if (!hit) throw Error("No solid terrain at " + [x, z]);
    hits.push(hit.point.toArray());
  }
  const occlusion = [];
  for (const [x, y, z] of hits.slice(0, 2)) {
    for (const camera of [ortho, perspective]) {
      camera.up.set(0, 0, -1);
      camera.position.set(x, y + 220, z + 0.01);
      camera.lookAt(x, y, z);
      for (const dh of [-6, 6]) {
        marker.position.set(x, y + dh, z);
        occlusion.push(magenta(pixel(camera)));
      }
    }
  }
  const oblique = [];
  const target = new T.Vector3(...hits[3]);
  const direction = new T.Vector3(0.5, 1, 0.6).normalize();
  for (const camera of [ortho, perspective]) {
    camera.up.set(0, 1, 0);
    camera.position.copy(target).addScaledVector(direction, 240);
    camera.lookAt(target);
    ray.set(camera.position, direction.clone().negate());
    const hit = ray
      .intersectObjects(terrain.root.children, false)
      .find(
        (i) => i.object.visible && !i.object.material.uniforms.cutoff.value,
      );
    for (const distance of [-5, 5]) {
      marker.position.copy(hit.point).addScaledVector(direction, distance);
      oblique.push(magenta(pixel(camera)));
    }
  }

  // Use the alternative map's actual ground material as a known plane. Both
  // cameras look down -Y, so the soft particle's view-space gap is its height.
  frame.map = maps[1];
  terrain.update(frame, 1);
  marker.visible = false;
  const baseline = {},
    light = {},
    soft = {},
    order = {},
    aperture = {},
    offset = {},
    projection = {};
  const library = new ParticleLibrary(),
    backdrop = new ParticleBackdrop(library);
  library.hitOcclusion.groundIntersection = terrain.groundIntersection;
  // Side view with no terrain to hide a bolt extending past its airborne target.
  // Use the original textures before the depth probes replace them with white.
  const boltPixels = {};
  const system = "lightning_spells/electrocute";
  const track = await library.load(system);
  const bolt = new ParticleActor(system, track);
  const side = new T.OrthographicCamera(-160, 160, 160, -160, 1, 2000);
  const isolated = new T.Scene();
  isolated.background = new T.Color(0x808080);
  isolated.add(bolt.root);
  bolt.root.position.y = 90;
  bolt.root.scale.setScalar(400 / 1500);
  side.position.set(0, bolt.root.position.y, 800);
  const pixels = new Uint8Array(192 * 192 * 4);
  const readBolt = () => {
    renderer.render(isolated, side);
    gl.readPixels(0, 0, 192, 192, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  };
  readBolt();
  const blank = pixels.slice();
  for (const name of ["Bolt", "Bolt1", "boltSmokeStag"]) {
    const muted = new Set(track.layers.map(l => l.name).filter(n => n !== name));
    const counts = boltPixels[name] = [0, 0];
    for (const t of [.05, .15, .3, .5]) {
      bolt.sample(t, "high", muted, false);
      readBolt();
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] !== blank[i] || pixels[i+1] !== blank[i+1] || pixels[i+2] !== blank[i+2])
          counts[Number(i >= pixels.length / 2)]++;
    }
  }
  bolt.dispose();
  const load = async (name, layerName, receiver) => {
    const track = await library.load(name);
    const index = track.layers.findIndex((l) => l.name === layerName);
    if (index < 0) throw Error(name + "/" + layerName);
    const material = track.materials[index];
    // White illumination isolates depth state from the chosen animation frame's colour.
    const white = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    white.needsUpdate = true;
    material.uniforms.image.value = white;
    material.uniforms.has.value.set(0, 0, 0, 0);
    const count = track.layers[index].trail ? 2 : 1;
    const rows = new Float32Array(40 * count);
    rows.set([
      0, 0, 0, 0, 16, 16, 16, 1, 1, 1, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1,
    ]);
    // A flat trail needs two positions to form a strip in the overhead depth probe.
    if (count === 2) {
      rows.copyWithin(40, 0, 40);
      rows[3] = -16;
      rows[43] = 16;
    }
    const actor = new ParticleActor(name, {
      ...track,
      layers: [track.layers[index]],
      shapes: [track.shapes[index]],
      materials: [material],
      createLive: () => ({
        rows, offsets: new Uint32Array([0, count]), birthPositions: new Float32Array(3 * count),
        trailEnds: [], paletteShifts: [], advanceTo() {},
      }),
    });
    if (receiver !== undefined) {
      actor.hitReceiver = receiver;
      actor.hitOcclusion = library.hitOcclusion;
    }
    scene.add(actor.root);
    // The synthetic white probe is already at the sampling origin. Use raw
    // coordinates here. impact-centers.js exercises the real emitter offsets.
    actor.sample(0, "high", new Set(), false, Infinity, true);
    actor.root.visible = false;
    return actor;
  };
  const free = await load("sona/wave", "motes");
  const tested = await load("sona/wave", "notetrail");
  const dust = await load("sett/max", "dust1");
  const softHit = await load("sett/max", "dust1", 1);
  const projectedHit = await load("solar_flare/warning", "Focused_Sun", 1);
  const push = await load("missfortune_w/left", "Basic3");
  const forward = await load("blitzcrank/ebuf", "glowOverlay");
  const back = await load("aurelionsol_q", "Flash");
  const decal = await load("solar_flare/warning", "Focused_Sun");
  const flame = await load("olaf/r_buff_weap", "FlameBits");
  const cutout = {};
  const strike = await load("lightning_spells/electrocute", "Arcs", 1), strikeDepth = {};
  const towerPools = (await Promise.all(["blue", "red"].map(async team => {
    const system = "turret/" + team + "_hit";
    const track = await library.load(system);
    const pools = track.layers.filter(layer => layer.name.startsWith("PoolGlow"));
    const expected = team === "blue" ? ["PoolGlow", "PoolGlow1"] : ["PoolGlow1", "PoolGlow2"];
    if (track.layers.length !== 6 || pools.length !== 2 ||
        !expected.every((name, i) => pools.some(layer => layer.name === name && layer.blendMode === [4, 1][i])))
      throw Error(system + " lost an original hit layer or blend mode");
    return Promise.all(expected.map(name => load(system, name, 1)));
  }))).flat();
  const towerFlashes = await Promise.all(["blue", "red"].map(team =>
    load("turret/" + team + "_hit", "FlashGlow1", 1)));
  const contacts = [strike, await load("jinx/rocket_hit", "EnergyLower", 1),
    await load("jinx/rocket_ground", "prestige_prestigeflash", 1), await load("aatrox/passive_hit", "flash", 1)];
  // Ground art uses an oriented plane. Put its fixed test quad parallel to the lane.
  contacts[2].root.rotation.x = -Math.PI / 2;
  contacts.push(...towerFlashes);
  const nativeHits = [];
  for (const system of ["gnar/slam", "jayce/first_hit_m", "jayce/first_hit_r", "jayce/field_hit", "aatrox/passive_hit",
    "baron/siege_hit", "jinx/rocket_hit", "jinx/rocket_ground", "explosive_cask/hit", "tidal_wave/hit", "mega_inferno_bomb/hit",
    "final_spark/hit",
    "severing_bolt/hit", "severing_bolt/passive_hit", "solar_flare/consume", "stellar_convergence/execute", "stellar_convergence/suction",
    "medium_lightning/tower_crack", "medium_lightning/tower_hit", "lightning_spells/electrocute"]) {
    const track = await library.load(system);
    for (const layer of track.layers) {
      // Refraction cannot shift a uniform background. The textured
      // compositing probe covers this emitter independently.
      if (system === "severing_bolt/passive_hit" && layer.name === "Distort") continue;
      const actor = await load(system, layer.name, 1);
      if (layer.quadType === 11) actor.sources = [new T.Mesh(new T.SphereGeometry(8))];
      // Aim rays at the probe pixel and fit the native dome between the two sampling heights.
      if (layer.quadType === 2) actor.track.materials[0].uniforms.flags.value.y = 1;
      if (layer.meshFile) actor.root.scale.setScalar(0.015);
      // The fixed test particle has identity axes. Face the ground quads toward
      // the overhead camera and fit the hollow ring inside the orthographic view.
      if (system === "jinx/rocket_ground" || system === "gnar/slam" || layer.quadType === 1) {
        if (layer.quadType === 1) actor.root.rotation.x = -Math.PI / 2;
        if (layer.name === "Ring_A") actor.root.scale.setScalar(0.003);
      }
      nativeHits.push({ actor, key: system + "/" + layer.name, tested: !(layer.miscRenderFlags & 1) });
    }
  }
  const ring = new T.Sprite(new T.SpriteMaterial({color:0xffffff, transparent:true, depthWrite:false}));
  ring.userData.hitReceiver = 1;
  library.hitOcclusion.bindSprite(ring);
  ring.scale.set(16, 16, 1);
  ring.visible = false;
  scene.add(ring);
  contacts.push({root:ring, inputs:0, hitReceiver:1});
  const foregroundContacts = [...contacts, ...nativeHits
    .filter(({ key }) => ["jayce/field_hit/Electricity", "aatrox/passive_hit/burst_end", "baron/siege_hit/handglow", "jinx/rocket_hit/Flash"].includes(key))
    .map(({ actor }) => actor)];
  for (const [key, camera] of [
    ["ortho", ortho],
    ["perspective", perspective],
  ]) {
    camera.up.set(0, 0, -1);
    camera.position.set(0, 240, 200);
    camera.lookAt(0, 0, 200);
    const read = (actor, y, channel = 0, characters = [marker]) => {
      actor.root.position.set(0, y, 200);
      if (actor.sources) {
        actor.sources[0].position.copy(actor.root.position);
        actor.sample(0, "high", new Set(), false);
      }
      actor.root.visible = true;
      backdrop.capture(renderer, scene, camera, actor.root, actor.inputs, characters,
        actor.hitReceiver === undefined ? undefined : new Map([[1, marker]]));
      const r = pixel(camera)[channel];
      actor.root.visible = false;
      return r;
    };
    baseline[key] = pixel(camera)[0];
    // Ring meshes have a hollow centre. Inspect their full footprint against
    // the same unlit frame, rather than sampling only the pixel at the anchor.
    const empty = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    const pixels = new Uint8Array(empty.length);
    const readFrame = bytes => gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight,
      gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    readFrame(empty);
    const litPixels = (actor, height) => {
      read(actor, height);
      readFrame(pixels);
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if ([0, 1, 2].some(c => Math.abs(pixels[i + c] - empty[i + c]) > 2)) count++;
      return count;
    };
    const nativeGround = nativeHits.map(({actor, key, tested}) =>
      ({ key, tested, below: litPixels(actor, -80), above: litPixels(actor, 80) }));
    const towerPool = towerPools.map(actor => [-12, 0.2, 40].map(y => read(actor, y)));
    const throughGround = [...contacts, softHit].map(actor => read(actor, -12, 1));
    const towerFlashBelow = towerFlashes.map(actor => read(actor, -12));
    light[key] = [read(free, -18), read(tested, -18), read(tested, 18)];
    soft[key] = [read(dust, 0.2), read(dust, 25), read(dust, 55)];
    offset[key] = [
      read(push, -25),
      read(push, -65),
      read(forward, 0),
      read(back, 0),
    ];
    const extent = decal.track.materials[0].uniforms.heightFade.value;
    projection[key] = [read(decal, 0), read(decal, extent.x + extent.y + 2)];
    // An alpha-tested foreground writes depth only where the texel survives.
    // Draw the light behind it afterwards through the regular particle pass.
    flame.root.position.set(0, 15, 200);
    flame.root.visible = true;
    const mask = flame.track.materials[0].uniforms.image.value;
    mask.image.data.fill(0);
    mask.image.data[3] = 255;
    mask.needsUpdate = true;
    const blocked = read(tested, 5);
    mask.image.data[3] = 0;
    mask.needsUpdate = true;
    cutout[key] = [blocked, read(tested, 5)];
    flame.root.visible = false;

    marker.position.set(0, -12, 200);
    marker.visible = true;
    const noWell = magenta(pixel(camera));
    frame.units = [{ kind: "nexus", x: 400, y: 440, team: 1 }];
    terrain.update(frame, 1);
    aperture[key] = [noWell, magenta(pixel(camera))];
    marker.visible = false;
    const opening = pixel(camera)[1];
    const below = read(strike, -12, 1);
    frame.units = [];
    terrain.update(frame, 1);
    marker.position.set(0, 80, 200);
    marker.visible = true;
    const softThroughReceiver = read(softHit, 55, 1);
    const projectedThroughReceiver = read(projectedHit, 0, 1);
    marker.position.set(0, 30, 200);
    marker.visible = true;
    const own = foregroundContacts.map(actor => read(actor, 12, 1));
    const other = marker.clone();
    other.position.y = 55;
    scene.add(other);
    const behindOther = foregroundContacts.map(actor => read(actor, 12, 1));
    const projectedBehindOther = read(projectedHit, 0, 1, [marker, other]);
    other.removeFromParent();
    marker.visible = false;
    terrain.root.position.y = 30;
    const raised = pixel(camera)[1];
    const behindTerrain = foregroundContacts.map(actor => read(actor, 12, 1));
    terrain.root.position.y = 0;
    strikeDepth[key] = { opening, below, own, behindOther, raised, behindTerrain, softThroughReceiver, projectedThroughReceiver, projectedBehindOther, throughGround, towerPool, towerFlashBelow, nativeGround };
  }
  // A disabled-Z ground layer still draws before a character, an ordinary
  // disabled-Z layer draws over it. Test the production order on the framebuffer.
  const ground = await load("olaf/r_buf", "Basic");
  ground.track.materials[0].uniforms.flags.value.y = 1; // face the test camera
  marker.visible = true;
  marker.position.set(0, 12, 200);
  for (const [key, actor] of [
    ["ground", ground],
    ["over", free],
  ]) {
    actor.root.visible = true;
    actor.root.position.set(0, 0, 200);
    order[key] = magenta(pixel(ortho));
    actor.root.visible = false;
  }
  const warp = await load("event_horizon/cage", "DistortFIXED_OUT");
  warp.root.position.set(0, 0, 200);
  warp.root.visible = true;
  backdrop.capture(renderer, scene, ortho, warp.root, warp.inputs, [marker]);
  const sampleScene = new T.Scene();
  const sampleMaterial = new T.MeshBasicMaterial();
  sampleScene.add(new T.Mesh(new T.PlaneGeometry(2, 2), sampleMaterial));
  const screenCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 2);
  screenCamera.position.z = 1;
  const phases = [];
  for (const sampler of [library.earlyScreen, library.screen]) {
    sampleMaterial.map = sampler.value;
    sampleMaterial.needsUpdate = true;
    renderer.render(sampleScene, screenCamera);
    const bytes = new Uint8Array(4);
    gl.readPixels(96, 96, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    phases.push(magenta(bytes));
  }
  const err = gl.getError();
  return {
    boltPixels,
    hits,
    occlusion,
    oblique,
    light,
    soft,
    baseline,
    order,
    aperture,
    offset,
    projection,
    cutout,
    strikeDepth,
    phases,
    err,
  };
}

const root = new URL("../", import.meta.url);
const maps = JSON.parse(
  readFileSync(new URL("../../content/maps.json", import.meta.url)),
);
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(root),
    contents: `
import * as T from "three";
import {BattleTerrain} from "./src/terrain/terrain";
import {ParticleLibrary,ParticleActor,ParticleBackdrop} from "./src/effects/particles/index";
window.check=()=> (${check.toString()})(T,BattleTerrain,ParticleLibrary,ParticleActor,ParticleBackdrop,${JSON.stringify(maps)});
`,
  },
  bundle: true,
  write: false,
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || m.text().includes("GL_INVALID"))
      errors.push(m.text());
  });
  await page.route("http://depth.test/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/")
      return r.fulfill({
        contentType: "text/html",
        body: '<script src="/run.js"></script>',
      });
    if (path === "/run.js")
      return r.fulfill({
        contentType: "text/javascript",
        body: bundle.outputFiles[0].text,
      });
    if (!path.startsWith("/play/media/")) return r.abort();
    return r.fulfill({
      path: fileURLToPath(new URL("public/" + path.slice(6), root)),
    });
  });
  await page.goto("http://depth.test");
  const v = await page.evaluate(() => window.check());
  console.log(JSON.stringify(v));
  for (const [name, [below, above]] of Object.entries(v.boltPixels)) {
    assert.ok(above > 0, name + " missing above impact");
    assert.equal(below, 0, name + " below impact");
  }
  assert.deepEqual(errors, []);
  assert.equal(v.err, 0);
  assert.ok(
    Math.abs(v.hits[0][1] - v.hits[1][1]) > 2,
    "bridge and river have distinct surface heights",
  );
  assert.deepEqual(v.occlusion, [
    false,
    true,
    false,
    true,
    false,
    true,
    false,
    true,
  ]);
  assert.deepEqual(v.oblique, [false, true, false, true]);
  assert.deepEqual(v.phases, [false, true]);
  for (const key of ["ortho", "perspective"]) {
    const [through, behind, above] = v.light[key],
      [near, mid, far] = v.soft[key];
    assert.ok(through > 200 && above > 200);
    assert.equal(behind, v.baseline[key]);
    assert.ok(near < mid && mid < far, "soft fade is continuous in view space");
    assert.deepEqual(v.aperture[key], [false, true]);
    const [pulled, tooDeep, frontBias, backBias] = v.offset[key];
    assert.ok(pulled > 200 && frontBias > 200);
    assert.equal(tooDeep, v.baseline[key]);
    assert.equal(backBias, v.baseline[key]);
    assert.ok(v.projection[key][0] > 200);
    assert.equal(v.projection[key][1], v.baseline[key]);
    assert.deepEqual(v.cutout[key], [0, 255]);
    const strike = v.strikeDepth[key];
    for (const layer of strike.nativeGround) {
      assert.ok(layer.above > 0, key + " invisible control: " + layer.key);
      if (layer.tested) assert.equal(layer.below, 0, key + " leaked through terrain: " + layer.key);
      else assert.ok(layer.below > 0, key + " clipped against terrain: " + layer.key);
    }
    for (const [below, surface, above] of strike.towerPool)
      assert.ok(above > 200 && below === above && surface === above, "the ground clipped or faded a tower pool");
    assert.equal(strike.throughGround[0], strike.raised, "Electrocute Arcs leaked through the lane");
    assert.ok(strike.throughGround.slice(1).every(value => value > 200), "ground blocked a hit, sprite or soft particle");
    assert.ok(strike.towerFlashBelow.every(value => value > 200), "lane clipped a tower flash");
    assert.ok(strike.below > 200, "the ground cut off a hit inside a structure opening");
    assert.ok(strike.softThroughReceiver > 200, "soft particle faded against its receiver");
    assert.ok(strike.projectedThroughReceiver > 200, "receiver hid projected hit");
    assert.equal(strike.projectedBehindOther, 0, "projected hit leaked through a foreground unit");
    for (const [i, own] of strike.own.entries()) {
      assert.ok(own > 200, "receiver hid hit " + i + ": " + own);
      assert.equal(strike.behindOther[i], 0, "hit leaked through foreground unit " + i);
      assert.equal(strike.behindTerrain[i], strike.raised, "hit leaked through terrain " + i);
    }
  }
  assert.deepEqual(v.order, { ground: true, over: false });
} finally {
  await browser.close();
}
