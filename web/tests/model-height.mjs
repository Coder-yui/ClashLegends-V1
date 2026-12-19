// Measure the GLBs consumed by ActorModel. Only the reference plane is pinned.
// The first idle sample is evidence, never an instruction to snap each frame.
import fits from "../src/model-shields.json" with { type: "json" };
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function audit({ ModelResources, ActorModel, reviewMesh, loadModel, releaseAsset },
  { modelProfiles, followupProfile }, { flightRules, modelElevation }) {
  const resources = new ModelResources();
  const profiles = new Map([...modelProfiles, ...modelProfiles.map(followupProfile)]
    .filter(Boolean).map(p => [p.asset, p]));
  const rows = [];
  function check(value, why) {
    if (!value) throw Error(why);
  }
  const near = (a, b, label) => check(Math.abs(a - b) < .0001, label + " " + a + " vs " + b);
  const round = n => Number.isFinite(n) ? +n.toFixed(3) : null;
  for (const [asset, p] of profiles) {
    let data = asset === "aatrox-alt" ? await resources.worldEnder() : await resources.body(p);
    if (asset === "jinx-alt")
      data = { ...data, animations: [...data.animations, ...await resources.pack("jinx-switcheroo")] };
    const model = new ActorModel(p, data);
    const root = model.root, v = root.position.clone();
    const rule = flightRules[asset];
    check(!!p.air === !!rule, asset + " missing or stale flight rule");
    const baseY = model.elevation;
    const special = {
      hecarim: /_leg_d$/i, imp: /_(hand|knee)$/i, anivia_egg: /^root$/i,
      voidling: /_(leg|reg)_c$/i, voidmite: /^LowerSpine$/i,
    };
    const support = rule?.support ?? special[asset] ?? (/^siege-/.test(asset) ? /wheel/i :
      /^(melee|ranged)-/.test(asset) ? /skirt/i : /(?:^|_)(foot|heel|toe[0-9]*|hoof|ankle)$/i);
    let marker, low = Infinity, contact = Infinity;
    const supported = [];
    model.sample({ key: "idle", clip: p.idle, start: 0, blend: 0 }, 0, false);
    root.position.y = baseY;
    root.updateMatrixWorld(true);
    root.traverseVisible(mesh => {
      if (/^(c_)?buffbone_glb_ground_loc$/i.test(mesh.name))
        marker = mesh.getWorldPosition(v).y - baseY;
      if (!mesh.isMesh || !reviewMesh(mesh, asset) ||
          ![mesh.material].flat().some(m => m.visible)) return;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      const joints = mesh.skeleton?.bones.map(b => support.test(b.name));
      const indices = [];
      for (let i = 0; i < position.count; i++) {
        mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
        low = Math.min(low, v.y);
        if (!joints) continue;
        let w = 0;
        for (let k = 0; k < 4; k++)
          if (joints[skinIndex.getComponent(i, k)]) w += skinWeight.getComponent(i, k);
        if (w >= .5) {
          contact = Math.min(contact, v.y);
          indices.push(i);
        }
      }
      if (indices.length) supported.push({ mesh, indices });
    });
    if (rule || special[asset]) check(Number.isFinite(contact), asset + " missing supported vertices");
    if (/^(melee|ranged|siege|super)-/.test(asset)) check(Math.abs(marker) < .001, asset + " native plane " + marker);
    if (asset === "super-chaos" || asset === "pantheon" || asset === "tibbers")
      check(Math.abs(contact) < .05, asset + " sole " + contact);
    if (/^target_dummy-|^jack_in_the_box$|^powder_keg$/.test(asset))
      check(Math.abs(low) < .02, asset + " resting base " + low);
    if (asset === "kassadin") check(low > 10, "lost authored hover");
    const span = model.bodyRange;
    check(span.source !== "fallback", asset + " missing body selection");
    if (p.surfaceMode === "tower") {
      check(span.source === "statue" && Math.abs(span.top - 491.59) < .01, asset + " helmet");
      near(span.bottom, 0, asset + " buried plinth");
      check(Math.abs(model.bounds.max.y - 610.87) < .01, asset + " full staff");
    }
    // Accessories are excluded in GLB space, independently of the chosen art scale.
    if (["kayle", "kayle_ranged", "aatrox-alt", "masteryi", "azir"].includes(asset))
      check(model.bounds.max.y - span.top > 1, asset + " accessory above body");
    if (asset === "yorick") check(low < -10 && span.bottom === 0, "Yorick weapon below floor");
    check(span.height > 0 && Number.isFinite(span.height), asset + " body height");
    near(span.height, span.top - span.bottom, asset + " body span");
    near(span.center, (span.bottom + span.top) / 2, asset + " midpoint");
    const world = y => round(baseY + y * p.scale);
    const dynamic = model.bodyPoint("dynamicCenter", v.clone());
    check(Number.isFinite(dynamic.length()) && span.radius > 0, asset + " shield");
    if (span.joint) near(dynamic.distanceTo(model.socket(span.joint).getWorldPosition(v)), 0, asset + " direct joint");
    else near(dynamic.y, baseY + span.center * p.scale, asset + " root fallback");
    near(model.effectBody.bodyRadius, span.radius * p.scale, asset + " shield scale");
    const row = { asset, joint: span.joint, radius: round(span.radius * p.scale),
      dynamic: dynamic.toArray().map(round), source: span.source, bottom: world(span.bottom), top: world(span.top),
      center: world(span.center), height: round(span.height * p.scale),
      fullHeight: round((model.bounds.max.y - model.bounds.min.y) * p.scale), fullTop: world(model.bounds.max.y), root: round(baseY), groundBoneRelativeToRoot: round(marker),
      idleSupport: round(contact), idleLow: round(low) };
    row.localRadius = span.radius;
    if (/^(melee|ranged|siege|super)-/.test(asset)) {
      // Inspect the same unshifted reference as the native rig across Idle1.
      const samples = [];
      const action = model.actions.get(p.idle);
      for (let i = 0; i < 16; i++) {
        action.time = action.getClip().duration * i / 16;
        model.mixer.update(0);
        root.updateMatrixWorld(true);
        let min = Infinity;
        for (const { mesh, indices } of supported)
          for (const j of indices)
            min = Math.min(min, mesh.getVertexPosition(j, v).applyMatrix4(mesh.matrixWorld).y - baseY);
        check(Number.isFinite(min), asset + " no support surface");
        samples.push(min);
      }
      row.idleSupportRelativeToRoot = [round(Math.min(...samples)), round(Math.max(...samples))];
    }
    if (p.air) {
      row.clearance = round(baseY + model.flightBaseY * p.scale);
    }
    rows.push(row);
    for (const growth of [.7, 1.3, 2, 1]) {
      model.setBodyGrowth(growth);
      near(model.effectBody.bodyRadius, span.radius * p.scale * growth, asset + " shield growth");
      root.position.y = model.elevation;
      const center = model.bodyPoint("center", v).y;
      near(center, root.position.y + (span.top + span.bottom) * root.scale.y / 2, asset + " scaled midpoint");
      if (p.air) {
        const bottom = root.position.y + model.flightBaseY * root.scale.y;
        near(Math.min(center - 140 - (rule.offset ?? 0), bottom - 50), 0, asset);
      } else {
        near(root.localToWorld(v.set(0, -baseY / p.scale, 0)).y, 0, asset + " resized");
      }
      for (const clip of [p.run, p.attacks[0]?.clip, p.death.clip].filter(Boolean)) {
        model.sample({ key: clip, clip, start: 0, blend: 0 }, 5, false);
        near(model.elevation, root.position.y, asset + " shifted floor in " + clip);
        if (span.joint) near(model.bodyPoint("dynamicCenter", v.clone()).distanceTo(
          model.socket(span.joint).getWorldPosition(v)), 0, asset + " shield " + clip);
        near(model.bodyPoint("center", v).y, center, asset + " shifted target in " + clip);
      }
    }
    if (asset === "aatrox-alt") {
      const review = await loadModel(profiles.get("aatrox"), "review");
      near(modelElevation(p, review.airBodyRange.center, review.flightBaseY), baseY, "review winged stance");
      releaseAsset(review);
    }
    if (asset === "jinx-alt") {
      const review = await loadModel(p, "review");
      near(review.bodyRange.center, span.center, "Jinx shared stance in library");
      releaseAsset(review);
    }
    model.dispose();
  }
  resources.dispose();
  return rows;
}

const web = new URL("../", import.meta.url);
const bundle = await build({ bundle: true, write: false, stdin: {
  resolveDir: fileURLToPath(web),
  contents: `import * as models from "./src/models/index";
    import * as motion from "./src/motion/index";
    import * as height from "./src/geometry/model-height";
    window.audit = () => (${audit})(models, motion, height);`,
} });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("http://height.test/**", r => {
    const p = new URL(r.request().url()).pathname;
    if (p === "/") return r.fulfill({ contentType: "text/html", body: '<script src="/test.js"></script>' });
    if (p === "/test.js") return r.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text });
    if (/^\/play\/(media|review-animations)\//.test(p))
      return r.fulfill({ path: fileURLToPath(new URL("public/" + p.slice(6), web)) });
    return r.abort();
  });
  await page.goto("http://height.test/");
  const rows = await page.evaluate(() => window.audit());
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.map(r=>r.asset).sort(), Object.keys(fits).sort());
  for (const row of rows) {
    assert.deepEqual({joint:row.joint,radius:row.localRadius}, fits[row.asset], row.asset);
  }
  console.log(JSON.stringify(rows, null, 2));
} finally {
  await browser.close();
}
