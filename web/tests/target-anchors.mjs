// Exercise the battle renderer with every flying rig and deliberately overlapping target effects.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function inspect(BattleModels, drawHealthBar, roster, map, seat) {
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
  const small = unit("melee_minion", 93);
  frame.units.push(small);
  const healed = [target, small, crystal];
  for (const u of healed) u.visual = { ...u.visual, attackSlow: true };
  frame.cues = healed.map((u, i) => ({ seq: 4 + i, tick: 28, fact: { kind: "health",
    data: { target: u.id, source: 801, change: 25, ...(i && { heal_cast: 120 }) } } }));
  const pulse = id => view.effects.restoration.get(id);
  await draw(32, () => healed.every(u => pulse(u.id)));
  target.x += 15;
  small.y -= 18;
  small.radius *= 1.3;
  frame.cues = [{ seq: 7, tick: 33, fact: { kind: "health", data: { target: target.id, change: 5, heal_cast: 121 } } }];
  await draw(34);
  for (const u of healed) {
    const rig = view.actors.get(u.id), { start, pulse: effect } = pulse(u.id);
    const bottom = rig.root.position.clone();
    bottom.y = Math.max(0, bottom.y + rig.bounds.min.y * rig.root.scale.y);
    near(effect.root.position.distanceTo(bottom), 0, "healing follows " + u.kind);
    near(effect.root.scale.x, rig.effectBody.height / 80, "healing scale on " + u.kind);
    near(start, 28, "second heal preserves the active pulse");
  }
  const heal = pulse(target.id).pulse;
  const starts = [], ends = [], first = new Map();
  for (let step = 0; step <= 80; step++) {
    heal.sample(step / 100);
    for (let i = 1; i <= 3; i++) {
      if (heal.opacity.getX(i) > 0 && !first.has(i)) first.set(i, step);
      if (!step) starts.push([heal.centers.getX(i), heal.centers.getZ(i)]);
      if (step === 80) ends.push(heal.centers.getY(i));
    }
  }
  if (new Set(first.values()).size !== 3 || new Set(ends).size !== 3)
    throw Error("crosses must have distinct launch times and end heights");
  const [[ax, az], [bx, bz], [cx, cz]] = starts;
  if (Math.abs((bx-ax)*(cz-az) - (cx-ax)*(bz-az)) < 100) throw Error("crosses share a vertical plane");
  heal.sample(0.3);
  await draw(43);
  if (!healed.every(u => pulse(u.id))) throw Error("last rising cross ended early");
  frame.cues = [{ seq: 8, tick: 44, fact: { kind: "health", data: { target: small.id, change: 0, heal_cast: 122 } } }];
  await draw(44);
  if (healed.some(u => pulse(u.id))) throw Error("expired healing or shield-only pulse");
  const priorDrops = new Map();
  const births = new Map(healed.map(u => [u.id, [new Set(), new Set()]]));
  for (let tick = 60; tick < 100; tick++) {
    await draw(tick);
    for (const u of healed) {
      const rain = view.effects.slowRain.get(u.id).rain, rig = view.actors.get(u.id);
      const center = rig.bodyPoint("center", v);
      near(rain.root.position.x, center.x, "torso X");
      near(rain.root.position.z, center.z, "torso Z");
      near(rain.root.scale.x, rig.effectBody.height, "rain follows size");
      if (rain.centers.count !== 10) throw Error("expected eight core drops and two rim drops");
      const previous = priorDrops.get(u.id), current = [];
      for (let i = 0; i < rain.centers.count; i++) {
        const rim = i >= 8, first = rim ? 8 : 0, cadence = rim ? 8 : 2;
        const birth = (tick + u.id % 16 + (rim ? 1 : 0)) % cadence === 0;
        const x = rain.centers.getX(i), y = rain.centers.getY(i), z = rain.centers.getZ(i);
        const alpha = rain.opacity.getX(i), radius = Math.hypot(x, z);
        if (radius > (rim ? .30001 : .23001) || (rim && radius < .22999))
          throw Error("drop outside its radial band on " + u.kind);
        if (birth && i === first) {
          births.get(u.id)[Number(rim)].add(radius);
          near(rain.root.position.y + y * rig.effectBody.height,
            rig.bodyPoint("modelBase", v).y + .90 * rig.effectBody.height, "common world entry plane");
        } else if (previous) {
          const old = previous[birth ? i - 1 : i];
          near(x, old.x, "straight vertical path X");
          near(z, old.z, "straight vertical path Z");
          near(y, old.y - .70 / 16, "distance fallen per tick");
          if (old.y < .05 && alpha >= old.alpha) throw Error("drop must fade");
        }
        current.push({ x, y, z, alpha });
      }
      priorDrops.set(u.id, current);
    }
  }
  for (const [core, rim] of births.values()) {
    if (Math.max(...core) < .20) throw Error("core rain never reaches the widened area");
    if (core.size !== 20 || rim.size !== 5) throw Error("expected fresh core and rim positions at a 4:1 rate");
  }
  // The geometry-only view projects the same cylinder and keeps the 30 degree sign legible.
  const ctx = document.createElement("canvas").getContext("2d");
  let path = [], arrows = [];
  ctx.moveTo = (x, y) => { path = [[x, y]]; };
  ctx.lineTo = (x, y) => { path.push([x, y]); };
  ctx.stroke = () => { if (ctx.strokeStyle === "#c38f9f") arrows.push(path); };
  drawHealthBar(ctx, small, true, 0, 0, 1, 0, 45.5, { fallbackSeat: seat });
  if (arrows.length !== 10) throw Error("fallback rain count");
  const [left, tip, right] = arrows[0];
  near(Math.atan2(right[0]-left[0], 2*(tip[1]-left[1])) * 360 / Math.PI, 30, "angle at the tip");
  view.effects.quality = "off";
  await draw(115);
  if (!view.effects.slowRain.has(small.id)) throw Error("status missing with decorative particles off");
  small.visual.attackSlow = false;
  await draw(116);
  if (view.effects.slowRain.has(small.id)) throw Error("rain survived the status");
  view.dispose();
  canvas.remove();
  return heights;
}

const web = new URL("../", import.meta.url);
const bundle = await build({ bundle: true, write: false, stdin: {
  resolveDir: fileURLToPath(web),
  contents: `import { BattleModels } from "./src/battle-models"; import {drawHealthBar} from "./src/health-bars";
    import roster from "./src/roster-models.json"; import maps from "../content/maps.json";
    window.inspect = seat => (${inspect})(BattleModels, drawHealthBar, roster, maps[0], seat);`,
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
