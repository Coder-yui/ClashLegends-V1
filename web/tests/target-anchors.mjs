// Exercise the battle renderer with every flying rig and deliberately overlapping target effects.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function inspect(BattleModels, drawHealthBar, roster, rules, map, seat, flightRules) {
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
    const radius = (i ? rules[kind].transformed_stats?.radius : undefined) ?? rules[kind].radius;
    return [{ ...unit(kind, unique.size), radius, air: true, alternateForm: !!i }];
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
  const radius = new Map(units.map(u => [u.id, u.radius]));
  for (const growth of [1, 1.3, .75, 1]) {
    for (const u of units) u.radius = radius.get(u.id) * growth;
    await draw(0);
    for (const u of units) {
      const model = view.actors.get(u.id);
      model.sample({ key: "reference", clip: model.profile.idle, start: 0, blend: 0 }, 0, false);
      const {bottom, top} = model.bodyRange;
      const midpoint = model.root.position.y + (bottom + top) * model.root.scale.y / 2;
      const base = model.root.position.y + model.flightBaseY * model.root.scale.y;
      near(Math.min(midpoint - 140 - (flightRules[model.profile.asset].offset ?? 0), base - 50), 0, "reference flight height " + model.profile.asset);
      near(model.bodyPoint("center", v).y, midpoint, "flight target " + model.profile.asset);
      if (growth === 1) heights[model.profile.asset] = { center: +midpoint.toFixed(1), base: +base.toFixed(1) };
      if (["aatrox", "kayle", "kayle_ranged", "malzahar"].includes(u.kind)) {
        for (const name of ["L_Foot", "R_Foot", "L_Toe", "R_Toe"]) {
          if (model.socket(name).getWorldPosition(v).y < 49.999) throw Error(model.profile.asset + " low sole " + name);
        }
      }
    }
  }
  const sword = units.find(u => u.kind === "aatrox"), winged = view.actors.get(sword.id);
  const flightY = winged.elevation;
  for (const entering of [true, false]) for (const age of [0, 5, 10]) {
    winged.placeFlight({ ...sword, alternateForm: entering, visual: {formStart: 0, formTicks: 10} }, age);
    const progress = entering ? age / 10 : 1 - age / 10;
    near(winged.elevation, flightY * progress, "World Ender transition");
  }
  winged.placeFlight(sword, 10);
  const dragon = units.find(u => u.kind === "aurelionsol"), dragonRig = view.actors.get(dragon.id);
  const beamKey = "unit/" + dragon.id + "/aurelionsol/idle_body_beam/Neck2/0";
  const beam = () => view.effects.instances.get(beamKey)?.actor;
  const originalRadius = dragon.radius;
  for (const factor of [1, 1.3, .75, 1]) {
    dragon.radius = originalRadius * factor;
    await draw(1, beam);
    const start = dragonRig.socket("Neck2").getWorldPosition(v.clone());
    const end = dragonRig.socket("Tail2").getWorldPosition(v.clone());
    near(beam().root.getWorldPosition(v).distanceTo(start), 0, "beam root");
    near(beam().beamLength * beam().root.getWorldScale(v).z, start.distanceTo(end), "scaled beam endpoint");
  }
  let model = view.actors.get(target.id);
  const crystalModel = view.actors.get(crystal.id);
  const crystalPoint = fraction => crystalModel.root.position.y + crystalModel.root.scale.y *
    (crystalModel.bounds.min.y + fraction * (crystalModel.bounds.max.y - crystalModel.bounds.min.y));
  near(crystalModel.bodyPoint("head", v).y, crystalPoint(0.85), "crystal upper body");
  near(crystalModel.bodyPoint("center", v).y, crystalPoint(0.5), "crystal body");
  near(crystalModel.bodyPoint("shieldBone", v).y, crystalPoint(0.5), "shield on a boneless crystal");
  target.controls = ["Stun", "Taunt"];
  target.visual = { blind: true, sunlightUntil: 58, lightningShieldStart: 8 };
  const bone = name => model.socket(name).getWorldPosition(v.clone());
  const fx = key => view.effects.instances.get(key);
  const center = () => model.bodyPoint("center", v.clone());
  const mark = "unit/" + target.id + "/solar_flare/mark";
  const shield = "unit/" + target.id + "/medium_lightning/shield";
  const shot = { id: 77, owner: 801, team: 0, sourceKind: "teemo", target: target.id, born: 1,
    empowered: true, origin: { x: target.x, y: target.y + 150 }, position: { x: target.x, y: target.y + 12 } };
  const rocket = { ...shot, id: 78, sourceKind: "jinx", empowered: false, contact: { from: shot.position, tick: 13, fraction: 1 } };
  frame.shots = [{ ...shot, contact: { from: shot.position, tick: 13, fraction: 1 } }, rocket];
  await draw(14, () => fx(mark)?.actor?.drawn && fx(shield)?.actor?.drawn && fx("shot/77")?.actor && fx("shot/78")?.actor);
  const body = center();
  near(fx("shot/78").position.distanceTo(body), 0, "rocket approach at body centre");
  const rocketGlyph = view.homingOverlay(rocket, frame, 14);
  near(rocketGlyph.y, map.height / 2 + body.z - body.y * Math.sqrt(1 - map.projection ** 2) / map.projection,
    "particle-off rocket approach at body centre");
  near(fx(mark).position.distanceTo(center()), 0, "sunlight centre");
  near(fx(shield).position.distanceTo(bone("C_Buffbone_Glb_Center_Loc")), 0, "shield joint");
  const head = bone("C_Buffbone_Glb_Head_Loc"), face = view.controlPoints.get(target.id).head;
  near(fx("shot/77").position.distanceTo(center()), 0, "dart approach");
  const projected = head.clone().project(view.camera);
  const glyph = view.homingOverlay(frame.shots[0], frame, 14);
  near(glyph.x, rocketGlyph.x, "particle-off dart X");
  near(glyph.y, rocketGlyph.y, "particle-off dart Y");
  near(face.x, map.width / 2 + projected.x * (view.camera.right - view.camera.left) / 2, "face X");
  near(face.y, map.height / 2 - projected.y * view.camera.top / map.projection, "face Y");
  // Sample an entire final interval. The shot must cross its midpoint exactly once.
  const cannon = { ...shot, sourceKind: "siege_minion", born: 2 };
  const start = view.homingOverlay(cannon, frame, 14);
  const end = view.homingOverlay({ ...cannon, position: target }, frame, 15);
  const half = view.homingOverlay({ ...cannon, position: {x: target.x, y: target.y + 6},
    contact: {from: cannon.position, tick: 14, fraction: 0.5} }, frame, 14.5);
  near(half.x, (start.x + end.x) / 2, "cannon final half-step X");
  near(half.y, (start.y + end.y) / 2, "cannon final half-step Y");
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
  near(fx("phase/2").position.distanceTo(center()), 0, "consumption");
  target.x += 12;
  target.facing = { x: 1, y: 0 };
  await draw(18);
  near(fx("phase/2").position.distanceTo(center()), 0, "turning target");
  frame.cues = [{ seq: 3, tick: 19, fact: { kind: "actionPhase", data: {
    source: { kind: "stellar_convergence", team: "Blue" }, phase: "spell:execute",
    target: target.id, position: { x: target.x, y: target.y },
  } } }];
  await draw(21, () => fx("phase/3")?.actor?.drawn);
  const ground = fx("phase/3").position.clone();
  near(ground.y, 90, "execute on a flying target");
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
    data: { target: u.id, source: 801, change: 25 } } }));
  const pulse = id => view.effects.restoration.get(id);
  await draw(32, () => healed.every(u => pulse(u.id)));
  target.x += 15;
  small.y -= 18;
  small.radius *= 1.3;
  frame.cues = [{ seq: 7, tick: 33, fact: { kind: "health", data: { target: target.id, change: 5 } } }];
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
  // Same frozen, healed and slowed target, inside two independent persistent shields.
  const baseRadius = 12;
  small.controls = ["Freeze"];
  small.visual = { attackSlow: true, controlStarts: { Freeze: 100 },
    healPulseStart: 100, poolShield: true, poolShieldStart: 100, lightningShieldStart: 100 };
  frame.cues = [];
  const poolKey = "unit/" + small.id + "/pool_of_reflection/shield";
  const thunderKey = "unit/" + small.id + "/medium_lightning/shield";
  const refs = () => {
    const rig = view.actors.get(small.id);
    return [pulse(small.id).pulse.root, view.effects.slowRain.get(small.id).rain.root, rig.flakes,
      fx(poolKey).actor.root, fx(thunderKey).actor.root];
  };
  const read = () => refs().map(root => root.getWorldScale(v).y);
  const ready = () => pulse(small.id) && fx(poolKey)?.actor?.drawn && fx(thunderKey)?.actor?.drawn;
  small.radius = baseRadius;
  await draw(105, ready);
  const before = read(), same = refs();
  const baseFlakeScale = view.actors.get(small.id).flakes.material.uniforms.bodyScale.value;
  function checkSizes(growth, stage) {
    read().forEach((size, i) => near(size, before[i] * (i >= 3 ? 1 : growth), stage + " target effect " + i));
    const d = view.actors.get(small.id).effectBody.nativeBoxDiagonal;
    const bound = d <= 200 ? d : Math.min(250, 200 + (d - 200) / 6);
    near(fx(poolKey).actor.boundHeight, bound, stage + " pool binding");
    const thunder = fx(thunderKey).actor;
    near(thunder.root.scale.y, .4, stage + " lightning root");
    near(thunder.boundHeight, bound, stage + " lightning binding");
    for (const [i, layer] of thunder.track.layers.entries()) {
      if (layer.quadType === 11) {
        if (thunder.sizeRules[i]) throw Error("double-scaled lightning overlay " + layer.name);
      } else {
        near(thunder.birthSizes[i], .004 * bound, stage + " lightning birth " + layer.name);
        near(thunder.offsetDeltas[i], 0, stage + " lightning offset " + layer.name);
      }
    }
    const i = thunder.track.layers.findIndex((l, index) =>
      ["StartWipe", "darkBubbleBack", "etheralWaves"].includes(l.name) && thunder.batches.get(index)?.mesh.visible);
    const batch = thunder.batches.get(i);
    if (!batch?.mesh.visible) throw Error("missing lightning shell");
    const row = thunder.live.offsets[i] * thunder.track.width;
    near(batch.data.array[4] / thunder.live.rows[row + 4], .004 * bound, stage + " lightning shell width");
  }
  for (const growth of [1.3, .75, 1]) {
    small.radius = baseRadius * growth;
    await draw(106, ready);
    checkSizes(growth, "live");
    if (refs().some((o,i) => o !== same[i])) throw Error("Growth restarted a target effect");
    near(pulse(small.id).start, 100, "healing phase");
    const rig = view.actors.get(small.id);
    near(rig.flakes.material.uniforms.bodyScale.value, baseFlakeScale * growth, "flake diameter multiplier");
    const shell = fx(poolKey).actor.root;
    const shellCenter = shell.localToWorld(v.clone().set(0, 118, 0));
    near(shellCenter.distanceTo(rig.socket("C_Buffbone_Glb_Center_Loc").getWorldPosition(v)), 0, "scaled shield joint");
  }
  small.radius = baseRadius * 1.3;
  view.reset(8);
  await draw(107, ready);
  checkSizes(1.3, "snapshot restored");
  near(pulse(small.id).start, 100, "snapshot healing phase");
  small.controls = [];
  view.effects.quality = "off";
  await draw(115);
  if (!view.effects.slowRain.has(small.id)) throw Error("status missing with decorative particles off");
  small.visual.attackSlow = false;
  await draw(116);
  if (view.effects.slowRain.has(small.id)) throw Error("rain survived the status");
  // A tower keeps firing at one spot while the recipient alternates attack clips.
  view.effects.quality = "high";
  model = view.actors.get(target.id);
  target.controls = [];
  target.visual = { lightningShieldStart: 117, poolShield: true, poolShieldStart: 117 };
  const tower = { ...unit("princess_tower", 201), team: 0, structure: true, x: target.x + 90, y: target.y + 130 };
  frame.units.push(tower);
  const fixed = center();
  const liveJoint = bone("C_Buffbone_Glb_Center_Loc");
  const clips = new Set();
  const pool = "unit/" + target.id + "/pool_of_reflection/shield";
  let maxBoneMotion = 0;
  let seq = 10;
  for (const [cycle, start] of [[1, 120], [2, 140]]) {
    const bolt = { id: 300 + cycle, owner: tower.id, sourceKind: tower.kind, team: 0,
      target: target.id, born: start, origin: {x: tower.x, y: tower.y},
      position: {x: target.x, y: target.y} };
    target.facing = cycle === 1 ? { x: 0, y: 1 } : { x: 1, y: 0 };
    target.activity = "Windup";
    target.attack = {cycle, segment: cycle - 1, start, release: start + 8, end: start + 18, released: false};
    frame.cues = [];
    frame.shots = [bolt];
    for (const tick of [start, start + 4, start + 7]) {
      await draw(tick, () => fx("shot/" + bolt.id)?.actor && fx(shield)?.actor &&
        fx(pool)?.actor);
      clips.add(model.playing().clip);
      const posed = bone("C_Buffbone_Glb_Center_Loc");
      maxBoneMotion = Math.max(maxBoneMotion, posed.distanceTo(liveJoint));
      near(fx("shot/" + bolt.id).position.distanceTo(fixed), 0, "tower bolt");
      const glyph = view.homingOverlay(bolt, frame, tick);
      near(glyph.x, map.width / 2 + fixed.x, "tower glyph X");
      near(glyph.y, map.height / 2 + fixed.z - fixed.y * Math.sqrt(1 - map.projection ** 2) / map.projection, "tower glyph Y");
      near(fx(shield).actor.root.getWorldPosition(v).distanceTo(posed), 0, "lightning shell on attack pose");
      const shell = fx(pool).actor.root;
      near(shell.localToWorld(v.clone().set(0, 118, 0)).distanceTo(posed), 0, "pool shell on attack pose");
    }
    frame.shots = [];
    frame.cues = [{seq: ++seq, tick: start + 8, fact: {kind: "projectileHit", data: {
      projectile: bolt.id, source_kind: tower.kind, team: "Blue", target: target.id, position: bolt.position }}}];
    await draw(start + 9, () => fx("hit/" + seq)?.actor?.drawn);
    near(fx("hit/" + seq).position.distanceTo(fixed), 0, "tower hit");
    await draw(start + 13);
    near(fx("hit/" + seq).position.distanceTo(fixed), 0, "lingering tower hit");
  }
  if (clips.size < 2 || maxBoneMotion < 5) throw Error("Stationary attack poses " + [...clips] + ", joint travelled " + maxBoneMotion);
  const caskEvent = ++seq;
  frame.cues = [{seq: caskEvent, tick: 155, fact: {kind: "spellContact", data: {
    key: "explosive_cask", target: target.id, radius: 105, position: {x: target.x, y: target.y}}}}];
  await draw(156, () => fx("spell-contact/" + caskEvent)?.actor);
  near(fx("spell-contact/" + caskEvent).position.distanceTo(fixed), 0, "cask contact samples body");
  target.x += 16;
  frame.cues = [];
  await draw(157);
  near(center().distanceTo(fixed), 16, "centre follows actual movement");
  near(fx("spell-contact/" + caskEvent).position.distanceTo(fixed), 0, "cask impact stays at contact");
  const incoming = ++seq, outgoing = ++seq;
  frame.cues = [[incoming, "teemo"], [outgoing, "ranged_minion"]].map(([id, source]) => ({
    seq: id, tick: 158, fact: { kind: "projectileHit", data: {
      projectile: 400 + id, source_kind: source, team: "Blue", target: small.id,
      position: { x: small.x, y: small.y },
    } },
  }));
  await draw(159, () => fx("hit/" + incoming)?.actor?.drawn);
  if (fx("hit/" + incoming).name !== "teemo/hit" || fx("hit/" + outgoing))
    throw Error("Projectile hit on a minion must use the attacker's effect");
  frame.cues = [];
  const sivir = {...unit("sivir", 202), visual: {buff: true, lightningShieldStart: 160}, radius: rules.sivir.radius, x: 300, y: 560};
  const herald = {...unit("rift_herald", 203), radius: rules.rift_herald.radius, x: 460, y: 590};
  frame.units.push(sivir, herald);
  const personal = "unit/" + sivir.id + "/sivir/shield";
  const granted = "unit/" + sivir.id + "/medium_lightning/shield";
  await draw(160, () => fx(personal)?.actor && fx(granted)?.actor);
  for (const u of [tower, herald]) {
    const rig = view.actors.get(u.id);
    const y = rig.bodyPoint("center", v).y;
    const localY = (y - rig.root.position.y) / rig.root.scale.y;
    const fraction = (localY - rig.bounds.min.y) / (rig.bounds.max.y - rig.bounds.min.y);
    if (fraction < .3 || fraction > .7) throw Error(u.kind + " targets the base or the crest");
  }
  const towerRig = view.actors.get(tower.id);
  const helmetY = 491.59 * towerRig.root.scale.y;
  const footY = towerRig.bodyPoint("modelBase", v).y;
  near(towerRig.bodyPoint("center", v).y, (footY + helmetY) / 2, "tower statue midpoint");
  const sivirRig = view.actors.get(sivir.id);
  const parked = sivirRig.bodyPoint("center", v.clone());
  const sivirScale = sivirRig.profile.scale / 40; // Reference samples were measured at scene scale 40.
  near(sivirRig.bodyPoint("shieldRest", v).y - sivirRig.root.position.y, 42.145 * sivirScale, "Sivir resting shield height");
  near(parked.y - sivirRig.root.position.y, 29.005 * sivirScale, "Sivir body midpoint");
  const sourceRig = view.load(sivirRig.profile).scene;
  const rest = sourceRig.worldToLocal(sourceRig.getObjectByName("C_Buffbone_Glb_Center_Loc").getWorldPosition(v.clone()));
  const expectedShell = () => sivirRig.root.localToWorld(rest.clone());
  near(fx(personal).actor.root.localToWorld(v.set(0, 85, 0)).distanceTo(expectedShell()), 0, "Sivir resting shell");
  sivir.facing = {x: 1, y: 0};
  sivir.activity = "Windup";
  sivir.attack = {cycle: 1, start: 161, release: 169, end: 179, released: false};
  const block = ++seq;
  frame.cues = [{seq: block, tick: 162, fact: {kind: "effectBlocked", data: sivir.id}}];
  await draw(164, () => fx("blocked/" + block)?.actor);
  const posedSivir = sivirRig.socket("C_Buffbone_Glb_Center_Loc").getWorldPosition(v.clone());
  near(fx(granted).actor.root.getWorldPosition(v).distanceTo(posedSivir), 0, "external shield on Sivir");
  if (posedSivir.distanceTo(expectedShell()) < .1) throw Error("Sivir's pose must distinguish her two shields");
  for (const key of [personal, "blocked/" + block]) {
    const root = fx(key).actor.root;
    near(root.localToWorld(v.clone().set(0, 85, 0)).distanceTo(expectedShell()), 0, "Sivir shell and block on turn");
  }
  const impacts = [
    {kind: "spellContact", data: {key: "rewind_hit", target: sivir.id, position: sivir}},
    ...[["jax", "counter_strike:hit"], ["xin", "charge:hit"]].map(([kind, phase])=> ({
      kind: "actionPhase", data: {source: {kind, team: "Blue"},phase, target: sivir.id, position: sivir}})),
  ];
  frame.cues = impacts.map(fact => ({seq: ++seq, tick: 165, fact}));
  const bursts = frame.cues.map(e => (e.fact.kind === "spellContact" ? "skill-hit/" : "phase/") + e.seq);
  await draw(166, () => bursts.every(key => fx(key)?.actor));
  for (const key of bursts) near(fx(key).position.distanceTo(parked), 0, "per-target skill contact");
  // The same receiver has an allied disc shield and takes an enemy disc hit.
  // The shield follows the posed joint while both attack segments use the body.
  const solar = "unit/" + target.id + "/sun_disc/shield";
  // Test the rendered centre after per-emitter offsets, not just root + (0,100,0).
  const discCentre = (actor, layer, joint) => {
    const i = actor.track.layers.findIndex(l => l.name === layer);
    const batch = actor.batches.get(i);
    if (!batch?.mesh.visible) throw Error("missing shield layer " + layer);
    const position = v.clone().fromArray(batch.data.array, 1);
    near(actor.root.localToWorld(position).distanceTo(joint), 0, "disc " + layer + " follows joint");
  };
  target.visual = { solarAegis: [160, 999] };
  for (const segment of [0, 1]) {
    const tick = 167 + segment * 5;
    const key = "hit/" + ++seq;
    frame.cues = [{seq, tick, fact: {kind: "projectileHit", data: {
      projectile: 700 + segment, source_kind: "sun_disc", team: "Blue", segment,
      target: target.id, position: {x: target.x, y: target.y},
    }}}];
    await draw(tick + 1, () => fx(key)?.actor?.drawn && fx(solar)?.actor?.drawn);
    const checkDisc = () => {
      const hit = fx(key);
      if (hit.name !== "sun_disc/hit" || hit.hitReceiver !== target.id) throw Error("disc hit ownership");
      near(hit.actor.root.scale.x, 0.4, "disc hit scale");
      near(hit.actor.root.getWorldPosition(v).distanceTo(center()), 0, "disc hit follows body");
      const joint = model.bodyPoint("shieldBone", v.clone());
      if (joint.distanceTo(center()) < 0.1) throw Error("disc anchor fixture must distinguish body and shield");
      discCentre(fx(solar).actor, "Sphere", joint);
    };
    checkDisc();
    target.x += 12;
    target.facing = { x: 0, y: segment ? -1 : 1 };
    await draw(tick + 2);
    checkDisc();
  }
  const discRadius = target.radius;
  for (const growth of [.75, 1.3, 1]) {
    target.radius = discRadius * growth;
    await draw(175);
    discCentre(fx(solar).actor, "Sphere", model.bodyPoint("shieldBone", v.clone()));
  }
  target.visual = {};
  frame.cues = [];
  frame.impactTails = [{seq: ++seq, tick: 176, fact: {kind: "solarShieldBreak", data: target.id}}];
  const pop = "sun_disc/pop/" + target.id + "/176";
  for (const seek of [false, true]) {
    if (seek) view.reset();
    await draw(178, () => fx(pop)?.actor?.drawn);
    if (fx(solar)) throw Error("spent shield still attached");
    discCentre(fx(pop).actor, "shieldEdgeBright", view.actors.get(target.id).bodyPoint("shieldBone", v.clone()));
  }
  frame.impactTails = [];
  // A seek has no "fired" event. Rebuild the muzzle from the release radius
  // even when the shooter has changed size since firing.
  const shooters = ["ranged_minion", "siege_minion"].map((kind, i) =>
    ({ ...unit(kind, 301 + i), team: seat, radius: rules[kind].radius }));
  const heavy = { ...unit("super_minion", 303), team: 1, radius: rules.super_minion.radius };
  view.reset();
  frame.units = [heavy, ...shooters];
  frame.cues = [];
  frame.shots = shooters.map((u, i) => ({ ...shot, id: 800 + i, owner: u.id, team: seat,
    target: heavy.id, sourceKind: u.kind, born: 180, releaseRadius: u.radius,
    origin: { x: u.x, y: u.y }, position: { x: u.x, y: u.y + 1 }, empowered: false }));
  const readyShots = () => frame.shots.every(s => view.launches.has(s.id));
  await draw(181, readyShots);
  const heightsAtRelease = frame.shots.map(s => view.launches.get(s.id).world.y);
  const heavyRoot = view.actors.get(heavy.id).root.position.y;
  if (!(heavyRoot < -1)) throw Error("expected calibrated red super minion");
  for (const factor of [.7, 1.3, 1]) {
    heavy.radius = rules.super_minion.radius * factor;
    for (const u of shooters) u.radius = rules[u.kind].radius * (2 - factor);
    for (const s of frame.shots) s.releaseRadius = rules[s.sourceKind].radius * factor;
    view.reset();
    await draw(181, readyShots);
    near(view.actors.get(heavy.id).root.position.y, heavyRoot * factor, "snapshot support");
    frame.shots.forEach((s, i) => near(view.launches.get(s.id).world.y,
      heightsAtRelease[i] * factor, s.sourceKind + " release height on seek"));
  }
  // Both towers are targets. Check the particle and the particle-off endpoint.
  view.reset();
  frame.units = [0, 1].map(team => ({ ...unit("princess_tower", 350 + team),
    team, structure: true, x: team ? 450 : 140, y: team ? 260 : 900 }));
  frame.shots = frame.units.map((t, i) => ({ id: 900 + i, owner: 600 + i, team: 1 - i,
    target: t.id, sourceKind: "siege_minion", born: 190, origin: { x: t.x, y: t.y + 120 },
    position: { x: t.x, y: t.y }, contact: { from: { x: t.x, y: t.y + 6 }, tick: 196, fraction: 1 } }));
  await draw(197, () => frame.shots.every(s => fx("shot/" + s.id)?.actor));
  for (const s of frame.shots) {
    const midpoint = view.actors.get(s.target).bodyPoint("center", v.clone());
    near(midpoint.y, 88.486, "tower target height");
    near(fx("shot/" + s.id).position.distanceTo(midpoint), 0, "cannon at tower");
    near(view.homingOverlay(s, frame, 197).y,
      map.height / 2 + midpoint.z - midpoint.y * Math.sqrt(1 - map.projection ** 2) / map.projection,
      "cannon glyph at tower");
  }
  // The airborne ground reference stays fixed even when growth raises the target.
  view.reset();
  frame.shots = [];
  frame.units = [{ ...sword, radius: radius.get(sword.id) * 1.3 }, crystal];
  frame.cues = frame.units.flatMap((u, i) => {
    const position = { x: u.x, y: u.y };
    return [
      { seq: 910 + i * 2, tick: 200, fact: { kind: "projectileHit", data: {
        projectile: 905 + i, source_kind: "siege_minion", team: "Blue", baron: true,
        target: u.id, position, splash: [position, 60, !!u.air] } } },
      { seq: 911 + i * 2, tick: 200, fact: { kind: "actionPhase", data: {
        source: { kind: "lightning", team: "Blue" }, phase: "spell:strike", target: u.id, position } } },
    ];
  });
  await draw(201, () => ["hit/910", "phase/911", "hit/912", "phase/913"].every(key => fx(key)?.actor));
  if (view.actors.get(sword.id).bodyPoint("center", v).y <= 140) throw Error("expected clearance lift");
  near(fx("hit/910").position.y, 90, "Baron splash in air");
  near(fx("phase/911").position.y, 90, "lightning in air");
  near(fx("hit/912").position.y, 0, "Baron splash on ground");
  near(fx("phase/913").position.y, 0, "lightning on ground");
  // A seek after execution restores just the hit, without a living target or previous frame.
  view.reset();
  frame.cues = [];
  frame.units = [];
  frame.impactTails = [target, small].map((u, i) => ({
    seq: 920 + i, tick: 210, fact: { kind: "actionPhase", data: {
      source: { kind: "stellar_convergence", team: "Blue" }, phase: "spell:execute",
      target: u.id, targetAir: !!u.air, position: { x: u.x, y: u.y },
    } },
  }));
  await draw(212, () => ["phase/920", "phase/921"].every(key => fx(key)?.actor?.drawn));
  near(fx("phase/920").position.y, 90, "air execute after seek");
  near(fx("phase/921").position.y, 0, "ground execute after seek");
  view.reset();
  frame.impactTails = [target, small].map((u, i) => ({
    seq: 930 + i, tick: 220, fact: { kind: "spellContact", data: {
      key: "mega_inferno_bomb", radius: i ? 160 : 200, target: u.id, targetAir: !!u.air, position: { x: u.x, y: u.y },
    } },
  }));
  await draw(222, () => ["spell-contact/930", "spell-contact/931"].every(key => fx(key)?.actor?.drawn));
  near(fx("spell-contact/930").position.y, 90, "air inferno hit after seek");
  near(fx("spell-contact/931").position.y, 0, "ground inferno hit after seek");
  for (const key of ["spell-contact/930", "spell-contact/931"])
    near(fx(key).actor.root.scale.x, 0.4, "inferno hit independent of radius");
  view.dispose();
  canvas.remove();
  return heights;
}

const web = new URL("../", import.meta.url);
const bundle = await build({ bundle: true, write: false, stdin: {
  resolveDir: fileURLToPath(web),
  contents: `import { BattleModels } from "./src/battle-models"; import {drawHealthBar} from "./src/health-bars";
    import roster from "./src/roster-models.json"; import rules from "../content/battle_rules.json"; import maps from "../content/maps.json";
    import {flightRules} from "./src/model-height";
    window.inspect = seat => (${inspect})(BattleModels, drawHealthBar, roster, rules, maps[0], seat, flightRules);`,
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
