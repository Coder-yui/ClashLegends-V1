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
  const draw = async (tick, ready = () => true, bodies = frame.units.length) => {
    frame.tick = tick;
    const start = performance.now();
    do {
      view.render(frame, tick);
      if (view.actors.size === bodies && !view.effects.preparing && ready()) return;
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
  near(crystalModel.bodyPoint("dynamicCenter", v).y, crystalPoint(0.5), "shield on a boneless crystal");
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
  near(fx(shield).position.distanceTo(model.bodyPoint("dynamicCenter", v)), 0, "shield joint");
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
  frame.impactTails = [{seq: 403, tick: 20, fact: {kind: "spellContact", data: {
    key: "gnar_wallop_hit", target: target.id, position: {x: target.x, y: target.y},
  }}}];
  const slam = () => fx("skill-hit/403")?.actor;
  await draw(21, () => slam()?.drawn && slam().sources?.length);
  // Only the hit following the receiver should disappear. A committed ground
  // effect can have the same hitReceiver for occlusion and stay in the scene.
  const disks = view.ground.mesh.count;
  const goldKey = "unit/" + target.id + "/stasis/native/body";
  target.controls.push("Stasis");
  await draw(21, () => fx(goldKey)?.actor?.drawn);
  if (view.ground.mesh.count !== disks - 1 || !fx("phase/3")?.actor?.drawn || !slam()?.drawn || slam().sources ||
      fx("hit/1")?.actor?.root.visible || fx("phase/2")?.actor?.root.visible)
    throw Error("stasis did not separate body and ground contacts");
  target.controls.pop();
  frame.impactTails = [];
  await draw(22);
  if (view.ground.mesh.count !== disks || fx(goldKey)) throw Error("disk or gold skin after stasis");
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
  const fallY = [];
  for (let tick = 60; tick <= 84; tick++) {
    await draw(tick);
    for (const u of healed) {
      const fall = view.effects.attackSlow.get(u.id).effect, rig = view.actors.get(u.id);
      const base = rig.bodyPoint("modelBase", v);
      near(fall.root.position.x, base.x, "rain follows X");
      near(fall.root.position.z, base.z, "rain follows Z");
      near(fall.root.position.y, base.y + rig.effectBody.height / 2, "rain follows torso");
      near(fall.root.scale.x, rig.effectBody.bodyRadius, "rain radius follows wearer");
      near(fall.root.scale.z, fall.root.scale.x, "circular cross section");
      near(fall.root.scale.y, rig.effectBody.height, "rain spans model height");
      if (fall.drawn < 18 || !fall.root.material.depthTest) throw Error("missing depth-tested rain");
      let inner = 0, outer = 0;
      for (let i = 0; i < fall.drawn; i++) {
        const r = Math.hypot(fall.drops.getX(i), fall.drops.getZ(i));
        if (r > 1.001) throw Error("rain outside the cylinder");
        if (r < .6) inner++;
        if (r > .74) outer++;
      }
      if (!inner || !outer) throw Error("rain must fill the disk");
      if (u === small) fallY.push(fall.drops.getY(0));
    }
  }
  if (Math.max(...fallY) < .4 || Math.min(...fallY) > -.56) throw Error("missing full downward travel");
  for (let i = 1; i < fallY.length; i++)
    if (fallY[i] >= fallY[i-1] && fallY[i-1] > -.5) throw Error("stroke turned back inside the cylinder");
  const beforeWalk = {x:small.x, y:small.y, radius:small.radius, activity:small.activity, movementRate:1000};
  Object.assign(small, {activity:"March", movementRate:500, radius:12});
  Object.assign(small.visual, {moveSlow:true, walked:true});
  await draw(85);
  const groundTraces = () => [...view.effects.instances.values()].filter(f =>
    f.name === "status/move_slow" && f.sizeOwner === small.id);
  const slowTrail = () => groundTraces().find(f => f.cutoff === undefined);
  // One seat starts fresh, the other is already past the native emitter's end.
  if (seat) view.effects.slowPaths.get(small.id).start -= 200;
  if (slowTrail()) throw Error("first sample cannot invent a trail");
  for (let i=1; i<=8; i++) {
    if (i === 3) small.radius = 24;
    if (i === 7) small.radius = 40;
    if (i<5) small.x+=2; else small.y-=2;
    await draw(85+i, () => !!slowTrail()?.actor?.drawn);
  }
  const native = slowTrail().actor, layer = native.track.layers[0];
  if (!native.track.hostDrivenWake || layer.quadType !== 5 || layer.trail?.mode !== 1 ||
    !layer.textureFile || !layer.multFile || !layer.erosionFile)
    throw Error("missing original Global_Slow WAKE layer or texture");
  const strip = native.batches.get(0).mesh.geometry;
  if (strip.drawRange.count < 12) throw Error("missing walk samples");
  const sign = seat ? -1 : 1;
  const segments = strip.drawRange.count / 6;
  const world = i => {
    const pos = strip.attributes.position;
    return v.clone().fromBufferAttribute(pos,i).lerp(v.clone().fromBufferAttribute(pos,i+1),.5)
      .multiplyScalar(native.root.scale.x).applyQuaternion(native.root.quaternion);
  };
  const tail = world(segments*2), tip = world(0);
  near(tip.x, 0, "wake starts under the walker X");
  near(tip.z, 0, "wake starts under the walker Z");
  const initialGap = seat ? 0 : 2/3;
  near(tail.x * sign, -8 + initialGap, "trail follows original X");
  near(tail.z * sign, 8, "trail follows original Z");
  near(native.root.position.y + tip.y, .4, "wake starts at the arena surface");
  near(native.root.position.y + tail.y, .4, "wake stays on the arena surface");
  // Compare geometry with each particle's native, still expanding half-width.
  const widthRatio = i => {
    const pos = strip.attributes.position;
    const span = v.clone().fromBufferAttribute(pos,i).distanceTo(v.clone().fromBufferAttribute(pos,i+1));
    return span / (2 * native.batches.get(0).data.array[40*i+4]);
  };
  near(native.root.scale.x, .4, "common wake scale");
  near(widthRatio(0), 1, "large walker keeps native spread");
  near(widthRatio(24), 1, "normal walker keeps native spread");
  near(widthRatio(segments*2), 1, "small walker keeps native spread");
  const mesh = native.batches.get(0).mesh;
  if (!mesh.material.transparent || mesh.renderOrder <= view.ground.mesh.renderOrder)
    throw Error("wake lost behind the affiliation disk");
  const uv = strip.attributes.uv;
  near(Math.abs(uv.getX(0)-uv.getX(segments*2)), (16-initialGap)/(.4*500), "wake U follows travelled distance");
  const maskAt = i => uv.getX(i) + native.batches.get(0).data.array[40*i+31];
  near(maskAt(0), 0, "new mask edge");
  near(maskAt(segments*2), 1, "old mask edge");
  near(maskAt(2*Math.floor(segments/2)), Math.floor(segments/2)/segments, "mask covers a short walk");
  const contact = native.root.position.clone(), u0 = uv.getX(0);
  small.visual.walked = false;
  small.radius = 12;
  small.x += 8;
  await draw(94);
  if (slowTrail()) throw Error("outside displacement during pursuit produced a trail");
  const old = groundTraces()[0];
  if (!old || old.actor !== native || old.cutoff === undefined) throw Error("retired walk vanished");
  near(native.root.position.distanceTo(contact), 0, "footprint stayed behind");
  near(widthRatio(0), 1, "lingering wake keeps native spread");
  near(uv.getX(0), u0, "ground texture stayed put");
  small.visual.walked = true;
  small.x += 2;
  await draw(95);
  if (slowTrail()) throw Error("connected to the forced displacement");
  small.x += 1;
  await draw(95.5);
  if (groundTraces().length !== 2 || slowTrail().actor === native)
    throw Error("restarting dragged or erased an old trace");
  near(native.root.position.distanceTo(contact), 0, "restart moved an old trace");
  small.visual.moveSlow = false;
  small.movementRate = 1500;
  const wind = () => view.effects.haste.get(small.id)?.effect;
  await draw(96);
  if (wind().drawn !== 2 || wind().root.renderOrder <= view.ground.mesh.renderOrder)
    throw Error("wrong haste start or affiliation draw order");
  if (groundTraces().some(f => f.cutoff === undefined)) throw Error("expiry still emits");
  small.y -= 4;
  await draw(97);
  if (wind().drawn !== 3) throw Error("missing haste ribbon");
  Object.assign(small, beforeWalk);
  await draw(98);
  if (wind()) throw Error("movement effect survived expiry");
  const ctx = document.createElement("canvas").getContext("2d");
  for (const team of [0, 1]) {
    const ally = team === seat;
    for (const kind of ["nexus", "princess_tower", "melee_minion"]) {
      const u = unit(kind, 19);
      u.team = team;
      ctx.clearRect(0, 0, 300, 150);
      const offset = kind === "nexus" ? (ally ? 84 : -80) : kind === "princess_tower" ? (ally ? -40 : -76) : -10.5;
      drawHealthBar(ctx, u, ally, 150, 75 - offset, 1, 0, 45);
      const [r, g, b] = ctx.getImageData(144, kind === "melee_minion" ? 77 : 68, 1, 1).data;
      if ([r, g, b].join() !== (ally ? "57,148,239" : "242,71,66"))
        throw Error("health bar assigned to wrong side " + [kind, seat, team, r, g, b]);
    }
  }
  const bounds = (radius, x) => {
    ctx.clearRect(0, 0, 300, 150);
    const u = {...small, radius, visual:{blind:true}};
    drawHealthBar(ctx, u, true, 150, 135, 1, 0, 45, {head:{x, y:48}});
    const rgba = ctx.getImageData(0,0,300,85).data;
    const xs=[], ys=[];
    for (let i=3; i<rgba.length; i+=4) if (rgba[i]) {
      xs.push((i>>2)%300);
      ys.push(Math.floor((i>>2)/300));
    }
    if (!xs.length) throw Error("missing blind eye");
    near((Math.max(...xs)+Math.min(...xs)+1)/2, x, "blind follows head X");
    near((Math.max(...ys)+Math.min(...ys)+1)/2, 48, "blind follows head Y");
    return [Math.max(...xs)-Math.min(...xs)+1, Math.max(...ys)-Math.min(...ys)+1];
  };
  const eye = bounds(10,110);
  if (eye[0] < 23 || eye[0] > 29 || String(eye) !== String(bounds(46,190))) throw Error("blind size " + eye);
  let strokes = 0;
  const gradient = ctx.createLinearGradient.bind(ctx);
  ctx.createLinearGradient = (...args) => { if (args[1] < args[3]) strokes++; return gradient(...args); };
  drawHealthBar(ctx, small, true, 0, 0, .8, 0, 45.5, { fallbackSeat: seat });
  if (strokes < 18) throw Error("fallback stroke count " + strokes);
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
    return [pulse(small.id).pulse.root, view.effects.attackSlow.get(small.id).effect.root, rig.flakes,
      fx(poolKey).actor.root, fx(thunderKey).actor.root];
  };
  const read = () => refs().map(root => root.getWorldScale(v).y);
  const ready = () => pulse(small.id) && fx(poolKey)?.actor?.drawn && fx(thunderKey)?.actor?.drawn;
  small.radius = baseRadius;
  await draw(105, ready);
  const before = read(), same = refs();
  const baseFlakeScale = view.actors.get(small.id).flakes.material.uniforms.bodyScale.value;
  function checkSizes(growth, stage) {
    read().forEach((size, i) => near(size, before[i] * growth, stage + " target effect " + i));
    const rig = view.actors.get(small.id);
    const r = rig.bodyRange.radius * rig.root.scale.y;
    const thunder = fx(thunderKey).actor;
    near(fx(poolKey).actor.root.scale.y * 103.759, r, stage + " pool radius");
    near(thunder.root.scale.y * 156.478, r, stage + " lightning radius");
    if (thunder.sizeRules || fx(poolKey).actor.sizeRules) throw Error("double-scaled shield");
    const i = thunder.track.layers.findIndex((l, index) =>
      ["StartWipe", "darkBubbleBack", "etheralWaves"].includes(l.name) && thunder.batches.get(index)?.mesh.visible);
    const batch = thunder.batches.get(i);
    if (!batch?.mesh.visible) throw Error("missing lightning shell");
    const row = thunder.live.offsets[i] * thunder.track.width;
    near(batch.data.array[4] / thunder.live.rows[row + 4], 1, stage + " lightning shell width");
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
    near(shellCenter.distanceTo(rig.bodyPoint("dynamicCenter", v)), 0, "scaled shield joint");
  }
  small.radius = baseRadius * 1.3;
  view.reset(8);
  await draw(107, ready);
  checkSizes(1.3, "snapshot restored");
  near(pulse(small.id).start, 100, "snapshot healing phase");
  const shell = fx(poolKey).actor;
  small.controls.push("Stasis");
  const onlyGold = () => fx("unit/" + small.id + "/stasis/native/body")?.actor?.drawn;
  await draw(108, onlyGold);
  if (pulse(small.id).pulse.root.visible || shell.root.visible || fx(thunderKey)?.actor?.root.visible ||
      view.actors.get(small.id).flakes.visible || view.effects.attackSlow.has(small.id))
    throw Error("stasis left an attached layer visible");
  small.radius = baseRadius;
  await draw(109);
  small.controls.pop();
  await draw(110, ready);
  checkSizes(1, "resized during stasis");
  if (fx(poolKey).actor !== shell || !shell.root.visible || !pulse(small.id).pulse.root.visible ||
      pulse(small.id).start !== 100 || !view.actors.get(small.id).flakes.visible)
    throw Error("valid layers did not resume at original age");
  small.controls.push("Stasis");
  view.reset(8);
  await draw(111, onlyGold);
  if (pulse(small.id)?.pulse.root.visible || fx(poolKey)?.actor?.root.visible)
    throw Error("seek into stasis showed an attached layer");
  small.controls = [];
  view.effects.quality = "off";
  await draw(115);
  if (!view.effects.attackSlow.has(small.id)) throw Error("status missing with decorative particles off");
  small.visual.attackSlow = false;
  await draw(116);
  if (view.effects.attackSlow.has(small.id)) throw Error("rain survived the status");
  // A passive contact uses the two object positions, even when the current pose
  // faces elsewhere. Seat 0 reads the committed vector, seat 1 a legacy frame.
  view.effects.quality = "high";
  const original = { x: sword.x, y: sword.y, facing: sword.facing };
  Object.assign(sword, {x: small.x - 36, y: small.y - 48, facing: {x: -1, y: 0}});
  const contactAxis = {x: .6, y: .8};
  frame.cues = [{seq: 10, tick: 117, fact: {kind: "damage", data: {
    source: sword.id, target: small.id, contact: {passive: true, form: true},
    ...(!seat && {direction: contactAxis}),
  }}}];
  await draw(118, () => fx("contact/10")?.actor?.drawn);
  Object.assign(sword, original);
  await draw(119);
  const passive = fx("contact/10").actor;
  near(v.set(0, 0, 1).applyQuaternion(passive.root.quaternion)
    .distanceTo(v.clone().set(sign * contactAxis.x, 0, sign * contactAxis.y)), 0, "passive contact axis");
  frame.cues = [];
  // A tower keeps firing at one spot while the recipient alternates attack clips.
  model = view.actors.get(target.id);
  target.controls = [];
  target.visual = { lightningShieldStart: 117, poolShield: true, poolShieldStart: 117 };
  const tower = { ...unit("princess_tower", 201), team: 0, structure: true, x: target.x + 90, y: target.y + 130 };
  frame.units.push(tower);
  const fixed = center();
  const liveJoint = model.bodyPoint("dynamicCenter", v.clone());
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
      const posed = model.bodyPoint("dynamicCenter", v.clone());
      near(posed.distanceTo(model.socket("C_Buffbone_Glb_Chest_Loc").getWorldPosition(v)), 0, "direct attack chest");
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
  // A zero-duration cast can be consumed before the next snapshot.
  // Keep its shared contact flash without resurrecting the full shell.
  const castShield = ++seq, block = ++seq, night = ++seq, stopped = ++seq;
  frame.cues = [
    {seq: castShield, tick: 162, fact: {kind: "cast", data: {
      caster: target.id, skill: "nocturne.shroud-of-darkness", origin: target, direction: target.facing}}},
    {seq: block, tick: 162, fact: {kind: "effectBlocked", data: sivir.id}},
    {seq: night, tick: 162, fact: {kind: "effectBlocked", data: target.id}},
    {seq: stopped, tick: 162, fact: {kind: "projectileDefended", data: {
      projectile: 999, path: "homing", defense: "shield", position: target, target: target.id}}},
  ];
  await draw(164, () => fx("blocked/" + block)?.actor && fx("blocked/" + night)?.actor);
  const nightBlock = fx("blocked/" + night);
  if ([...view.effects.instances.values()].some(effect => effect.name === "nocturne/shield"))
    throw Error("An already consumed shield must not play as a new cast");
  near(nightBlock.actor.root.localToWorld(v.clone().set(0,85,0)).distanceTo(
    view.actors.get(target.id).bodyPoint("shieldRest", v.clone())), 0, "airborne shield contact");
  if ([...view.effects.instances.keys()].some(k => k.startsWith("hit/" + stopped)))
    throw Error("blocked projectile played a weapon hit");
  const posedSivir = sivirRig.bodyPoint("dynamicCenter", v.clone());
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
  for (const key of bursts) {
    const contact = fx(key);
    const point = contact.name === "xin_dash/hit" ? parked.clone().setY(0) : parked;
    near(contact.position.distanceTo(point), 0, contact.name + " contact");
  }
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
    const direction = {x: segment ? -.8 : .8, y: .6};
    target.facing = direction;
    frame.cues = [{seq, tick, fact: {kind: "projectileHit", data: {
      projectile: 700 + segment, source_kind: "sun_disc", team: "Blue", segment,
      ...(segment && {direction}), // Also exercise legacy receiver-facing recovery.
      target: target.id, position: {x: target.x, y: target.y},
    }}}];
    await draw(tick + 1, () => fx(key)?.actor?.drawn && fx(solar)?.actor?.drawn);
    const checkDisc = () => {
      const hit = fx(key);
      if (hit.name !== "sun_disc/hit" || hit.hitReceiver !== target.id) throw Error("disc hit ownership");
      near(hit.actor.root.scale.x, 0.4, "disc hit scale");
      const axis = v.clone().set(0, 0, 1).applyQuaternion(hit.actor.root.quaternion);
      near(axis.distanceTo(v.set(sign * direction.x, 0, sign * direction.y)), 0, "disc hit keeps contact facing");
      near(hit.actor.root.getWorldPosition(v).distanceTo(center()), 0, "disc hit follows body");
      const joint = model.bodyPoint("dynamicCenter", v.clone());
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
    near(fx(solar).actor.root.scale.y * 124.629, model.bodyRange.radius * model.root.scale.y, "solar radius");
    discCentre(fx(solar).actor, "Sphere", model.bodyPoint("dynamicCenter", v.clone()));
  }
  target.visual = {};
  frame.cues = [];
  frame.impactTails = [{seq: ++seq, tick: 176, fact: {kind: "solarShieldBreak", data: target.id}}];
  const pop = "sun_disc/pop/" + target.id + "/176";
  for (const seek of [false, true]) {
    if (seek) view.reset();
    await draw(178, () => fx(pop)?.actor?.drawn);
    if (fx(solar)) throw Error("spent shield still attached");
    discCentre(fx(pop).actor, "shieldEdgeBright", view.actors.get(target.id).bodyPoint("dynamicCenter", v.clone()));
  }
  frame.impactTails = [];
  // A seek has no "fired" event. Rebuild the muzzle from the release radius
  // even when the shooter has changed size since firing.
  const shooters = ["ranged_minion", "siege_minion"].map((kind, i) =>
    ({ ...unit(kind, 301 + i), team: seat, radius: rules[kind].radius }));
  const heavy = { ...unit("super_minion", 303), team: 1 - seat, radius: rules.super_minion.radius };
  view.reset();
  frame.units = [heavy, ...shooters];
  frame.cues = [];
  frame.shots = shooters.map((u, i) => ({ ...shot, id: 800 + i, owner: u.id, team: seat,
    target: heavy.id, sourceKind: u.kind, born: 180, releaseRadius: u.radius,
    origin: { x: u.x, y: u.y }, position: { x: u.x, y: u.y + 1 }, empowered: false }));
  const readyShots = () => frame.shots.every(s => view.launches.has(s.id));
  await draw(181, readyShots);
  if (view.actors.get(heavy.id).profile.asset !== "super-chaos" ||
      shooters.some(u => !view.actors.get(u.id).profile.asset.endsWith("-order")))
    throw Error("minion models do not match the viewer");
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
  for (const tower of frame.units) {
    const side = tower.team === seat ? "blue" : "red";
    const model = view.actors.get(tower.id);
    if (model.profile.asset !== "princess_tower-" + side ||
        (model.root.position.z > 0) !== (tower.team === seat))
      throw Error("tower color or position mismatched for seat " + seat);
  }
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

  // A seek restores every W contact, including a stationary victim. A shield emits no contact.
  for (const [hit, pushed] of [[false, false], [true, false], [true, true]]) {
    view.reset();
    const victim = { ...unit("training_unit_dummy", 49), x: 300, y: pushed ? 650 : 660, team: 0 };
    frame.units = [{ ...unit("reksai", 48), x: 300, y: 740 }, victim];
    frame.effectPaths = [{ kind: "reksai", owner: 48, team: "Red", start: 200, impact: 220, end: 280,
      path: [{x: 300, y: 900}, {x: 300, y: 740}], burrowHit: hit }];
    frame.impactTails = hit ? [{seq: 940, tick: 220, fact: {kind: "actionPhase", data: {
      source: {kind: "reksai", team: "Red", owner: 48}, phase: "deploy:hit",
      target: victim.id, position: {x: 300, y: 660},
    }}}] : [];
    const landing = name => fx("travel/48/200/reksai/" + name);
    await draw(223, () => landing(hit ? "knockup" : "emerge_cast")?.actor?.drawn &&
      (!hit || view.effects.rocks.owners.has(48)) && (!hit || fx("phase/940")?.actor?.drawn));
    if (landing(hit ? "emerge_cast" : "knockup") || view.effects.rocks.owners.has(48) !== hit)
      throw Error("W landing duplicated or misplaced rocks");
    const vortex = fx("phase/940");
    if (!!vortex !== hit) throw Error("W target must match the contact");
    if (!vortex) continue;
    if (vortex.name !== "reksai/emerge" || vortex.hitReceiver !== victim.id ||
        vortex.followAnchor?.slot !== "ground") throw Error("W target socket");
    near(vortex.actor.root.scale.x, .4, "W vortex scale");
    near(vortex.position.y, 0, "W vortex ground");
    near(vortex.position.z, (victim.y - map.height / 2) * (seat ? -1 : 1), "W vortex follows push");
    for (const i of [0, 1])
      if (!vortex.actor.batches.get(i)?.mesh.visible) throw Error("missing W vortex or flash");
  }
  frame.effectPaths = [];

  // Only confirmed contacts create target particles. A dodging primary
  // cannot promote the next victim, even on the last Q charge or a seek.
  for (const kind of ["reksai", "nest_reksai", "enraged_reksai"]) {
    view.reset();
    frame.cues = frame.impactTails = [];
    const caster = { ...unit(kind, 51), x: 300, y: 740 };
    const victims = ["training_unit_dummy", "super_minion"].map((k, i) => ({
      ...unit(k, 52 + i), x: 300 + i * 58, y: 660, team: 0, radius: rules[k]?.radius ?? 18,
    }));
    frame.units = [caster, ...victims];
    await draw(220);
    const contacts = victims.map((u, i) => ({seq: 950 + i, tick: 221, fact: {kind: "damage", data: {
      source: caster.id, source_kind: kind, target: u.id, secondary: !!i,
      contact: { empowered: kind === "reksai" }, position: {x: u.x, y: u.y}, direction: {x: u.x-caster.x, y: -80},
    }}}));
    const normal = {seq: 948, tick: 221, fact: {kind: "damage", data: {
      source: caster.id, target: victims[0].id, contact: {empowered: false},
    }}};
    if (kind !== "enraged_reksai") {
      frame.cues = [normal];
      await draw(221);
      if (fx("contact/948")) throw Error(kind + " ordinary hit spawned a Q particle");
    }
    if (kind === "nest_reksai") continue;
    frame.cues = frame.impactTails = contacts;
    await draw(223, () => contacts.every(e => fx("contact/" + e.seq)?.actor?.drawn));
    const verify = (i) => {
      const victim = victims[i], hit = fx("contact/" + contacts[i].seq);
      if (hit.name !== (i ? "reksai/q_aoe_tar" : "reksai/q_main_tar") ||
          hit.sizeOwner !== victim.id || hit.hitReceiver !== victim.id) throw Error(kind + " Q victim");
      near(hit.actor.root.scale.x, .4, "Q impact scale");
      const center = view.actors.get(victim.id).bodyPoint("center", v.clone());
      near(hit.position.distanceTo(center), 0, "Q impact anchor");
      const flash = hit.actor.batches.get(1);
      if (!flash?.mesh.visible) throw Error(hit.name + " missing flash");
      const point = v.fromArray(flash.data.array, 1).applyMatrix4(hit.actor.root.matrixWorld);
      near(point.y, center.y, "Q flash centre");
    };
    verify(0);
    verify(1);
    view.reset(951);
    frame.units = victims;
    victims[1].x += 26;
    frame.cues = [];
    frame.impactTails = [contacts[1]];
    await draw(224, () => fx("contact/951")?.actor?.drawn);
    if (fx("contact/950")) throw Error(kind + " dodged primary played on seek");
    verify(1);
  }

  // Both weapons keep a muzzle cue on blind. Minigun Cas contains its own
  // tracer, so also check the active emitter selection in the particle actor.
  for (const form of [false, true]) {
    view.reset();
    const shooter = {...unit("jinx",51), x:300, y:740, alternateForm:form};
    frame.units = [shooter, {...unit("super_minion",52), x:300, y:550, team:0}];
    frame.shots = frame.impactTails = [];
    frame.cues = [{seq:952,tick:219,fact:{kind:"attackReleased", data:{
      source:51,target:52,attack:{form},missed:true,
    }}}];
    await draw(220, () => fx("muzzle/952")?.actor);
    const muzzle = fx("muzzle/952");
    if (form) {
      if (!muzzle.actor.onlyLayers?.has("Muzzle_Flash") || muzzle.actor.onlyLayers.has("bullet"))
        throw Error("blind tracer");
    } else if (muzzle.name !== "jinx/rocket_cast") throw Error("missing rocket muzzle");
    if ([...view.effects.instances.values()].some(i=>i.shot || i.name==="jinx/rocket_hit"))
      throw Error("fake projectile on blind");
  }

  // Preparing a skill doesn't swing the axe or create an area at the old location.
  for (const [kind, skill, system] of [
    ["nocturne", "nocturne.umbra-blades", "nocturne/cleave"],
    ["darius", "darius.noxian-guillotine", "darius/execute"],
  ]) {
    view.reset();
    const caster = {...unit(kind, 51), x:300, y:740, castEnd:219, castStart:219, air:kind==="nocturne"};
    frame.units = [caster];
    frame.impactTails = [];
    frame.cues = [{seq:952,tick:219,fact:{kind:"cast",data:{
      caster:51, skill, origin:{x:290,y:870}, direction:caster.facing,
    }}}];
    await draw(219);
    const active = () => [...view.effects.instances.values()].filter(i=>i.name===system);
    if (active().length) throw Error("armed without a target: " + kind);
    const release = {source:51, target:52, skill, attack:{empowered:true}, position:caster, direction:caster.facing};
    if (kind==="nocturne") {
      frame.cues = [{seq:953,tick:220,fact:{kind:"attackReleased",data:{...release,missed:true}}}];
      await draw(220);
      if (active().length) throw Error("blind area on miss");
    }
    frame.cues = [{seq:954,tick:221,fact:{kind:"attackReleased",data:release}}];
    await draw(222, () => active()[0]?.actor);
    if (active().length!==1 || active()[0].start!==221) throw Error("release trigger " + kind);
    if (kind==="nocturne") near(active()[0].scale*175,rules.nocturne.active_skills[1].cleave_radius,"cleave rim");
  }

  // A baseline and its following live events can first reach the same paint.
  {
    view.reset(956);
    const victim = {...unit("super_minion", 52), x: 300, y: 660};
    frame.units = [victim];
    frame.impactTails = [];
    frame.presentation.contactTails = [{seq:956, tick:221, fact:{kind:"damage",data:{
      source:51, source_kind:"masteryi", sourceTeam:0, target:victim.id, contact:{cycle:3,segment:2,hitIndex:1},
      position:{x:300,y:660}, absorbed:26, lost:0,
    }}}];
    frame.cues = [{seq:957, tick:222, fact:{kind:"effectBlocked",data:victim.id}}];
    await draw(223, () => fx("contact/956")?.actor && fx("blocked/957")?.actor);
    if (fx("contact/956").name !== "masteryi/hit_1" || fx("contact/956").start !== 221)
      throw Error("lost original follow-up on a seek");
    delete frame.presentation.contactTails;
  }

  // A ground attack owns one independent blast even with two legal contacts.
  {
    view.reset();
    const point = {x:300,y:660};
    frame.units = [];
    const blast = {seq:960,tick:222,fact:{kind:"actionPhase",data:{
      source:{kind:"ziggs",team:"Blue",owner:856}, phase:"bomb:basic_impact",position:point,
    }}};
    frame.cues = [blast, ...[52,53].map((target,i)=>({seq:961+i,tick:222,fact:{kind:"projectileHit",data:{
      source_kind:"ziggs", team:"Blue", path:"ground", target, projectile:856, position:point,
    }}}))];
    await draw(223, () => fx("phase/960")?.actor);
    if (fx("phase/960").name!=="ziggs/basic_hit" || fx("hit/961") || fx("hit/962"))
      throw Error("duplicated ground impact");
    view.reset(963);
    frame.cues = [];
    frame.presentation.contactTails = [{seq:963, tick:222, receiver:{
      ...point, air:true, facing:{x:0,y:1}, radius:20, structure:false,
    }, fact:{kind:"effectBlocked", data:52}}];
    await draw(223, () => fx("blocked/963")?.actor);
    near(fx("blocked/963").actor.root.localToWorld(v.clone().set(0,85,0)).y, heights.nocturne.center,
      "shield centre without its wearer");
    delete frame.presentation.contactTails;
  }

  // Volatile Powder is an instant contact. Both the caster and a lethal
  // receiver may already be gone on a seek. An unbound flash stays at impact.
  {
    view.reset();
    frame.impactTails = [];
    const keg = { ...unit("powder_keg", 55), x: 190, y: 650, structure: true, deployStart: 223 };
    const barrelTarget = { ...unit("training_unit_dummy", 56), team: 0, x: 300, y: 650 };
    frame.units = [keg, barrelTarget];
    await draw(223, () => fx("keg-warning/55")?.actor?.drawn);
    const rim = fx("keg-warning/55");
    if (rim.name !== "powder_keg/warning_" + (seat ? "ally" : "enemy")) throw Error("wrong keg rim");
    near(rim.scale * 565.5, rules.powder_keg.death_burst_radius, "keg rim");
    frame.units = [barrelTarget];
    const contact = { seq: 940, tick: 224, fact: { kind: "spellContact", data: {
      key: "powder_keg", target: 56, radius: 18, direction: {x: 1, y: 0}, position: {x: 300, y: 650},
    } } };
    frame.cues = frame.impactTails = [contact];
    const contactFx = () => fx("spell-contact/940");
    await draw(224, () => contactFx()?.actor?.drawn);
    if (fx("keg-warning/55")) throw Error("keg warning outlasted its owner");
    const flash = () => {
      const actor = contactFx().actor;
      return v.fromArray(actor.batches.get(0).data.array, 1).applyMatrix4(actor.root.matrixWorld).clone();
    };
    const center = view.actors.get(56).bodyPoint("center", v.clone());
    near(flash().distanceTo(center), 0, "keg flash centre");
    barrelTarget.x += 45;
    for (const seek of [false, true]) {
      if (seek) view.reset(contact.seq);
      frame.cues = [];
      await draw(227, () => contactFx()?.actor?.drawn);
      near(flash().distanceTo(center), 0, "detached keg flash");
      near(contactFx().position.distanceTo(center), 45, "keg spark anchor");
    }
  }

  // Compare the same model on both teams, from each seat. The flash changes
  // the actual framebuffer while the static target and HUD stay in place.
  view.reset();
  frame.impactTails = [];
  frame.units = ["ashe", "ashe", "princess_tower", "apex_turret",
    "training_unit_dummy", "powder_keg", "melee_minion", "ranged_minion"].map((kind, i) => ({
    ...unit(kind, i + 1), team: i % 2, x: 90 + 180 * (i % 4), y: i < 4 ? 420 : 860,
    radius: rules[kind]?.radius ?? 30, structure: kind === "princess_tower" || rules[kind]?.type === "building",
  }));
  const damage = (u, tick, killed = false) => ({ seq: ++seq, tick,
    fact: { kind: "damage", data: { target: u.id, source: 900, lost: 10, killed } } });
  await draw(230);
  const rigs = frame.units.map(u => view.actors.get(u.id));
  const gl = view.renderer.getContext();
  const pixels = rig => {
    const point = rig.bodyPoint("center", v).project(view.camera);
    const rgba = new Uint8Array(80 * 80 * 4);
    gl.readPixels((point.x + 1) * canvas.width / 2 - 40, (point.y + 1) * canvas.height / 2 - 40,
      80, 80, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    return rgba;
  };
  const unlit = rigs.map(pixels);
  const aim = rigs[0].bodyPoint("center", v.clone()), bar = view.bars.get(1);
  frame.cues = frame.units.map((u, i) => damage(u, 230, i === 7));
  for (const i of [4, 5]) frame.units[i].bodyAction = ["hit", 230, frame.cues[i].seq];
  await draw(230);
  for (const i of [0, 1, 2, 3, 6]) {
    const after = pixels(rigs[i]), ally = frame.units[i].team === seat;
    let changed = 0;
    for (let j = 0; j < after.length; j += 4) {
      const red = after[j] - unlit[i][j], blue = after[j + 2] - unlit[i][j + 2];
      if ((ally ? blue - red : red - blue) > 25) changed++;
    }
    if (changed < 60) throw Error("missing team flash " + [seat, i, changed]);
  }
  const roll = () => rigs[0].root.rotation.z;
  const kick = roll();
  if (Math.abs(kick) < .01 || Math.abs(kick) > .08 || !rigs[1].root.rotation.z || !rigs[6].root.rotation.z)
    throw Error("expected small hit shake for both teams and minions");
  for (const i of [2, 3, 4, 5, 7]) near(rigs[i].root.rotation.z, 0, "building, hit clip or lethal shake");
  if (rigs[4].playing().clip !== "Hit" || rigs[5].playing().clip !== "Timer") throw Error("lost dedicated hit clip");
  near(rigs[0].bodyPoint("center", v).distanceTo(aim), 0, "hit moved static target");
  near(view.bars.get(1), bar, "hit moved health bar");
  await draw(230);
  near(roll(), kick, "paused hit accumulated roll");
  frame.cues = [damage(frame.units[0], 231)];
  await draw(231);
  if (roll() * kick >= 0 || Math.abs(roll()) >= Math.abs(kick))
    throw Error("rapid hit restarted the reaction or failed to recoil");
  near(rigs[2].hitStrength.value, .11, "tower flash halfway through its fade");
  await draw(231.99);
  if (rigs[0].surface !== "hit") throw Error("flash ended before 100 ms");
  await draw(232);
  if (rigs[0].surface === "hit" || rigs[2].surface === "hit" || !roll())
    throw Error("100 ms flash must end before the shake");
  await draw(233);
  near(roll(), 0, "residual hit shake");
  frame.cues = [damage(frame.units[0], 234)];
  await draw(234);
  near(roll(), kick, "next hit after cooldown");
  view.render(frame, 234, 237);
  near(roll(), 0, "hit held through the end of the match");
  if (rigs[0].surface === "hit") throw Error("hit tint held through the end of the match");
  view.reset(seq);
  await draw(234);
  near(view.actors.get(1).root.rotation.z, 0, "hit replayed on seek");

  // The second archer plays the same clip without taking damage.
  frame.units = frame.units.slice(0, 2);
  const swing = { cycle: 1, start: 248, release: 252, end: 264 };
  for (const [tick, clip, state] of [
    [242, "Run", { activity: "March", since: 240, movementRate: 1000 }],
    [250, "Attack1", { activity: "Windup", attack: { ...swing, released: false } }],
    [255, "Attack1", { activity: "Recover", attack: { ...swing, released: true } }],
    [268, "Spell2", { skill: "ashe.volley", castStart: 266, impactTick: 272, castEnd: 282 }],
  ]) {
    frame.units = frame.units.map(u => ({ ...u, activity: "Idle", attack: null, ...state }));
    frame.cues = [];
    await draw(tick - 1);
    frame.cues = [damage(frame.units[0], tick)];
    for (const at of [tick, tick + 1]) {
      await draw(at);
      const hit = view.actors.get(1), control = view.actors.get(2);
      if (!hit.root.rotation.z || control.root.rotation.z || hit.playing().clip !== clip || control.playing().clip !== clip)
        throw Error("hit overlay interrupted " + clip + " at " + at);
      near(hit.playing().time, control.playing().time, clip + " playback during hit");
    }
  }
  const archer = frame.units[0], frozenRig = view.actors.get(archer.id);
  const setFreeze = tick => {
    archer.frozen = tick !== undefined;
    archer.controls = archer.frozen ? ["Freeze"] : [];
    archer.frozenPose = archer.frozen ? { tick, controls: [] } : undefined;
  };
  setFreeze(269);
  await draw(269);
  near(frozenRig.root.rotation.z, 0, "freeze must cancel active roll immediately");
  setFreeze();
  await draw(270);
  near(frozenRig.root.rotation.z, 0, "thaw resumed cancelled roll");
  setFreeze(271);
  await draw(271);
  const heldTime = frozenRig.playing().time;
  frame.cues = [damage(archer, 272)];
  await draw(272);
  if (frozenRig.surface !== "freeze" || !frozenRig.hitStrength.value)
    throw Error("frozen target lost ice or hit flash");
  near(frozenRig.playing().time, heldTime, "frozen cast advanced on damage");
  near(frozenRig.root.rotation.z, 0, "hit shook frozen target");
  setFreeze();
  await draw(273);
  near(frozenRig.root.rotation.z, 0, "hit during freeze shook target after thaw");
  frame.cues = [damage(archer, 276)];
  await draw(276);
  near(frozenRig.root.rotation.z, kick, "new hit after thaw must shake");
  // At their actual speeds, the Herald needs more clearance than a minion,
  // even though it travels less distance in the same amount of time.
  view.reset();
  frame.cues = [];
  frame.units = ["melee_minion", "rift_herald"].map((kind, i) => ({
    ...unit(kind, i+1), x: 180+i*360, y: 480, radius: rules[kind].radius,
    activity: "March", movementRate: 1500, visual: {walked: true},
  }));
  for (let i=0; i<=35; i++) {
    for (const u of frame.units) u.y += rules[u.kind].speed*1.5/20;
    await draw(280+i);
  }
  const trails = frame.units.map(u => {
    const wind = view.effects.haste.get(u.id).effect;
    const geometry = wind.root.geometry, position = geometry.attributes.position;
    const height = view.actors.get(u.id).effectBody.height;
    let low = Infinity, high = -Infinity, width = 0, length = 0, orbit = 0;
    const n = geometry.drawRange.count/3 + wind.drawn*2;
    for (let i=0; i<n; i+=2) {
      if (geometry.attributes.coordIn.getZ(i) < 0) {
        const y = (position.getY(i) + position.getY(i+1)) / 2;
        const x = (position.getX(i) + position.getX(i+1)) / 2;
        const z = (position.getZ(i) + position.getZ(i+1)) / 2;
        orbit = Math.max(orbit, Math.hypot(x, z));
        low = Math.min(low, y);
        high = Math.max(high, y);
      } else {
        width = Math.max(width, Math.abs(position.getX(i)));
        length = Math.max(length, -sign*position.getZ(i));
      }
    }
    if (wind.drawn !== 3 || low > height*.1 || high < height*.9 || !wind.root.material.depthTest)
      throw Error("haste arcs must wrap the full model " + u.kind);
    return {width, length, orbit};
  });
  const ratio = frame.units[1].radius / frame.units[0].radius;
  near(trails[1].width / trails[0].width, ratio, "haste width follows collision radius alone");
  near(trails[1].orbit / trails[0].orbit, ratio, "wind arc follows collision radius alone");
  if (trails[1].length < 2*trails[0].length || !trails[0].length)
    throw Error("haste trail too small for Herald " + JSON.stringify(trails));
  // The two large turret actions share one ANM but not the release frame.
  // Compare the blended live socket, rendered projectile and a source-less seek.
  const turretSamples = [];
  for (const [kind, cycle, clip, marker] of [
    ["apex_turret", 1, "Attack1", .431667],
    ["apex_turret", 1, "Attack_Beam", 13 / 30],
    ["evolution_turret", 1, "Attack1", .425833],
    ["evolution_turret", 2, "Attack2", .425833],
  ]) {
    view.reset();
    const small = kind === "evolution_turret", laser = clip === "Attack_Beam";
    const born = 360, start = born - (small ? 4 : 8);
    const facing = {x: -.6, y: .8};
    const gun = { ...unit(kind, 310), team: 0, structure: true, x: 380, y: 500, facing,
      radius: rules[kind].radius, activity: "Windup", since: start,
      attack: {start, release: born, end: start + (small ? 16 : 30), cycle, empowered: laser, released: false} };
    const at = d => ({x: gun.x + d * facing.x, y: gun.y + d * facing.y});
    const victim = {...unit("super_minion", 311), ...at(225)};
    const step = laser ? 45 : small ? 25 : 21;
    const shot = { id: 312, owner: gun.id, sourceKind: kind, team: 0, target: laser ? 0 : victim.id,
      born, cycle, releaseFacing: facing, releaseRadius: gun.radius, origin: at(0),
      position: at(step), empowered: laser, volley: false, direction: laser ? facing : null };
    frame.units = [gun, victim];
    frame.cues = [];
    frame.shots = [];
    await draw(start);
    await draw(born - 1);
    const rig = view.actors.get(gun.id);
    const muzzle = () => rig.socket(small ? "Rocket" : "Buffbone_Glb_Weapon_1").getWorldPosition(v.clone());
    const head = () => small || laser ? fx("shot/312")?.position : view.effects.artillery.get("shot/312")?.root.position;
    const before = muzzle();
    if (small && fx("unit/310/evolution_turret/spawn/repair")) throw Error("repair before cast");
    if (small && cycle === 2) {
      // A real instant repair has neither a current skill nor a visible loadout.
      gun.castStart = gun.castEnd = gun.impactTick = born;
    }
    gun.activity = "Recover";
    gun.attack.released = true;
    frame.shots = [shot];
    frame.cues = [{seq: ++seq, tick: born, fact: {kind: "fired", data: [gun.id, shot.target, shot.id]}}];
    await draw(born, () => !!head());
    const pose = rig.playing(true), launch = muzzle();
    if (pose.clip !== clip) throw Error(kind + " expected " + clip);
    near(pose.time, marker, clip + " marker");
    near(pose.weight, 1, clip + " weight");
    near(head().distanceTo(launch), 0, clip + " first frame");
    if (small && cycle === 2) {
      const repair = fx("unit/310/evolution_turret/spawn/repair");
      if (repair?.start !== born || repair.stop !== born + 40) throw Error("instant repair missed its window");
    }
    frame.cues = [];
    shot.position = at(2 * step);
    await draw(born + 1);
    const after = muzzle();
    shot.position = at(4 * step);
    await draw(born + 3);
    const airborne = head().clone();
    if (laser) {
      near(airborne.y, launch.y, "laser retains release height");
      near(airborne.x, sign * (shot.position.x - map.width / 2), "laser locked x");
      near(airborne.z, sign * (shot.position.y - map.height / 2), "laser locked z");
    }
    frame.units = [victim];
    view.reset();
    await draw(born + 3, () => !!head());
    const error = head().distanceTo(airborne);
    near(view.launches.get(shot.id).world.distanceTo(launch), 0, clip + " recovered muzzle");
    near(error, 0, clip + " flight on seek");
    turretSamples.push({kind, clip, marker, before, launch, after, airborne, error});
  }
  // One head pose launches the whole volley, even for targets on opposite
  // sides. A mid-flight seek must not infer facing from each shot's path.
  const boxSamples = [];
  for (const radiusFactor of [1, 1.3, .75, 1]) {
    view.reset();
    const born = 380, start = born - 5, facing = { x: -.6, y: .8 };
    const box = { ...unit("jack_in_the_box", 350), team: 0, structure: true, x: 360, y: 500,
      radius: rules.jack_in_the_box.radius * radiusFactor, facing, activity: "Windup", since: start,
      attack: { start, release: born, end: start + 20, cycle: 1, released: false } };
    const at = (side, d) => ({ x: box.x + side * d * facing.x, y: box.y + side * d * facing.y });
    const victims = [1, -1].map((side, i) => ({ ...unit("super_minion", 351 + i), ...at(side, 175) }));
    const shots = victims.map((target, i) => ({ id: 353 + i, owner: box.id, sourceKind: box.kind,
      team: 0, target: target.id, born, cycle: 1, releaseFacing: facing, releaseRadius: box.radius,
      origin: at(1, 0), position: at(i ? -1 : 1, 26), volley: false, direction: null }));
    const positions = () => shots.map(s => fx("shot/" + s.id)?.position.clone());
    frame.units = [box, ...victims];
    frame.shots = [];
    frame.cues = [];
    await draw(start);
    await draw(born - 1);
    const rig = view.actors.get(box.id);
    near(rig.root.scale.y, rig.profile.scale, "building radius does not scale the rig");
    const head = () => rig.socket("head").getWorldPosition(v.clone());
    const before = head();
    box.activity = "Recover";
    box.attack.released = true;
    box.castStart = box.castEnd = box.impactTick = born;
    frame.shots = shots;
    frame.cues = shots.map(s => ({seq: ++seq, tick: born, fact: {kind: "fired", data: [box.id, s.target, s.id]}}));
    await draw(born, () => positions().every(Boolean));
    const history = Object.fromEntries(shots.map((s, i) => [s.id, [[born, s.position, victims[i]]]]));
    for (const s of shots) if (!fx("shot/" + s.id)?.actor?.drawn) throw Error("empty box launch");
    const pose = rig.playing(true), launch = head();
    if (pose.clip !== "Attack1") throw Error("fright interrupted the volley");
    near(pose.time, .333333, "box marker");
    near(pose.weight, 1, "box release weight");
    for (const p of positions()) near(p.distanceTo(launch), 0, "box volley at head");
    frame.cues = [];
    shots.forEach((s, i) => s.position = at(i ? -1 : 1, 52));
    await draw(born + 1);
    const after = head(), flight = positions();
    const trails = () => shots.map(s => {
      const a = fx("shot/" + s.id).actor;
      const path = [a.drawn];
      for (const i of [0, 1]) {
        const geo = a.batches.get(i).mesh.geometry;
        if (!geo.drawRange.count) throw Error("empty box trail");
        const vertices = geo.drawRange.count / 3 + 2;
        for (const attr of [geo.attributes.position, geo.attributes.uv])
          path.push(...attr.array.slice(0, vertices * attr.itemSize));
      }
      return path;
    });
    const second = shots.map(s => s.position);
    shots.forEach((s, i) => {
      history[s.id].push([born + 1, s.position, victims[i]]);
      s.position = at(i ? -1 : 1, 78);
    });
    await draw(born + 2);
    const expectedTrails = trails();
    shots.forEach((s, i) => s.position = second[i]);
    // Deliver the same fire events a step late, after the shooter has turned.
    view.reset();
    box.facing = { x: -facing.x, y: -facing.y };
    frame.cues = shots.map(s => ({seq: ++seq, tick: born, fact: {kind: "fired", data: [box.id, s.target, s.id]}}));
    await draw(born + 1, () => positions().every(Boolean));
    for (const s of shots) near(view.launches.get(s.id).world.distanceTo(launch), 0, "late box volley");
    frame.cues = [];
    frame.units = victims;
    view.reset();
    await draw(born + 1, () => positions().every(Boolean));
    const errors = positions().map((p, i) => p.distanceTo(flight[i]));
    for (const error of errors) near(error, 0, "box volley on seek");
    for (const s of shots) near(view.launches.get(s.id).world.distanceTo(launch), 0, "box release facing");
    view.reset();
    shots.forEach((s, i) => s.position = at(i ? -1 : 1, 78));
    frame.presentation.shotPaths = history;
    await draw(born + 2, () => positions().every(Boolean));
    trails().forEach((values, i) => {
      near(values.length, expectedTrails[i].length, "box trail length after seek");
      values.forEach((v, j) => near(v, expectedTrails[i][j], "box trail geometry after seek"));
    });
    delete frame.presentation.shotPaths;
    frame.shots = [];
    frame.cues = shots.map((s, i) => ({seq: ++seq, tick: born + 3, fact: {kind: "projectileHit", data: {
      projectile: s.id, source_kind: box.kind, target: s.target, position: victims[i], team: "Blue" }}}));
    await draw(born + 3);
    if ([...view.effects.instances.values()].some(e => e.name.startsWith("jack_in_the_box/")))
      throw Error("box impact must retire the missile without a new hit");
    // Both fright paths emit one area wave and a separate confirmed contact
    // per stunned unit. A seek can restore the hits without the box present.
    const source = { kind: box.kind, owner: box.id, team: "Blue" };
    const wave = {seq: ++seq, tick: born + 4, fact: {kind: "actionPhase", data: {
      source, phase: radiusFactor > 1 ? "stealth:exit" : "active:impact", position: box,
    }}};
    const hits = victims.map(u => ({seq: ++seq, tick: born + 4, fact: {kind: "actionPhase", data: {
      source, phase: "fright:hit", target: u.id, position: {x: u.x, y: u.y},
    }}}));
    frame.cues = [wave, ...hits];
    const verifyFright = async tick => {
      await draw(tick, () => hits.every(e => fx("phase/" + e.seq)?.actor?.drawn));
      const active = [...view.effects.instances.values()].filter(e => e.name === "jack_in_the_box/hit");
      if (active.length !== victims.length) throw Error("box fright count");
      hits.forEach((e, i) => {
        const hit = fx("phase/" + e.seq), target = victims[i];
        if (hit.hitReceiver !== target.id || hit.sizeOwner !== target.id) throw Error("box fright receiver");
        near(hit.position.distanceTo(view.actors.get(target.id).bodyPoint("center", v.clone())), 0, "fright center");
        near(hit.actor.root.scale.x, .4, "fright scale");
        if (tick === born + 5 && ![0, 1, 2, 3].every(j => hit.actor.batches.get(j)?.mesh.visible))
          throw Error("box fright missing native layer");
      });
    };
    await verifyFright(born + 5);
    if (fx("phase/" + wave.seq)?.name !== "jack_in_the_box/aoe") throw Error("missing fright wave");
    frame.cues = [];
    view.reset(seq);
    victims[1].x += 15;
    frame.presentation.contactTails = hits;
    await verifyFright(born + 6);
    delete frame.presentation.contactTails;
    boxSamples.push({radiusFactor, before, launch, after, errors});
  }
  // The disc fires from a masked attack on top of a moving idle. A seek
  // must recover that exact pose even after the source has been destroyed.
  const discSamples = [];
  for (const cycle of [1, 2]) {
    view.reset();
    const born = 400, start = born - 1, readyTick = born - (cycle === 1 ? 1 : 174);
    const facing = {x: .6, y: -.8};
    const disc = { ...unit("sun_disc", 401), x: 140, y: 1020, team: 0, facing,
      structure: true, radius: 50, readyTick, deployStart: readyTick - 60, activity: "Windup",
      attack: { cycle, start, release: born, end: start + 30, released: false } };
    const victim = { ...unit("super_minion", 402), x: 380, y: 700 };
    const bolt = { id: 403, owner: disc.id, sourceKind: disc.kind, target: victim.id, team: 0,
      born, cycle, releaseFacing: facing, releaseReadyTick: readyTick, releaseRadius: 50,
      origin: {x: disc.x, y: disc.y}, position: {x: disc.x + 13.2, y: disc.y - 17.6} };
    frame.units = [disc, victim];
    frame.cues = [];
    frame.shots = [];
    await draw(start);
    const rig = view.actors.get(disc.id);
    const tip = () => rig.socket("joint2").getWorldPosition(v.clone());
    const before = tip();
    disc.activity = "Recover";
    disc.attack.released = true;
    frame.shots = [bolt];
    frame.cues = [{seq: ++seq, tick: born, fact: {kind: "fired", data: [disc.id, victim.id, bolt.id]}}];
    await draw(born, () => fx("shot/403")?.actor);
    const launch = tip(), pose = rig.playing(true);
    if (pose.clip !== "Attack" + cycle + "_BASE") throw Error("disc attack cycle " + cycle);
    near(pose.time, .165, "disc release marker");
    near(pose.weight, 1, "disc release weight");
    near(fx("shot/403").position.distanceTo(launch), 0, "disc muzzle");
    frame.cues = [];
    bolt.position = { x: disc.x + 26.4, y: disc.y - 35.2 };
    await draw(born + 1);
    const after = tip();
    bolt.position = { x: disc.x + 79.2, y: disc.y - 105.6 };
    await draw(born + 5);
    const airborne = fx("shot/403").position.clone();
    view.reset();
    frame.units = [victim];
    await draw(born + 5, () => fx("shot/403")?.actor);
    const error = fx("shot/403").position.distanceTo(airborne);
    discSamples.push({cycle, before, launch, after, error});
    near(error, 0, "disc flight on seek");
  }
  // A model-only preview includes a baked Banner. In battle the CameraTrail
  // owns that surface, including the first frame after a baseline-only seek.
  view.reset();
  const pole = {...unit("demacian_standard", 501), structure: true, deployStart: 500, readyTick: 520,
    castStart: 0, x: 300, y: 900, visual: {}};
  const friend = {...unit("nocturne", 502), air: true, radius: rules.nocturne.radius, visual: {}};
  frame.units = [pole, friend];
  frame.shots = [];
  frame.cues = [];
  const ribbon = "unit/501/demacian_standard/flag/root";
  const selfShield = "unit/501/demacian_standard/shield";
  const allyShield = "unit/502/demacian_standard/shield";
  const nova = "cast/501/540/demacian_standard/nova";
  const fall = "unit/501/demacian_standard/fall" + (seat ? "" : "_red");
  await draw(509, () => fx(fall)?.actor?.drawn);
  if (view.actors.get(501).root.visible || fx(ribbon)) throw Error("premature pole");
  await draw(510);
  if (!view.actors.get(501).root.visible || view.actors.get(501).previewBanner?.visible ||
      fx(fall) || !fx(ribbon)?.actor?.drawn) throw Error("pole / flag handoff");
  const ring = () => view.effects.standardAuras.get(501);
  await draw(519);
  if (!ring()?.drawn || ring().drawn > 52) throw Error("missing opening pulse");
  const front = () => ring().root.geometry.attributes.rect.getZ(1);
  if (front() >= 360 || front() < 300) throw Error("wave should still be expanding");
  await draw(520);
  if (ring()?.start !== 510 || ring().side !== (seat ? 0 : 1)) throw Error("aura start or team");
  near(front(), 360, "pulse reaches the boundary at readiness");
  near(ring().root.position.distanceTo(view.actors.get(501).root.position), 0, "aura ground center");
  near(ring().root.scale.x * 160, rules.demacian_standard.haste_aura_radius, "aura radius");
  for (const [tick, control] of [[521, "Stun"], [522, "Freeze"], [523, "Stasis"], [524, null]]) {
    pole.controls = control ? [control] : [];
    await draw(tick);
    if (!!ring() !== (control !== "Stasis")) throw Error("aura during " + control);
    if (!fx(ribbon)?.actor?.drawn) throw Error("missing standard cloth during " + control);
  }
  if (ring().drawn !== 31) throw Error("opening repeated after stasis");
  const phase = () => {
    const {rect, spin} = ring().root.geometry.attributes;
    const n = ring().drawn;
    return JSON.stringify([n, ...rect.array.subarray(0, n * rect.itemSize), ...spin.array.subarray(0, n * spin.itemSize)]);
  };
  await draw(544);
  const beforeSeek = phase();
  pole.castStart = 540;
  pole.visual = {goldenAegisStart: 540};
  friend.visual = {goldenAegisStart: 540};
  for (const growth of [1, 1.3, .75]) {
    view.reset();
    friend.radius = rules.nocturne.radius * growth;
    await draw(544, () => fx(selfShield)?.actor && fx(allyShield)?.actor);
    const flag = view.actors.get(501), host = view.actors.get(502);
    if (beforeSeek !== phase()) throw Error("aura changed phase on seek or W");
    if (!fx(ribbon)?.actor?.drawn || !fx(nova)?.actor?.drawn) throw Error("snapshot lost cloth or nova");
    near(fx(ribbon).position.distanceTo(flag.socket("root").getWorldPosition(v)), 0, "cloth root");
    near(fx(selfShield).position.distanceTo(flag.root.position), 0, "native W origin");
    near(fx(selfShield).actor.root.scale.x, flag.effectBody.nativeScale, "native W scale");
    const shell = fx(allyShield).actor;
    near(shell.root.scale.x * 165, host.effectBody.bodyRadius, "allied W radius");
    const center = shell.root.position.clone();
    center.y += shell.root.scale.x * 80;
    near(center.distanceTo(host.bodyPoint("dynamicCenter", v)), 0, "allied W center");
    if (shell.drawn <= 0 || shell.batches.size !== 6) throw Error("incomplete W");
  }
  friend.visual = {};
  friend.shield = 60; // an unrelated shield survives
  await draw(545);
  if (fx(allyShield) || fx(selfShield)?.start !== 540 || fx(selfShield)?.sizePolicy !== "rig")
    throw Error("allied W and the native self shell must expire independently");
  pole.visual = {};
  await draw(600);
  if (fx(selfShield) || fx(nova) || !fx(ribbon)?.actor?.drawn || !ring()?.drawn) throw Error("W cleanup");
  view.effects.quality = "off";
  await draw(601);
  if (ring()) throw Error("aura enabled with effects off");
  view.effects.quality = "low";
  await draw(602);
  if (ring()?.drawn !== 22) throw Error("aura quality change");
  pole.hp = 0;
  view.render({...frame, tick: 603}, 603);
  if (ring()) throw Error("aura survived death");
  // The ward has already left the roster on a direct seek. The path must
  // recover the tip at earlier particle births as well as the current pose.
  view.reset();
  view.effects.quality = "high";
  frame.units = [];
  frame.effectPaths = [{kind: "gold_ward", team: "Blue", owner: 503, start: 620, impact: 620, end: 636,
    path: [{x: 320, y: 960}], pose: {cast_end: 636, radius: 22, facing: {x: 0, y: -1}}}];
  const fragments = () => fx("structure/503/620/gold_ward/death");
  const sockets = new Map();
  for (const age of [1, 5, 10, 5]) {
    if (sockets.has(age)) view.reset();
    await draw(620 + age, () => fragments()?.actor?.drawn, 1);
    const e = fragments(), tip = view.actors.get(503).socket("Ward_Tip");
    if (!e.moving || !e.flight || !e.actor.knownPath) throw Error("missing ward birth poses");
    near(e.actor.root.scale.x, .72, "ward scale");
    const p = tip.getWorldPosition(v.clone()), q = tip.getWorldQuaternion(e.rotation.clone()).normalize();
    near(e.position.distanceTo(p), 0, "ward tip");
    if (!sockets.has(age)) sockets.set(age, {p, q});
    for (const [step, pose] of sockets) {
      const rotation = q.clone();
      e.flight.pose(step / 20, v, rotation);
      near(v.distanceTo(pose.p), 0, "ward birth position");
      near(rotation.angleTo(pose.q), 0, "ward birth rotation");
    }
  }
  frame.effectPaths = [];
  await draw(636);
  if (fragments()?.actor?.drawn) throw Error("ward particles visible at the end of Death");
  await draw(637);
  if (fragments()) throw Error("ward death outlived the effect path");

  // A stationary root can still appear to turn when the hit material takes
  // over from a particle mesh. Compare the actual silhouettes in both seats.
  view.reset();
  const pillar = { ...unit("pillar_of_ice", 504), structure: true, radius: 30,
    x: map.width / 2, y: map.height / 2, deployStart: 620, readyTick: 640, visual: { slowFieldRadius: 110 } };
  frame.units = [pillar];
  const ice = () => fx("unit/504/pillar_of_ice/pillar")?.actor;
  await draw(650, () => ice()?.drawsLayer("ice_pillar"));
  const rig = view.actors.get(pillar.id), pillarCamera = view.camera.clone();
  pillarCamera.zoom = 4;
  pillarCamera.updateProjectionMatrix();
  pillarCamera.layers.set(23);
  const silhouette = () => {
    near(rig.root.rotation.z, 0, "pillar roll");
    const glb = rig.root.getObjectByName("IcePillar");
    const native = ice().root.getObjectByName("ice_pillar");
    if (native.visible === glb.visible) throw Error("expected one pillar body");
    const body = native.visible ? native : glb;
    body.traverse(o => o.layers.enable(23));
    view.renderer.render(view.scene, pillarCamera);
    body.traverse(o => o.layers.disable(23));
    const rgba = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    return rgba;
  };
  const idle = silhouette();
  frame.cues = [damage(pillar, 651)];
  for (const tick of [651, 653]) {
    await draw(tick);
    frame.cues = [];
    const image = silhouette();
    let covered = 0, changed = 0, tinted = 0;
    for (let i = 0; i < image.length; i += 4) {
      if ((idle[i+3] >= 128) !== (image[i+3] >= 128)) changed++;
      if (idle[i+3] < 128) continue;
      covered++;
      if (Math.abs(idle[i] - image[i]) + Math.abs(idle[i+2] - image[i+2]) > 18) tinted++;
    }
    if (covered < 1000 || changed > covered * .005 || (tinted > covered * .25) !== (tick === 651))
      throw Error("pillar hit changed pose or lost flash " + [seat, tick, covered, changed, tinted]);
  }
  view.dispose();
  canvas.remove();
  return { heights, discSamples, turretSamples, boxSamples };
}

const web = new URL("../", import.meta.url);
const bundle = await build({ bundle: true, write: false, stdin: {
  resolveDir: fileURLToPath(web),
  contents: `import { BattleModels } from "./src/models/index"; import {drawHealthBar} from "./src/models/health-bars";
    import roster from "./src/roster-models.json"; import rules from "../content/battle_rules.json"; import maps from "../content/maps.json";
    import {flightRules} from "./src/geometry/model-height";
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
  for (const seat of [0, 1]) console.log(JSON.stringify({seat, ...await page.evaluate(seat => window.inspect(seat), seat)}));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
