import { checkImpactCenter } from "./impact-centers.js";
import { Color, OrthographicCamera, Scene, Vector3, WebGLRenderTarget } from "three";
import { bearClawPixels, checkBearWarning, checkBearFire, checkBearEffect } from "./tibbers-scene.js";
import { benchmarkBolt, probeBolt } from "./bolt-occlusion.js";
import { previewFloor } from "../src/terrain/terrain";
import { BattleModels, ModelResources } from "../src/models/index";
import { BattleClock } from "../src/battle/clock";
import { BattleAudio } from "../src/audio/player";
import { getMixer } from "../src/platform/mixer";
import { profileFor } from "../src/motion/index";
import { associatedSystems } from "../src/effects/bindings/units";
import members from "../src/model-members.json";
import boxes from "../src/native-unit-boxes.json";
import art from "../src/model-art-scales.json";
import baked from "../src/model-effect-scales.json";
import battleRules from "../../content/battle_rules.json";
import { electrocute, electrocuteHeight, stormsurge, stormsurgeBoltHeight } from "../src/effects/size/calibration";

const canvas = document.body.appendChild(document.createElement("canvas"));
canvas.style.cssText = "width:440px;height:680px;background:#38483f";
if (location.search.includes("vfx=low"))
  canvas.style.cssText = "width:390px;height:640px";
const resources = new ModelResources();
const seat = Number(new URLSearchParams(location.search).get("seat"));
const view = new BattleModels(canvas, seat, true, resources);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function voidfishTransformError(model, egg) {
  model.updateWorldMatrix(true, false);
  egg.root.updateWorldMatrix(true, false);
  return Math.max(...model.matrixWorld.elements.map((v, i) =>
    Math.abs(v - egg.root.matrixWorld.elements[i])));
}

// Measure a camera-facing shell, a billboard and the inner mesh head-on at a fixed age.
function voidfishLayerHeights(egg) {
  const scene = new Scene(), root = egg.root.clone(true);
  scene.background = new Color(0x38483f);
  root.position.set(0, 0, 0);
  root.position.sub(root.localToWorld(new Vector3(0, 50, 0)));
  scene.add(root);
  const camera = new OrthographicCamera(-90, 90, 90, -90, 1, 1000);
  camera.position.z = 500;
  const target = new WebGLRenderTarget(192, 192), previous = view.renderer.getRenderTarget();
  view.renderer.setRenderTarget(target);
  const pixels = new Uint8Array(192 * 192 * 4);
  const heights = {};
  for (const name of ["Egg_Dark_Cover", "Egg_GlowInside", "Egg_Voidling"]) {
    for (const mesh of root.children) mesh.visible = mesh.name === name;
    view.renderer.render(scene, camera);
    view.renderer.readRenderTargetPixels(target, 0, 0, 192, 192, pixels);
    let bottom = 192, top = -1;
    for (let p = 0; p < pixels.length; p += 4) {
      if (Math.max(Math.abs(pixels[p] - pixels[0]), Math.abs(pixels[p+1] - pixels[1]),
          Math.abs(pixels[p+2] - pixels[2])) <= 4) continue;
      const y = Math.floor(p / (4 * 192));
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
    }
    heights[name] = top - bottom + 1;
  }
  view.renderer.setRenderTarget(previous);
  target.dispose();
  return heights;
}

function checkVoidfishModelEdits(frame, unit) {
  view.render({ ...frame, cues: [] }, frame.tick);
  const actor = view.actors.get(unit.id);
  const model = actor.root.getObjectByName("Model");
  const eggKey = "unit/" + unit.id + "/voidfish_ranged/spawn";
  let egg = view.effects.instances.get(eggKey).actor;
  const origin = model.position.clone(), scale = model.scale.clone(), rotation = model.rotation.clone();
  const original = model.localToWorld(new Vector3(0, 50, 0));
  const originalScale = model.getWorldScale(new Vector3()).y;
  function sample(tick, units = frame.units, fixedCenter) {
    view.render({ ...frame, cues: [], units }, tick);
    const center = fixedCenter ?? model.localToWorld(new Vector3(0, 50, 0));
    if (!fixedCenter && voidfishTransformError(model, egg) > 0.001) throw Error("Egg missed a model edit at " + tick);
    for (const [i, batch] of egg.batches) {
      if (!batch.mesh.visible || egg.track.layers[i].name === "vecalign") continue;
      const point = batch.mesh.localToWorld(new Vector3().fromArray(batch.data.array, 1));
      if (point.distanceTo(center) > 0.001) throw Error("Detached voidfish layer " + egg.track.layers[i].name);
    }
    return center;
  }
  model.position.y += 32 / model.parent.getWorldScale(new Vector3()).y;
  if (Math.abs(sample(frame.tick + 0.2).y - original.y - 32) > 0.001) throw Error("Egg lift");
  model.position.copy(origin);
  model.scale.multiplyScalar(1.5);
  const afterScale = sample(frame.tick + 0.4);
  const rootY = model.getWorldPosition(new Vector3()).y;
  if (Math.abs(afterScale.y - rootY - 1.5 * (original.y - rootY)) > 0.001) throw Error("Egg model scale");
  model.rotation.y += 0.6;
  const neutral = sample(frame.tick + 0.5);
  const expectedMatrix = egg.root.matrixWorld.clone();
  for (const factor of [1.25, .75, 1]) {
    const resized = frame.units.map(u => u.id === unit.id ? { ...u, radius: u.radius * factor } : u);
    sample(frame.tick + 0.6, resized, neutral);
    egg.root.updateWorldMatrix(true, false);
    if (egg.root.matrixWorld.elements.some((v,i) => Math.abs(v - expectedMatrix.elements[i]) > 0.001) ||
        Math.abs(egg.root.scale.y - originalScale * 1.5) > 0.001)
      throw Error("Egg inherited in-match growth " + factor);
  }
  model.rotation.copy(rotation);
  model.scale.copy(scale);
  sample(frame.tick + 0.8);
  const baseMatrix = egg.root.matrixWorld.clone();
  view.effects.reset(frame.presentation.cursor);
  const grownAtBirth = frame.units.map(u => u.id === unit.id ? { ...u, radius: u.radius * 1.25 } : u);
  view.render({ ...frame, cues: [], units: grownAtBirth }, frame.tick + 0.8);
  egg = view.effects.instances.get(eggKey).actor;
  egg.root.updateWorldMatrix(true, false);
  if (egg.root.matrixWorld.elements.some((v,i) => Math.abs(v - baseMatrix.elements[i]) > 0.001))
    throw Error("Fresh voidfish birth inherited existing growth");
  sample(frame.tick + 0.8);
  const before = voidfishLayerHeights(egg);
  model.scale.y *= 1.5;
  sample(frame.tick + 0.8);
  const after = voidfishLayerHeights(egg);
  for (const [name, height] of Object.entries(before)) {
    if (height < 5 || Math.abs(after[name] - height * 1.5) > 3)
      throw Error(name + " vertical pixel extent " + height + " -> " + after[name]);
  }
  model.scale.copy(scale);
  sample(frame.tick + 0.8);
  return { before, after };
}

// Hold the impact frame fixed. Count only pixels belonging to the visible tower near its centre.
function towerContactPixels(model, effect) {
  const { renderer, camera, scene } = view;
  const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  const body = model.bodyPoint("center", new Vector3());
  const center = body.clone().project(camera);
  const side = 64;
  const x = Math.max(0, Math.min(w - side, Math.round((center.x + 1) * w / 2 - side / 2)));
  const y = Math.max(0, Math.min(h - side, Math.round((center.y + 1) * h / 2 - side / 2)));
  function sample() {
    renderer.render(scene, camera);
    const pixels = new Uint8Array(side * side * 4);
    gl.readPixels(x, y, side, side, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  }
  const on = sample();
  effect.visible = false;
  const withoutHit = sample();
  model.root.visible = false;
  const withoutTower = sample();
  model.root.visible = true;
  effect.visible = true;
  renderer.render(scene, camera);
  const diff = (a, b, i) => Math.max(...[0, 1, 2].map(c => Math.abs(a[i+c] - b[i+c])));
  let surface = 0, visible = 0;
  for (let i = 0; i < on.length; i += 4) {
    if (diff(withoutHit, withoutTower, i) < 18) continue;
    surface++;
    if (diff(on, withoutHit, i) >= 12) visible++;
  }
  return { surface, visible, bodyY: body.y };
}

// A correct root scale alone cannot tell where the bright ring falls in the texture.
// Isolate the live ring and average each annulus so gaps between sparks don't bias it.
function ringPeakRadius(actor, radius, ...emitters) {
  const scene = new Scene(), ring = actor.root.clone(true);
  ring.position.set(0, 0, 0);
  for (const mesh of ring.children) mesh.visible &&= emitters.includes(mesh.name);
  scene.add(ring);
  scene.background = new Color(0x000000);
  const span = radius * 1.5, n = 384;
  const camera = new OrthographicCamera(-span, span, span, -span, 1, 4000);
  camera.position.y = 1000;
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  const renderer = view.renderer, previous = renderer.getRenderTarget();
  const target = new WebGLRenderTarget(n, n), pixels = new Uint8Array(n * n * 4);
  try {
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, n, n, pixels);
  } finally {
    renderer.setRenderTarget(previous);
    target.dispose();
  }
  const light = new Float64Array(n / 2), count = new Uint32Array(n / 2);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const r = Math.floor(Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2));
    if (r >= light.length) continue;
    const i = (y * n + x) * 4;
    light[r] += Math.max(pixels[i], pixels[i+1], pixels[i+2]);
    count[r]++;
  }
  const profile = light.map((value, i) => value / count[i]);
  return (profile.indexOf(Math.max(...profile)) + 0.5) * 2 * span / n;
}

// Compare the same particles with and without the flat lane's depth.
function particleGroundPixels(actor, center, shellLayers) {
  const renderer = view.renderer, probe = new Scene();
  probe.background = new Color(0x38483f);
  const floor = previewFloor(), shell = actor.root.clone(true);
  if (shellLayers) for (const mesh of shell.children) mesh.visible &&= shellLayers.includes(mesh.name);
  probe.add(floor, shell);
  const camera = new OrthographicCamera(-75, 75, 75, -75, 1, 1000);
  camera.position.copy(view.camera.getWorldDirection(center.clone())).multiplyScalar(-500).add(center);
  camera.lookAt(center);
  const target = new WebGLRenderTarget(240, 240);
  const previous = renderer.getRenderTarget();
  function pixels(ground) {
    floor.visible = ground;
    renderer.setRenderTarget(target);
    renderer.render(probe, camera);
    const result = new Uint8Array(240 * 240 * 4);
    renderer.readRenderTargetPixels(target, 0, 0, 240, 240, result);
    return result;
  }
  const clear = pixels(false), withGround = pixels(true);
  floor.position.y = center.y + 25;
  const foreground = pixels(true);
  function difference(image) {
    let count = 0;
    for (let i = 0; i < clear.length; i += 4) {
      if (Math.max(Math.abs(image[i] - clear[i]), Math.abs(image[i+1] - clear[i+1]),
        Math.abs(image[i+2] - clear[i+2])) > 2) count++;
    }
    return count;
  }
  renderer.setRenderTarget(previous);
  target.dispose();
  floor.geometry.dispose();
  floor.material.dispose();
  return { clipped: difference(withGround), occluded: difference(foreground) };
}
function checkLightning(frames, spell) {
  const impact = frames.find(f => f.tick === spell.impact);
  const events = impact.cues.map(e => e.fact);
  const disabled = events.filter(e => e.kind === "actionPhase" && e.data.phase === "spell:tower_disable");
  const ids = disabled.map(e => e.data.target);
  const targets = ids.map(id => impact.units.find(u => u.id === id));
  if (targets.map(u => u.kind).sort().join("/") !== "princess_tower/sun_disc")
    throw Error("Expected independently disabled lane tower and Sun Disc");
  for (const unit of targets) {
    const damage = events.find(e => e.kind === "damage" && e.data.target === unit.id);
    if (damage?.data.requested !== (unit.kind === "sun_disc" ? 240 : 72))
      throw Error("Lightning damage classification " + unit.kind);
  }
  const building = impact.units.find(u => u.kind === "training_dummy" && u.team !== Number(spell.team === "Red"));
  if (!events.some(e => e.kind === "damage" && e.data.target === building.id && e.data.requested === 240))
    throw Error("Expected ordinary building damage");
  const {id: disc, readyTick} = targets.find(u => u.kind === "sun_disc");
  const fires = frames.flatMap(f => f.cues).filter(e => e.fact.kind === "fired" && e.fact.data[0] === disc);
  // The Sun Disc now finishes its 3 s deployment during the T45–85 disable.
  // Older streams with an already active disc also exercise the pre-impact shot.
  if (fires.some(e => e.tick < readyTick) ||
      (readyTick < impact.tick && !fires.some(e => e.tick < impact.tick)) ||
      !fires.some(e => e.tick >= impact.tick + 40) ||
      fires.some(e => e.tick >= impact.tick && e.tick < impact.tick + 40)) throw Error("Sun Disc firing interval");
  for (const f of frames.filter(f => f.tick >= impact.tick && f.tick <= impact.tick + 40)) {
    const active = f.tick < impact.tick + 40;
    if (f.units.some(u => u.controls.includes("Stun") !== (ids.includes(u.id) && active)))
      throw Error("Unexpected disabled target at " + f.tick);
  }
  return targets;
}
window.runSpell = async (file, record, bench) => {
  const frames = (await (await fetch("/frames/" + file)).text())
    .trim()
    .split("\n")
    .map(JSON.parse);
  const key = file.split("-")[0];
  const played = frames
    .flatMap((f) => f.cues)
    .find((e) => e.fact.kind === "spellPlayed" && e.fact.data.key === key);
  const spell = played.fact.data;
  const bearAudit = key === "airdrop_bear" ? {
    cast: played.tick, warning: {}, sockets: {}, swipes: {}, contacts: {}, burns: 0,
  } : undefined;
  const legacyClock = key === "lightning" ? new BattleClock() : undefined;
  const paths = associatedSystems(key, spell.enhanced ? [battleRules[key].active_skills[0].id] : [], members[key]);
  if (bearAudit && paths.includes("tibbers/hit") !== spell.enhanced)
    throw Error("Tibbers hit preload must follow Furious Arrival");
  if (paths.includes("tidal_wave/hit") || paths.includes("convergent_pulse/hit"))
    throw Error("Preview-only hit was preloaded");
  if (key === "tidal_wave" && paths.includes("tidal_wave/haste") !== spell.enhanced)
    throw Error("Tidal haste preload disagrees with the selected skill");
  if (key === "explosive_cask" && paths.includes("explosive_cask/hit") !== spell.enhanced)
    throw Error("Cask hit preload must follow Volatile Powder");
  if (key === "final_spark" && paths.includes("final_spark/hit") !== spell.enhanced)
    throw Error("Final Spark hit preload must follow Dazzling Radiance");
  const lightningTargets = key === "medium_lightning" ? checkLightning(frames, spell) : [];
  const seekSamples = new Map();
  const sampleTicks = new Set([spell.impact + 3, spell.end + 3, played.tick + 7,
    ...({pool_of_reflection: [89], solar_flare: [34], event_horizon: [48], airdrop_bear: [31, 63, 95],
      corrosion: [played.tick + 3, spell.impact, spell.impact + 1, spell.end],
      lightning: [28], medium_lightning: [87], stellar_convergence: [42], tidal_wave: [15, 16, 19, 34, 42, 44, 54, 55, 56],
      mega_inferno_bomb: [spell.impact + 40, spell.impact + 45],
      final_spark: [played.tick - 1, spell.impact + 20, spell.impact + 61],
      void_summoning: [32], explosive_cask: [11, 21]}[key] ?? [])]);
  const snapshots = () => view.effects.trace().filter(fx => paths.includes(fx.system) &&
    (fx.system === "tibbers/hit" || /^(spell\/|phase\/|spell-contact\/|disabled\/|shield-break\/|unit\/|suction\/)/.test(fx.key)))
    .map(({ key, system, start, hitReceiver, orientation }) => [key, system, start, hitReceiver,
      system === "final_spark/hit" || system === "mega_inferno_bomb/hit" ? orientation : undefined]).sort();
  const traces = [], childTraces = [],
    tracks = {};
  let audioStart, measuring = false;
  // Also probe the individual signal before same-family mixing. A quiet loop
  // or two coincident copies can be inseparable in the encoded master track.
  const meters = new Map(), buffer = new Float32Array(8192);
  function readMeters() {
    for (const [meter, t] of meters) {
      meter.getFloatTimeDomainData(buffer);
      let max = 0;
      for (const v of buffer) max = Math.max(max, Math.abs(v));
      t.voicePeak = Math.max(t.voicePeak, max);
    }
  }
  const audio = new BattleAudio(seat, (event) => {
    if (event.sound?.kind === key || members[key]?.includes(event.sound?.kind)) {
      // Two towers can share a cast, tick and clip, but have separate panners.
      const voice = event.action === "play" ? [...audio.voices].find(v => v.sound === event.sound)
        : event.action === "layerStart" ? [...audio.layers.values()].find(l => l.voice.sound === event.sound)?.voice
        : undefined;
      const trace = {
        ...(voice && { gain: voice.gain.gain.value, pan: voice.pan.pan.value, cents: voice.source.detune.value,
          loop: voice.source.loop, ...(voice.source.loop &&
            { loopSeconds: voice.source.loopEnd - voice.source.loopStart }) }),
        kind: event.sound.kind,
        position: event.sound.position,
        action: event.action,
        phase: event.sound.phase,
        tick: event.tick,
        seq: event.seq,
        clip: event.clip,
        audioTime:
          event.audioTime === undefined
            ? undefined
            : event.audioTime - audioStart,
        owner: event.sound.owner,
        shown: event.shown,
        offset: event.offset,
        reason: event.reason,
      };
      if (voice?.filter) {
        const gains = new Float32Array(3);
        voice.filter.getFrequencyResponse(new Float32Array([10, 47.299, 1000]), gains, new Float32Array(3));
        trace.response = Array.from(gains);
      }
      (event.sound.kind === key ? traces : childTraces).push(trace);
      if (measuring && voice && (trace.kind === key || ["death", "spawn", "burning_aura:sustain"].includes(trace.phase))) {
        const meter = context.createAnalyser();
        meter.fftSize = buffer.length;
        voice.pan.connect(meter);
        trace.voicePeak = 0;
        meters.set(meter, trace);
      }
    }
  });
  const { context, master } = getMixer();
  await context.resume();
  const analyser = context.createAnalyser();
  master.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  view.reset();
  await resources.prepare([
    ...new Set(
      frames
        .flatMap((f) => f.units.map((u) => profileFor(u)?.asset))
        .filter(Boolean),
    ),
  ]);
  if (key === "stellar_convergence" || key === "mega_inferno_bomb" || key === "corrosion") {
    // Friendly casts are prepared from the deck. Enemy casts arrive via the visible snapshot.
    if ((spell.team === "Red" ? 1 : 0) === seat)
      view.effects.prepare(frames[0], [key], spell.enhanced ? { [key]: battleRules[key].active_skills[0].id } : {});
    else view.effects.prepare(frames[played.tick], []);
  } else for (const name of paths) view.effects.warm(name);
  audio.prepare(frames[0], [key]);
  while (view.effects.preparing || audio.preparing) await wait(10);
  view.render(frames[0], frames[0].tick);
  while (view.preparingTerrain) await wait(10);
  const requiredModels = key === "tidal_wave"
    ? frames[0].units.filter(u => profileFor(u)?.asset)
    : key === "pool_of_reflection"
    ? frames[0].units.filter(u => ["melee_minion", "sion", "pix_single"].includes(u.kind))
    : key === "stellar_convergence"
    ? frames[0].units.filter(u => frames[spell.impact].spells.find(s => s.id === spell.id)?.pulls?.some(([id]) => id === u.id))
    : lightningTargets;
  if (requiredModels.length) {
    // Let the battle view attach both teams' prepared models before fast-forwarding.
    for (let i = 0; requiredModels.some(u => !view.actors.has(u.id)); i++) {
      if (i === 200) throw Error(key + " target model unavailable");
      await wait(10);
      view.render(frames[0], frames[0].tick);
    }
  }
  if (key === "stellar_convergence" || key === "heal" || key === "void_summoning" || key === "pool_of_reflection" || key === "severing_bolt" || (key === "medium_lightning" && spell.enhanced)) {
    const camera = view.camera, sign = seat ? -1 : 1;
    const at = camera.position.clone().set(sign * (spell.position.x - frames[0].map.width / 2), 40,
      sign * (spell.position.y - frames[0].map.height / 2)).project(camera);
    const { width, height } = canvas, fraction = 0.47;
    camera.setViewOffset(width, height, width * (1 + at.x - fraction) / 2,
      height * (1 - at.y - fraction) / 2, width * fraction, height * fraction);
  }
  const arcSpell = key === "mega_inferno_bomb" || key === "stasis";
  const displayFramesPerTick = arcSpell || key === "stellar_convergence" ? 3 : 1;
  if (record && key === "corrosion") {
    // Finish the initial GPU work before starting the 250 ms windup measurement.
    view.render(frames[0], frames[0].tick);
    await new Promise(resolve => canvas.toBlob(resolve));
  }
  const stream = record && canvas.captureStream(20 * displayFramesPerTick);
  const sink = record && context.createMediaStreamDestination();
  const chunks = [];
  let closed, recorder;
  if (record) {
    master.connect(sink);
    stream.addTrack(sink.stream.getAudioTracks()[0]);
    recorder = new MediaRecorder(stream, {
      mimeType: "video/webm;codecs=vp8,opus",
      videoBitsPerSecond: 450000,
    });
    recorder.ondataavailable = (e) => chunks.push(e.data);
    closed = new Promise((resolve) => {
      recorder.onstop = resolve;
    });
    recorder.start();
  }
  measuring = !!record;
  audioStart = context.currentTime;
  const start = performance.now();
  let peak = 0,
    picture, boltImages;
  let flightFade;
  let firstWingPose;
  const stasisTargets = new Map();
  const fishBirths = new Map();
  const sampleTick =
    played.tick +
    ({
      airdrop_bear: 34,
      heal: 54,
      medium_lightning: spell.enhanced ? 52 : 27,
      event_horizon: 25,
      stasis: 5,
      mega_inferno_bomb: 9,
      solar_flare: 12,
      convergent_pulse: 8,
      final_spark: 20,
      tidal_wave: 19,
      lightning: 3,
      zap: 3,
      severing_bolt: file.includes("-tower-") ? spell.impact - played.tick + 2 : 21,
      explosive_cask: 10,
    }[key] ?? 19);
  // Keep the full pulse, status and tail windows in the normal-speed recording.
  const last = Math.min(
    frames.at(-1).tick,
    key === "airdrop_bear" ? 320 : Math.max(spell.end, spell.impact + 55) + (key === "pool_of_reflection" ? 105 : key === "stasis" ? 90 : key === "stellar_convergence" ? 45 : 36),
  );
  const enemy = Number(spell.team === "Red") !== seat;
  const zapStarts = new Set();
  function checkSpellTint(actor) {
    if (actor?.enemyTint !== enemy) throw Error("Wrong spell tint for seat " + seat);
    for (const [i, batch] of actor.batches) {
      if (!batch.mesh.visible) continue;
      const name = actor.track.layers[i].name;
      const draw = batch.data.array, raw = actor.live.rows;
      const row = actor.live.offsets[i] * actor.track.width;
      if (draw[10] !== raw[row + 10]) throw Error("Tint changed opacity " + name);
      if (!enemy) {
        for (let c = 7; c <= 9; c++)
          if (draw[c] !== raw[row + c]) throw Error("Unexpected friendly tint " + name);
      } else if (raw[row + 9] > Math.max(raw[row + 7], raw[row + 8]) &&
          draw[7] <= Math.max(draw[8], draw[9])) {
        throw Error("Missing enemy tint " + name);
      } else if (actor.name === "void_summoning" && draw[9] < raw[row + 9] * .3) {
        throw Error("Void field lost its violet undertone " + name);
      }
    }
  }
  function checkFreezeRings(tick) {
    const ground = view.ground.mesh, mark = ground.geometry.getAttribute("mark");
    const style = ground.geometry.getAttribute("spellStyle");
    const rings = Array.from({ length: ground.count }, (_, i) => i).filter(i => mark.getW(i) < 0 && style.getX(i) === 1);
    const active = tick >= spell.impact && tick < spell.end;
    if (rings.length !== Number(active)) throw Error("Freeze outline lifetime at " + tick);
    if (!active) return;
    const i = rings[0], inner = spell.enhanced && tick < spell.impact + 60 ? spell.radius : 0;
    if (mark.getX(i) !== (spell.enhanced ? spell.skillRadius : spell.radius) ||
        mark.getY(i) !== inner || mark.getZ(i) !== Number(!enemy) || mark.getW(i) !== -1)
      throw Error("Freeze outline team or radius at " + tick);
    const actor = view.effects.instances.get("spell/" + spell.id + "/freeze/iceborn")?.actor;
    if (!!actor !== (tick < spell.impact + 60)) throw Error("Freeze field lifetime at " + tick);
    if (actor && [7, 10].some(i => actor.batches.get(i)?.mesh.visible))
      throw Error("Native ice rim over the plain team ring");
  }
  // Check the submitted strip, including the frames between combat ticks.
  // The simulator can have a full pool even when the strip folds onto itself.
  function changedPixels(meshes) {
    const { renderer, scene, camera } = view, gl = renderer.getContext();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const read = () => {
      const data = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data;
    };
    renderer.render(scene, camera);
    const on = read();
    for (const mesh of meshes) mesh.visible = false;
    renderer.render(scene, camera);
    const off = read();
    for (const mesh of meshes) mesh.visible = true;
    renderer.render(scene, camera);
    let changed = 0;
    for (let i = 0; i < on.length; i += 4)
      if (Math.max(Math.abs(on[i] - off[i]), Math.abs(on[i+1] - off[i+1]), Math.abs(on[i+2] - off[i+2])) >= 5) changed++;
    return changed;
  }
  function checkSuction(f, tick, seek = false) {
    const contacts = f.spells.find(s => s.id === spell.id)?.pulls ?? [];
    const meshes = [];
    for (const [target, start] of contacts) {
      if (tick - start < 1) continue;
      const actor = view.effects.instances.get("suction/" + spell.id + "/" + target)?.actor;
      if (!actor) throw Error("Missing suction at " + tick);
      const track = tracks["stellar_convergence/suction"];
      const audit = track.strips ??= {};
      for (const i of [0, 1]) {
        const name = actor.track.layers[i].name;
        const stat = audit[name] ??= { frames: 0, seeks: 0, missing: 0, folded: 0, lost: 0, maxUSpan: 0 };
        stat[seek ? "seeks" : "frames"]++;
        const { offsets, rows } = actor.live;
        const begin = offsets[i], end = offsets[i + 1];
        const batch = actor.batches.get(i);
        if (!batch?.mesh.visible) { stat.missing++; continue; }
        meshes.push(batch.mesh);
        const geometry = batch.mesh.geometry, uv = geometry.attributes.uv;
        const points = geometry.drawRange.count / 6 + 1;
        if (points !== end - begin) stat.lost++;
        stat.maxUSpan = Math.max(stat.maxUSpan, Math.abs(uv.getX((points - 1) * 2) - uv.getX(0)));
        for (let j = 0; j < points; j++) {
          const row = (begin + j) * actor.track.width;
          if (batch.data.array[j * 2 * actor.track.width] !== rows[row] ||
              (j && rows[row + 38] < rows[row + 38 - actor.track.width])) {
            stat.folded++;
            break;
          }
        }
      }
    }
    // Measure both strips together against the unchanged units, field and three other layers.
    if (!record && meshes.length && (seek || (tick >= spell.impact + 10 && tick < spell.impact + 20))) {
      const track = tracks["stellar_convergence/suction"];
      const changed = changedPixels(meshes);
      if (!changed) throw Error("Suction strips invisible at " + tick);
      (track.stripPixels ??= []).push([tick, changed]);
    }
  }
  for (const f of frames) {
    if (f.tick > last) break;
    if (record)
      await wait(Math.max(0, start + f.tick * 50 - performance.now()));
    audio.prepare(f, [key]);
    view.render(f, f.tick);
    if (key === "airdrop_bear") {
      checkBearWarning(view, seat, f, spell, f.tick, bearAudit);
      const falling = f.tick >= spell.impact - battleRules[key].duration * 20 && f.tick < spell.impact;
      if (falling && !view.actors.has(-spell.id)) {
        await wait(0);
        view.render(f, f.tick);
      }
      if (view.actors.has(-spell.id) !== falling) throw Error("Bear descent " + f.tick);
      const bear = f.units.find(u => u.kind === "tibbers");
      if (bear) bearAudit.id = bear.id;
      for (const {seq, tick, fact, receiver} of f.cues) {
        if (fact.kind !== "damage" || !bearAudit.id || fact.data.source !== bearAudit.id) continue;
        const {target, contact} = fact.data, key = "contact/" + seq;
        const hit = view.effects.instances.get(key);
        if (!contact) {
          if (hit) throw Error("A burn pulse replayed a claw hit");
          bearAudit.burns++;
          continue;
        }
        if (contact.buff !== spell.enhanced || hit?.name !== (spell.enhanced ? "tibbers/hit" : undefined))
          throw Error("Tibbers attack disagrees with the summon variant at " + tick);
        if (hit && (hit.start !== tick || hit.hitReceiver !== target || hit.followAnchor?.id !== target ||
            hit.followAnchor.slot !== "center")) throw Error("Wrong claw receiver at " + tick);
        bearAudit.contacts[key] = { tick, target, segment: contact.segment, facing: receiver.facing };
        if (hit) sampleTicks.add(tick + 2);
      }
      if (!!bear !== (f.tick >= spell.impact && f.tick < 280)) throw Error("Bear spawn " + f.tick);
      const body = view.actors.get(falling ? -spell.id : bear?.id);
      if ((bear && bear.radius !== 25) || (body && Math.abs(body.root.scale.y * baked.tibbers - art.tibbers * 40) > 1e-5))
        throw Error("Tibbers landing and active model must share the configured A");
      const fire = !!bear && spell.enhanced && (f.tick < 60 || f.tick >= 81);
      const flames = [...view.effects.instances.values()].filter(e => /^airdrop_bear\/(arm|leg|foot|hand|body|aura)$/.test(e.name));
      const gold = bear?.controls.includes("Stasis");
      // A live mount can retain its original clock while the gold skin masks it.
      if (flames.length !== (bear && spell.enhanced ? 10 : 0) ||
          flames.some(e => e.owner !== bear.id || e.seen !== fire || e.actor?.root.visible !== fire ||
            (gold && e.actor.drawn)))
        throw Error("Bear fire mounts " + f.tick + " " + flames.length);
      if (fire) checkBearFire(body, flames, bearAudit);
      if (bear?.attack && !bear.attack.released) {
        const { clip, time } = body.playing();
        if (clip === "annietibbers_attack1" || clip === "annietibbers_attack2") {
          const swipes = [...view.effects.instances.values()].filter(e =>
            e.owner === bear.id && e.name.startsWith("airdrop_bear/swipe"));
          if (swipes.length !== Number(time >= 9 / 30))
            throw Error("Bear claw must start at frame 9 on " + clip + " at " + f.tick);
        }
      }
    }
    if (key === "lightning" || key === "zap") {
      const ground = view.ground.mesh, marks = ground.geometry.getAttribute("mark");
      const warnings = Array.from({ length: ground.count }, (_, i) => i).filter(i => marks.getW(i) < 0);
      const active = key === "lightning" && f.tick >= played.tick && f.tick < spell.end + 4;
      if (warnings.length !== Number(active)) throw Error("Strike warning count at " + f.tick);
      if (active) {
        const i = warnings[0], matrix = ground.instanceMatrix.array, sign = seat ? -1 : 1;
        const style = ground.geometry.getAttribute("spellStyle");
        if (style.getX(i) !== (spell.enhanced ? 3 : 2) ||
            Math.abs(style.getY(i) - (f.tick - spell.impact) / 20) > 1e-5)
          throw Error("Wrong lightning charge or selection at " + f.tick);
        const alpha = Math.min(1, (spell.end + 4 - f.tick) / 2.4);
        if (Math.abs(marks.getW(i) + alpha) > 1e-5 || marks.getX(i) !== spell.radius || marks.getY(i) !== 0 ||
            marks.getZ(i) !== Number((spell.team === "Red") === Boolean(seat)) ||
            Math.abs(matrix[i*16+12] - sign * (spell.position.x - f.map.width/2)) > 0.01 ||
            Math.abs(matrix[i*16+14] - sign * (spell.position.y - f.map.height/2)) > 0.01)
          throw Error("Strike warning radius, center, team or fade at " + f.tick);
      }
      if (legacyClock) {
        legacyClock.push({ ...f, spellTails: undefined }, f.tick * 50);
        const sampled = legacyClock.sample(f.tick * 50, 0).frame;
        if (!!sampled.spellTails?.some(s => s.id === spell.id) !== (active && f.tick >= spell.end))
          throw Error("Strike warning lost its tail on an older stream at " + f.tick);
      }
    }
    if (key === "void_summoning") {
      const fish = f.units.filter(u => u.kind === "voidfish");
      if (fish.some(u => u.radius !== 17)) throw Error("Unexpected voidfish collision radius");
      // The prepared GLB still enters the battle view's local cache asynchronously.
      if (fish.some(u => !view.actors.has(u.id))) {
        await wait(0);
        view.render(f, f.tick);
      }
      const eggs = [...view.effects.instances.values()].filter(e => e.name === "voidfish_ranged/spawn");
      const lights = [...view.effects.instances.values()].filter(e => e.name === "voidfish/idle_teeth");
      const deploying = fish.filter(u => f.tick - u.deployStart < 16);
      if (eggs.length !== deploying.length) throw Error("Unexpected voidfish egg count at " + f.tick);
      for (const u of fish) {
        const model = view.actors.get(u.id);
        const age = f.tick - u.deployStart;
        if (model.root.visible !== (age >= 15)) throw Error("Voidfish body reveal at " + f.tick);
        const glow = lights.find(e => e.owner === u.id);
        if (!!glow !== model.root.visible || (glow && (!glow.actor?.drawn ||
            glow.position.distanceTo(model.socket("Teeth").getWorldPosition(new Vector3())) > .001)))
          throw Error("Voidfish teeth light at " + f.tick + "/" + u.id);
        if (age >= 16) continue;
        const egg = eggs.find(e => e.owner === u.id);
        if (egg?.start !== u.deployStart || !egg.actor) throw Error("Missing voidfish egg at " + f.tick);
        const root = egg.actor.root;
        const nativeModel = model.root.getObjectByName("Model");
        const error = voidfishTransformError(nativeModel, egg.actor);
        if (error > 0.001)
          throw Error("Voidfish transform diverged from the rig at " + f.tick);
        const birth = fishBirths.get(u.id) ?? { start: egg.start, rootY: root.position.y,
          modelCenterY: nativeModel.localToWorld(new Vector3(0, 50, 0)).y, maxError: 0 };
        birth.maxError = Math.max(birth.maxError, error);
        fishBirths.set(u.id, birth);
        for (const [i, batch] of egg.actor.batches) {
          if (!batch.mesh.visible) continue;
          const layer = egg.actor.track.layers[i], data = batch.data.array;
          const raw = egg.actor.live.rows, offset = egg.actor.live.offsets[i] * 40;
          const aimed = layer.name.startsWith("Start_Liquid_Swipe") || layer.name === "Egg_Dark_Cover";
          if (!!batch.mesh.material.defines.CAMERA_FACING_MESH !== aimed)
            throw Error("Voidfish SCB camera alignment " + layer.name);
          const coefficient = egg.actor.sizeRules?.[i]?.size;
          const [x, y, z, skinScale] = boxes[profileFor(u).asset];
          const diagonal = Math.hypot((x + z) / 2, y, (x + z) / 2) * skinScale;
          const factor = coefficient ? diagonal * coefficient : 1;
          if (Math.abs(data[4] - raw[offset + 4] * factor) > 0.001)
            throw Error("Voidfish birth size " + layer.name);
          if (layer.name === "vecalign") continue; // Spray travels away from the egg.
          if (Math.hypot(data[1], data[2] - 50, data[3]) > 0.001)
            throw Error("Voidfish layer left its authored center: " + layer.name);
          if (layer.name === "Egg_Voidling") {
            const center = batch.mesh.localToWorld(new Vector3().fromArray(data, 1));
            birth.centerY = center.y;
            if (f.tick === sampleTick) {
              birth.depth = particleGroundPixels(egg.actor, center);
            }
          }
        }
      }
    }
    if (key === "medium_lightning") {
      if (f.tick === 39) {
        for (let i = 0; f.units.some(u => ["ashe", "sion", "melee_minion"].includes(u.kind) && !view.actors.has(u.id)); i++) {
          if (i === 200) throw Error("Lightning shield model unavailable");
          await wait(10);
          view.render(f, f.tick);
        }
      }
      for (const unit of f.units) {
        const recipient = spell.enhanced && ["ashe", "sion", "melee_minion"].includes(unit.kind);
        const end = spell.impact + (unit.kind === "sion" ? 25 : 60);
        const active = recipient && f.tick >= spell.impact && f.tick < end;
        const start = unit.visual?.lightningShieldStart;
        const shield = view.effects.instances.get("unit/" + unit.id + "/medium_lightning/shield");
        if ((start !== undefined) !== active || !!shield !== active) throw Error("Lightning shield lifetime " + unit.kind + "/" + f.tick);
        if (!active) continue;
        if (start !== spell.impact || start !== shield.start || unit.shield <= 0 ||
            (f.tick === spell.impact && unit.shield !== 180)) throw Error("Lightning shield source");
        const model = view.actors.get(unit.id);
        const center = model.bodyPoint("dynamicCenter", new Vector3());
        if (center.distanceTo(shield.position) > 0.01)
          throw Error("Lightning shield attachment " + unit.kind);
        if (f.tick > spell.impact + 7 && f.tick < end - 3 && !shield.actor?.drawn)
          throw Error("Lightning shield failed to render " + unit.kind + "/" + f.tick);
      }
    }
    if (lightningTargets.length && [2, 40, 46].includes(f.tick - spell.impact)) {
      for (const u of lightningTargets) {
        const held = view.effects.instances.get("disabled/" + u.id + "/medium_lightning/disabled")?.actor;
        const age = f.tick - spell.impact;
        if (age === 46) {
          if (held) throw Error("Lightning overlay outlived its tail on " + u.kind);
          continue;
        }
        if (!held || Math.abs(held.root.scale.x - u.radius / 325) > 1e-5) throw Error("Wrong lightning target scale");
        const visible = new Set();
        for (const [key, group] of held.overlays) {
          if (group.meshes.some(m => m.visible)) visible.add(held.track.layers[Number(key.split("/")[0])].name);
        }
        if (visible.has("Darkening_B") !== (age < 40) || visible.has("EndFlash_A") !== (age === 40))
          throw Error("Lightning start/recovery material on " + u.kind + " at " + f.tick);
      }
    }
    if (key === "freeze") checkFreezeRings(f.tick);
    if (key === "corrosion" && f.tick >= played.tick && f.tick <= spell.end + 2) {
      const elapsed = f.tick - spell.impact, team = Number(spell.team === "Red");
      for (const u of f.units.filter(u => u.kind === "training_unit_dummy")) {
        const hit = u.team !== team && Math.hypot(u.x - spell.position.x, u.y - spell.position.y) <= spell.radius + u.radius;
        if (!!u.visual?.moveSlow !== (hit && elapsed >= 0 && f.tick < spell.end + 2))
          throw Error("Corrosion slow on " + u.id + " at " + f.tick);
        if (hit) {
          const loss = frames[spell.impact - 1].units.find(old => old.id === u.id).hp - u.hp;
          const expected = elapsed < 0 ? 0 : (spell.enhanced ? 120 : 0) + Math.floor(elapsed / 10) * 60;
          if (loss !== expected)
            throw Error("Corrosion damage " + loss + " on " + u.id + " at " + f.tick);
        }
      }
    }
    if (key === "final_spark" && f.tick === spell.impact) {
      const source = f.units.find(u => u.kind === "nexus" && u.team === Number(spell.team === "Red"));
      const targets = f.cues.filter(e => e.fact.kind === "damage" && e.fact.data.source === source.id)
        .map(e => e.fact.data.target).sort();
      const hits = f.cues.filter(e => e.fact.kind === "spellContact" && e.fact.data.key === key)
        .map(e => e.fact.data.target).sort();
      if (targets.length !== 2 || hits.join() !== (spell.enhanced ? targets.join() : ""))
        throw Error("Final Spark contacts must match enhanced damage targets");
      for (const u of f.units)
        if (!!u.visual?.blind !== (spell.enhanced && targets.includes(u.id) && u.kind === "training_unit_dummy"))
          throw Error("Unexpected Final Spark blind on " + u.kind);
    }
    if (key === "mega_inferno_bomb" && f.tick === spell.impact) {
      const previous = frames.find(frame => frame.tick === f.tick - 1);
      const regions = new Set(), casterTeam = Number(spell.team === "Red");
      const contacts = f.cues.filter(e => e.fact.kind === "spellContact" && e.fact.data.key === key);
      if (contacts.length !== (spell.enhanced ? 2 : 0)) throw Error("Wrong number of inferno contacts");
      for (const u of f.units.filter(u => u.kind === "training_unit_dummy" && u.team !== casterTeam)) {
        const edge = Math.hypot(u.x - spell.position.x, u.y - spell.position.y) - u.radius;
        const damage = edge <= spell.innerRadius ? 600 : edge <= spell.radius ? 360 : 0;
        if (previous.units.find(old => old.id === u.id).hp - u.hp !== damage)
          throw Error("Inferno bomb damage disagrees with the visible radius at " + edge);
        if (contacts.filter(e => e.fact.data.target === u.id).length !== Number(spell.enhanced && damage > 0))
          throw Error("Inferno contact disagrees with damage for " + u.id);
        regions.add(damage);
      }
      if (regions.size !== 3) throw Error("Inferno bomb needs targets in all three regions");
    }
    if (key === "solar_flare" && f.tick === spell.impact) {
      const team = Number(spell.team === "Red");
      const covered = new Set();
      for (const u of f.units.filter(u => u.kind === "training_unit_dummy" && u.team !== team)) {
        const edge = Math.hypot(u.x - spell.position.x, u.y - spell.position.y) - u.radius;
        const region = edge <= spell.innerRadius ? "centre" : edge <= spell.radius ? "outer" : "outside";
        if (!!u.visual?.controlStarts?.Stun !== (region === "centre") ||
            !!u.visual?.moveSlow !== (region === "outer") ||
            !!u.visual?.sunlightUntil !== (spell.enhanced && region !== "outside"))
          throw Error("Solar Flare " + region + " disagrees with target edge " + edge);
        covered.add(region);
      }
      if (covered.size !== 3) throw Error("Solar Flare needs targets in all three regions");
    }
    if (key === "medium_lightning" && [70, 105].includes(f.tick)) {
      for (const { voice } of audio.layers.values()) {
        if (voice.sound.phase !== "lightning_shield:sustain" || f.soundLayers.some(l =>
            l.phase === voice.sound.phase && l.owner === voice.sound.owner)) continue;
        const source = voice.source, stop = source.stop.bind(source);
        if (source.loop) throw Error("Lightning shield unexpectedly looped");
        source.stop = when => {
          if (Math.abs(when - context.currentTime - 0.2) > 0.01) throw Error("Lightning shield stop delay");
          source.stop = stop;
          stop(when);
        };
      }
    }
    if (sampleTicks.has(f.tick)) seekSamples.set(f.tick, snapshots());
    const startTrace = traces.length;
    const startChild = childTraces.length;
    // During continuous playback the same source must run past the end of
    // the spell. Catch an early stop even if the voice is still in tails.
    let release, stop;
    if (f.tick === spell.end && (key === "heal" || key === "corrosion")) {
      const phase = key === "heal" ? "spell:descent" : "spell:zone_sustain";
      release = [...audio.layers.values()].find(({ voice }) =>
        voice.sound.kind === key && voice.sound.phase === phase)?.voice;
      if (!release) throw Error(key + " missing layer before release");
      stop = release.source.stop.bind(release.source);
      release.source.stop = () => { throw Error(key + " clipped its natural release"); };
    }
    const waveVoice = () => [...audio.layers.values()].find(l => l.voice.sound.phase === "spell:wave")?.voice;
    let waveFade;
    if (key === "tidal_wave" && f.tick === spell.end) {
      const source = waveVoice().source, stopWave = source.stop.bind(source);
      source.stop = when => {
        waveFade = when - context.currentTime;
        stopWave(when);
      };
    }
    if (key === "pool_of_reflection" && [spell.end, spell.end + 20].includes(f.tick)) {
      for (const { voice } of audio.layers.values()) {
        const { phase, owner } = voice.sound;
        if (voice.sound.kind !== key || voice.ended || (phase === "pool_shield:sustain") !== (f.tick > spell.end)) continue;
        const originalStop = voice.source.stop.bind(voice.source);
        const start = traces.find(t => t.phase === phase && t.owner === owner && t.action === "layerStart");
        voice.source.stop = when => {
          voice.source.stop = originalStop; // A subsequent seek may cancel the tail immediately.
          start.stopFade = when - context.currentTime;
          if (Math.abs(start.stopFade - (phase === "spell:zone_start" ? .5 : .75)) > .01)
            throw Error("WW stop transition " + JSON.stringify(start));
          originalStop(when);
        };
      }
    }
    audio.render(f, f.tick, 1, true, f.presentation.cursor);
    if (key === "tidal_wave") {
      const wave = waveVoice();
      if (f.tick === spell.end && !(Math.abs(waveFade - 1.75) < 0.01))
        throw Error("Tidal wave lost its Stop transition " + waveFade);
      if (!!wave !== (f.tick > spell.impact && f.tick < spell.end))
        throw Error("Tidal wave audio window " + f.tick);
      const heading = spell.team === "Blue" ? -1 : 1;
      if (wave && (wave.source.loop || wave.sound.position.y !==
          spell.position.y + heading * Math.min(spell.range, spell.speed * (f.tick - spell.impact) / 20)))
        throw Error("Tidal sound detached at " + f.tick);
    }
    if (release) {
      release.source.stop = stop;
      if (!release.ended && !audio.tails.has(release)) throw Error(key + " lost its release");
    }
    if (measuring) readMeters();
    for (const t of [...traces.slice(startTrace), ...childTraces.slice(startChild)]) {
      if (t.action !== "play" && t.action !== "layerStart") continue;
      const expectedPan = Math.max(-1, Math.min(1, t.position.x * 2 / f.map.width - 1)) * (seat ? -0.65 : 0.65);
      if (!Number.isFinite(t.pan) || Math.abs(t.pan - expectedPan) > 1e-6)
        throw Error("Unexpected stereo position " + JSON.stringify(t));
    }
    if (key === "heal" || key === "corrosion") {
      const voices = [...audio.voices, ...[...audio.layers.values()].map(layer => layer.voice)];
      for (const v of voices.filter(v => v.sound.kind === key && v.tick === f.tick)) {
        const t = traces.findLast(t => t.tick === f.tick && t.phase === v.sound.phase &&
          (t.action === "play" || t.action === "layerStart"));
        if (!t || v.source.loop) throw Error(key + " unexpected audio voice " + v.sound.phase);
        if (record) v.source.addEventListener("ended", () => { t.endedAt = context.currentTime - audioStart; });
      }
      if (key === "heal" && f.tick === spell.impact + 5) {
        const healed = frames.find(frame => frame.tick === spell.impact).cues
          .filter(e => e.fact.kind === "health" && e.fact.data.heal_cast === spell.id && e.fact.data.change > 0)
          .map(e => e.fact.data.target);
        const pulses = [...view.effects.restoration.keys()];
        if (healed.length !== 1 || pulses.length !== 1 || pulses[0] !== healed[0])
          throw Error("Generic healing effect must follow the wounded recipient");
      }
    }
    if (key === "stasis") {
      if (f.tick === played.tick) {
        const { voice } = [...audio.layers.values()].find(({voice}) => voice.sound.phase === "spell:flight");
        const gain = voice.gain.gain, ramp = gain.linearRampToValueAtTime.bind(gain);
        const set = gain.setValueAtTime.bind(gain), stop = voice.source.stop.bind(voice.source);
        let start, end;
        gain.setValueAtTime = (value, at) => { start = at; return set(value, at); };
        gain.linearRampToValueAtTime = (value, at) => { if (value === 0) end = at; return ramp(value, at); };
        voice.source.stop = at => { flightFade ??= [end-start, at-start]; stop(at); };
      }
      for (const u of f.units) {
        const controlled = u.controls.includes("Stasis");
        if (f.tick === spell.impact && u.kind === "training_unit_dummy") {
          const edge = Math.hypot(u.x - spell.position.x, u.y - spell.position.y) - u.radius;
          if (controlled !== (edge <= spell.radius))
            throw Error("Stasis radius disagrees with dummy " + u.id + " at distance " + edge);
        }
        const body = view.effects.instances.get("unit/" + u.id + "/stasis/native/body")?.actor;
        if (controlled !== !!body?.drawn) throw Error("Stasis skin disagrees with target " + u.id + " at " + f.tick);
        if (controlled) stasisTargets.set(u.id, { team: u.team, last: f.tick });
      }
    }
    if (key === "tidal_wave") {
      if (f.impactTails?.some(e => e.fact.data?.source?.kind === key && e.fact.data.phase === "spell:hit"))
        throw Error("Tidal hit retained a visual tail at " + f.tick);
      if ([...view.effects.instances.values()].some(i => i.name === "tidal_wave/hit"))
        throw Error("Preview-only tidal hit instantiated at " + f.tick);
      const expected = spell.enhanced && f.tick >= 15 && f.tick < 55 ? "10,11" : "";
      const states = f.units.filter(u => u.visual?.tidalHaste).map(u => u.id).sort().join();
      const owners = [...view.effects.instances.values()].filter(i => i.name === "tidal_wave/haste")
        .map(i => i.owner).sort().join();
      if (states !== expected || owners !== expected)
        throw Error("Tidal haste recipients at " + f.tick + " states=" + states + " effects=" + owners);
    }
    if (key === "convergent_pulse" && [...view.effects.instances.values()].some(i => i.name === key + "/hit"))
      throw Error("Reserved pulse hit played at " + f.tick);
    const counts = new Map();
    for (const fx of view.effects.trace()) {
      if (fx.system === "tibbers/hit") {
        const event = bearAudit?.contacts[fx.key];
        if (!spell.enhanced || !event || event.tick !== fx.start || event.target !== fx.hitReceiver)
          throw Error("Unexpected Tibbers hit " + fx.key);
        event.first ??= f.tick;
        event.last = f.tick;
        const axis = new Vector3(0, 0, 1).applyQuaternion(view.effects.instances.get(fx.key).actor.root.quaternion);
        if ((seat ? -1 : 1) * (axis.x * event.facing.x + axis.z * event.facing.y) < .99999)
          throw Error("Tibbers hit did not keep the receiver's facing");
        if (f.tick === fx.start + 2) {
          const center = view.actors.get(event.target).bodyPoint("center", new Vector3());
          const {actor} = view.effects.instances.get(fx.key);
          event.bound = actor.boundHeight;
          event.center = center.toArray();
          if (actor.root.position.distanceTo(center) > .02 || fx.scale.some(v => Math.abs(v - .4) > .00001))
            throw Error("Tibbers hit moved away from target or inherited bear scale");
          const meshes = [...actor.batches.values()].map(b => b.mesh).filter(m => m.visible);
          if (!record) event.pixels = changedPixels(meshes);
        }
      }
      if (fx.system === "final_spark/hit") {
        const event = frames[spell.impact].cues.find(e => fx.key === "spell-contact/" + e.seq);
        const rig = view.actors.get(fx.hitReceiver);
        if (!spell.enhanced || fx.start !== spell.impact || event?.fact.data.target !== fx.hitReceiver ||
            !rig || rig.bodyPoint("center", new Vector3()).distanceTo(new Vector3(...fx.position)) > 0.001)
          throw Error("Final Spark hit missed receiver centre " + fx.key);
      }
      if (fx.system === "explosive_cask/hit") {
        const contact = frames[fx.start].cues.find(e => fx.key === "spell-contact/" + e.seq)?.fact.data;
        const sign = seat ? -1 : 1;
        if (!spell.enhanced || contact?.key !== key || contact.target !== fx.hitReceiver ||
            Math.abs(fx.position[0] - sign * (contact.position.x - f.map.width / 2)) > 0.01 ||
            Math.abs(fx.position[2] - sign * (contact.position.y - f.map.height / 2)) > 0.01)
          throw Error("Cask hit left its original contact " + fx.key);
      }
      if (key === "corrosion" && !spell.enhanced && fx.system === "corrosion/cast")
        throw Error("Ordinary corrosion drew the enhanced cast");
      if (!paths.includes(fx.system)) continue;
      const trackName = fx.system;
      const t = (tracks[trackName] ??= {
        start: fx.start, first: f.tick,
        last: f.tick, layerWindows: {},
        scale: fx.scale[0],
        axes: fx.scale,
        layers: new Set(),
      });
      t.last = f.tick;
      t.firstPosition ??= fx.position;
      if (fx.particles > (t.peakParticles ?? 0)) {
        t.peakParticles = fx.particles;
        t.peakTick = f.tick;
      }
      counts.set(trackName, (counts.get(trackName) ?? 0) + 1);
      t.maxInstances = Math.max(t.maxInstances ?? 0, counts.get(trackName));
      const actor = view.effects.instances.get(fx.key).actor;
      if (fx.system === "final_spark/hit" || fx.system === "explosive_cask/hit" ||
          fx.system === "severing_bolt/hit" || fx.system === "severing_bolt/passive_hit") {
        const target = view.actors.get(fx.hitReceiver);
        if (target) checkImpactCenter(actor, target.bodyPoint("center", new Vector3()));
      }
      if (fx.system === "mega_inferno_bomb/hit") {
        const contact = frames.find(frame => frame.tick === spell.impact).cues
          .find(e => fx.key === "spell-contact/" + e.seq)?.fact.data;
        const sign = seat ? -1 : 1;
        if (!spell.enhanced || !contact || fx.hitReceiver !== contact.target ||
            actor.root.position.distanceTo(new Vector3(sign * (contact.position.x - f.map.width / 2), 0,
              sign * (contact.position.y - f.map.height / 2))) > 0.01)
          throw Error("Wrong inferno hit receiver or footprint " + fx.key);
        const outward = new Vector3(contact.position.x - spell.position.x, 0, contact.position.y - spell.position.y);
        if (!outward.lengthSq()) outward.set(spell.position.x - spell.origin.x, 0, spell.position.y - spell.origin.y);
        if (!outward.lengthSq()) outward.z = spell.team === "Blue" ? -1 : 1;
        outward.normalize().multiplyScalar(sign);
        const axis = new Vector3(0, 0, -1).applyQuaternion(actor.root.quaternion);
        if (!contact.direction || axis.dot(outward) < .99999) throw Error("Inward inferno sparks " + fx.key);
        const wave = actor.root.getObjectByName("shockwaves1");
        if (f.tick === spell.impact + 1 && (!wave?.visible || !wave.geometry.instanceCount))
          throw Error("Missing inferno shockwave " + fx.key);
        if (wave?.visible && wave.geometry.instanceCount) {
          const p = wave.geometry.getAttribute("p0");
          for (let i = 0; i < wave.geometry.instanceCount; i++) {
            const point = wave.localToWorld(new Vector3(p.getY(i), p.getZ(i), p.getW(i)));
            const distance = point.sub(actor.root.position).dot(outward);
            if (distance < -.001 || (f.tick === spell.impact + 1 && distance < 1))
              throw Error("Inward or stationary inferno shockwave " + fx.key);
          }
        }
      }
      if (fx.system === "stellar_convergence/suction") {
        const cast = f.spells.find(s => s.id === spell.id);
        const pull = cast?.pulls?.find(([target]) => target === fx.hitReceiver);
        if (!pull || fx.start !== pull[1]) throw Error("Stale or restarted suction " + fx.key + " at " + f.tick);
        const center = view.actors.get(fx.hitReceiver).bodyPoint("center", new Vector3());
        const sign = seat ? -1 : 1;
        const direction = new Vector3(sign * (spell.position.x - f.map.width / 2), 0,
          sign * (spell.position.y - f.map.height / 2)).sub(center).normalize();
        if (center.distanceTo(actor.root.position) > 0.01 ||
            new Vector3(0, 0, 1).applyQuaternion(actor.root.quaternion).dot(direction) < 0.999)
          throw Error("Suction must point from the receiver to the field center " + fx.key);
      }
      if (bearAudit) checkBearEffect(view, fx, spell, f, bearAudit);
      if (fx.system === stormsurge || fx.system === "void_summoning") {
        checkSpellTint(actor);
        if (fx.system === stormsurge) zapStarts.add(fx.start);
      }
      if (fx.system === stormsurge) {
        if (fx.scale.some(axis => Math.abs(axis * 1050 - spell.radius) > 0.001))
          throw Error("Stormsurge no longer matches its area of effect");
        for (const [i, {mesh}] of actor.batches) {
          const layer = actor.track.layers[i];
          const aerial = ["DownwardLight1", "Lightning_", "Lightning_2", "Beam_Core"].includes(layer.name);
          if (aerial) {
            if (mesh.scale.toArray().some((scale, axis) => Math.abs(scale * fx.scale[axis] * 1500 - stormsurgeBoltHeight) > 0.001))
              throw Error("Stormsurge ray dimensions: " + layer.name);
          } else if (mesh.scale.toArray().some(scale => scale !== 1)) throw Error("Stormsurge changed the ground burst");
        }
      }
      if (fx.system.startsWith("heal/impact")) {
        if (fx.system.endsWith("_red")) {
          const index = actor.track.layers.findIndex(l => l.name === "spiral_dark_flat_edge");
          const spiral = actor.batches.get(index)?.mesh;
          if (spiral?.visible && !t.spiralCentered) {
            const shape = spiral.geometry;
            shape.computeBoundingBox();
            const localCenter = shape.boundingBox.getCenter(new Vector3());
            if (localCenter.length() > 0.001) throw Error("Redemption spiral rotates off its particle center");
            t.spiralCentered = true;
          }
        }
        const slot = actor.track.shapes.findIndex(shape => shape.morphAttributes.position?.length);
        const wing = actor.batches.get(slot)?.mesh;
        if (wing?.visible) {
          const pose = wing.geometry.attributes.position.array;
          firstWingPose ??= pose.slice();
          t.wingKeys = actor.track.shapes[slot].userData.poseTimes.length;
          t.wingMovement = Math.max(t.wingMovement ?? 0, ...pose.map((x, i) => Math.abs(x - firstWingPose[i])));
        }
      }
      if (fx.system === electrocute && f.tick === fx.start + 1) {
        if (actor.root.renderOrder !== 0 || [...actor.batches.values()].some(({mesh}) =>
          !mesh.material.defines.HIT_OCCLUSION || mesh.material.depthWrite))
          throw Error("Electrocute must use shared receiver occlusion");
        if (fx.scale.some(s => Math.abs(s * 1500 - electrocuteHeight) > 0.001))
          throw Error("Electrocute must scale uniformly to its strike height");
        for (const {mesh} of actor.batches.values())
          if (mesh.scale.x !== 1 || mesh.scale.y !== 1 || mesh.scale.z !== 1)
            throw Error("Electrocute layer dimensions: " + mesh.name);
        const strike = frames.find(frame => frame.tick === fx.start).cues
          .find(e => fx.key === "phase/" + e.seq).fact.data;
        const target = f.units.find(unit => unit.id === strike.target);
        if (strike.target !== fx.hitReceiver) throw Error("Wrong lightning receiver");
        (t.hitElevations ??= {})[target.kind] = fx.position[1];
      }
      if (key === "corrosion" && fx.system.startsWith("corrosion/area") &&
          [12, 40, 80].includes(f.tick - spell.impact)) {
        const edge = fx.system.endsWith("_red") ? "Ring_A3" : "Additive Ring";
        (t.ringRadii ??= []).push(ringPeakRadius(actor, spell.radius, edge));
      }
      if (key === "corrosion" && fx.system.startsWith("corrosion/area") &&
          f.tick > spell.end + 2 && [...actor.batches].some(([i, draw]) =>
            draw.mesh.visible && !actor.track.layers[i].name.startsWith("Embers")))
        throw Error("Corrosion ground outlived its fade at " + f.tick);
      if (key === "corrosion" && f.tick === spell.end + 4) {
        t.tailLayers = [...actor.batches].filter(([, draw]) => draw.mesh.visible)
          .map(([i]) => actor.track.layers[i].name);
        t.tailParticles = fx.particles;
      }
      if (key === "stasis" && f.tick === spell.impact - 2 && /\/native\/(warning|landing)/.test(fx.system))
        t.ringRadius = ringPeakRadius(actor, spell.radius, "Reticle_01");
      if (key === "stasis" && fx.system === "stasis/native/impact" && f.tick === spell.impact + 4)
        t.ringRadius = ringPeakRadius(actor, spell.radius, "spark_circle_ground");
      if (key === "stellar_convergence" && [10, 40, 80].includes(f.tick - spell.impact)) {
        if (fx.system.startsWith("stellar_convergence/zone"))
          (t.ringRadii ??= []).push(ringPeakRadius(actor, spell.radius, "Edge_Streaks", "Edge_Dark"));
        if (fx.system.startsWith("stellar_convergence/core"))
          (t.ringRadii ??= []).push(ringPeakRadius(actor, spell.innerRadius, "Ring_Alpha1"));
      }
      if (key === "stasis" && /\/native\/(landing|impact)/.test(fx.system)) {
        const distortion = actor.track.layers.findIndex(l => l.name === "distort");
        t.warpRadius = actor.track.materials[distortion].defines.BARD_WARP_RADIUS * fx.scale[0];
        if (actor.batches.get(distortion)?.mesh.visible) {
          t.firstDistortion ??= f.tick;
          t.lastDistortion = f.tick;
          t.distortionOrder = actor.batches.get(distortion).mesh.renderOrder;
        }
      }
      if (fx.system === "medium_lightning/shield") {
        const unit = f.units.find(u => u.id === view.effects.instances.get(fx.key).owner);
        if (unit?.kind === "melee_minion" && [2, 8, 16, 25, 42, 57, 58, 59].includes(f.tick - fx.start)) {
          (t.depthSamples ??= []).push({tick: f.tick, center: actor.root.position.y, scale: fx.scale[0],
            ...particleGroundPixels(actor, actor.root.position, ["StartWipe", "darkBubbleBack", "etheralWaves", "edgeGlow"]),
            full: particleGroundPixels(actor, actor.root.position)});
        }
      }
      if (fx.system === "pool_of_reflection/shield" || fx.system === "pool_of_reflection/break") {
        const entry = view.effects.instances.get(fx.key);
        const target = view.actors.get(entry.owner);
        const unit = f.units.find(u => u.id === entry.owner);
        if (unit && target) {
          const center = target.bodyPoint("dynamicCenter", new Vector3());
          const particleCenter = actor.root.position.clone();
          particleCenter.y += 118 * fx.scale[1];
          if (center.distanceTo(particleCenter) > 0.001) throw Error("Shield centre " + unit.kind + " at " + f.tick);
          if (unit.kind === "melee_minion" && [2, 7, 15, 25, 42, 58].includes(f.tick - fx.start)) {
            (t.depthSamples ??= []).push({tick: f.tick, center: particleCenter.y, targetY: center.y,
              ...particleGroundPixels(actor, particleCenter)});
          }
          const height = target.effectBody.height;
          const factor = 1;
          const radius = target.bodyRange.radius * target.root.scale.y;
          if (fx.scale.some(s => Math.abs(s * 103.759 - radius) > .001)) throw Error("Pool shield radius");
          for (const [i, batch] of actor.batches) {
            if (!batch.mesh.visible) continue;
            const name = actor.track.layers[i].name;
            if (["Birth", "Forever", "TURN_OFF"].includes(name)) {
              const p = batch.mesh.geometry.getAttribute("p0");
              const actual = batch.mesh.localToWorld(center.clone().set(p.getY(0), p.getZ(0), p.getW(0)));
              if (actual.distanceTo(center) > 0.05)
                throw Error("Shield emitter " + unit.kind + "/" + name + " misses centre by " + actual.distanceTo(center));
            }
            const width = actor.live.rows[actor.live.offsets[i] * actor.track.width + 4];
            if (Math.abs(width) < 0.001 || actor.track.layers[i].trail) continue;
            if (Math.abs(batch.data.array[4] / width - factor) > 0.0001)
              throw Error("Shield size " + unit.kind + "/" + actor.track.layers[i].name);
          }
          (t.bodies ??= {})[unit.kind] ??= { height, centerY: center.y, factor };
        }
      }
      if (["severing_bolt/hit", "severing_bolt/passive_hit"].includes(fx.system) && f.tick > spell.impact && f.tick <= spell.impact + 4) {
        const contact = frames.find(frame => frame.tick === spell.impact).cues
          .find(e => fx.key === "spell-contact/" + e.seq).fact.data;
        const unit = frames.find(frame => frame.tick === spell.impact - 1).units.find(u => u.id === contact.target);
        const rig = view.actors.get(unit.id);
        if (rig && rig.bodyPoint("center", new Vector3()).distanceTo(actor.root.position) > 0.001)
          throw Error("Bolt hit missed receiver body centre");
        if (unit.air && fx.position[1] < 1) throw Error("Grounded airborne bolt contact");
        (t.hitElevations ??= {})[unit.kind] = fx.position[1];
        if (unit.kind === "princess_tower" && f.tick === spell.impact + 2) {
          const troop = f.units.find(u => u.kind === "training_unit_dummy");
          const probe = probeBolt(view, rig, actor, view.actors.get(troop.id), troop.id, unit.id, seat === 0);
          t.occlusion = probe.results;
          t.multiReceiverDifferences = probe.parity;
          boltImages = probe.images;
        }
        if (unit.kind === "princess_tower")
          (t.towerSamples ??= []).push({ tick: f.tick, ...towerContactPixels(view.actors.get(unit.id), actor.root) });
      }
      if (key === "mega_inferno_bomb" && fx.system.includes("/warning") && [8, 3].includes(spell.impact - f.tick)) {
        (t.ringRadii ??= []).push({
          outer: ringPeakRadius(actor, spell.radius, "MaxRange"),
          inner: ringPeakRadius(actor, spell.innerRadius, "CenterRange"),
        });
      }
      if (key === "mega_inferno_bomb" && fx.system.includes("/warning") && !t.ringScales) {
        const radii = ["MaxRange", "CenterRange"].map(name => {
          const i = actor.track.layers.findIndex(layer => layer.name === name);
          const draw = actor.batches.get(i), raw = actor.live.rows[actor.live.offsets[i] * actor.track.width + 4];
          if (draw?.mesh.visible && raw) return draw.data.array[4] / raw;
        });
        if (radii.every(Number.isFinite)) t.ringScales = radii;
      }
      if (fx.system === "tidal_wave/haste") {
        const id = view.effects.instances.get(fx.key).owner;
        const unit = f.units.find(u => u.id === id);
        const [start, until] = unit.visual.tidalHaste;
        const rig = view.actors.get(id);
        if (!rig) throw Error("No tidal recipient model " + unit.kind + " " + id + " " + f.tick);
        const origin = rig.bodyPoint("baseOrigin", new Vector3());
        const error = origin.distanceTo(new Vector3(...fx.position));
        if (start !== 15 || until !== 55 || fx.start !== start || error > 0.001)
          throw Error("Tidal haste detached from " + id + " at " + f.tick);
        const host = ((t.hosts ??= {})[id] ??= { kind: unit.kind, start, until, first: f.tick,
          originError: 0, drift: 0, pixels: {} });
        host.last = f.tick;
        host.originError = Math.max(host.originError, error);
        const meshes = [...actor.batches.values()].map(b => b.mesh).filter(m => m.visible);
        for (const [slot, group] of actor.overlays) {
          const layer = actor.track.layers[Number(slot.split("/")[0])];
          group.meshes.forEach((mesh, j) => {
            if (!mesh.visible) return;
            meshes.push(mesh);
            const delta = new Vector3().setFromMatrixPosition(mesh.matrixWorld)
              .distanceTo(new Vector3().setFromMatrixPosition(group.hosts[j].source.matrixWorld));
            if (layer.name === "GhostImages1")
              host.drift = Math.max(host.drift, group.material.uniforms.skinDrift.value.length());
            else if (delta > 0.001) throw Error("Tidal skin detached from " + id);
          });
        }
        if (f.tick === 21) {
          host.waterHeights = [0, 1, 2].map(index => {
            const mesh = actor.batches.get(index).mesh, p = mesh.geometry.getAttribute("p0");
            return mesh.localToWorld(new Vector3(p.getY(0), p.getZ(0), p.getW(0))).y - origin.y;
          });
        }
        if ([21, 36, 48].includes(f.tick)) host.pixels[f.tick] = changedPixels(meshes);
      } else if (key === "tidal_wave") {
        const sign = seat ? -1 : 1;
        const heading = spell.team === "Blue" ? -1 : 1;
        const age = (f.tick - spell.impact) / 20;
        const distance = Math.min(spell.range, spell.speed * (fx.system.endsWith("/splash") ? Math.min(age, 0.1) : age));
        const x = sign * (spell.position.x - f.map.width / 2);
        const z = sign * (spell.position.y + heading * distance - f.map.height / 2);
        if (Math.hypot(fx.position[0] - x, fx.position[1], fx.position[2] - z) > 0.001)
          throw Error("Tidal wave detached at " + f.tick + " " + fx.system + " " + fx.position + " expected " + [x,0,z]);
        const startSpray = fx.system.endsWith("/splash"), endSpray = fx.system.endsWith("/splash_end");
        if (startSpray || endSpray) {
          const parent = startSpray ? "20.0:" : "21.0:";
          if (actor.track.layers.some(l => !l.emitterKey.startsWith(parent)))
            throw Error("Tidal splash lost its native parent");
          // Measure rendered pixels separately from the submitted instance counts.
          if (actor.drawn) {
            const stats = (t.spray ??= {})[f.tick] = {};
            for (const [i, {mesh}] of actor.batches) {
              if (!mesh.visible || !mesh.geometry.instanceCount) continue;
              const p = mesh.geometry.getAttribute("p0"), count = mesh.geometry.instanceCount;
              const mean = new Vector3(), particle = new Vector3();
              for (let n = 0; n < count; n++)
                mean.add(mesh.localToWorld(particle.set(p.getY(n), p.getZ(n), p.getW(n))));
              mean.divideScalar(count);
              stats[actor.track.layers[i].name] = {
                count, height: mean.y, forward: (mean.z - z) * sign * heading, pixels: changedPixels([mesh]),
              };
            }
          }
        }
        if (startSpray && age >= 0.05 && age <= 0.15) {
          const slot = actor.track.layers.findIndex(l => l.name === "Flash");
          const mesh = actor.batches.get(slot).mesh;
          const p = mesh.geometry.getAttribute("p0");
          const flash = mesh.localToWorld(mesh.position.clone().set(p.getY(0), p.getZ(0), p.getW(0)));
          // Flash is born at 2/60 s. Its weight falls linearly from 1 to 0
          // over 12 steps. The parent travels through 6/60 s, so the lost
          // shares are 1/12, 2/12, 3/12 and 4/12 of one step of travel.
          const steps = Math.min(6, Math.round(age * 60)) - 2;
          const drift = spell.speed / 60 * steps * (steps + 1) / 24;
          if (Math.abs(flash.y - 70 * t.scale) > 0.001 ||
              Math.abs(flash.z - (z - sign * heading * (50 * t.scale + drift))) > 0.001)
            throw Error("Tidal splash lost its parent transform or binding at " + f.tick);
          for (const material of actor.track.materials) {
            if (!material.depthTest || material.depthWrite || material.polygonOffset ||
                material.uniforms.pushPull.value !== 0 || material.defines.SOFT_DEPTH)
              throw Error("Tidal splash diverged from native depth settings");
          }
        }
        if (fx.system.endsWith("/wave") && !t.meshAlpha) {
          t.meshAlpha = {};
          for (const name of ["WaterBlend", "frontWaveSoftFill"]) {
            const i = actor.track.layers.findIndex(layer => layer.name === name);
            const color = actor.track.shapes[i].getAttribute("color");
            t.meshAlpha[name] = [...new Set(Array.from({ length: color.count },
              (_, j) => Math.round(color.getW(j) * 255)))].sort((a, b) => a - b);
          }
        }
      }
      if (fx.system === "solar_flare/mark" || fx.system === "solar_flare/consume") {
        const target = view.actors.get(view.effects.instances.get(fx.key).owner);
        const position = target.bodyPoint("center", new Vector3());
        if (actor.root.position.distanceTo(position) > 0.001)
          throw Error("Sunlight detached from the target dummy's centre at " + f.tick);
        checkImpactCenter(actor, position);
        for (const [i, batch] of actor.batches) {
          if (!batch.mesh.visible) continue;
          const name = actor.track.layers[i].name;
          const points = batch.mesh.geometry.getAttribute("p0");
          for (let j = 0; j < batch.mesh.geometry.instanceCount; j++) {
            // Only flare1 and flare2 travel sideways after leaving the mark.
            const x = name === "flare1" || name === "flare2" ? 0 : points.getY(j);
            if (Math.hypot(x, points.getW(j)) > .001) throw Error("Sunlight drift " + name);
          }
        }
      }
      if (key === "solar_flare" && !t.ringScales && fx.system.includes("/warning")) {
        const red = fx.system.endsWith("_red");
        const names = red ? ["ring", "ring1", "ring2", "ring3"] : ["ring1", "ring2", "ring3", "ring4"];
        const scales = names.map(name => {
          const i = actor.track.layers.findIndex(layer => layer.name === name);
          const batch = actor.batches.get(i);
          if (!batch?.mesh.visible) return;
          const nativeWidth = actor.live.rows[actor.live.offsets[i] * actor.track.width + 4];
          if (nativeWidth) return fx.scale[0] * batch.data.array[4] / nativeWidth;
        });
        if (scales.every(Number.isFinite)) t.ringScales = scales;
      }
      if (fx.system === "solar_flare/impact" && !t.meshAlpha) {
        t.meshAlpha = {};
        for (const [i, layer] of actor.track.layers.entries()) {
          if (!layer.meshFile) continue;
          const color = actor.track.shapes[i].getAttribute("color");
          const alpha = Array.from({ length: color.count }, (_, j) => Math.round(color.getW(j) * 255));
          t.meshAlpha[layer.name] = [...new Set(alpha)].sort((a, b) => a - b);
        }
      }
      if (key === "event_horizon" && /\/(warning|cage)(_red)?$/.test(fx.system)) {
        const index = actor.track.layers.findIndex(l => l.name === "GroundRing");
        const ring = actor.batches.get(index);
        if (ring?.mesh.visible) {
          const data = ring.data.array;
          t.ring ??= { x: fx.position[0], y: fx.position[1] + (ring.mesh.position.y + data[2]) * fx.scale[1],
            z: fx.position[2], radius: fx.scale[0] * data[4] * 348 };
          t.lastRingTick = f.tick;
          if (f.tick === spell.impact + 2) t.ringAtRise = data[10];
        }
        if (f.tick === spell.impact + 2 && fx.system.includes("/cage")) {
          t.risingPillars = actor.track.layers.filter((layer, i) =>
            layer.name.startsWith("runes_BadSantaVeigar") && actor.batches.get(i)?.mesh.visible).length;
        }
        if (fx.system.includes("/warning") && f.tick === played.tick + 23) {
          // After the Orbit dies its child pool has already recycled slots.
          // Each pair of strip vertices belongs to the same particle serial.
          const slot = actor.track.layers.findIndex(l => l.name === "SparklesTrail");
          const strip = actor.batches.get(slot);
          if (strip?.mesh.visible) {
            const knots = strip.mesh.geometry.drawRange.count / 6 + 1;
            const rows = strip.data.array;
            t.orderedTail = knots > 2;
            for (let i = 1; i < knots; i++)
              if (rows[(i - 1) * 80] <= rows[i * 80]) t.orderedTail = false;
          }
        }
      }
      if (key === "event_horizon" && !t.markerAxes && /\/meteor(_red)?$/.test(fx.system)) {
        const markerName = fx.system.endsWith("_red") ? "Range2" : "Range";
        const index = actor.track.layers.findIndex(layer => layer.name === markerName);
        const marker = actor.batches.get(index);
        if (marker?.mesh.visible) t.markerAxes = marker.mesh.scale.toArray();
      }
      if (fx.system === "freeze/iceborn" && !t.cloudAlpha) {
        const layers = actor.track.layers;
        const cloud = layers.findIndex(l => l.name === "Praxis");
        const colors = actor.track.shapes[cloud].getAttribute("color");
        t.cloudAlpha = [...new Set(Array.from({ length: colors.count },
          (_, i) => Math.round(colors.getW(i) * 255)))].sort((a, b) => a - b);
        const reflection = layers.findIndex(l => l.name === "Reflections");
        t.projectedReflection = actor.track.materials[reflection].defines.SCREEN_UV === 1 && !!layers[reflection].multFile;
      }
      if (key === "convergent_pulse") {
        if (actor.enemyTint !== enemy) throw Error("Incorrect pulse color for seat " + seat);
        t.enemyTint = actor.enemyTint;
      }
      if (key === "convergent_pulse" && !t.meshCheck) {
        const idx = actor.track.layers.findIndex(l => l.name === (fx.system.endsWith("/pulse") ? "End_FloorAura" : "Start_Trail"));
        const colors = actor.track.shapes[idx].getAttribute("color");
        const alphas = Array.from({length:colors.count}, (_, i) => Math.round(colors.getW(i) * 255));
        t.meshCheck = { alphas: [...new Set(alphas)].sort((a,b) => a-b), position: fx.position };
      }
      const layerDraw = (index, particles) => {
        t.layers.add(index);
        const w = (t.layerWindows[index] ??= [f.tick, f.tick, f.tick, particles]);
        if (particles > w[3]) { w[1] = f.tick; w[3] = particles; }
        w[2] = f.tick;
      };
      for (const [index, batch] of actor.batches)
        if (batch.mesh.visible) layerDraw(index, batch.mesh.geometry.instanceCount ?? 1);
      for (const [id, group] of actor.overlays) {
        const visible = group.meshes.filter(mesh => mesh.visible).length;
        if (visible) layerDraw(Number(id.split("/")[0]), visible);
      }
    }
    if (f.tick === sampleTick)
      picture = canvas.toDataURL("image/png").split(",")[1];
    if ((key === "severing_bolt" && [19, 29, 34, 36, 40].includes(f.tick)) ||
        (key === "pool_of_reflection" && [12, 35, 62, 70, 89].includes(f.tick)) ||
        (key === "event_horizon" && [16, 22, 32, 42, 46, 81].includes(f.tick)) ||
        (key === "convergent_pulse" && [10, 13, 16, 19, 22].includes(f.tick)) ||
        (key === "lightning" && [0, 14, 20, 23, 34, 40].includes(f.tick - spell.impact)) ||
        (key === "freeze" && spell.enhanced && f.tick === spell.impact + 65) ||
        (key === "airdrop_bear" && ([20, 5, 1, -1].includes(spell.impact - f.tick) ||
          (spell.enhanced && f.tick === 138))))
      (boltImages ??= {})["tick" + f.tick] = canvas.toDataURL("image/png").split(",")[1];
    analyser.getFloatTimeDomainData(samples);
    for (const v of samples) peak = Math.max(peak, Math.abs(v));
    if (key === "stellar_convergence") checkSuction(f, f.tick);
    if ((record || (key === "stellar_convergence" && f.tick >= spell.impact && f.tick < spell.end)) && f.tick < last) {
      for (let sub = 1; sub < displayFramesPerTick; sub++) {
        const tick = f.tick + sub / displayFramesPerTick;
        if (record) await wait(Math.max(0, start + tick * 50 - performance.now()));
        view.render(f, tick);
        if (key === "stellar_convergence") checkSuction(f, tick);
      }
    }
  }
  if (key === "zap" && (!zapStarts.has(spell.impact) ||
      zapStarts.has(spell.impact + 20) !== spell.enhanced)) throw Error("Missing or extra Zap strike");
  let video;
  if (recorder) {
    measuring = false;
    readMeters();
    for (const t of meters.values())
      if (!(t.voicePeak > 0)) throw Error("Silent recorded layer " + JSON.stringify(t));
    meters.clear();
    recorder.stop();
    await closed;
    const blob = new Blob(chunks);
    if (blob.size < 1024) throw Error("Empty battle recording");
    video = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result.split(",")[1]);
      r.readAsDataURL(blob);
    });
    master.disconnect(sink);
    stream.getTracks().forEach((t) => t.stop());
  }
  for (const t of Object.values(tracks))
    t.layers = [...t.layers].sort((a, b) => a - b);
  // Compare direct entry with continuous playback on either side of the
  // impact. Drop every history cue, then deliver the same snapshot twice.
  const seek = [];
  for (const [tick, expected] of seekSamples) {
    const f = { ...frames[tick], cues: [] };
    if (f.impactTails?.some(e => e.sounds)) throw Error("Retained combat sound");
    view.reset(f.presentation.cursor, f.presentation.motion);
    for (let pass = 0; pass < 2; pass++) {
      view.render(f, tick);
      const seen = snapshots();
      if (key === "stellar_convergence") checkSuction(f, tick, true);
      if (JSON.stringify(seen) !== JSON.stringify(expected))
        throw Error(file + " seek " + tick + "/" + pass + " expected " + JSON.stringify(expected) + " saw " + JSON.stringify(seen));
    }
    seek.push([tick, ...expected.map(e => e[1])]);
  }
  if (bearAudit) {
    bearAudit.claws = bearClawPixels(view.renderer, spell, seat, played.tick);
    for (const tick of [spell.impact - 0.25, spell.impact - 4.5, spell.impact]) {
      const f = { ...frames[Math.floor(tick)], cues: [] };
      view.reset(f.presentation.cursor);
      view.render(f, tick);
      checkBearWarning(view, seat, f, spell, tick, bearAudit);
    }
  }
  const resumed = [];
  if (key === "pool_of_reflection") {
    for (const tick of [played.tick + 20, spell.end - 1, spell.end, spell.end + 20]) {
      const frame = frames[tick], cursor = frame.presentation.cursor;
      audio.render(frame, tick, 0, false, cursor);
      const first = traces.length;
      for (let i = 0; i < 2; i++) audio.render(frame, tick, 1, true, cursor);
      const restored = traces.splice(first);
      if (restored.some(t => t.action !== "layerStart")) throw Error("Replay of expired WW cues");
      for (const t of restored) {
        const initial = traces.find(s => s.phase === t.phase && s.owner === t.owner && s.action === "layerStart");
        let offset = initial.offset + (tick - initial.tick) / 20;
        if (t.loop && offset >= 225451 / 44100) offset -= t.loopSeconds;
        if (initial.clip !== t.clip || Math.abs(t.offset - offset) > .001)
          throw Error("WW seek lost clip or position " + JSON.stringify(t));
      }
      if (restored.filter(t => t.loop).length !== Number(tick < spell.end) ||
          restored.filter(t => t.phase === "pool_shield:sustain").length !== (tick < spell.end + 20 ? 2 : 0))
        throw Error("WW layer lifetime " + JSON.stringify(restored));
      resumed.push(...restored);
    }
  }
  if (key === "event_horizon") {
    const original = traces.find(t => t.action === "layerStart");
    for (const tick of [spell.impact - 1, spell.impact + 3, spell.end - 1, spell.end, spell.end + 3]) {
      const f = frames[tick], cursor = f.presentation.cursor;
      audio.render(f, tick, 0, false, cursor);
      const start = traces.length;
      for (let pass = 0; pass < 2; pass++) audio.render(f, tick, 1, true, cursor);
      const restored = traces.splice(start);
      const active = tick >= spell.impact && tick < spell.end;
      if (restored.length !== Number(active) || active && (restored[0].action !== "layerStart" ||
          restored[0].clip !== original.clip || restored[0].offset !== (tick - spell.impact) / 20))
        throw Error("Veigar audio seek " + JSON.stringify(restored));
      resumed.push(...restored);
    }
  }
  if (key === "tidal_wave") {
    for (const sound of traces.filter(t => t.phase === "spell:hit")) {
      const cue = frames[sound.tick].cues.find(e => e.seq === sound.seq)?.fact.data;
      if (cue?.phase !== "spell:hit" || !cue.target ||
          sound.position.x !== cue.position.x || sound.position.y !== cue.position.y)
        throw Error("Tidal hit sound lost its receiver " + sound.seq);
    }
    const original = traces.find(t => t.phase === "spell:wave");
    for (const tick of [spell.impact, spell.impact + 2, 34, spell.end + 1]) {
      const f = { ...frames[tick], cues: [] };
      audio.render(f, tick, 0, false, f.presentation.cursor);
      const start = traces.length;
      for (let pass = 0; pass < 2; pass++) audio.render(f, tick, 1, true, f.presentation.cursor);
      const restored = traces.splice(start);
      const active = tick > spell.impact && tick < spell.end;
      if (restored.length !== Number(active) || active && (restored[0].action !== "layerStart" ||
          restored[0].offset !== (tick - original.tick) / 20 || restored[0].clip !== original.clip))
        throw Error("Tidal audio seek " + JSON.stringify(restored));
      resumed.push(...restored);
    }
  }
  if (key === "corrosion") {
    // Re-enter the W clip during windup and after landing without replaying the cast.
    for (const tick of [played.tick + 3, spell.impact, spell.impact + 30]) {
      const f = { ...frames[tick], cues: [] };
      const start = traces.length;
      audio.render(f, tick, 0, false, f.presentation.cursor);
      for (let i = 0; i < 2; i++) audio.render(f, tick, 1, true, f.presentation.cursor);
      const restored = traces.splice(start);
      if (restored.length !== 1 || restored[0].action !== "layerStart" ||
          restored[0].offset !== (tick - played.tick) / 20 || restored[0].clip !== traces[0].clip)
        throw Error("Corrosion audio seek " + JSON.stringify(restored));
      resumed.push(restored[0]);
    }
  }
  if (key === "stellar_convergence") {
    // Seek past the first loop boundary, repeat the snapshot, then remove
    // only the contacts while the field is still active.
    const tick = spell.end - 0.25;
    const f = { ...frames[Math.floor(tick)], cues: [] };
    const empty = { ...f, spells: f.spells.map(s => s.id === spell.id ? { ...s, pulls: [] } : s) };
    const first = traces.length;
    audio.render(f, tick, 0, false, f.presentation.cursor);
    for (const frame of [f, f, empty, empty])
      audio.render(frame, tick, 1, true, f.presentation.cursor);
    const restored = traces.splice(first);
    resumed.push(...restored.filter(t => t.phase === "spell:suction"));
    if (restored.some(t => t.action === "play" || (t.phase === "spell:zone_sustain" && t.action === "layerEnd")) ||
        resumed.length !== 2 || resumed[0].action !== "layerStart" || resumed[1].action !== "layerEnd" ||
        Math.abs(resumed[0].offset - ((tick - spell.impact) / 20 % resumed[0].loopSeconds)) > 1e-6)
      throw Error("Suction resume and independent stop " + JSON.stringify(restored));
  }
  if (["heal", "corrosion", "final_spark", "solar_flare"].includes(key)) {
    // Keep the real cues and visual tails. Neither is a source of historical audio.
    const ticks = key === "final_spark" || key === "solar_flare"
      ? [played.tick + 6, spell.end, spell.end + 3] : [spell.end, spell.end + 3];
    for (const tick of ticks) {
      const f = frames[tick], cursor = f.presentation.cursor;
      if (tick >= spell.end && !f.spellTails?.some(s => s.id === spell.id))
        throw Error(key + " missing visual tail for audio probe");
      const start = traces.length;
      audio.render(f, tick, 0, false, cursor);
      for (let i = 0; i < 2; i++) audio.render(f, tick, 1, true, cursor);
      const restored = traces.splice(start);
      if (restored.length) throw Error(key + " replayed past audio " + JSON.stringify(restored));
    }
  }
  if ((key === "heal" || key === "corrosion") && spell.enhanced && seat === 0) {
    // Decode across a seek. Once the field expires even a newly ready bank
    // cannot restart its release. Within the field join at the current sample.
    for (const expired of [false, true]) {
      const events = [];
      const cold = new BattleAudio(seat, event => { if (event.sound?.kind === key) events.push(event); });
      try {
        const tick = spell.end - 4, f = frames[tick];
        cold.prepare(f, []);
        cold.render(f, tick, 1, true, f.presentation.cursor);
        if (expired) cold.reset(frames[spell.end].presentation.cursor);
        while (cold.preparing) await wait(10);
        const step = expired ? spell.end + 3 : tick + 1;
        const next = frames[step];
        for (let i = 0; i < 2; i++) cold.render(next, step, 1, true, next.presentation.cursor);
        const expected = expired ? [] : key === "heal"
          ? [["spell:warning", played.tick], ["spell:descent", spell.impact - 6]]
          : [["spell:zone_sustain", played.tick]];
        if (events.length !== expected.length || expected.some(([phase, start]) =>
          !events.some(e => e.action === "layerStart" && e.sound.phase === phase &&
            Math.abs(e.offset - (step - start) / 20) < .001)))
          throw Error(key + " cold layer recovery " + JSON.stringify(events));
      } finally {
        cold.dispose();
      }
    }
  }
  let recovery = [];
  if (key === "severing_bolt") {
    const before = frames.find(f => f.tick === spell.impact - 1);
    const impact = frames.find(f => f.tick === spell.impact);
    const after = frames.find(f => f.tick === spell.impact + 1);
    view.reset(before.presentation.cursor);
    view.render(before, before.tick);
    view.render(impact, impact.tick);
    view.render(after, after.tick);
    view.render(after, after.tick);
    const hits = view.effects.trace().filter(fx => fx.key.startsWith("spell-contact/"));
    if (hits.length !== 1 || hits[0].system !== (spell.enhanced ? "severing_bolt/passive_hit" : "severing_bolt/hit"))
      throw Error("Bolt contact did not replay exactly once after rewind");
  }
  if (key === "heal") {
    const suffix = (spell.team === "Red" ? 1 : 0) === seat ? "" : "_red";
    for (const [tick, expected] of [
      [spell.impact - 4, ["heal/warning" + suffix]],
      [spell.impact + 5, ["heal/impact" + suffix, "heal/restoration"]],
      [played.tick - 1, []],
    ]) {
      const frame = frames.find(f => f.tick === tick);
      view.reset(frame.presentation.cursor);
      view.render({ ...frame, cues: [] }, tick);
      const actual = view.effects.trace().map(fx => fx.system).filter(name => name.startsWith("heal/")).sort();
      if (actual.join() !== expected.sort().join()) throw Error("Redemption seek at " + tick + " got " + actual);
      if (tick === spell.impact - 4) {
        const cursor = frame.presentation.cursor, first = traces.length;
        audio.reset(cursor);
        audio.render({ ...frame, cues: [] }, tick, 1, true, cursor);
        const starts = traces.splice(first).filter(t => t.action === "layerStart");
        for (const [phase, offset] of [["spell:warning", 2.3], ["spell:descent", 0.1]]) {
          if (!starts.some(t => t.phase === phase && Math.abs(t.offset - offset) < 1e-6))
            throw Error("Redemption seek missed " + phase);
        }
      }
    }
  }
  if (key === "void_summoning") {
    const mid = frames.find(f => f.tick === played.tick + 19);
    const u = mid.units.find(u => u.kind === "voidfish");
    const eggs = () => view.effects.trace().filter(e => e.system === "voidfish_ranged/spawn");
    view.reset(mid.presentation.cursor);
    view.render({ ...mid, cues: [] }, mid.tick);
    checkSpellTint(view.effects.instances.get("spell/" + spell.id + "/void_summoning")?.actor);
    const [egg] = eggs();
    if (eggs().length !== 1 || egg.start !== u.deployStart || view.actors.get(u.id).root.visible ||
        view.effects.trace().some(e => e.system === "voidfish/idle_teeth") ||
        egg.position[1] !== fishBirths.get(u.id).rootY ||
        !view.effects.root.getObjectByName("Egg_Voidling")?.visible)
      throw Error("Voidfish egg did not recover at its original height and age");
    recovery = [egg.system];
    fishBirths.get(u.id).layerHeights = checkVoidfishModelEdits(frames.find(f => f.tick === u.deployStart + 5), u);
    const quality = view.effects.quality;
    view.effects.quality = "off";
    view.render(mid, mid.tick);
    if (eggs().length || !view.actors.get(u.id).root.visible) throw Error("Invisible fish with VFX off");
    view.effects.quality = quality;
    for (const [overrides, expected] of [
      [{ deployStart: undefined, readyTick: undefined }, true],
      [{ readyTick: u.deployStart }, false],
      [{ visual: { action: ["scatter_birth", u.deployStart, u.readyTick] } }, false],
    ]) {
      view.render({ ...mid, cues: [], units: mid.units.map(unit => unit.id === u.id ? { ...unit, ...overrides } : unit) }, mid.tick);
      if (!!eggs().length !== expected || view.actors.get(u.id).root.visible === expected)
        throw Error("Voidfish deployment snapshot " + JSON.stringify(overrides));
    }
    const before = frames.find(f => f.tick === u.deployStart - 1);
    view.reset(before.presentation.cursor);
    view.render(before, before.tick);
    if (eggs().length) throw Error("Voidfish egg survived rewind");
  }
  if (key === "corrosion") {
    const tail = frames.find(frame => frame.tick === spell.end + 4);
    view.reset(tail.presentation.cursor);
    view.render({ ...tail, cues: [] }, tail.tick);
    const restored = view.effects.trace().find(fx => fx.system.startsWith("corrosion/"));
    if (!restored || restored.particles !== tracks[restored.system].tailParticles)
      throw Error("Corrosion embers changed after seeking directly into the release");
    recovery = [restored.system];
    for (const tick of [played.tick - 1, spell.end + 25]) {
      const outside = frames.find(frame => frame.tick === tick);
      view.reset(outside.presentation.cursor);
      view.render({ ...outside, cues: [] }, tick);
      if (view.effects.trace().some(fx => fx.system.startsWith("corrosion/")))
        throw Error("Stale corrosion field at " + tick);
    }
  }
  if (key === "pool_of_reflection") {
    const mid = frames.find(f => f.tick === played.tick + 24);
    view.reset(mid.presentation.cursor);
    view.render({ ...mid, cues: [] }, mid.tick);
    const shields = [...view.effects.instances.values()].filter(item => item.name === key + "/shield");
    for (const unit of mid.units.filter(u => u.visual?.poolShield)) {
      const shield = shields.find(item => item.owner === unit.id);
      if (!shield?.actor.drawn || shield.start !== unit.visual.poolShieldStart || shield.start >= mid.tick)
        throw Error("Shield birth lost on seek for " + unit.kind);
    }
    const before = frames.find(f => f.tick === played.tick - 1);
    view.reset(before.presentation.cursor);
    view.render(before, before.tick);
    if (view.effects.trace().some(fx => fx.system.startsWith(key + "/")))
      throw Error("Water or shield survived rewind");
  }

  if (arcSpell) {
    const bard = key === "stasis";
    const start = played.tick, end = spell.impact, middle = start + Math.floor((end - start) / 2);
    const frameAt = tick => frames.find(f => f.tick === Math.floor(tick));
    const missile = () => view.effects.instances.get("spell/" + spell.id + (bard ? "/stasis/native/flight" : "/mega_inferno_bomb/missile")).actor;
    const sign = seat ? -1 : 1, dx = spell.position.x - spell.origin.x, dz = spell.position.y - spell.origin.y;
    function ribbons(actor) {
      const result = [];
      for (const [i, batch] of actor.batches) {
        if (!actor.track.layers[i].trail || !batch.mesh.visible) continue;
        const geo = batch.mesh.geometry, vertices = geo.drawRange.count / 3 + 2;
        if (bard) {
          const uv = geo.attributes.uv, serial = batch.data.array;
          for (let v = 0; v < vertices; v += 2) {
            if (uv.getX(v) !== 0 || (v > 0 && serial[v*40] >= serial[(v-2)*40]))
              throw Error("Bard trail changed native zero tiling or birth order");
          }
        }
        result.push([actor.track.layers[i].name, ...geo.attributes.position.array.slice(0, 3*vertices),
          ...geo.attributes.uv.array.slice(0, 2*vertices)]);
      }
      return result;
    }
    const first = frameAt(start);
    view.reset(first.presentation.cursor);
    let original;
    for (let step = start * 3; step <= (end + 1) * 3; step++) {
      const tick = step / 3, f = Math.min(1, (tick - start) / (end - start)), frame = frameAt(tick);
      view.render(frame, tick);
      const actor = missile(), pos = actor.root.position;
      const q = frame.map.projection;
      const height = bard ? q / Math.sqrt(1-q*q) * (160*Math.sin(Math.PI*f) + 60*(1-f)) : (100+920*f)*(1-f);
      const error = Math.hypot(pos.x - sign*(spell.origin.x + dx*f - frame.map.width/2),
        pos.y - height, pos.z - sign*(spell.origin.y + dz*f - frame.map.height/2));
      if (error > 1e-5) throw Error(key + " left the flight arc at " + tick);
      if (tick === middle) original = ribbons(actor);
      if (tick >= end && actor.batches.get(0)?.mesh.visible) throw Error(key + " carrier survived impact");
    }
    const mid = frameAt(middle);
    view.reset(mid.presentation.cursor);
    view.render({ ...mid, cues: [] }, middle);
    const restored = ribbons(missile());
    if (restored.length !== (bard ? 2 : 5) || JSON.stringify(restored) !== JSON.stringify(original))
      throw Error(key + " trail positions or UVs changed after seeking into the flight");
  }
  if (key === "tidal_wave") {
    const middle = frames.find(f => f.tick === spell.end - 4);
    view.reset(middle.presentation.cursor);
    view.render({ ...middle, cues: [] }, middle.tick);
    recovery = view.effects.trace().map(fx => fx.system);
    for (const f of frames.filter(f => f.tick > middle.tick && f.tick <= spell.end + 2))
      view.render(f, f.tick);
    if (!view.effects.trace().some(fx => fx.system === "tidal_wave/splash_end"))
      throw Error("Tidal end splash lost after seeking into the wave");
    if (spell.enhanced) {
      const f = frames.find(f => f.tick === spell.end + 3);
      const refresh = { ...f, cues: [], units: f.units.map(u => u.id !== 10 ? u :
        { ...u, visual: { ...u.visual, tidalHaste: [f.tick, f.tick + 40] } }) };
      view.render(refresh, f.tick);
      const current = id => view.effects.instances.get("unit/" + id + "/tidal_wave/haste");
      if (current(10)?.start !== f.tick || current(11)?.start !== 15)
        throw Error("Tidal haste refresh touched another recipient");
      view.render({ ...refresh, units: refresh.units.filter(u => u.id !== 10) }, f.tick + 1);
      if (current(10) || !current(11)) throw Error("Tidal haste survived recipient removal");
    }
    const before = frames.find(f => f.tick === played.tick - 1);
    view.reset(before.presentation.cursor);
    view.render(before, before.tick);
    if (view.effects.trace().some(fx => fx.system.startsWith("tidal_wave/")))
      throw Error("Tidal wave persisted across rewind");
  }

  if (key === "explosive_cask") {
    // Seek into a live shot without past cues. Then replay its impact and seek
    // back before the cast, where no old tail may remain.
    const flying = frames.find(f => f.tick === played.tick + 2);
    view.reset(flying.presentation.cursor);
    view.render({ ...flying, cues: [] }, flying.tick);
    if (!view.effects.trace().some(fx => fx.system === "explosive_cask/flight"))
      throw new Error("Cask flight lost on seek");
    const sign = seat ? -1 : 1;
    const x = sign * (spell.position.x - flying.map.width / 2);
    const z = sign * (spell.position.y - flying.map.height / 2);
    const premature = view.effects.root.children.some(o => o.visible &&
      Math.abs(o.position.x - x) < 1 && Math.abs(o.position.z - z) < 1 &&
      (o.isMesh || o.name.startsWith("explosive_cask/")));
    if (premature) throw new Error("Cask drew a ground effect before impact");
    for (const f of frames.filter(f => f.tick > flying.tick && f.tick <= spell.impact + 1))
      view.render(f, f.tick);
    if (!view.effects.trace().some(fx => fx.system === "explosive_cask/native_end"))
      throw new Error("Cask impact lost on replay");
    const before = frames.find(f => f.tick === played.tick - 1);
    view.reset(before.presentation.cursor);
    view.render(before, before.tick);
    if (view.effects.trace().some(fx => fx.system.startsWith("explosive_cask/")))
      throw new Error("Cask persisted across rewind");
  }
  if (key === "freeze" || key === "medium_lightning") {
    const middle = frames.find((f) => f.tick === spell.impact + 12);
    view.reset(middle.presentation.cursor);
    view.render({ ...middle, cues: [] }, middle.tick);
    recovery = view.effects.trace().map((fx) => fx.system);
    if (key === "freeze") checkFreezeRings(middle.tick);
    if (key === "medium_lightning" && spell.enhanced) {
      const cursor = middle.presentation.cursor, first = traces.length;
      audio.reset(cursor);
      audio.render({ ...middle, cues: [] }, middle.tick, 1, true, cursor);
      const restored = traces.splice(first).filter(t => t.phase === "lightning_shield:sustain");
      if (new Set(restored.map(t => t.owner)).size !== 3 || restored.some(t =>
          t.action !== "layerStart" || Math.abs(t.offset - (middle.tick - spell.impact) / 20) > 1e-6))
        throw Error("Shield audio did not resume at its original sample position");
    }
  }
  master.disconnect(analyser);
  audio.dispose();
  view.camera.clearViewOffset();
  let benchmark;
  if (bench && file === "severing_bolt-tower-1-0.jsonl") {
    const frame = frames.find(f => f.tick === spell.impact);
    benchmark = benchmarkBolt(view, frame, frame.cues.find(e => e.fact.kind === "spellContact"));
  }
  return {
    key,
    benchmark,
    seat,
    spell,
    born: played.tick,
    sampleTick,
    flightFade,
    ...(bearAudit && { bearAudit }),
    ...(fishBirths.size && { fishBirths: Object.fromEntries(fishBirths) }),
    stasisTargets: Object.fromEntries(stasisTargets),
    traces,
    childTraces, seek, resumed,
    tracks,
    recovery,
    peak,
    picture,
    boltImages,
    video,
  };
};
