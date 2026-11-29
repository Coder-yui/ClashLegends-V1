// Use real GLBs, native particle tracks and the battle event/render path.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function scene(BattleModels, map) {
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
    unit("aatrox", 21, 1),
    unit("melee_minion", 12, 2),
    unit("malphite", 24, 3),
    unit("gnar", 24, 4),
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
  // Derive the expected scale from the rendered model, independently of the
  // particle binding. Skin0 has skinScale 1.09; each SKL unit is 0.013 GLB units.
  const swordScale = () => view.actors.get(1).root.scale.y * 0.013 / 1.09;
  const checkSelfScale = (fx) => {
    if (fx?.actor && Math.abs(fx.actor.root.scale.y - swordScale()) > 0.00001)
      throw Error("effect does not match Aatrox's current rig: " + fx.name);
  };
  await draw(100);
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
  const flashWidths = [fxSmall, fxLarge].map((a) =>
    Math.abs(batch(a, "flash")[4]),
  );
  const dustWidths = [fxSmall, fxLarge].map((a) =>
    Math.abs(batch(a, "DustSpikes1")[4]),
  );
  function compareContacts(first, second) {
    if (first.root.scale.y !== 0.4 || second.root.scale.y !== 0.4)
      throw Error("passive hit inherited the caster's scale");
    for (const layer of first.track.layers) {
      const flex = ["flash", "flash1"].includes(layer.name);
      const ratio = flex ? (1 + 0.005 * second.boundHeight) / (1 + 0.005 * first.boundHeight) : 1;
      const a = batch(first, layer.name), b = batch(second, layer.name);
      if (Math.abs(a[4]) < 0.00001 || Math.abs(b[4] / a[4] - ratio) > 0.00001)
        throw Error("wrong target-size response for " + layer.name);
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
  units[1].radius *= 1.3; // Same snapshot value sent by Wild Growth, including on reconnect.
  await draw(102);
  const growth = {
    model: small.root.scale.y / initialScale,
    socket: socketHeight() / initialHead,
  };
  // New contacts read the grown body. A finished contact keeps its sampled size.
  frame.cues.push(damage(4, 2, 103), damage(5, 3, 103));
  await draw(105);
  growth.flash = Math.abs(batch(instance("contact/4").actor, "flash")[4]);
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
  const shardRows = [6, 7].map((i) =>
    batch(instance("hit/" + i).actor, "shards"),
  );
  const offsets = shardRows.map((row) => [...row.slice(1, 4)]);
  const shardSizes = shardRows.map((row) => [...row.slice(4, 7)]);
  const warningAfter = warning.root.scale.x;
  units[1].radius /= 1.3;
  units[0].visual = { formHaste: [107, 167] };
  await draw(108);
  const haste = () => instance("unit/1/aatrox/empowered/C_Buffbone_Glb_Center_Loc");
  const casterScale = haste().actor.root.scale.y;
  units[0].radius *= 1.3;
  await draw(108);
  checkSelfScale(haste());
  units[0].radius /= 1.3;
  const restored = small.root.scale.y / initialScale;
  // 26 units in the same area, with 25 simultaneous contacts.
  for (let i = 5; i <= 26; i++)
    units.push(unit(i % 2 ? "aatrox" : "malphite", i % 2 ? 21 : 24, i, i % 2));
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
      for (const cue of frame.cues) {
        const fx = instance("world-ender/" + cue.seq);
        checkSelfScale(fx);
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
  for (let f = 0; f < speed.frames; f++) {
    const slot = f * speed.layers.length + streak;
    for (let row = speed.offsets[slot]; row < speed.offsets[slot + 1]; row++) {
      const at = row * speed.width, id = speed.rows[at];
      if (!firstX.has(id)) firstX.set(id, speed.rows[at + 1]);
    }
  }
  if (speed.duration !== 3 || Math.min(...firstX.values()) >= -50 || Math.max(...firstX.values()) <= 50)
    throw Error("speed streaks lost their three-second window or lateral distribution");
  const swings = [
    ["Passive_Attack_Ult", "passive_trail", 8 / 30],
    ["Attack1_Ult", "r_attack_01", 13 / 33],
    ["Attack2_Ult", "r_attack_02", 0],
  ];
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
    if (motion.clip !== "Passive_Attack" || !!trail !== (motion.time >= 8 / 30))
      throw Error("base passive used the wrong thrust event");
    thrust ||= (trail?.actor?.drawn ?? 0) > 0;
    if (tick === 532 && (Math.abs(swordIntensity.value - 0.375) > 0.0001 ||
        !instance("contact/50")?.hitSocket?.resolved)) throw Error("passive contact or sword decay");
    if (tick === 532 && Math.abs(Math.abs(batch(instance("contact/50").actor, "flash")[4]) - flashWidths[0]) > 0.0001)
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
  return {
    native,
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

const here = new URL("../", import.meta.url);
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(here),
    contents: `import {BattleModels} from './src/battle-models'; import maps from '../content/maps.json';
  window.run = () => (${scene})(BattleModels, maps[0]);`,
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
      Math.abs(growth.oldHeight * 0.4 - native.small) < 0.001,
  );
  assert.ok(
    Math.abs(growth.model - 1.3) < 0.00001 &&
      Math.abs(growth.socket - 1.3) < 0.01,
  );
  assert.equal(restored, 1);
  assert.ok(Math.abs(casterScale - (0.013 * 40) / 1.09) < 0.00001);
  assert.deepEqual(shardSizes[0], shardSizes[1]);
  assert.notDeepEqual(offsets[0], offsets[1]);
  assert.equal(areaScale, 150 / 250);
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
