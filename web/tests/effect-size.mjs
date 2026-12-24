// Use real GLBs, native particle definitions and the battle event/render path.
import assert from "node:assert/strict";
import artScales from "../src/model-art-scales.json" with { type: "json" };
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function scene(BattleModels, map, aatroxScale) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:520px;height:680px";
  document.body.append(canvas);
  const view = new BattleModels(canvas, 0);
  const unit = (kind, radius, id, team = 0) => ({
    kind,
    radius,
    id,
    team,
    x: 330 + (id % 6) * 48,
    y: 720 + Math.floor(id / 6) * 55,
    hp: 400,
    maxHp: 400,
    controls: [],
    attack: null,
    skill: null,
    facing: { x: 0, y: team ? 1 : -1 },
    activity: "Idle",
    since: 0,
    movementRate: 1000,
  });
  const units = [
    unit("aatrox", 24, 1),
    unit("melee_minion", 12, 2),
    unit("malphite", 24, 3),
    unit("gnar", 30, 4),
  ];
  units[3].alternateForm = true;
  const frame = {
    map,
    units,
    shots: [],
    spells: [],
    areas: [],
    cues: [],
    presentation: { cursor: 0, events: [] },
  };
  async function draw(tick, ready = () => true, actorCount = units.length) {
    const start = performance.now();
    do {
      view.render(frame, tick);
      const error = view.renderer.getContext().getError();
      if (error) throw Error("WebGL " + error + " at tick " + tick);
      if (view.actors.size === actorCount && !view.effects.preparing && ready()) return;
      if (performance.now() - start > 20000)
        throw Error("model/particle load timeout");
      await new Promise(requestAnimationFrame);
    } while (true);
  }
  const damage = (seq, target, tick, passive = true) => ({
    tick,
    seq,
    fact: {
      kind: "damage",
      data: { source: 1, target, contact: { passive } },
    },
  });
  const batch = (actor, name) => {
    const index = actor.track.layers.findIndex((l) => l.name === name);
    return actor.batches.get(index).data.array;
  };
  const instance = (key) => view.effects.instances.get(key);
  const checkSelfScale = (fx) => {
    if (fx?.actor && Math.abs(fx.actor.root.scale.y - aatroxScale) > 0.00001)
      throw Error("effect does not match Aatrox's current rig: " + fx.name);
  };
  // At contact the particle is 0.1 s into its 0.3 s life. Reconstruct the
  // origin and forward end of the SCB independently, in native socket space.
  function checkThrust(actor, fx) {
    const socket = actor.socket("C_Buffbone_Glb_Layout_Loc");
    const particle = fx.actor;
    const row = batch(particle, "Temp_Mesh");
    const point = socket.position.clone();
    const growth = actor.effectBody.growth;
    const diagonal = Math.hypot(130, 250, 130) * 1.09 * growth;
    const flex = 0.004 * Math.min(250, 200 + (diagonal - 200) / 6);
    const expected = (z) => socket.localToWorld(
      point.clone().set(-25, 115, z).multiplyScalar(flex / (1.09 * growth)),
    );
    const origin = point.clone().fromArray(row, 1);
    const mesh = particle.track.shapes[0];
    mesh.computeBoundingBox();
    const depth = mesh.boundingBox.max.y;
    const end = point.clone().set(row[13], row[16], row[19])
      .multiplyScalar(depth * row[5]).add(origin);
    if (!particle.drawn || Math.abs(depth - 47.74328) > 0.001 ||
        particle.root.localToWorld(origin).distanceTo(expected(-25)) > 0.01 ||
        particle.root.localToWorld(end).distanceTo(expected(-25 - depth * 16 / 3)) > 0.01 ||
        Math.abs(row[4] - 1.4 * flex) > 0.001 ||
        Math.abs(row[6] - 1.4 * flex) > 0.001)
      throw Error(actor.playing().clip + " thrust mesh differs from the native socket offset or dimensions");
  }
  // First sample is in flight: the shooter has already become Mega Gnar.
  const shotKey = "shot/977";
  frame.shots = [{ id: 977, owner: 4, target: 2, team: 0, sourceKind: "gnar", form: false,
    born: 96, releaseRadius: 16 * 1.3, origin: {x: 420, y: 760}, position: {x: 422, y: 748} }];
  await draw(100, () => instance(shotKey)?.actor && instance(shotKey).sizeBody);
  const released = instance(shotKey);
  if (Math.abs(released.sizeBody.growth - 1.3) > 1e-7 ||
      Math.abs(released.actor.root.scale.y - .4) > 1e-6)
    throw Error("In-flight boomerang must keep its release body and base particle scale");
  frame.shots = [];
  const small = view.actors.get(2),
    large = view.actors.get(3);
  const initialScale = small.root.scale.y;
  const socket = small.socket("Head");
  const socketHeight = () =>
    socket.getWorldPosition(socket.position.clone()).y - small.root.position.y;

  frame.cues = [damage(1, 2, 100), damage(2, 3, 100), damage(3, 2, 100, false)];
  frame.spells = [
    {
      id: 42,
      key: "solar_flare",
      team: 0,
      position: { x: 475, y: 710 },
      born: 95,
      impact: 114,
      end: 145,
      radius: 150,
    },
  ];
  await draw(102);
  if (instance("contact/3")) throw Error("ordinary Aatrox hit emitted particles");
  const initialHead = socketHeight();
  const fxSmall = instance("contact/1").actor,
    fxLarge = instance("contact/2").actor;
  // Each contact has its own seed. Divide out that particle's native width
  // before comparing the rendered, target-dependent scale.
  function widthFactor(actor, name) {
    const i = actor.track.layers.findIndex(l => l.name === name);
    const first = actor.live.offsets[i] * actor.track.width;
    return batch(actor, name)[4] / actor.live.rows[first + 4];
  }
  const flashWidths = [fxSmall, fxLarge].map(a => widthFactor(a, "flash"));
  const dustWidths = [fxSmall, fxLarge].map(a => widthFactor(a, "DustSpikes1"));
  function compareContacts(first, second) {
    if (first.root.scale.y !== 0.4 || second.root.scale.y !== 0.4)
      throw Error("passive hit inherited the caster's scale");
    for (const actor of [first, second]) {
      for (const layer of actor.track.layers) {
        const expected = ["flash", "flash1"].includes(layer.name) ? 0.005 * actor.boundHeight : 1;
        if (!(Math.abs(widthFactor(actor, layer.name) - expected) < 1e-5))
          throw Error("wrong target-size response for " + layer.name);
      }
    }
  }
  compareContacts(fxSmall, fxLarge);
  const warning = instance("spell/42/solar_flare/warning").actor;
  const areaScale = warning.root.scale.x;
  const native = {
    small: small.effectBody.height,
    large: large.effectBody.height,
    megaGnarGrowth: view.actors.get(4).effectBody.growth,
  };
  // The point calibrated to floor level must stay there as the ground rig changes size.
  const floorLocalY = -small.root.position.y / initialScale;
  const minionRadius = units[1].radius;
  for (const factor of [1, .7, 1.3]) {
    units[1].radius = minionRadius * factor;
    await draw(102);
    const floor = small.root.localToWorld(small.root.position.clone().set(0, floorLocalY, 0));
    if (Math.abs(floor.y) > 1e-6) throw Error("minion ground offset at growth " + factor);
  }
  const growth = {
    model: small.root.scale.y / initialScale,
    socket: socketHeight() / initialHead,
  };
  // New contacts read the grown body. A finished contact keeps its sampled size.
  frame.cues.push(damage(4, 2, 103), damage(5, 3, 103));
  await draw(105);
  growth.flash = widthFactor(instance("contact/4").actor, "flash");
  growth.oldHeight = fxSmall.boundHeight;
  // Compare equally aged hits. Particle scale also changes with particle age.
  compareContacts(instance("contact/4").actor, instance("contact/5").actor);
  // An offset-only layer must leave the particle dimensions intact.
  const cue = (seq, target) => ({
    tick: 105,
    seq,
    fact: {
      kind: "projectileHit",
      data: { source_kind: "ashe", target, position: units[target - 1] },
    },
  });
  frame.cues.push(cue(6, 2), cue(7, 3));
  await draw(106);
  const offsets = [], shardSizes = [];
  for (const i of [6, 7]) {
    const actor = instance("hit/" + i).actor;
    const data = batch(actor, "shards");
    const slot = actor.track.layers.findIndex(l => l.name === "shards");
    const first = actor.live.offsets[slot], row = first * actor.track.width;
    const rule = actor.sizeRules[slot].offset;
    const factor = rule * actor.boundHeight - 1;
    for (let axis = 0; axis < 3; axis++) {
      const expected = actor.live.rows[row + 1 + axis] + factor * actor.live.birthPositions[first * 3 + axis];
      if (Math.abs(data[1 + axis] - expected) > 0.001) throw Error("shard birth offset differs");
    }
    offsets.push([...data.slice(1, 4)]);
    shardSizes.push([...data.slice(4, 7)].map((v, axis) => v - actor.live.rows[row + 4 + axis]));
  }
  const warningAfter = warning.root.scale.x;
  units[1].radius /= 1.3;
  units[0].visual = { formHaste: [107, 167] };
  await draw(108);
  const haste = () => instance("unit/1/aatrox/empowered/C_Buffbone_Glb_Center_Loc");
  const casterScale = haste().actor.root.scale.y;
  const groundHeight = view.actors.get(1).effectBody.height;
  // Compare the submitted instance sizes of each emitter with its own seeded
  // native simulation, so a randomized particle is compared at the same age.
  function checkFearScale(fx, expected) {
    const particle = fx.actor;
    for (const [i, layer] of particle.track.layers.entries()) {
      const draw = particle.batches.get(i);
      if (!draw?.mesh.visible) throw Error("missing R_Fear layer " + layer.name);
      const world = draw.mesh.getWorldScale(draw.mesh.scale.clone());
      const first = particle.live.offsets[i] * particle.track.width;
      for (let axis = 0; axis < 3; axis++) {
        const native = particle.live.rows[first + 4 + axis];
        const rendered = draw.data.array[4 + axis] * world.getComponent(axis);
        if (!(Math.abs(rendered - native * expected) < 0.001))
          throw Error("incorrect R_Fear scale on " + layer.name);
      }
    }
  }
  units[0].radius *= 1.3;
  await draw(108);
  checkSelfScale(haste());
  units[0].radius /= 1.3;
  const gnar = units[3];
  gnar.skill = "gnar.rage-burst";
  const wallop = [];
  const centerZ = gnar.y - map.height / 2;
  function checkWallopRoot({ root }) {
    if (Math.abs(root.position.x - gnar.x + map.width / 2) > 1e-5 ||
        Math.abs(root.position.z - centerZ) > 1e-5 ||
        root.scale.toArray().some(v => Math.abs(v - .4) > 1e-5))
      throw Error("Wallop must use caster centre and uniform A × 40 at radius " + gnar.radius);
  }
  // Measure the three painted lines, not the transparent quad or the decorative spikes.
  function wallopLines(warning) {
    const mesh = warning.root.getObjectByName("PowProjection");
    if (mesh.scale.toArray().some(v => v !== 1)) throw Error("Wallop decal was stretched");
    const cam = view.camera.clone(), { x, z } = warning.root.position;
    Object.assign(cam, { left: -70, right: 70, bottom: -125, top: 125, zoom: 1, near: 1, far: 1500 });
    cam.position.set(x, 750, z - 125);
    cam.up.set(0, 0, -1);
    cam.lookAt(x, 0, z - 125);
    cam.updateProjectionMatrix();
    cam.layers.set(30);
    mesh.layers.enable(30);
    view.renderer.render(view.scene, cam);
    mesh.layers.disable(30);
    const gl = view.renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const diff = i => Math.abs(pixels[4 * i] - pixels[0]);
    let peak = 0;
    for (let i = 0; i < w * h; i++) peak = Math.max(peak, diff(i));
    if (!peak) throw Error("Wallop warning was not drawn");
    const left = [], right = [], front = [];
    for (let i = 0; i < w * h; i++) {
      if (diff(i) < peak / 2) continue;
      const col = i % w, row = Math.floor(i / w);
      const across = (col + .5) * 140 / w - 70, along = (row + .5) * 250 / h;
      if (along >= 80 && along <= 190 && Math.abs(across) > 24)
        ((across < 0 ? left : right)[row] ??= []).push(across);
      if (along > 200 && Math.abs(across) <= 26) (front[col] ??= []).push(along);
    }
    const median = scans => {
      const mid = scans.filter(Boolean).map(row => (row[0] + row.at(-1)) / 2).sort((a,b) => a - b);
      if (mid.length < 30) throw Error("Missing Wallop stroke");
      return mid[Math.floor(mid.length / 2)];
    };
    const lines = [median(left), median(right), median(front)];
    if (lines.some((v, i) => Math.abs(v - [-39.1, 39.1, 220][i]) > .6))
      throw Error("Wallop stroke centres " + lines);
    return lines;
  }
  for (const [seq, start, radius] of [[8, 112, 30], [9, 117, 39]]) {
    gnar.radius = radius;
    Object.assign(gnar, { castStart: start - 12, castEnd: start + 12 });
    // The warning has already expired by the time the ground cracks are visible.
    await draw(start - 3, () => instance("unit/4/gnar/wallop_area")?.actor?.drawn);
    const warning = instance("unit/4/gnar/wallop_area").actor;
    checkWallopRoot(warning);
    const lines = wallopLines(warning);
    // Converting the native (-10, 0, 330) to the renderer basis reflects X.
    const pow = batch(warning, "PowProjection");
    if (Math.abs(pow[1] - 10) > .001 || Math.abs(pow[2]) > .001 || Math.abs(pow[3] - 330) > .001)
      throw Error("Wallop lost its native warning offset");
    frame.cues.push({ seq, tick: start, fact: { kind: "skillImpact", data: {
      caster: gnar.id, skill: gnar.skill, direction: gnar.facing,
      position: { x: gnar.x, y: gnar.y },
    } } });
    await draw(start + 2, () => instance("cracks/" + seq)?.actor?.drawn);
    const cracks = instance("cracks/" + seq).actor;
    const pit = cracks.root.position.clone().fromArray(batch(cracks, "Crack_radial"), 1);
    cracks.root.localToWorld(pit);
    checkWallopRoot(cracks);
    if (Math.abs(centerZ - pit.z - 160) > 1e-5)
      throw Error("Wallop lost its native crack offset");
    wallop.push({ radius, lines, warningScale: warning.root.scale.x,
      pitDistance: centerZ - pit.z, cracksScale: cracks.root.scale.x });
  }
  gnar.radius = 30;
  const restored = small.root.scale.y / initialScale;
  // 26 units in the same area, with 25 simultaneous contacts.
  for (let i = 5; i <= 26; i++)
    units.push(unit(i % 2 ? "aatrox" : "malphite", 24, i, i % 2));
  await draw(119);
  frame.cues = units
    .filter((u) => u.id !== 1)
    .map((u, i) => damage(10 + i, u.id, 120));
  await draw(122);
  const contacts = view.effects
    .trace()
    .filter((e) => e.system === "aatrox/passive_hit" && e.start === 120);
  const crowd = {
    actors: view.actors.size,
    contacts: contacts.length,
    particles: view.effects.metrics.particles,
    gl: view.renderer.getContext().getError(),
  };
  const priorHaste = haste().actor;
  units[0].visual.formHaste = [107, 185];
  await draw(167);
  if (haste()?.start !== 107 || haste().actor !== priorHaste) throw Error("kill did not renew the speed effect");
  await draw(185);
  if (haste()) throw Error("speed effect exceeded three seconds");
  const aatrox = units[0];
  Object.assign(aatrox, { alternateForm: true, activity: "March", equippedSkill: "aatrox.world-ender" });
  aatrox.visual.formHaste = [186, 246];
  aatrox.visual.worldEnder = [186, 406];
  Object.assign(aatrox.visual, { formStart: 186, formTicks: 20, activeForm: true });
  const burst = (seq, tick, opening) => ({ seq, tick, fact: { kind: "worldEnderBurst",
    data: { id: 1, position: { x: aatrox.x, y: aatrox.y }, facing: aatrox.facing, opening } } });
  await draw(186, () => view.actors.get(1)?.playing()?.clip === "Spell4");
  const transformed = view.actors.get(1);

  const materials = new Map();
  transformed.root.traverse((mesh) => {
    const material = mesh.material;
    if (material?.name === "Wings" || material?.name === "Body") {
      const shader = { uniforms: {}, fragmentShader: "#include <map_fragment>" };
      material.onBeforeCompile(shader, view.renderer);
      materials.set(material.name, shader.uniforms);
    }
  });
  if (!materials.get("Wings")?.rMask || !materials.get("Body")?.rGradient)
    throw Error("missing native World Ender material layers");
  // Read the rendered membrane on a fixed pose. The native blue-channel dissolve
  // reveals most of the surface by half a second even though its driver lasts two.
  function wingPixels(age) {
    const camera = view.camera.clone();
    camera.layers.set(30);
    camera.position.add(transformed.root.position);
    camera.position.y += 55;
    camera.zoom = 3;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const wings = [];
    transformed.root.traverse(mesh => {
      if (mesh.material?.name === "Wings") { wings.push(mesh); mesh.layers.enable(30); }
    });
    transformed.worldEnder.update(age);
    view.renderer.render(view.scene, camera);
    const gl = view.renderer.getContext();
    const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    for (const mesh of wings) mesh.layers.disable(30);
    let visible = 0, yellow = 0;
    const brightRed = new Set();
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] <= 127) continue;
      visible++;
      if (pixels[i] > 190 && pixels[i + 1] > 130) yellow++;
      if (pixels[i] > 185 && pixels[i + 1] > 42) brightRed.add(i);
    }
    return { visible, yellow, brightRed };
  }
  const center = transformed.socket("C_Buffbone_Glb_Center_Loc");
  const head = transformed.socket("Head");
  for (const [tick, expectedBias] of [[186, 1], [191, 0.75], [194, 0.6], [205, 0.05], [235, -1]]) {
    if (tick === 191) frame.cues = [burst(39, 190, false), burst(40, 191, true)];
    if (tick === 235) aatrox.radius *= 1.3;
    if (tick === 235) frame.cues = [burst(41, 232, false), burst(42, 233)];
    aatrox.x += 8;
    await draw(tick);
    const wing = materials.get("Wings"), body = materials.get("Body");
    if (Math.abs(wing.rBias.value - expectedBias) > 0.0001 ||
        body.rTime.value !== tick / 20)
      throw Error("World Ender material clock drifted");
    if (transformed.playing().clip !== (tick < 206 ? "Spell4" : "Run_Ult"))
      throw Error("unexpected entry or refresh animation");
    const pulses = [...view.effects.instances.values()].filter(fx => fx.name === "aatrox/r_fear");
    if (pulses.length !== (tick < 191 ? 0 : tick < 235 ? 2 : 4))
      throw Error("expected one R_Fear per opening or kill");
    if (tick === 194 || tick === 235) {
      const growth = tick === 235 ? 1.3 : 1;
      if (Math.abs(transformed.effectBody.height - groundHeight * growth) > 0.001)
        throw Error("target body height included the airborne pose");
      if (tick === 235 && Math.abs(instance("world-ender/40").actor.root.scale.y - casterScale) > 0.00001)
        throw Error("existing ground pulse resized after emission");
      for (const cue of frame.cues) {
        const fx = instance("world-ender/" + cue.seq);
        checkSelfScale(fx);
        checkFearScale(fx, casterScale);
        const point = cue.fact.data.position;
        if (fx.start !== cue.tick || !fx.actor?.drawn || fx.actor.track.layers.length !== 8 ||
            fx.position.x !== point.x - map.width / 2 || fx.position.y !== 0 ||
            fx.position.z !== point.y - map.height / 2)
          throw Error("R_Fear lost its native layers or ground origin while Aatrox moved");
      }
    }
    if (tick === 205) {
      const [hidden, opened, ...steady] = [0, 0.5, 2, 2.4, 2.8, 3.2, 3.6].map(wingPixels);
      const full = steady[0].visible;
      if (hidden.visible !== 0 || full < 10 || opened.visible < full * 0.65)
        throw Error("late wing reveal");
      const fixed = [...steady[0].brightRed].filter(i => steady.every(frame => frame.brightRed.has(i))).length;
      if (opened.yellow < opened.visible * 0.1 || steady.some(frame => frame.yellow > full * 0.01) ||
          fixed > full * 0.01)
        throw Error("wing flash did not settle " + JSON.stringify({ full, gold: opened.yellow, fixed }));
      transformed.worldEnder.update((tick - 186) / 20, Infinity, tick / 20);
    }
    const world = center.getWorldPosition(center.position.clone());
    checkSelfScale(haste());
    if (center.position.distanceTo(center.position.clone().set(0, -22.2664, 0)) > 0.001 ||
        world.distanceTo(haste().actor.root.position) > 0.001 ||
        world.y >= head.getWorldPosition(world.clone()).y)
      throw Error("speed buff no longer follows the masked center below the head");
  }
  const speed = haste().actor.track;
  const streak = speed.layers.findIndex((l) => l.name === "SpeedStreaks");
  const firstX = new Map();
  const run = speed.createLive(79);
  for (let f = 0; f <= speed.duration * speed.liveHz; f++) {
    run.advanceTo(f / speed.liveHz);
    const slot = streak;
    for (let row = run.offsets[slot]; row < run.offsets[slot + 1]; row++) {
      const at = row * speed.width, id = run.rows[at];
      if (!firstX.has(id)) firstX.set(id, run.rows[at + 1]);
    }
  }
  if (speed.duration !== 3 || Math.min(...firstX.values()) >= -50 || Math.max(...firstX.values()) <= 50)
    throw Error("speed streaks lost their three-second window or lateral distribution");
  // Skin0 samples Basic from the visible sword arc. Without its SCB all
  // seeds start at X=0. The first ult swing disables Basic in the source.
  for (const system of ["aa_trail_01", "aa_trail_02", "aa_trail_03", "r_attack_01", "r_attack_02"]) {
    const track = await view.effects.library.load("aatrox/" + system);
    const slot = track.layers.findIndex(layer => layer.name === "Basic");
    if (system === "r_attack_01") {
      if (slot >= 0) throw Error("disabled ult shards became active");
      continue;
    }
    const mesh = track.layers.find(layer => layer.name === "Trail")?.meshFile;
    if (!mesh || track.layers[slot]?.emissionMeshFile !== mesh)
      throw Error(system + " lost its native shard emission surface");
    const firstShardX = seed => {
      const run = track.createLive(seed);
      for (let frame = 0; frame <= track.liveHz * track.duration; frame++) {
        run.advanceTo(frame / track.liveHz);
        if (run.offsets[slot + 1] > run.offsets[slot])
          return run.rows[run.offsets[slot] * track.width + 1];
      }
      throw Error(system + " emitted no shards");
    };
    if (Math.abs(firstShardX(79) - firstShardX(81)) < 100)
      throw Error(system + " shards no longer span the blade arc");
  }
  const swings = [
    ["Passive_Attack_Ult", "passive_trail", 8 / 30],
    ["Attack1_Ult", "r_attack_01", 13 / 33],
    ["Attack2_Ult", "r_attack_02", 0],
  ];
  aatrox.radius /= 1.3;
  for (const [segment, [clip, system, marker]] of swings.entries()) {
    const start = 250 + 40 * segment;
    aatrox.activity = "Windup";
    aatrox.attack = { start, release: start + 10, end: start + 30, cycle: segment + 1, segment };
    let drewTrail = false;
    for (let tick = start; tick < aatrox.attack.end; tick += 2) {
      if (tick >= aatrox.attack.release) aatrox.activity = "Recover";
      await draw(tick);
      const motion = transformed.playing();
      const fx = instance("unit/1/aatrox/" + system + "/C_Buffbone_GLB_Layout_Loc");
      checkSelfScale(fx);
      if (segment === 0 && tick === start + 10) checkThrust(transformed, fx);
      if (motion.clip !== clip || !!fx !== (motion.time >= marker) ||
          (fx && Math.abs(fx.sampleAge - (motion.time - marker)) > 0.0001))
        throw Error("incorrect native swing event " + JSON.stringify({ clip, tick, motion, marker }));
      drewTrail ||= (fx?.actor?.drawn ?? 0) > 0;
    }
    if (!drewTrail) throw Error("empty native swing trail " + clip);
  }
  aatrox.alternateForm = false;
  aatrox.visual = { formStart: 370, formTicks: 15 };
  Object.assign(aatrox, { attack: null, activity: "March" });
  for (const [tick, wings] of [[370, true], [376.7, true], [376.8, false], [384.9, false]]) {
    await draw(tick, () => view.actors.get(1)?.playing()?.clip === "ULT_out");
    const actor = view.actors.get(1);
    const surfaces = new Map();
    actor.root.traverse(o => { if (o.material) surfaces.set(o.material.name, o.visible); });
    if (surfaces.get("Wings") !== wings || surfaces.get("Shoulder") === wings ||
        Math.abs(actor.playing().time - (23 / 30) * (tick - 370) / 15) > 0.001)
      throw Error("revert pose or surface event drifted at " + tick + " " + JSON.stringify(actor.playing()));
  }
  await draw(385, () => view.actors.get(1)?.profile.asset === "aatrox");
  aatrox.visual = { deathbringerReady: true };
  aatrox.activity = "Windup";
  for (let segment = 0; segment < 3; segment++) {
    const start = 400 + 40 * segment;
    aatrox.attack = { start, release: start + 10, end: start + 30, cycle: segment + 1, segment, structureTarget: true };
    let visible = false, readyVisible = false;
    for (let tick = start; tick < start + 30; tick += 2) {
      aatrox.activity = tick < start + 10 ? "Windup" : "Recover";
      await draw(tick);
      const motion = view.actors.get(1).playing();
      const fx = instance("unit/1/aatrox/aa_trail_0" + (segment + 1) + "/C_Buffbone_GLB_Layout_Loc");
      checkSelfScale(fx);
      if (motion.clip !== "Attack" + (segment + 1) || !!fx !== (motion.time >= 7 / 30))
        throw Error("normal attack trail marker mismatch " + segment);
      visible ||= (fx?.actor?.drawn ?? 0) > 0;
      const ready = instance("unit/1/aatrox/passive_ready/Weapon_Heart");
      checkSelfScale(ready);
      if (!ready) throw Error("passive sword effect was consumed on a building");
      readyVisible ||= (ready.actor?.drawn ?? 0) > 0;
    }
    if (!visible || !readyVisible)
      throw Error("missing sword trail or ready effect during ordinary attack");
  }
  const wielder = view.actors.get(1);
  let swordIntensity;
  wielder.root.traverse(mesh => {
    if (mesh.material?.name !== "Sword") return;
    const shader = { uniforms: {}, fragmentShader: "#include <map_fragment>" };
    mesh.material.onBeforeCompile(shader, view.renderer);
    swordIntensity = shader.uniforms.swordIntensity;
  });
  if (swordIntensity?.value !== 0.75) throw Error("ready sword lost its material on a building");
  aatrox.attack = { start: 520, release: 530, end: 550, cycle: 4, segment: 3 };
  aatrox.radius *= 1.3;
  aatrox.facing = { x: 1, y: 0 };
  let thrust = false;
  for (let tick = 520; tick < 550; tick++) {
    aatrox.activity = tick < 530 ? "Windup" : "Recover";
    if (tick === 530) {
      aatrox.visual.deathbringerReady = false;
      frame.cues = [damage(50, 2, tick)];
    }
    await draw(tick);
    const motion = wielder.playing();
    const trail = instance("unit/1/aatrox/passive_trail/C_Buffbone_GLB_Layout_Loc");
    checkSelfScale(trail);
    if (tick === 530) checkThrust(wielder, trail);
    if (motion.clip !== "Passive_Attack" || !!trail !== (motion.time >= 8 / 30))
      throw Error("base passive used the wrong thrust event");
    thrust ||= (trail?.actor?.drawn ?? 0) > 0;
    if (tick === 532 && (Math.abs(swordIntensity.value - 0.375) > 0.0001 ||
        !instance("contact/50") ||
        instance("contact/50").position.distanceTo(small.bodyPoint("center", small.root.position.clone())) > 0.001)) throw Error("passive contact or sword decay");
    if (tick === 532 && Math.abs(widthFactor(instance("contact/50").actor, "flash") - flashWidths[0]) > 0.0001)
      throw Error("enlarging Aatrox changed the hit size on the same minion");
    if (tick === 535 && swordIntensity.value !== 0) throw Error("sword stayed lit after passive contact");
  }
  if (!thrust) throw Error("base passive thrust did not render");
  aatrox.alternateForm = true;
  Object.assign(aatrox, { attack: null, activity: "March", visual: { activeForm: true, worldEnder: [550, 750] } });
  await draw(551, () => view.actors.get(1)?.profile.asset === "aatrox-alt");
  // Earlier versions sent indistinguishable burst cues on cast and kill.
  frame.cues = [burst(51, 555), burst(52, 555), burst(53, 556)];
  await draw(557);
  const legacy = [...view.effects.instances.values()].filter(fx => fx.name === "aatrox/r_fear");
  if (legacy.length !== 3 || legacy.map(fx => fx.start).join(",") !== "555,555,556" ||
      legacy.some(fx => !fx.actor?.drawn))
    throw Error("legacy World Ender cues lost a same-tick or consecutive pulse");
  checkSelfScale(legacy[0]);
  units.shift();
  frame.cues = [{ seq: 54, tick: 558, fact: { kind: "died", data: 1 } }];
  await draw(558, () => true, units.length + 1);
  await draw(570, () => true, units.length + 1);
  const dead = view.actors.get(1);
  if (dead.playing().clip !== "Death" || instance("event/54"))
    throw Error("Aatrox death must only play the model animation");
  dead.root.traverse(mesh => {
    if (mesh.material?.name === "Wings" && mesh.visible) throw Error("death left the wings visible");
  });
  // Footprint stays fixed while the white overlay follows each original skin.
  const victims = units.filter(u => u.id === 2 || u.id === 3);
  frame.cues = victims.map((u, i) => ({ seq: 55 + i, tick: 620, fact: { kind: "spellContact",
    data: { key: "gnar_wallop_hit", target: u.id, position: { x: u.x, y: u.y } } } }));
  await draw(622, () => victims.every((_, i) => instance("skill-hit/" + (55 + i))?.actor?.drawn));
  const receivers = victims.map((u, i) => {
    const slam = instance("skill-hit/" + (55 + i)).actor;
    const body = view.actors.get(u.id);
    const origin = slam.root.position.clone();
    if (slam.hitReceiver !== u.id || origin.y !== 0 || Math.abs(origin.x - u.x + map.width / 2) > .001 ||
        Math.abs(origin.z - u.y + map.height / 2) > .001 || slam.root.scale.x !== .4 ||
        slam.sources !== body.skinMeshes()) throw Error("wrong Wallop receiver " + u.id);
    const widths = {};
    for (const layer of slam.track.layers) {
      if (layer.quadType === 11) continue;
      const expected = ["Hit", "Spike"].includes(layer.name) ? .005 * slam.boundHeight : 1;
      widths[layer.name] = widthFactor(slam, layer.name);
      if (!(Math.abs(widths[layer.name] - expected) < 1e-5))
        throw Error("Wallop receiver scaling " + layer.name);
    }
    const group = [...slam.overlays.values()][0];
    const flash = group?.meshes.find(m => m.visible && m.isSkinnedMesh);
    if (!flash || !slam.sources.some(m => m.skeleton === flash.skeleton))
      throw Error("missing Wallop skinned overlay");
    u.x += 24;
    return { slam, origin, flash, oldX: flash.matrixWorld.elements[12], widths };
  });
  await draw(623);
  const wallopReceivers = receivers.map(({ slam, origin, flash, oldX, widths }) => {
    if (!flash.visible || slam.root.position.distanceTo(origin) > .001 ||
        Math.abs(flash.matrixWorld.elements[12] - oldX - 24) > .001)
      throw Error("Wallop footprint moved or WhiteFlash detached");
    return { target: slam.hitReceiver, bound: slam.boundHeight, widths };
  });
  return {
    native,
    wallop, wallopReceivers,
    flashWidths,
    dustWidths,
    growth,
    restored,
    offsets,
    shardSizes,
    areaScale,
    warningAfter,
    casterScale,
    crowd,
  };
}

// Exercise both kinds of author edits separately from a change to a unit in play.
function checkPolicies(groups, effectBody, dimensions, calibratedHeight, bodyGrowth, rules) {
  const baseScale = .48;
  const local = calibratedHeight / baseScale;
  const body = effectBody("ashe", local, baseScale);
  const editedScene = effectBody("ashe", local, 1.5 * baseScale);
  const editedMesh = effectBody("ashe", 1.5 * local, baseScale);
  const close = (actual, expected, msg) => {
    if (Math.abs(actual - expected) > 1e-7) throw Error(msg + ": " + actual + " vs " + expected);
  };
  close(editedMesh.designScale, 1.5, "re-exported mesh size");
  close(editedScene.designScale, 1.5, "edited scene size");
  // The caster boxes come from native SKN headers. Changing the project A
  // changes the root conversion only. At triple size both boxes reach the cap.
  for (const [asset, system, bound] of [
    ["ranged-order", "baron/blue_ranged_glow", 180.510608925],
    ["ranged-chaos", "baron/exalted_buf", 202.491719406],
  ]) {
    for (const scale of [.4, .48]) {
      const host = effectBody(asset, local, scale);
      const glow = dimensions("rigLayers", system, scale, host);
      close(glow.boundHeight, bound, asset + " native bound");
      close(glow.scale, scale, asset + " glow root");
      close(dimensions("rigLayers", system, scale, effectBody(asset, local, scale, 3)).boundHeight,
        250, asset + " capped bound");
    }
  }
  // Compare the frame-sized minion and a second, independent growth buff.
  // Both values follow the SKN box even if the presentation mesh height changes.
  for (const [asset, baseGrowth, native, stacked] of [
    ["melee-order", 1.3, 204.997425736, 216.496653456],
    ["melee-chaos", 1.3, 212.351455787, 226.056892523],
    ["super-order", 1.15, 228.411040525, 246.934352683],
    ["super-chaos", 1.15, 230.132253802, 249.171929942],
  ]) {
    const scale = 1;
    for (const [growth, expected] of [[baseGrowth, native], [baseGrowth * 1.3, stacked]]) {
      const host = effectBody(asset, local * 1.5, baseScale, growth);
      const result = dimensions("surface", "baron/body", scale, host);
      close(result.boundHeight, expected, asset + " current native bound");
      close(result.scale, scale, asset + " root scale");
    }
  }
  for (const name of groups.bodyShield) {
    const source = name === "demacian_standard/shield" ? 165 :
      name.startsWith("sun_disc/") ? 124.629 : name.startsWith("pool_") ? 103.759 : 156.478;
    for (const growth of [.75, 1, 1.3]) {
      const host = effectBody("ashe", local, baseScale, growth, 37);
      const expected = 37 * baseScale * growth;
      for (const d of [150, 350, 550])
        close(dimensions("bodyShield", name, .4, {...host, nativeBoxDiagonal: d}).scale * source, expected, name);
    }
  }
  // Both forms use the same effigy rig. The current battle kind owns growth.
  for (const factor of [0.75, 1, 1.5]) {
    const radius = rules.scarecrow.radius * factor;
    close(bodyGrowth({kind: "scarecrow", radius}), factor, "growth retained on return to building effigy");
    close(bodyGrowth({kind: "fiddlesticks", radius, alternateForm: true}), factor, "mobile effigy");
  }
  for (const [policy, names] of Object.entries(groups)) {
    for (const name of names) {
      const measure = b => dimensions(policy, name, .4, b);
      const normal = measure(body);
      for (const factor of [1.3, .75, 1]) {
        const changed = measure(effectBody("ashe", local, baseScale, factor));
        const grows = ["body", "bodyShield"].includes(policy);
        const byLayer = ["sourceLayers", "targetLayers", "rigLayers"].includes(policy) || name === "baron/body";
        close(changed.scale, normal.scale * (grows ? factor : 1), name + " root");
        const nativeBound = (["rig", "targetLayers", "sourceLayers"].includes(policy) && name !== "sun_disc/hit") ||
          ["voidfish_ranged/spawn", "explosive_cask/hit", "convergent_pulse/hit", "tidal_wave/haste", "tidal_wave/hit", "severing_bolt/passive_hit", "voidfish_ranged/regeneration",
          "pantheon/spear_impact", "medium_lightning/disabled", "medium_lightning/tower_hit", "solar_flare/mark", "solar_flare/consume", "stellar_convergence/execute",
          "stellar_convergence/suction", "mega_inferno_bomb/hit"].includes(name) ||
          name === "gnar/slam" || name.startsWith("jayce/") || name === "aatrox/passive_trail" || name === "aatrox/passive_hit" ||
          name === "baron/body" || (policy === "rigLayers" && name.startsWith("baron/"));
        const d = body.nativeBoxDiagonal * factor;
        const bound = Math.min(250, 200 + (d - 200) / 6);
        close(changed.boundHeight, nativeBound ? (d <= 200 ? d : bound)
          : normal.boundHeight * (byLayer ? factor : 1), name + " layer");
      }
      if (["rig", "baseRig", "body", "bodyShield"].includes(policy)) {
        close(measure(editedScene).scale, normal.scale * 1.5, name + " scene edit");
        close(measure(editedMesh).scale, normal.scale * (policy === "rig" || policy === "baseRig" ? 1 : 1.5), name + " mesh edit");
      }
    }
  }
}

const here = new URL("../", import.meta.url);
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(here),
    contents: `import {BattleModels} from './src/models/index'; import maps from '../content/maps.json';
  import {sizeGroups} from './src/effects/size/policy'; import {bodyGrowth,effectBody,particleDimensions} from './src/effects/size/dimensions';
  import rules from '../content/battle_rules.json'; import heights from './src/effect-reference-heights.json';
  window.run = () => { (${checkPolicies})(sizeGroups, effectBody, particleDimensions, heights.ashe, bodyGrowth, rules); return (${scene})(BattleModels, maps[0], ${artScales.aatrox * 40}); };`,
  },
  bundle: true,
  write: false,
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (/WebGLProgram|GL_INVALID|unavailable|载入失败/.test(msg.text()))
      errors.push(msg.text());
  });
  await page.route("http://size.test/**", (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === "/")
      return r.fulfill({
        contentType: "text/html",
        body: '<script src="/run.js"></script>',
      });
    if (p === "/run.js")
      return r.fulfill({
        contentType: "text/javascript",
        body: bundle.outputFiles[0].text,
      });
    if (p.startsWith("/play/media/"))
      return r.fulfill({
        path: fileURLToPath(new URL("public/" + p.slice(6), here)),
      });
    return r.abort();
  });
  await page.goto("http://size.test/");
  const result = await page.evaluate(() => window.run());
  console.log(result);
  if (process.env.BATTLE_CAPTURE)
    await page
      .locator("canvas")
      .screenshot({ path: process.env.BATTLE_CAPTURE });
  const {
    flashWidths,
    dustWidths,
    native,
    growth,
    areaScale,
    warningAfter,
    restored,
    offsets,
    shardSizes,
    casterScale,
    crowd,
  } = result;
  assert.deepEqual(errors, []);
  assert.ok(
    native.large > native.small &&
      flashWidths[1] > flashWidths[0] &&
      flashWidths[0] > 0,
  );
  assert.equal(native.megaGnarGrowth, 1);
  assert.ok(dustWidths[0] > 0 && dustWidths[0] === dustWidths[1]);
  assert.ok(
    growth.flash > flashWidths[0] &&
      Math.abs(growth.oldHeight * 0.005 - flashWidths[0]) < 0.00001,
  );
  assert.ok(
    Math.abs(growth.model - 1.3) < 0.00001 &&
      Math.abs(growth.socket - 1.3) < 0.01,
  );
  assert.equal(restored, 1);
  assert.ok(Math.abs(casterScale - artScales.aatrox * 40) < 0.00001);
  assert.deepEqual(shardSizes[0], shardSizes[1]);
  assert.notDeepEqual(offsets[0], offsets[1]);
  // Use the visible outer contour of the native Leona R warning.
  assert.equal(areaScale, 150 / 300);
  assert.equal(warningAfter, areaScale);
  assert.ok(
    crowd.actors === 26 &&
      crowd.contacts === 25 &&
      crowd.particles > 0 &&
      !crowd.gl,
  );
} finally {
  await browser.close();
}
