// Exercise the battle renderer with every flying rig and deliberately overlapping target effects.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function inspect(BattleModels, roster, map, seat) {
  const canvas = document.body.appendChild(document.createElement("canvas"));
  canvas.style.cssText = "width:800px;height:720px";
  const view = new BattleModels(canvas, seat);
  const v = view.field.position.clone();
  const unit = (kind, id) => ({
    kind, id, team: 1, radius: 18, hp: 900, maxHp: 1000, controls: [], skill: null, activity: "Idle",
    x: 75 + (id % 5) * 140, y: 465 + Math.floor(id / 5) * 140, facing: { x: 0, y: 1 }, since: 0,
  });
  const unique = new Set();
  const units = Object.entries(roster).flatMap(([kind, forms]) => forms.flatMap((p, i) => {
    if (!p.air || unique.has(p.asset)) return [];
    unique.add(p.asset);
    return [{ ...unit(kind, unique.size), air: true, alternateForm: !!i }];
  }));
  const crystal = { ...unit("nexus", 92), structure: true };
  const target = units.find(u => u.kind === "nocturne");
  const frame = { map, units: [...units, crystal], shots: [], spells: [], areas: [], cues: [],
    presentation: { cursor: 0, events: [] } };
  const draw = async (tick, ready = () => true) => {
    frame.tick = tick;
    const start = performance.now();
    do {
      view.render(frame, tick);
      if (view.actors.size === frame.units.length && !view.effects.preparing && ready()) return;
      if (performance.now() - start > 25000) throw Error("Timed out preparing tick " + tick);
      await new Promise(requestAnimationFrame);
    } while (true);
  };
  const near = (actual, expected, label) => {
    if (!Number.isFinite(actual) || Math.abs(actual - expected) > 0.001) throw Error(label + ": " + actual + " vs " + expected);
  };
  await draw(0);
  const heights = {};
  for (const u of units) {
    const model = view.actors.get(u.id);
    model.sample({ key: "reference", clip: model.profile.idle, start: 0, blend: 0 }, 0, false);
    const spine = (u.kind === "corki" ? model.socket("pelvis") : undefined) ??
      model.socket("C_Buffbone_Glb_Chest_Loc") ?? model.socket("Chest");
    const y = spine.getWorldPosition(v).y;
    near(y, 100, model.profile.asset);
    heights[model.profile.asset] = +y.toFixed(3);
  }
  const model = view.actors.get(target.id);
  const crystalModel = view.actors.get(crystal.id);
  const crystalPoint = fraction => crystalModel.root.position.y + crystalModel.root.scale.y *
    (crystalModel.bounds.min.y + fraction * (crystalModel.bounds.max.y - crystalModel.bounds.min.y));
  near(crystalModel.bodyPoint("head", v).y, crystalPoint(0.85), "crystal upper body");
  near(crystalModel.bodyPoint("chest", v).y, crystalPoint(0.5), "crystal body");
  target.controls = ["Stun", "Taunt"];
  target.visual = { blind: true, sunlightUntil: 58, lightningShieldStart: 8 };
  const bone = name => model.socket(name).getWorldPosition(v.clone());
  const fx = key => view.effects.instances.get(key);
  const mark = "unit/" + target.id + "/solar_flare/mark";
  const shield = "unit/" + target.id + "/medium_lightning/shield";
  const shot = { id: 77, owner: 801, team: 0, sourceKind: "teemo", target: target.id, born: 1,
    empowered: true, origin: { x: target.x, y: target.y + 150 }, position: { x: target.x, y: target.y + 12 } };
  const rocket = { ...shot, id: 78, sourceKind: "jinx", empowered: false, contactApproach: 1 };
  frame.shots = [{ ...shot, contactApproach: 1 }, rocket];
  await draw(14, () => fx(mark)?.actor?.drawn && fx(shield)?.actor?.drawn && fx("shot/77")?.actor && fx("shot/78")?.actor);
  const base = model.root.position.clone();
  base.y = 70;
  near(fx("shot/78").position.distanceTo(base), 0, "rocket approach at air base");
  const rocketGlyph = view.homingOverlay(rocket, frame, 14);
  near(rocketGlyph.y, map.height / 2 + base.z - base.y * Math.sqrt(1 - map.projection ** 2) / map.projection,
    "particle-off rocket approach at air base");
  near(fx(mark).position.distanceTo(bone("C_Buffbone_Glb_Chest_Loc")), 0, "sunlight chest");
  near(fx(shield).position.distanceTo(bone("C_Buffbone_Glb_Center_Loc")), 0, "shield centre");
  const head = bone("C_Buffbone_Glb_Head_Loc"), face = view.controlPoints.get(target.id).face;
  near(fx("shot/77").position.distanceTo(head), 0, "dart approach");
  const projected = head.clone().project(view.camera);
  const glyph = view.homingOverlay(frame.shots[0], frame, 14);
  near(glyph.x, face.x, "particle-off dart X");
  near(glyph.y, face.y, "particle-off dart Y");
  near(face.x, map.width / 2 + projected.x * (view.camera.right - view.camera.left) / 2, "face X");
  near(face.y, map.height / 2 - projected.y * view.camera.top / map.projection, "face Y");
  frame.shots = [];
  delete target.visual.sunlightUntil;
  frame.cues = [
    { seq: 1, tick: 15, fact: { kind: "projectileHit", data: { projectile: 77, source_kind: "teemo",
      target: target.id, empowered: true, position: shot.position } } },
    { seq: 2, tick: 15, fact: { kind: "actionPhase", data: { source: { kind: "solar_flare", team: "Red" },
      phase: "spell:sunlight", target: target.id, position: shot.position } } },
  ];
  await draw(17, () => fx("hit/1")?.actor?.drawn && fx("phase/2")?.actor?.drawn);
  near(fx("hit/1").position.distanceTo(bone("C_Buffbone_Glb_Head_Loc")), 0, "dart contact");
  near(fx("phase/2").position.distanceTo(bone("C_Buffbone_Glb_Chest_Loc")), 0, "consumption");
  target.x += 12;
  target.facing = { x: 1, y: 0 };
  await draw(18);
  near(fx("phase/2").position.distanceTo(bone("C_Buffbone_Glb_Chest_Loc")), 0, "turning target");
  frame.cues = [{ seq: 3, tick: 19, fact: { kind: "actionPhase", data: {
    source: { kind: "stellar_convergence", team: "Blue" }, phase: "spell:execute",
    target: target.id, position: { x: target.x, y: target.y },
  } } }];
  await draw(21, () => fx("phase/3")?.actor?.drawn);
  const ground = fx("phase/3").position.clone();
  near(ground.y, 0, "ground execute on a flying target");
  target.y += 10;
  const rootY = model.root.position.y;
  await draw(27);
  near(fx("phase/3").position.distanceTo(ground), 0, "fixed execute point");
  near(model.root.position.y, rootY, "stable flight root");
  view.dispose();
  canvas.remove();
  return heights;
}

const web = new URL("../", import.meta.url);
const bundle = await build({ bundle: true, write: false, stdin: {
  resolveDir: fileURLToPath(web),
  contents: `import { BattleModels } from "./src/battle-models";
    import roster from "./src/roster-models.json"; import maps from "../content/maps.json";
    window.inspect = seat => (${inspect})(BattleModels, roster, maps[0], seat);`,
} });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (/THREE.WebGLProgram|GL_INVALID/.test(m.text())) errors.push(m.text()); });
  await page.route("http://anchors.test/**", r => {
    const p = new URL(r.request().url()).pathname;
    if (p === "/") return r.fulfill({ contentType: "text/html", body: '<script defer src="/test.js"></script>' });
    if (p === "/test.js") return r.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text });
    if (p.startsWith("/play/media/")) return r.fulfill({ path: fileURLToPath(new URL("public/" + p.slice(6), web)) });
    return r.abort();
  });
  await page.goto("http://anchors.test/");
  for (const seat of [0, 1]) console.log({ seat, heights: await page.evaluate(seat => window.inspect(seat), seat) });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
