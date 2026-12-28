// Identify visible below-ground fragments of the actual rubble, including a mid-attack seek.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function check(
  T,
  loadModel,
  ActorModel,
  profileFor,
  motionFor,
  openingRadius,
  StructureOpenings,
  previewFloor,
  models,
) {
  const renderer = new T.WebGLRenderer({ antialias: false });
  renderer.localClippingEnabled = true;
  const n = 384;
  renderer.setSize(n, n);
  const scene = new T.Scene();
  const rendererGL = renderer.getContext(),
    pixels = new Uint8Array(n * n * 4);
  const results = [];
  // Reuse the production well shader. Change only the output colour of
  // underground fragments, so a flat cover at ground level breaks this check.
  function markBelowGround(root, name) {
    root.traverse((o) => {
      if (!o.isMesh || o.material.name !== name) return;
      const material = o.material;
      const well = material.onBeforeCompile;
      material.customProgramCacheKey = () => "marked-ruin";
      material.onBeforeCompile = (shader, renderer) => {
        well.call(material, shader, renderer);
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <opaque_fragment>",
          `if (wellPosition.y < -0.001) outgoingLight = vec3(1., 0., 1.);
           #include <opaque_fragment>`,
        );
      };
    });
  }
  const camera = new T.OrthographicCamera(-80, 80, 80, -80, 1, 2000);
  const disc = profileFor({ kind: "sun_disc", team: 0 });
  if (disc !== profileFor({ kind: "sun_disc", team: 1 }))
    throw Error("different disc profiles");
  const model = await loadModel(disc);
  markBelowGround(model.scene, "RuinBase");
  const openings = new StructureOpenings();
  const foundations = new Set(["princess_tower", "inhibitor", "nexus", "sun_disc"]);
  for (const team of [0, 1]) for (const seat of [0, 1]) {
    for (const kind of Object.keys(models)) {
      const unit = { kind, team, x: 200, y: 200 };
      const profile = profileFor(unit, 0, seat);
      openings.update({map: {width: 400, height: 400}, units: [unit]}, seat);
      if ((openingRadius(profile) > 0) !== foundations.has(kind) ||
          openings.uniforms.wellCount.value !== Number(foundations.has(kind)))
        throw Error("unexpected foundation for " + [kind, team, seat]);
    }
  }
  const wall = profileFor({ kind: "tombstone", team: 0 });
  if (openingRadius({ ...wall, surfaceMode: "tower" }) || openingRadius({ ...wall, surfaceMode: "crystal" }))
    throw Error("surface material alone must never cut the terrain");
  for (const team of [0, 1]) {
    const tower = profileFor({ kind: "princess_tower", team });
    if (Math.abs((openingRadius(disc) / disc.scale) * 0.6 - 37.44) > 0.001)
      throw Error("disc opening does not match the source tower at A=0.01");
    const rubble = new ActorModel(tower, await loadModel(tower));
    markBelowGround(rubble.root, "Rubble");
    rubble.root.position.y = rubble.elevation;
    rubble.sampleTower(
      { clip: "Destroyed", key: "ruin", start: 0, end: 1, blend: 0 },
      1,
      false,
    );
    const actor = new ActorModel(disc, model);
    actor.root.position.y = actor.elevation;
    const readyTick = 60;
    const unit = { kind: "sun_disc", team, readyTick, deployStart: 0, controls: [] };
    actor.lastUnit = unit;
    const reference = new T.AnimationMixer(model.scene);
    const clips = new Map(model.animations.map(c => [c.name, c]));
    const period = clips.get("Idle1_Base").duration;
    const disk = new Set(["C_Buffbone_Glb_Chest_Loc", "Buffbone_Cstm_Obelisk_Tip"]);
    // Start with a direct seek, then attack from a low idle pose and fire
    // across the Idle1 -> Idle2 boundary. Check the return to idle as well.
    const attack = team ? "Attack2_BASE" : "Attack1_BASE";
    for (const [start, age] of [[0, 4], [18, -1], [18, 0], [18, 4], [18, 26],
                                [155, 0], [155, 6], [155, 25], [155, 26]]) {
      const tick = readyTick + start + age;
      unit.since = readyTick + start;
      const firing = age >= 0 && age < 26;
      const goal = firing ? { clip: attack, key: "attack:" + start, start: unit.since, end: unit.since + 26 }
        : motionFor(unit, disc, tick);
      actor.sample(actor.sequence.resolve(goal, tick, false), tick, false);
      const elapsed = (tick - readyTick) / 20;
      const idle = disc.idleCycle[Math.floor(elapsed / period) % disc.idleCycle.length];
      for (const [name, time] of [[idle, elapsed % period], ...(firing ? [[attack, age / 20]] : [])]) {
        const clip = clips.get(name);
        reference.clipAction(clip).play();
        reference.setTime(time);
        for (const bone of new Set(clip.tracks.map(t => t.name.split(".")[0]))) {
          if (firing && disk.has(bone) !== (name === attack)) continue;
          const expected = model.scene.getObjectByName(bone), actual = actor.socket(bone);
          if (actual.position.distanceTo(expected.position) > 1e-3 ||
              actual.scale.distanceTo(expected.scale) > 1e-4 ||
              actual.quaternion.clone().normalize().angleTo(expected.quaternion.clone().normalize()) > 1e-4)
            throw Error("incorrect disc pose " + [team, tick, name, bone, actual.position.toArray(), expected.position.toArray(), actual.quaternion.toArray(), expected.quaternion.toArray()]);
        }
        reference.stopAllAction();
      }
    }
    actor.sample(
      { clip: attack, key: "attack", start: readyTick, end: readyTick + 26, blend: 0 },
      readyTick + 4,
      false,
    );
    const masks = new Map();
    for (const shared of [false, true]) {
      const radius = openingRadius(shared ? tower : disc);
      const floor = previewFloor(radius, 600);
      scene.add(floor, actor.root);
      if (shared) scene.add(rubble.root);
      const point = { x: 200, y: 200, team };
      const frame = {
        map: { width: 400, height: 400 },
        units: [{ ...point, kind: "sun_disc" }],
        ruinedTowers: shared ? [{ ...point, id: 1 }] : [],
      };
      for (const me of [0, 1]) {
        openings.update(frame, me);
        const { wellCount, wells } = openings.uniforms;
        if (
          wellCount.value !== 1 ||
          Math.abs(wells.value.image.data[2] - radius) > 0.001
        )
          throw Error("wrong terrain cut");
        openings.update({ ...frame, units: [], discBases: shared ? [] : [point] }, me);
        if (wellCount.value !== 1 || Math.abs(wells.value.image.data[2] - radius) > 0.001)
          throw Error("disc death closed the foundation too early");
        openings.update({ ...frame, units: [] }, me);
        if (wellCount.value !== Number(shared)) throw Error("incorrect post-death terrain cut");
        const yaw = me === team ? Math.PI : 0;
        rubble.root.rotation.y = yaw;
        for (const facing of [0.63, -1.25]) {
          actor.root.rotation.y = facing;
          actor.placeRuin(shared, me === team);
          actor.root.updateMatrixWorld(true);
          let baseCount = 0;
          actor.root.traverse((o) => {
            if (!o.isMesh) return;
            if (["InnerFoundation", "RuinBase"].includes(o.material.name)) {
              if (o.visible === shared)
                throw Error("missing or duplicate base");
              if (o.material.name === "RuinBase") {
                const dir = new T.Vector3(0, 0, 1).transformDirection(
                  o.matrixWorld,
                );
                if (Math.abs(dir.z - Math.cos(yaw)) > 0.0001)
                  throw Error("rotating foundation");
              }
              baseCount++;
            }
          });
          if (baseCount !== 2) throw Error("missing ruin");
          for (const z of [0.1, 420]) {
            camera.position.set(0, 550, z);
            camera.lookAt(0, 0, 0);
            renderer.render(scene, camera);
            rendererGL.readPixels(
              0,
              0,
              n,
              n,
              rendererGL.RGBA,
              rendererGL.UNSIGNED_BYTE,
              pixels,
            );
            const key = [me, facing, z].join("/");
            const mask = new Set();
            let below = 0,
              outside = 0,
              solid = 0;
            for (let i = 0; i < pixels.length; i += 4) {
              if (
                pixels[i] === 255 &&
                !pixels[i + 1] &&
                pixels[i + 2] === 255
              ) {
                below++;
                mask.add(i);
                const x = ((((i / 4) % n) + 0.5 - n / 2) * 160) / n;
                const y = ((Math.floor(i / 4 / n) + 0.5 - n / 2) * 160) / n;
                const groundZ =
                  (y * camera.position.length()) / camera.position.y;
                if (Math.hypot(x, groundZ) > radius + 0.01) outside++;
              } else if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 0) solid++;
            }
            // Quantization differs between the skinned and static GLBs.
            if (!shared) masks.set(key, mask);
            else if (
              Math.abs(openingRadius(disc) - openingRadius(tower)) < 0.001
            ) {
              const other = masks.get(key);
              const common = [...mask].filter((i) => other.has(i)).length;
              if (common < Math.max(mask.size, other.size) * 0.85)
                throw Error(
                  "different underground silhouettes: " +
                    [key, common, mask.size, other.size],
                );
            }
            results.push({
              shared,
              team,
              me,
              facing,
              z,
              below,
              outside,
              solid,
            });
          }
        }
      }
      scene.remove(floor, rubble.root, actor.root);
      floor.geometry.dispose();
      floor.material.dispose();
    }
    actor.dispose();
    rubble.dispose();
  }
  return results;
}
const root = new URL("../", import.meta.url);
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(root),
    contents: `
import * as T from "three";
import { loadModel, ActorModel } from "./src/models/index";
import { profileFor, motionFor } from "./src/motion/index";
import { models } from "./src/motion/registry";
import { openingRadius, StructureOpenings } from "./src/terrain/structure-openings";
import { previewFloor } from "./src/terrain/terrain";
window.check=()=> (${check.toString()})(T,loadModel,ActorModel,profileFor,motionFor,openingRadius,StructureOpenings,previewFloor,models);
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
  assert.deepEqual(errors, []);
  const bad = v.filter((r) => r.solid <= 5000 || r.below < 10 || r.outside);
  console.log(
    v.length,
    "views",
    Math.min(...v.map((r) => r.below)),
    Math.max(...v.map((r) => r.below)),
    "min/max visible underground pixels",
    Math.max(...v.map((r) => r.outside)),
    "outside opening",
  );
  assert.equal(v.length, 32);
  assert.equal(bad.length, 0, JSON.stringify(bad.slice(0, 3)));
} finally {
  await browser.close();
}
