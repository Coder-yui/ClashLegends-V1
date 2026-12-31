import { awakening, tombstoneChecks } from "./effect-stages/tombstone.js";
import { pillarFieldRadius } from "../src/bindings/pillar-of-ice";
import { checkImpactCenter } from "./impact-centers.js";
import { BattleModels, ModelResources } from "../src/models/index";
import { BattleClock } from "../src/battle/clock";
import { FrameStream, baselineCursor } from "../src/battle/presentation";
import { profileForSound, soundEvents } from "../src/audio/catalog";
import { castPack, profileFor } from "../src/motion/index";
import { animationClipEffects } from "../src/effects/bindings/animation-effects";
import { Quaternion, Vector3 } from "three";
import { skinIdleEffects } from "../src/effects/bindings/units";
import art from "../src/model-art-scales.json";
import baked from "../src/model-effect-scales.json";

const c = document.createElement("canvas");
c.style.cssText = "width:360px;height:580px";
document.body.append(c);
const res = new ModelResources();
const seat = Number(new URLSearchParams(location.search).get("seat") ?? 0);
const m = new BattleModels(
  c,
  seat,
  true,
  res,
);
const fx = m.effects;
const approach = (a, b, e = 0.02) => Math.abs(a - b) < e;
const almost = (a, b) => a.every((v, i) => approach(v, b[i]));
window.replay = async (url) => {
  const frames = (await (await fetch(url)).text())
    .trim()
    .split("\n")
    .map(JSON.parse);
  const used = new Set(), rigs = new Map();
  for (const f of frames)
    for (const u of f.units) {
      const p = profileFor(u, f.tick, seat);
      if (p) {
        used.add(p.asset);
        const pack = u.equippedSkill && castPack(p, u.equippedSkill);
        if (pack) used.add(pack);
        rigs.set(p.asset + "/" + (pack ?? ""), [p, u.equippedSkill]);
      }
    }
  await res.prepare([...used]);
  const turretScale = art.evolution_turret * 40;
  m.reset();
  // A tight replay loop must also let BattleModels finish adopting each prepared
  // body. A new summon can enter after all of its particle systems are already warm.
  for (const [rig, skill] of rigs.values()) m.load(rig, skill);
  await new Promise(resolve => setTimeout(resolve, 0));
  const tracks = {},
    checks = new Set(),
    errors = new Set(),
    composites = {},
    pictures = {};
  const check = (name, pass) => {
    checks.add(name);
    if (!pass) errors.add(name);
  };
  const trace = (name, tick, point, scale, start, outputs) => {
    const t = (outputs[name] ??= {
      first: tick,
      last: tick,
      position: point,
      scale,
      start,
    });
    t.last = tick;
  };
  const registered = new Map();
  const meleeHits = ["baron/blue_melee_hit", "baron/red_melee_hit"];
  const directedContacts = new Set([...meleeHits, "baron/ranged_hit", "baron/siege_hit", "voidfish_ranged/hit", "turret/blue_hit",
    "turret/red_hit", "sun_disc/hit", "aatrox/passive_hit"]);
  const owners = {
    blitzcrank: "blitzcrank", ekko: "ekko", jayce: "jayce", fiddlesticks: "scarecrow",
    heimerdinger: "apex_turret", reksai: "reksai", malzahar: "malzahar",
    void_spawn: "void_spawn", pantheon: "pantheon",
  };
  const arrivalSeeks = new Map();
  const arrivalLayers = {};
  function arrivalState(tick, record) {
    const state = [];
    for (const item of fx.instances.values()) {
      if (!/^pantheon\/(indicator_blue|indicator_red|spear_flight|spear_impact|comet|landing|slide|damage|aftershock)$/.test(item.name) ||
          !item.actor) continue;
      const actor = item.actor;
      for (const [i, batch] of actor.batches) {
        if (!batch.mesh.visible) continue;
        const layer = actor.track.layers[i];
        const geom = batch.mesh.geometry;
        const count = layer.trail ? geom.drawRange.count / 6 + 1 : geom.instanceCount;
        const key = item.name + "/" + layer.name;
        if (record) {
          const span = (arrivalLayers[key] ??= {first: tick, peak: 0});
          span.last = tick;
          span.peak = Math.max(span.peak, count);
        }
        const strip = layer.trail ? [...geom.attributes.position.array.slice(0, count * 6),
          ...geom.attributes.uv.array.slice(0, count * 4)] : [];
        if (layer.trail && layer.erosion)
          for (let j = 0; j < count * 2; j++) strip.push(geom.attributes.p9.getY(j));
        const pose = geom.morphAttributes.position || ["Temp_Mesh4", "PantheonSllide"].includes(layer.name)
          ? geom.attributes.position.array.slice(0, 24) : [];
        state.push([key, count, ...actor.root.position.toArray(), ...actor.root.quaternion.toArray(),
          ...batch.mesh.quaternion.toArray(), ...pose, ...strip]);
      }
    }
    return JSON.stringify(state.sort());
  }
  const past = new Map(),
    sign = seat ? -1 : 1;
  const world = (p, f, y = 0) => [
    (p.x - f.map.width / 2) * sign,
    y,
    (p.y - f.map.height / 2) * sign,
  ];
  const capture = (key) => {
    pictures[key] = c.toDataURL().split(",")[1];
  };
  const id = url.split("/").pop().split("--")[0];
  const rageSwings = [];
  const sequenceStarts = new Map(), sequenceCuts = [];
  const summon = id === "tibbers" || id.startsWith("voidfish") ? { hits: 0, ids: new Set() } : undefined;
  const regeneration = {};
  const ranged = id.startsWith("voidfish_ranged");
  const fishShots = new Map();
  const checkLights = (f) => {
    const lights = fx.trace().filter(a => a.system === "status/void_regeneration");
    const owners = f.units.filter(u => u.visual?.regenerationStart !== undefined &&
      f.tick >= u.visual.regenerationStart + 12 && f.tick < u.visual.regenerationUntil);
    check("Only living marked fish have sustained lights after impact", lights.length === owners.length);
    for (const u of owners) {
      const light = lights.find(a => a.key === "regeneration/" + u.id);
      const body = m.actors.get(u.id);
      const world = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), seat ? Math.PI : 0);
      check("Sustained lights follow Root position, body height and cast clock", light?.particles > 0 &&
        light.start === u.visual.regenerationStart && light.scale.every(v => approach(v, body.effectBody.height)) &&
        almost(light.position, body.socket("Root").getWorldPosition(new Vector3()).toArray()) &&
        new Quaternion().fromArray(light.orientation).angleTo(world) < .001);
    }
  };
  const teeth = {};
  const swingMeshes = new URLSearchParams(location.search).has("swings") ? {} : null;
  const originalMeshes = new Map();
  async function checkSwingMesh(item) {
    const bone = id === "tibbers" ? "Root" : "C_Buffbone_Glb_Layout_Loc";
    const joint = m.actors.get(item.owner)?.socket(bone);
    const sign = id === "tibbers" ? 1 : -1;
    check(item.name + " rig handedness", joint && Math.sign(joint.matrixWorld.determinant()) === sign);
    const checked = swingMeshes[item.name] ??= [];
    for (const [i, batch] of item.actor.batches) {
      const layer = item.actor.track.layers[i];
      if (!batch.mesh.visible || !layer.meshFile || checked.includes(i)) continue;
      // getWorldQuaternion drops reflections. Check actual draw vertices before
      // the emitter's own signed scale, spin and yaw, which must stay intact.
      if (!originalMeshes.has(layer.meshFile)) {
        const mesh = await (await fetch("/play/media/vfx/" + layer.meshFile)).json();
        originalMeshes.set(layer.meshFile, mesh.vertices);
      }
      const source = originalMeshes.get(layer.meshFile);
      const drawn = batch.mesh.geometry.attributes.position;
      check(item.name + "/" + layer.name + " SCB axes", drawn.count * 3 === source.length &&
        source.every((v, j) => approach(drawn.array[j], j % 3 ? v : sign * v, .001)));
      checked.push(i);
    }
  }
  const roster = new URLSearchParams(location.search).has("roster");
  const factions = new URLSearchParams(location.search).has("factions");
  const baronScenario = factions && ["melee_minion", "ranged_minion", "siege_minion", "super_minion"].includes(id);
  const baronLayers = new Map();
  const baronSocket = { samples: 0, maxPositionError: 0, maxAngleRadians: 0 };
  let baronSizing;
  const bodyScales = {};
  const chargeFrames = [];
  function checkBaronAttachment(unit, sample, mTick, record = false) {
    const start = unit.visual?.skillBuffStart;
    const active = start != null;
    const body = m.actors.get(unit.id);
    const multiplier = active ? {melee_minion: 1.3, ranged_minion: 1, siege_minion: 1.3, super_minion: 1.15}[id] : 1;
    if (body) {
      const modelRatio = body.root.scale.x / profileFor(unit, undefined, seat).scale;
      const baseRadius = {melee_minion: 12, ranged_minion: 12, siege_minion: 18, super_minion: 21}[id];
      check("Baron radius and rendered body match across activation, steady playback and seek",
        approach(modelRatio, multiplier, .00001) && approach(unit.radius / baseRadius, multiplier, .00001));
      const skinScale = {melee_minion: unit.team !== seat ? .74 : .70, ranged_minion: unit.team !== seat ? .87 : .76,
        siege_minion: .925, super_minion: 1.05}[id];
      const modelScale = body.root.scale.x;
      check("Rendered minion uses project A=0.01 and its own Skin0 scale",
        approach(modelScale, .01 * 40 * skinScale * multiplier, .00001));
      bodyScales[active ? "empowered" : "ordinary"] = {radius: unit.radius, modelRatio, modelScale};
    }
    const system = {
      melee_minion: "baron/body",
      ranged_minion: unit.team !== seat ? "baron/exalted_buf" : "baron/blue_ranged_glow",
      siege_minion: "baron/siege_glow",
      super_minion: "baron/body",
    }[id];
    const attached = [...fx.instances].filter(([key]) => key.startsWith("unit/" + unit.id + "/baron/"));
    const effect = attached.find(([, v]) => v.name === system)?.[1];
    const charging = id === "siege_minion" && active && unit.activity === "Windup" &&
      unit.attack && !unit.attack.released && mTick >= unit.attack.start && mTick < unit.attack.release;
    check("Only the active Baron stages are present", active
      ? effect?.start === start && attached.length === (charging ? 2 : 1) : attached.length === 0);
    if (!active || !system) return;
    if (id === "siege_minion" && effect) {
      const cast = attached.find(([,v]) => v.name === "baron/siege_cast")?.[1];
      const layers = actor => [...(actor?.batches ?? [])].filter(([,b]) => b.mesh.visible)
        .map(([i]) => actor.track.layers[i].name);
      const ringLayers = layers(effect.actor), castLayers = layers(cast?.actor);
      check("Only HitBubble persists between cannon attacks", ringLayers.every(n => n === "HitBubble") &&
        !castLayers.includes("handglow") && (!!cast === !!charging));
      if (charging && cast) {
        const bone = body.socket("Cannon"), pos = bone.getWorldPosition(new Vector3());
        const rot = bone.getWorldQuaternion(new Quaternion()).normalize();
        check("Charge follows the animated Cannon at base particle scale",
          cast.position.distanceTo(pos) < .001 &&
            rot.angleTo(cast.rotation.clone().normalize()) < .001 && approach(cast.dimensions?.scale, .4, .00001));
        check("A mid-windup Baron grant starts the cast at the grant",
          cast.start === Math.max(start, unit.attack.start));
        if (mTick === 87 || mTick === 57) check("Charge draws all three cast emitters before firing",
          castLayers.length === 3 && ringLayers.includes("HitBubble"));
      }
      if (record && [54,55,57,59,81,82,85,87,88,91,94].includes(mTick)) chargeFrames.push({
        tick: mTick, activity: unit.activity, ringLayers, castLayers,
        ...(cast && {castStart: cast.start, castAge: cast.sampleAge, scale: cast.dimensions.scale,
          socketError: cast.position.distanceTo(body.socket("Cannon").getWorldPosition(new Vector3()))})
      });
    }
    if (sample) check("Equipped Baron attachment draws", effect?.actor?.drawn > 0);
    const bone = {ranged_minion: "Buffbone_Glb_Weapon_1", siege_minion: "Cannon"}[id];
    if (sample && effect?.actor) {
      const actor = effect.actor;
      const skin = [...actor.overlays.values()].flatMap(group =>
        group.meshes.map((mesh, i) => mesh.matrixWorld.equals(group.hosts[i].source.matrixWorld)));
      if (id === "ranged_minion") {
        const staff = body.socket(unit.team !== seat ? "L_Staff" : "R_Staff");
        check("Staff tip is carried by the bone that skins the visible weapon", body.socket(bone)?.parent === staff);
        if (unit.team !== seat) {
          const joint = body.socket(bone);
          check("Red staff socket uses joint 46 local translation and orientation",
            joint.position.distanceTo(new Vector3(3.5101967, 0, 50.415989)) < .01 &&
            joint.quaternion.angleTo(new Quaternion(0, Math.SQRT1_2, -Math.SQRT1_2, 0)) < .001);
        }
        let nearest = Infinity;
        for (const mesh of body.skinMeshes()) {
          if (!mesh.isSkinnedMesh) continue;
          const index = mesh.skeleton.bones.indexOf(staff);
          const {position, skinIndex, skinWeight} = mesh.geometry.attributes;
          for (let i = 0; i < position.count; i++) {
            if (![0,1,2,3].some(k => skinIndex.getComponent(i,k) === index && skinWeight.getComponent(i,k) > .5)) continue;
            const point = mesh.localToWorld(mesh.getVertexPosition(i, new Vector3()));
            nearest = Math.min(nearest, point.distanceTo(effect.position));
          }
        }
        const batch = actor.batches.get(0);
        if (batch?.mesh.visible) {
          const particle = batch.data.array;
          // Native X/Y grow by at most 10%, Z stays fixed across the particle lifetime.
          const base = .34 * .18;
          const worldAxes = Array.from(particle.slice(4, 7), v => v * actor.root.scale.x);
          check("Both caster glows share crystal mesh dimensions throughout the pulse",
            worldAxes.slice(0,2).every(v => v >= base - .0001 && v <= base * 1.1 + .0001) &&
            approach(worldAxes[2], base, .0001));
          baronSocket.glowMeshScale = worldAxes;
        }
        baronSocket.nearestStaffVertex = nearest;
        check("Glow lies inside the visible staff crown", nearest < 5);
      }
      if (!bone) check("Baron overlay inherits the posed skin matrix once with no particle conversion",
        skin.length > 0 && skin.every(Boolean) && actor.root.scale.toArray().every(v => v === 1));
      else {
        const expected = id === "ranged_minion" ? .18 : .4;
        check("Attached native glow uses the host rig conversion once", actor.root.scale.toArray().every(v => approach(v, expected, 0.00001)));
      }
      const bound = {
        melee_minion: [204.997426, 212.351456], ranged_minion: [180.51061, 202.49172],
        siege_minion: [220.7830, 224.1455], super_minion: [228.411041, 230.132254],
      }[id][Number(unit.team !== seat)];
      for (const [i, layer] of actor.track.layers.entries()) {
        const size = id !== "ranged_minion" && ["Avatar", "HitBubble"].includes(layer.name) ? bound * .005 : 1;
        const offset = layer.name === "HitBubble" ? bound * .005 : 1;
        check("Authored size and offset channels on " + layer.name,
          approach(actor.birthSizes[i] ?? 1, size, .00001) &&
          approach(1 + (actor.offsetDeltas[i] ?? 0), offset, .00001));
      }
      baronSizing = {system, bone: bone ?? "skinned mesh", rootScale: actor.root.scale.toArray(),
        boundHeight: actor.boundHeight, skinMeshes: skin.length,
        layers: actor.track.layers.map((l,i) => ({name:l.name, birthScaleFactor:actor.birthSizes[i] ?? 1,
          offsetFactor:1+(actor.offsetDeltas[i] ?? 0)}))};
    }
    if (bone) {
      const joint = m.actors.get(unit.id)?.socket(bone);
      check("Baron weapon attachment has its socket", !!joint && !!effect);
      if (!joint || !effect) return;
      const positionError = joint.getWorldPosition(new Vector3()).distanceTo(effect.position);
      const angle = joint.getWorldQuaternion(new Quaternion()).normalize().angleTo(effect.rotation.clone().normalize());
      baronSocket.samples++;
      baronSocket.maxPositionError = Math.max(baronSocket.maxPositionError, positionError);
      baronSocket.maxAngleRadians = Math.max(baronSocket.maxAngleRadians, angle);
      check("Baron glow follows the posed weapon position and rotation", positionError < 0.01 && angle < 0.001);
    }
  }
  const minionShots = new Map();
  const scatterSegments = new Map();
  let scatterSeek, sawScatter = false;
  const attacks = new URLSearchParams(location.search).has("attacks");
  const detached = new Map();
  const detachedFrames = new Map();
  const detachedState = () => [...fx.instances].filter(([key]) => key.startsWith("detached/"))
    .map(([key, value]) => ({key, start: value.start, age: value.sampleAge, position: value.position.toArray(),
      rotation: value.rotation.toArray(), drawn: !!value.actor?.drawn }));
  const previousClips = new Map(), motionEdges = new Map();
  const swingParticles = new Map();
  const castIds = new Set(), splatSeeks = [], deathSeeks = [], missileSeeks = [];
  const leapSeeks = [];
  const effectSeeks = new Map(), entranceMarkers = [], emptySlams = new Set();
  const plant = id === "thorn_spitter" || id === "vine_lasher";
  const tombstone = tombstoneChecks({ m, seat, check, capture, world, almost, approach, effectSeeks, movementVertices });
  const shortFlashes = new Set(["aftershock/native/Tar", "soul_tentacle/hit", "thorn_spitter/hit", "vine_lasher/hit", awakening]);
  let aftershock;
  function movementVertices(item) {
    if ((shortFlashes.has(item?.name) || ["fiddlesticks/hand_sparks", "fiddlesticks/awaken", "fiddlesticks/drain_target"].includes(item?.name)) && item.actor?.drawn) {
      const points = [];
      for (const [layer, { mesh, data }] of item.actor.batches) {
        if (!mesh.visible) continue;
        for (let j = 0; j < mesh.geometry.instanceCount; j++) {
          const at = j * data.stride;
          const point = new Vector3().fromArray(data.array, at + 1);
          points.push(layer, data.array[at], ...mesh.localToWorld(point).toArray());
        }
      }
      return points;
    }
    if (!(item?.walk || item?.name === "void_spawn/trail") || !item.actor?.drawn) return;
    const mesh = item.actor.batches.get(0).mesh;
    const { drawRange, attributes } = mesh.geometry;
    const vertices = [];
    for (let i = 0; i < 2 + drawRange.count / 3; i++) {
      const point = new Vector3().fromBufferAttribute(attributes.position, i);
      vertices.push(...mesh.localToWorld(point).toArray(), attributes.uv.getX(i), attributes.uv.getY(i));
    }
    return vertices;
  }
  const missileSeekError = {}, muzzleSeeks = [];
  const apexSeeks = [], flashCenters = new Map();
  const apexDraw = () => {
    const result = [];
    for (const [key, view] of fx.artillery)
      result.push([key, ...view.root.position.toArray(), view.root.scale.x, view.uniforms.t.value]);
    for (const [key, item] of fx.instances) {
      if (!["heimerdinger/charged", "apex_turret/death"].includes(item.name) || !item.actor) continue;
      for (const [index, batch] of item.actor.batches) {
        if (!batch.mesh.visible) continue;
        const count = batch.mesh.geometry.instanceCount;
        result.push([key + "/" + index, ...item.position.toArray(), count,
          ...batch.data.array.slice(0, count * 40)]);
      }
    }
    // On a seek, Sparks and Embers first become visible in the same draw.
    // Batch allocation order may differ. Compare their data by emitter ID.
    return result.sort(([a], [b]) => a.localeCompare(b));
  };
  const shrinePositions = new Set();
  const healRecipients = new Set();
  let shieldsOnly = 0;
  let jayceRig;
  // Short-lived fist and card trails can start and finish between 20 Hz snapshots.
  // With changing attack speed, interpolate two actual progress samples.
  // Extrapolating the old forecast can cross a marker twice.
  const windups = new URLSearchParams(location.search).has("windups");
  const samples = windups ? frames.flatMap((f, index) => {
    const next = frames[index + 1];
    if (!next || next.tick !== f.tick + 1) return [[f, f.tick]];
    const clock = new BattleClock();
    clock.push(f, 0);
    clock.push(next, 50);
    return [0, 12.5, 25, 37.5].map(ms => {
      const {frame, tick} = clock.sample(100 + ms);
      return [frame, tick];
    });
  }) : attacks ? frames.flatMap(f => [0, .25, .5, .75].map(sub => [f, f.tick + sub]))
    : frames.map(f => [f, f.tick]);
  for (const [f, tick] of samples) {
    if (attacks && tick === f.tick) await new Promise(r => setTimeout(r, 0));
    m.render(f, tick);
    if (fx.preparing) {
      let n = 0;
      while (fx.preparing && n++ < 1500)
        await new Promise((r) => setTimeout(r, 5));
      m.render(f, tick);
    }
    if (id === "imp" || id === "tombstone") tombstone.walkers(f, tick);
    if (f.presentation.motion && (plant || ["void_gate", "void_spawn", "void_spawn_single", "target_dummy", "scarecrow", "soul_tentacle"].includes(id))) {
      if (plant) {
        const owner = f.units.find(u => u.kind === id);
        const items = [...fx.instances.values()];
        const hits = items.filter(i => i.name === id + "/hit");
        for (const {fact: {kind, data}} of f.cues) {
          if (data?.source_kind !== id || kind !== (id === "thorn_spitter" ? "projectileHit" : "damage")) continue;
          const attack = kind === "projectileHit" ? data : data.contact;
          if (!attack) continue;
          const matches = hits.filter(i => i.start === tick && i.hitReceiver === data.target);
          check(attack.buff ? "one enhanced plant hit" : "no ordinary plant hit", matches.length === Number(attack.buff));
        }
        for (const hit of hits) if (tick === hit.start + 1) {
          const center = m.actors.get(hit.hitReceiver)?.bodyPoint("center", new Vector3());
          check("plant flash at body center", center && hit.position.distanceTo(center) < .02 &&
            hit.actor?.drawn > 0 && approach(hit.actor.root.scale.x, .4, .0001));
          if (center) checkImpactCenter(hit.actor, center);
        }
        const buff = items.find(i => i.name === "thorn_spitter/buff");
        if (owner?.visual?.buff && buff?.actor?.drawn) {
          const bone = m.actors.get(owner.id).socket("C_Buffbone_Glb_Center_Loc");
          check("enrage follows the enlarged plant", owner.radius === 30 &&
            bone.getWorldPosition(new Vector3()).distanceTo(buff.position) < .01);
        }
      }
      if (id === "target_dummy") {
        const blast = f.cues.find(e => e.fact.data?.phase === "aftershock:explode");
        if (blast) {
          const { source, position } = blast.fact.data;
          const targets = f.cues.filter(e => e.fact.kind === "damage" && e.fact.data.source === source.owner)
            .map(e => e.fact.data.target);
          const sounds = f.cues.filter(e => e.fact.data?.source?.owner === source.owner &&
            e.fact.data.phase?.startsWith("aftershock:")).flatMap(e => e.sounds ?? []);
          check("one sound for the whole aftershock", sounds.length === 1 && sounds[0].phase === "aftershock:explode");
          aftershock = { start: tick, targets, position };
        }
        if (aftershock && tick === aftershock.start + 2) {
          const items = [...fx.instances.values()];
          const areas = items.filter(i => i.name === "aftershock/native/AOE");
          const hits = items.filter(i => i.name === "aftershock/native/Tar");
          check("aftershock covers radius 120 at the caster", areas.length === 1 && areas[0].actor?.drawn &&
            almost(areas[0].position.toArray(), world(aftershock.position, f)) &&
            approach(areas[0].actor.root.scale.x * 311.40326, 120, .001));
          check("one aftershock per damaged receiver", hits.length === 2 && aftershock.targets.length === 2 &&
            aftershock.targets.every(id => hits.some(h => h.hitReceiver === id)));
          for (const h of hits) {
            const body = m.actors.get(h.hitReceiver);
            const center = body?.bodyPoint("center", new Vector3());
            check("aftershock flashes and sparks on the receiver", body && h.start === aftershock.start &&
              h.sizeBody === body.effectBody && h.position.distanceTo(center) < .02 &&
              approach(h.actor?.root.scale.x, .4, .0001) &&
              [0, 1, 2].every(i => h.actor.batches.get(i)?.mesh.visible));
            if (center && h.actor) checkImpactCenter(h.actor, center);
          }
          capture("aftershock");
        }
      }
      for (const e of f.cues) {
        if (e.fact.kind === "attackReleased" && e.effectSource?.kind === "soul_tentacle" && !e.fact.data.target)
          emptySlams.add(e.tick);
      }
      for (const [key, item] of fx.instances) {
        const shortFlash = shortFlashes.has(item.name);
        if (!shortFlash && !["void_gate/spawn", "void_gate/spit", "void_gate/death", "void_spawn/trail",
          "aftershock/native/AOE", "fiddlesticks/respawn_soul", "fiddlesticks/hand_sparks", "status/move_slow", "soul_tentacle/slam",
          "fiddlesticks/awaken", "fiddlesticks/eye_flash", "fiddlesticks/drain_target",
          "soul_tentacle/base_active", "soul_tentacle/avatar", "thorn_spitter/buff"].includes(item.name)) continue;
        if (item.actor?.drawn && tick >= item.start + (shortFlash ? 2 : 5)) {
          const suffix = item.walk && item.cutoff !== undefined ? (tick - item.start > 54 ? " fading" : " tail") :
            item.name === "fiddlesticks/awaken" && tick >= item.start + 10 ? " tail" :
            item.name === "fiddlesticks/drain_target" && f.units.some(u => u.id === item.hitReceiver && u.kind === "melee_minion")
              ? tick >= item.start + 30 ? " late moving" : " moving" :
            item.name.startsWith("soul_tentacle/") && !f.units.some(u => u.kind === "soul_tentacle") ? " death" :
            item.name === "soul_tentacle/slam" && emptySlams.has(item.start) ? " empty" : "";
          const stage = item.name + (item.name === "fiddlesticks/hand_sparks" && tick >= item.start + 21 ? " stride" : suffix);
          if (!effectSeeks.has(stage)) effectSeeks.set(stage, { f, key, start: item.start,
            position: item.position.clone(), rotation: item.rotation.clone(), drawn: item.actor.drawn, vertices: movementVertices(item) });
        }
      }
    }
    if ((id === "void_spawn" || id === "void_gate") && f.presentation.motion) {
      for (const u of f.units) {
        if (!u.kind.startsWith("void_spawn") || f.presentation.motion[u.id]?.hit !== tick - 1) continue;
        const body = m.actors.get(u.id);
        leapSeeks.push({ f, owner: u.id, head: body.socket("Head").getWorldPosition(new Vector3()) });
      }
      for (const p of f.effectPaths.filter(p => p.kind === "sacrifice")) {
        check("only the birth clip emits the Thorax trail",
          ![...fx.instances].some(([k, a]) => k.startsWith("travel/" + p.owner + "/") && a.name === "void_spawn/trail"));
        const body = m.actors.get(p.owner);
        const contact = body.socket("Buffbone_Glb_Channel_Loc").getWorldPosition(new Vector3());
        if (tick === p.start + 9) leapSeeks.push({ f, owner: p.owner, contact, scale: body.root.scale.x });
        if (tick === p.impact) {
          const end = world(p.path.at(-1), f, contact.y);
          const e = f.cues.find(e => e.fact.data?.phase === "sacrifice:impact" && e.fact.data.source.owner === p.owner);
          check("one jump lands on its own channel joint", e && almost(contact.toArray(), end) &&
            e.fact.data.target === p.target && e.fact.data.radius === p.pose.radius);
        }
      }
      for (const e of f.presentation.contactTails ?? []) {
        if (e.fact.data?.phase !== "sacrifice:impact" || tick !== e.tick + 4) continue;
        const key = "burst/" + e.seq;
        const burst = fx.instances.get(key);
        leapSeeks.push({ f, key, owner: e.fact.data.source.owner, at: burst.position.clone(),
          rotation: burst.rotation.clone(), scale: burst.actor.root.scale.x, drawn: burst.actor.drawn });
      }
    }
    for (const shot of f.shots) {
      if (shot.volley || shot.born !== tick) continue;
      const socket = m.launches.get(shot.id)?.world;
      const emitter = fx.instances.get("shot/" + shot.id);
      const point = fx.artillery.get("shot/" + shot.id)?.root.position ?? emitter?.position;
      if (shot.sourceKind === "sivir") {
        // The mesh sits at local Y = -75. Compare the blade, not the
        // emitter's pivot, to the release hand.
        const center = emitter && new Vector3(0, -75 * art.sivir * 40, 0)
          .applyQuaternion(emitter.rotation).add(point);
        check("sivir starts at its release socket", socket && center && socket.distanceTo(center) < .001);
      } else if (shot.sourceKind === "ziggs" && shot.groundArc) {
        // The first snapshot already includes the host's initial stride.
        const distance = p => Math.hypot(p.x - shot.origin.x, p.y - shot.origin.y);
        const fraction = distance(shot.position) / distance(shot.groundArc.first);
        const y = 28 * (1 - fraction) + 42 * Math.sin(Math.PI * fraction);
        check("bomb starts on the first published step of its arc", point &&
          almost(point.toArray(), world(shot.position, f, y)));
      } else if (socket) check(shot.sourceKind + " starts at its release socket",
        point && socket.distanceTo(point) < .001);
      else if (shot.sourceKind === "ziggs") check("bomb starts at the published origin",
        point && almost(point.toArray(), world(shot.origin, f, 28)));
    }
    if (id === "graves") {
      const paths = (f.effectPaths ?? []).filter(p => p.kind === "scatter" && tick < p.end);
      if (paths.length) {
        sawScatter = true;
        check("six instant paths without a simulated flight", paths.length === 6 &&
          !f.shots.some(s => s.sourceKind === "graves"));
        for (const p of paths) {
          const item = fx.instances.get("scatter/" + p.owner);
          check("recorded tracer loaded", item?.name === "graves/missile");
          const age = tick - p.start;
          if (age === 0) {
            const release = m.launches.get(p.owner);
            const group = f.scatterReleases?.find(g => g.rays.some(([ray]) => ray === p.owner));
            const [, hit] = group?.rays.find(([ray]) => ray === p.owner) ?? [];
            check("recorded ray uses the correct first intersection", group && release &&
              release.tick === p.start && release.contact === (hit ?? undefined));
            if (!release) continue;
            const from = release.world.clone();
            const center = m.actors.get(hit)?.bodyPoint("center", new Vector3());
            const to = new Vector3(...world(p.path[1], f, hit == null ? from.y : center?.y ?? 48));
            const ray = to.clone().sub(new Vector3(...world(p.path[0], f, to.y)));
            if (ray.dot(to.clone().sub(from)) <= 0) to.copy(from);
            scatterSegments.set(p.owner, { from, to });
          }
          if (age <= 2) {
            const seg = scatterSegments.get(p.owner);
            const pos = seg?.from.clone().lerp(seg.to, age / 2);
            check("fixed release and contact points", item && pos && almost(item.position.toArray(), pos.toArray()));
          }
          if (age === 1 && item?.actor?.drawn) scatterSeek ??= f;
        }
      }
    }
    if (id === "tryndamere" && tick === f.tick) {
      const unit = f.units.find(u => u.kind === id);
      const swing = unit?.attack;
      if (swing && tick <= swing.release) {
        const pose = m.actors.get(unit.id)?.playing();
        const clip = ["HeldAttack1", "HeldAttack2", "HeldCrit"][swing.segment];
        check("rage strike keeps the selected clip through windup and release",
          clip && pose?.clip === clip);
      }
      const event = kind => f.cues.find(c => c.fact.kind === kind && c.fact.data.source === unit?.id);
      const cue = event("damage");
      const cast = f.cues.find(c => c.fact.kind === "cast" && c.fact.data.caster === unit?.id);
      if (swing && (swing.start === tick || cast || cue)) {
        const { start, release, segment } = swing;
        const sample = { tick, start, release, segment, rage: unit.bar.resource };
        if (cast) sample.castTick = cast.tick;
        if (cue) {
          const d = cue.fact.data;
          const effect = fx.instances.get("contact/" + cue.seq);
          const hit = cue.sounds?.find(s => s.phase === "hit" && s.owner === unit.id);
          const pool = hit && profileForSound(id, hit.team, false, seat).attack_hit_by_segment?.[segment];
          check("rage strike keeps the windup segment through contact", release === tick &&
            event("attackReleased")?.fact.data.attack.segment === segment && d.contact?.segment === segment);
          check("rage strike binds the hit effect to its victim", effect?.start === tick &&
            effect.hitReceiver === d.target && effect.name === (segment === 2 ? "tryndamere/crit_hit" : "tryndamere/hit"));
          check("rage strike selects the matching hit sounds", hit?.segment === segment && pool?.length &&
            soundEvents(hit, seat).some(s => s.spec.pool === pool));
          Object.assign(sample, { damage: d.requested, effect: effect?.name, sound: hit?.segment });
        }
        rageSwings.push(sample);
      }
    }
    if (id === "apex_turret") {
      const live = fx.trace();
      check("removed basic particles stay absent", !live.some(e =>
        ["apex_turret/smoke", "apex_turret/hit", "heimerdinger/apex"].includes(e.system)));
      for (const cue of f.cues) {
        if (cue.fact.kind !== "projectileHit" || cue.fact.data.source_kind !== id) continue;
        const hit = live.find(e => e.key === "hit/" + cue.seq);
        const d = cue.fact.data;
        if (!d.empowered) {
          check("ordinary fire does not trigger the energy burst", !hit);
          continue;
        }
        check("charged contact starts on each victim on the collision tick",
          hit?.system === "apex_turret/beam_hit" && hit.start === cue.tick && hit.hitReceiver === d.target);
      }
      const blasts = (f.effectPaths ?? []).filter(p => p.kind === "apex_blast" && tick < p.end);
      check("one stationary ring per shell, never per victim", blasts.length ===
        live.filter(e => e.system === "apex_turret/blast").length);
      for (const p of blasts) {
        const e = live.find(e => e.key === "blast/" + p.owner);
        check("splash follows its damage disc", e && almost(e.position, world(p.path[0], f)) &&
          e.start === p.start && e.scale.every(x => x === 40));
      }
      for (const s of f.shots.filter(s => s.sourceKind === id)) {
        const e = live.find(e => e.key === "shot/" + s.id);
        check("one flight for the released round", e?.system === (s.empowered ? "heimerdinger/charged" : "apex_turret/shell"));
        if (s.empowered && s.born === tick) {
          const active = m.actors.get(s.owner);
          const pose = active.playing(true);
          check("the restarted beam windup reaches its own release marker", pose.clip === "Attack_Beam" &&
            approach(pose.time, 13 / 30, 1e-5) && approach(pose.weight, 1, 1e-5));
          check("charged missile and weapon agree", almost(e.position,
            active.socket("Buffbone_Glb_Weapon_1").getWorldPosition(new Vector3()).toArray()));
        }
      }
      for (const e of live) {
        if (["apex_turret/beam_cast", "heimerdinger/charged"].includes(e.system))
          check("laser uses the calibrated width", e.scale.every(s => approach(s, .3, .0001)));
        if (e.system === "apex_turret/beam_hit") {
          check("charged hit uses the receiver scale", e.scale.every(s => approach(s, .4, .0001)));
          const target = m.actors.get(e.hitReceiver);
          if (target) {
            const center = target.bodyPoint("center", new Vector3());
            check("charged flash follows the hit body", almost(e.position, center.toArray()));
            checkImpactCenter(fx.instances.get(e.key).actor, center);
          }
        }
        if (e.system === "apex_turret/death") {
          const actor = fx.instances.get(e.key).actor;
          const layers = actor.track.layers;
          const flash = actor.batches.get(0);
          if (flash.mesh.visible) {
            check("one burst creates five quads", flash.mesh.geometry.instanceCount === 5);
            for (let i = 0; i < flash.mesh.geometry.instanceCount; i++) {
              const center = actor.root.localToWorld(new Vector3().fromArray(flash.data.array, 40 * i + 1)).toArray();
              if (!flashCenters.has(e.key)) flashCenters.set(e.key, center);
              check("Flash stays at the shared birth pose as Root moves", almost(flashCenters.get(e.key), center));
            }
          }
          check("only the four non-smoke emitters survive", layers.map(l => l.name).join("/") ===
            "Flash/bubble/Sparks_01/Embers_01");
        }
        if (e.system === "apex_turret/beam_cast") {
          const item = fx.instances.get(e.key);
          const ring = m.actors.get(item.owner)?.socket("AlienInvader_Ring3");
          check("charged cast follows Ring3", ring && almost(e.position, ring.getWorldPosition(new Vector3()).toArray()));
        }
      }
      if ([30, 33, 36, 58, 61, 64, 65, 66, 69, 78, 85, 86, 151, 153, 158, 167].includes(tick))
        apexSeeks.push([f, apexDraw()]);
    }
    // Measure transitions from the same mixer that supplies the effect sockets.
    // Remember the first observation of a pair, including interrupted re-entry.
    for (const unit of f.units) {
      const actor = m.actors.get(unit.id);
      if (!actor) continue;
      const pose = actor.playing(true), last = previousClips.get(unit.id);
      if (unit.kind === "sion") {
        const visible = new Set();
        actor.root.traverseVisible(node => {
          if (node.isMesh) for (const material of [node.material].flat()) visible.add(material.name);
        });
        check("Sion keeps his axe until the passive body takes over",
          visible.has("Sion") && visible.has("Weapon2") === (pose.profileAsset === "sion"));
      }
      if (unit.attack && pose.motionKey?.startsWith("swing:")) {
        const sweep = pose.clip === "Hecarim_Spell1_anm" ? ["hecarim/qcas", "hecarim/qbuf"] :
          (unit.kind === "enraged_reksai" || (unit.kind === "reksai" && unit.attack.empowered)) &&
            ["Spell1", "Spell1B"].includes(pose.clip)
            ? [pose.clip === "Spell1B" ? "reksai/swipe_second" : "reksai/swipe"] : [];
        for (const name of sweep) {
          const item = [...fx.instances.values()].find(i => i.seen && i.owner === unit.id && i.name === name);
          check(name + " samples the current attack pose", item && approach(item.sampleAge, pose.time, 1e-6));
        }
        if (["azir", "ekko", "malzahar", "pantheon", "reksai", "nest_reksai"].includes(unit.kind)) {
          const clip = animationClipEffects(pose.profileAsset, pose.clip);
          for (const event of clip?.events ?? []) {
            const items = [...fx.instances.values()].filter(i => i.owner === unit.id && i.seen && i.name === event.system);
            const active = pose.time >= (event.frame ?? 0) / clip.fps;
            check(event.system + " follows the clip marker", !!items.length === active);
            if (!active) continue;
            if (event.system.startsWith("reksai/anim_ba"))
              check("Rek'Sai keeps the frame-two trail on the scaled swing clock", items.length === 1 &&
                items[0].start === unit.attack.start && approach(items[0].sampleAge, pose.time - 2 / 30, 1e-6));
            if (event.system === "pantheon/anim_ba_2_swipe") {
              check("one shield swipe on the scaled Attack2 clock", items.length === 1 &&
                pose.clip === "Attack2" && approach(items[0].sampleAge, pose.time - 4 / 30, 1e-6));
            }
            const key = [unit.id, unit.attack.start, pose.clip, event.system].join("/");
            const previous = swingParticles.get(key);
            if (!previous) swingParticles.set(key, new Set(items));
            else if (tick === unit.attack.release)
              check(event.system + " continues across the release cut", items.every(i => previous.has(i)));
            if (!event.frame) check(event.system + " keeps its original start after an interruption",
              items.every(i => i.start === unit.attack.start));
          }
        }
      }
      if (!pose.clip || (last && last.motionKey === pose.motionKey && last.clip === pose.clip &&
          last.profileAsset === pose.profileAsset)) continue;
      previousClips.set(unit.id, pose);
      if (!last) continue;
      const edge = {kind:unit.kind, asset:pose.profileAsset, from:last.clip, to:pose.clip,
        source:pose.blendSource, ticks:pose.blendTicks};
      const key = JSON.stringify(edge);
      if (!motionEdges.has(key)) motionEdges.set(key, {...edge, at:tick, weight:pose.weight});
      check("finite blend time and mixer weight", Number.isFinite(pose.blendTicks) && pose.blendTicks >= 0 &&
        pose.weight >= 0 && pose.weight <= 1);
    }
    if (id === "ivern" || id === "daisy") {
      for (const unit of f.units.filter(u => u.kind === "daisy")) {
        const actor = m.actors.get(unit.id), pose = actor?.playing();
        if (pose?.clip === "IvernMinion_spawn_anm") {
          const pieces = [...fx.instances.values()].filter(v => v.owner === unit.id);
          const dust = pieces.filter(v => v.name === "ivern/spawn");
          const flash = pieces.filter(v => v.name === "daisy/ready_flash");
          const spawn = pieces.find(v => v.name === "daisy/spawn");
          if (pose.time < .8) check("Daisy entrance follows Spawn from the ground joint", spawn &&
            approach(spawn.sampleAge, pose.time, 1e-6) &&
            actor.socket("Buffbone_Glb_Ground_Loc").getWorldPosition(new Vector3()).distanceTo(spawn.position) < .01);
          const landed = pose.time >= 29 / 30;
          check("Daisy emits one landing at frame 29 of Spawn", dust.length === Number(landed));
          check("Daisy flashes once at frame 29 of Spawn", flash.length === Number(landed));
          if (landed) for (const part of [dust[0], flash[0]]) {
            check("Daisy flash and landing share the fitted birth and local clock", part &&
              approach(part.start, unit.deployStart + 26 * 29 / 40, 1e-5) &&
              approach(part.sampleAge, pose.time - 29 / 30, 1e-5));
          }
          if (landed) check("Daisy lands at the posed Root", dust[0] &&
            actor.socket("Root").getWorldPosition(new Vector3()).distanceTo(dust[0].position) < .01);
        }
      }
      for (const effect of fx.instances.values()) {
        if (["daisy/spawn", "daisy/ready_flash", "ivern/spawn", "ivern/slam"].includes(effect.name) && effect.actor)
          check("Daisy landing and slam use her A", approach(effect.actor.root.scale.x, art.daisy * 40, .0001));
      }
    }
    if (id === "voidmite" || id === "rift_herald") {
      for (const u of f.units.filter(u => u.kind === "voidmite")) {
        const actor = m.actors.get(u.id), pose = actor?.playing();
        if (pose?.clip !== "SRU_Horde_Mini_Hatch_anm") continue;
        const hatch = [...fx.instances.values()].find(v => v.name === "voidmite/hatch" && v.owner === u.id);
        check("Hatch follows the fitted head pose", hatch && approach(hatch.sampleAge, pose.time, 1e-6) &&
          actor.socket("HEAD").getWorldPosition(new Vector3()).distanceTo(hatch.position) < .01);
      }
    }
    if (["malzahar", "aurelionsol", "xin"].includes(id)) {
      const u = f.units.find(unit => unit.kind === id);
      const stages = [...fx.instances.values()];
      const has = name => stages.some(i => i.name === name);
      if (u?.skill === "malzahar.void-swarm")
        check("Void Swarm never channels Nether Grasp", !has("malzahar/grasp"));
      for (const birth of stages.filter(i => i.name === "malzahar/spawn_override" && i.actor?.drawn)) {
        const child = m.actors.get(birth.owner)?.root;
        check("Avatar1 follows the summoned voidling for up to two seconds",
          child && birth.stop === birth.start + 40 && tick < birth.stop &&
          birth.position.distanceTo(child.getWorldPosition(new Vector3())) < .01 &&
          Math.abs(birth.rotation.dot(child.getWorldQuaternion(birth.rotation.clone()))) > .9999 &&
          [...birth.actor.overlays.values()].some(group => group.meshes.some((mesh, i) =>
            mesh.visible && mesh.matrixWorld.equals(group.hosts[i].source.matrixWorld))));
      }
      if (u?.skill === "aurelionsol.falling-star-the-skies-descend")
        check("Falling Star interrupts both the beam and its loop", !has("aurelionsol_q") &&
          !has("aurelionsol_q/end") && !f.soundLayers?.some(s => s.kind === id && s.phase === "continuous_attack:sustain"));
      if (u?.kind === "aurelionsol" && u.target != null) {
        const link = fx.instances.get("tether/" + u.id + "/" + u.target);
        if (link?.actor?.drawn) {
          const jaw = m.actors.get(u.id)?.socket("Jaw")?.getWorldPosition(new Vector3());
          const hit = fx.instances.get("channel-end/" + u.id + "/" + u.target);
          check("Breath of Light starts at the animated Jaw", jaw && jaw.distanceTo(link.position) < .01);
          check("Breath of Light ends at the current receiver", hit?.hitReceiver === u.target &&
            new Vector3(0, 0, link.beamWorldLength).applyQuaternion(link.rotation)
              .add(link.position).distanceTo(hit.position) < .01);
        }
      }
      if (u?.kind === "xin") {
        const glow = stages.find(i => i.name === "xin_dash/buff");
        if (u.equippedSkill === "xin.audacious-charge") {
          check("Charge never displays the Crescent Guard ring", !has("xinzhao/guard"));
          if (u.visual?.buff && m.actors.get(u.id)?.socket("Weapon_Main")) {
            const weapon = m.actors.get(u.id).socket("Weapon_Main");
            check("Battle Cry starts on arrival", u.visual.skillBuffStart !== undefined &&
              glow?.start === u.visual.skillBuffStart && glow.start <= tick);
            if (u.visual.action?.[0] === "charge_strike")
              check("Battle Cry and the charge strike share a tick", glow?.start === u.visual.action[1]);
            check("Battle Cry follows the moving spear", glow &&
              weapon.getWorldPosition(new Vector3()).distanceTo(glow.position) < .01);
            check("Battle Cry rotates with the spear", glow &&
              weapon.getWorldQuaternion(new Quaternion()).normalize().angleTo(glow.rotation.clone().normalize()) < .001);
          }
        }
        if (u.skill === "xin.crescent-guard" && tick < u.castEnd)
          check("Crescent Guard uses the sweep and ring without the charge glow",
            has("xinzhao/crescent") && has("xinzhao/guard") && !glow);
        for (const hit of stages.filter(i => i.name === "xin_dash/hit" && i.actor))
          check("Charge impact uses the 70-unit ground area", approach(hit.actor.root.scale.x, 70 / 250, .00001) &&
            approach(hit.actor.root.position.y, 18 * 70 / 250, .0001));
      }
    }
    if (summon) {
      if (ranged) checkLights(f);
      for (const u of f.units.filter(unit => unit.kind === id ||
          (ranged && unit.kind === "voidfish_ranged_single"))) {
        const body = m.actors.get(u.id);
        if (!body) continue;
        const asset = profileFor(u, undefined, seat).asset;
        const scale = baked[asset] * body.root.scale.y;
        check("Summon model uses its own A", approach(scale, art[asset] * 40, 1e-5));
        check("Summon collision radius", u.radius === (id === "tibbers" ? 25 : 17));
        if (ranged && u.kind === "voidfish_ranged_single" && u.deployStart > 0) {
          if (!summon.replacement) {
            const parent = f.cues.find(c => c.fact.kind === "summoned" && c.fact.data.child === u.id)?.fact.data.source;
            const death = f.cues.flatMap(c => c.sounds ?? []).find(s => s.owner === parent && s.phase === "death");
            const births = f.cues.flatMap(c => c.sounds ?? []).filter(s => s.owner === u.id && s.phase === "spawn");
            check("One ordinary deployment at the marked fish's death site", summon.ids.has(parent) &&
              death?.position.x === u.x && death.position.y === u.y && births.length === 1 && births[0].deploy);
            summon.replacement = u.id;
            summon.birth = u.deployStart;
            summon.ready = u.readyTick;
          }
          const age = tick - u.deployStart;
          const egg = [...fx.instances.values()].find(e => e.owner === u.id && e.name === "voidfish_ranged/spawn");
          check("Replacement uses its own egg and reveal clock", u.id === summon.replacement &&
            body.root.visible === (age >= .72 * 20) && (age >= .78 * 20 || egg?.start === u.deployStart));
          if (egg?.actor?.drawn) summon.egg ??= tick;
          if (body.root.visible) summon.reveal ??= tick;
          if (u.attack) summon.firstAttack ??= tick;
          check("Fresh fish has no active skill or regeneration", !u.skill && !u.equippedSkill &&
            !u.visual?.regenerationUntil && u.visual?.regenerationStart === undefined);
          check("No action before ordinary deployment ends", age >= 20 ||
            (u.activity === "Deploying" && !u.attack && u.target == null));
        } else summon.ids.add(u.id);
        Object.assign(summon, { asset, scale, radius: u.radius });
        if (asset === "voidfish" || asset === "voidfish_ranged") {
          const glows = [...fx.instances.values()].filter(e => e.owner === u.id && e.name.endsWith("/idle_teeth"));
          check("One teeth light per visible fish, none inside the egg", glows.length === Number(body.root.visible));
          const glow = glows[0];
          if (!glow) continue;
          const joint = body.socket("Teeth");
          check("Skin0 gear selects its own teeth light", glow.name === asset + "/idle_teeth" && joint &&
            almost(glow.position.toArray(), joint.getWorldPosition(new Vector3()).toArray()) &&
            glow.rotation.clone().normalize().angleTo(joint.getWorldQuaternion(new Quaternion()).normalize()) < .001);
          check("Teeth light uses the fish clock", glow.start === (u.deployStart ?? 0));
          if (glow.actor?.drawn) {
            const row = teeth[u.id] ??= { first: tick, emitter: glow.actor.track.layers[0].name };
            row.last = tick;
          }
        }
      }
      for (const cue of f.cues ?? []) {
        const { kind, data } = cue.fact;
        if (ranged && kind === "fired") {
          const caster = f.units.find(u => u.id === data[0]);
          if (caster?.kind.startsWith("voidfish_ranged"))
            fishShots.set(data[2], cue.tick >= caster.visual?.regenerationStart && cue.tick < caster.visual?.regenerationUntil);
        }
        if (ranged && kind === "projectileHit" && data.source_kind.startsWith("voidfish_ranged")) {
          const active = fishShots.get(data.projectile);
          const hit = fx.instances.get("hit/" + cue.seq);
          check("Fish impact uses regeneration at release", data.buff === active &&
            hit?.name === (active ? "voidfish_ranged/hit" : undefined));
          if (active) check("Regeneration hit belongs to the struck body", hit?.start === cue.tick &&
            hit.hitReceiver === data.target && hit.followAnchor?.id === data.target && hit.followAnchor.slot === "center");
        }
        if (cue.sounds?.some(s => s.phase === "hit" && (s.kind === id || (summon.replacement && s.owner === summon.replacement)))) {
          summon.hits++;
          if (!ranged) check("No melee summon contact particle", !fx.instances.has("contact/" + cue.seq));
        }
      }
      for (const effect of fx.instances.values()) {
        check("No reserved or removed summon hit", !["tibbers/hit", "voidfish/melee_hit"].includes(effect.name));
        if (effect.name === "voidfish_ranged/hit" && effect.actor?.drawn) {
          const layers = summon.hitLayers ??= [];
          for (const [i, batch] of effect.actor.batches) {
            const layer = effect.actor.track.layers[i];
            if (batch.mesh.visible && !layers.includes(layer.name)) layers.push(layer.name);
          }
          if (!pictures.fishHit && tick === effect.start + 2) capture("fishHit");
        }
        if (effect.name !== "voidfish_ranged/regeneration" || !effect.actor?.drawn) continue;
        const owner = f.units.find(u => u.id === effect.owner);
        const end = owner?.visual?.regenerationUntil;
        const node = m.actors.get(effect.owner)?.socket("Root");
        check(effect.name + " stays on the casting fish", owner?.kind === id && node &&
          almost(effect.position.toArray(), node.getWorldPosition(new Vector3()).toArray()));
        check(effect.name + " uses the buff clock", effect.start === owner?.visual?.regenerationStart &&
          tick < effect.start + 12 && effect.start === end - 60);
        const world = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), seat ? Math.PI : 0);
        check("Root tilt does not rotate regeneration", effect.actor.root.quaternion.angleTo(world) < .001);
        summon.regenerationBound = effect.actor.boundHeight;
        check("Regeneration reads the original box", approach(effect.actor.boundHeight, 195.82358, .001));
        const names = regeneration[effect.owner] ??= [];
        for (const [i, batch] of effect.actor.batches) {
          const name = effect.actor.track.layers[i].name;
          if (batch.mesh.visible && !names.includes(name)) names.push(name);
        }
      }
    }
    for (const u of f.units) if (u.kind === "ekko") past.set(tick, world(u, f));
    for (const e of f.cues ?? []) registered.set(e.seq, e);
    for (const [key, item] of fx.instances) {
      if (!item.actor?.drawn || !directedContacts.has(item.name) || !/^(hit|contact)\//.test(key)) continue;
      const event = registered.get(Number(key.split("/")[1]));
      const meleeFlash = meleeHits.includes(item.name);
      const direction = item.name === "voidfish_ranged/hit" || meleeFlash
        ? event?.receiver?.facing : event?.fact.data.direction;
      check("Recorded impact direction/" + item.name, direction);
      if (!direction) continue;
      const axis = new Vector3(0, 0, 1).applyQuaternion(item.actor.root.quaternion);
      const expected = new Vector3(sign * direction.x, 0, sign * direction.y);
      check("Locked impact direction/" + item.name, axis.dot(expected) > .99999);
      if (tick === item.start + (meleeFlash ? 3 : 2) && (meleeFlash || ["baron/ranged_hit", "voidfish_ranged/hit"].includes(item.name))) {
        const center = m.actors.get(item.hitReceiver)?.bodyPoint("center", new Vector3());
        if (center) check("Burst at the struck body center", item.position.distanceTo(center) < .02);
        if (f.presentation.contactTails && !effectSeeks.has(item.name))
          effectSeeks.set(item.name, { f, key, start: item.start, position: item.position.clone(),
            rotation: item.rotation.clone(), drawn: item.actor.drawn });
      }
      if (item.name === "baron/siege_hit" && [1, 4].includes(tick - item.start)) {
        const slash = item.actor.root.getObjectByName("VoidSlash");
        const p = slash.geometry.getAttribute("p0");
        const along = Array.from({length: slash.geometry.instanceCount}, (_, i) =>
          slash.localToWorld(new Vector3(p.getY(i), p.getZ(i), p.getW(i))).sub(item.actor.root.position).dot(expected));
        check("Siege slash starts ahead and sweeps across the impact", slash.visible && along.length > 1 &&
          (tick === item.start + 1 ? Math.min(...along) > 0 : Math.min(...along) < 0 && Math.max(...along) > 0));
      }
      if (item.name === "baron/ranged_hit" || item.name === "aatrox/passive_hit") {
        for (const [index, batch] of item.actor.batches) {
          const name = item.actor.track.layers[index].name;
          if (!batch.mesh.visible || !["Motes", "burst_end", "burst_end1"].includes(name)) continue;
          const p = batch.mesh.geometry.getAttribute("p0");
          for (let i = 0; i < batch.mesh.geometry.instanceCount; i++) {
            const point = batch.mesh.localToWorld(new Vector3(p.getY(i), p.getZ(i), p.getW(i)));
            check("Forward scatter/" + name, point.sub(item.actor.root.position).dot(expected) >= -.001);
          }
        }
      }
    }
    if (roster) {
      if (id === "void_gate") {
        const burst = f.cues.find(e => e.fact.kind === "cast" && e.fact.data.skill === "void_gate.void-burst");
        if (burst) {
          const children = f.units.filter(u => u.kind === "void_spawn_single" && u.deployStart === burst.tick);
          const sounds = f.cues.flatMap(e => e.sounds ?? []);
          const emitted = name => [...fx.instances.values()].filter(v => v.name === name && v.start === burst.tick);
          check("Void Burst grants both children empowerment at birth", children.length === 2 &&
            children.every(u => u.visual?.voidEmpowerStart === burst.tick && u.radius === 18.75 &&
              u.maxHp === 199 && u.skill == null));
          check("Void Burst plays only gate death and keeps two child voices", children.length === 2 &&
            children.every(u => sounds.filter(s => s.owner === u.id && s.phase === "spawn").length === 1) &&
            emitted("void_gate/spit").length === 0 && emitted("void_gate/death").length === 1);
        }
        for (const effect of fx.instances.values()) {
          if (effect.name === "void_gate/spit") check("only a living gate can spit",
            f.units.some(u => u.kind === "void_gate" && u.id === effect.owner));
        }
      }
      for (const path of f.effectPaths ?? []) {
        if (!path.pose || !["voidmite", "apex_turret"].includes(path.kind) || path.kind !== id) continue;
        const key = path.kind === "apex_turret" ? "turret-death/" + path.owner
          : "detached/" + path.owner + "/" + path.start + "/voidmite/death";
        const part = fx.instances.get(key), elapsed = tick - path.start;
        if (part && [10, 18, 24].includes(elapsed))
          deathSeeks.push({f, key, at: part.position.toArray(), q: part.rotation.toArray(), age: part.sampleAge});
        if (id === "apex_turret" && elapsed < path.pose.cast_end-path.start) {
          const root = m.actors.get(path.owner)?.socket("Root");
          check("turret emitter follows Root during collapse", part && root && almost(part.position.toArray(), root.getWorldPosition(new Vector3()).toArray()));
        }
      }
      if (attacks) for (const [key, item] of fx.instances) {
        if (!key.startsWith("unit/") || !item.seen || item.animation?.lastTick !== tick) continue;
        const body = m.actors.get(item.owner), pose = body?.playing();
        const clip = pose && animationClipEffects(pose.profileAsset, pose.clip);
        const mark = clip?.events[Number(key.split("/").at(-1))];
        // Sequencer markers belong to the whole swing. The second ANM
        // starts its own local clock at zero, but the emitter continues.
        const next = clip?.continuation;
        const offset = next && pose.clip === next.clip ? next.frame : 0;
        const frame = clip && pose.time * clip.fps + offset;
        check("particle follows its source animation frame", mark?.system === item.name &&
          frame >= (mark.frame ?? 0) && (mark.endFrame == null || frame < mark.endFrame));
        if (next && mark?.scaleTime) {
          check("sequenced particle keeps its source age",
            approach(item.sampleAge, (frame - (mark.frame ?? 0)) / clip.fps, 1e-6));
          if (!offset && !sequenceStarts.has(key))
            sequenceStarts.set(key, { item, start: item.start, first: tick });
          if (offset && sequenceStarts.has(key)) {
            const start = sequenceStarts.get(key);
            check("sequenced particle survives the clip change", start.item === item && start.start === item.start);
            sequenceCuts.push({ system: item.name, first: start.first, tick, offset, frame, age: item.sampleAge });
            sequenceStarts.delete(key);
          }
        }
        if (!mark?.bone) continue;
        const joint = body.socket(mark.bone)?.getWorldPosition(new Vector3());
        check("particle spawns at its source bone", joint && almost(item.position.toArray(), joint.toArray()));
      }
      if (id === "malphite" && f.effectPaths?.some(p => p.kind === "malphite")) {
        const state = detachedState();
        if (state.length && tick === f.tick) detachedFrames.set(tick, state);
        for (const current of state) {
          const [,owner,start] = current.key.split("/");
          const path = f.effectPaths.find(p => p.kind === "malphite" && p.owner === Number(owner) && p.start === Number(start));
          const body = m.actors.get(Number(owner)), clip = animationClipEffects("malphite", "Spell3");
          const mark = clip.events.find(e => e.detach), hand = body?.socket(mark.bone);
          if (!detached.has(current.key) && hand && body.playing().clip === "Spell3") {
            const action = body.actions.get("Spell3"), saved = action.time;
            action.time = mark.frame / clip.fps;
            body.mixer.update(0);
            check("detached E samples the exact authored hand frame", almost(current.position, hand.getWorldPosition(new Vector3()).toArray()));
            action.time = saved;
            body.mixer.update(0);
          }
          const origin = detached.get(current.key) ?? current.position;
          detached.set(current.key, origin);
          check("detached particle keeps its world position", almost(current.position, origin));
          if (hand && !almost(hand.getWorldPosition(new Vector3()).toArray(), origin)) checks.add("source bone moves away after detachment");
          if (path && tick > path.pose.cast_end && current.drawn) checks.add("E tail draws after the cast ends");
        }
      }
      if (factions) for (const {seq, fact} of f.cues) {
        const d = fact.data;
        if (fact.kind !== "damage" || !d.contact || !["melee_minion", "super_minion"].includes(d.source_kind)) continue;
        const hit = fx.instances.get("contact/" + seq);
        check("Melee and super minions only add their side's BA3c with Baron",
          d.contact.baron ? hit?.name === meleeHits[Number(d.sourceTeam !== seat)] && hit.hitReceiver === d.target &&
            hit.sizeOwner === d.target && approach(hit.dimensions?.scale, .4, .00001) : !hit);
      }
      if (baronScenario) {
        for (const shot of f.shots.filter(s => s.sourceKind === id)) {
          const item = fx.instances.get("shot/" + shot.id);
          if (!item) continue;
          const expectedScale = .01 * 40;
          check("Flight keeps the shooter's base A", approach(item.dimensions?.scale, expectedScale, .00001));
          if (item.actor && shot.baron && id === "siege_minion") {
            for (const [i, layer] of item.actor.track.layers.entries()) {
              const expectedOffset = layer.name === "VoidOrbglow" ? (shot.team !== seat ? 224.1455 : 220.7830) * .005 : 1;
              check("Baron shell only scales the authored glow offset",
                (item.actor.birthSizes[i] ?? 1) === 1 &&
                approach(1 + (item.actor.offsetDeltas[i] ?? 0), expectedOffset, .00001));
            }
          }
          if (tick === shot.born) {
            const body = m.actors.get(shot.owner);
            const bone = body.profile.hand;
            const joint = body.socket(bone).getWorldPosition(new Vector3());
            const pose = body.playing();
            const fired = f.cues.find(e => e.fact.kind === "fired" && e.fact.data[2] === shot.id);
            const distance = joint.distanceTo(item.position);
            minionShots.set(shot.id, {id: shot.id, born: tick, windup: body.lastUnit.attack.start,
              target: shot.target, baron: !!shot.baron, system: item.name, flightScale: item.dimensions.scale, clip: pose.clip,
              time: pose.time, bone, socket: joint.toArray(), origin: item.position.toArray(), distance});
            check("Minion missile is created on its source release marker", fired?.tick === tick &&
              approach(pose.time, id === "siege_minion" ? 9/30 :
                body.profile.asset === "ranged-order" ? 14.1/30 : 14/30, 0.0001));
            check("Minion missile starts at the posed weapon socket", distance < 0.01);
          }
          const sample = minionShots.get(shot.id);
          if (sample && item.actor?.drawn && sample.firstDraw === undefined) sample.firstDraw = tick;
          if (id === "ranged_minion" && tick === shot.born + 2) {
            const stage = shot.baron ? "baronFlight" : "ordinaryFlight";
            if (!pictures[stage]) capture(stage);
            const layers = item.actor?.track.layers ?? [];
            check("Caster missile binds only its light core to the projectile",
              layers.length === 2 && layers.some(l => l.name === "LightStreakHIGH" && l.bind === 1) &&
              layers.some(l => l.name === "MoteStreak" && l.bind === 0));
          }
          if (sample && tick === shot.born + 2) sample.inFlight = item.position.toArray();
        }
        if (id !== "siege_minion" && !pictures.baronHit) {
          const ranged = id === "ranged_minion";
          const hit = [...fx.instances.values()].find(item =>
            (ranged ? item.name === "baron/ranged_hit" : meleeHits.includes(item.name)) &&
            item.actor?.drawn && tick === item.start + (ranged ? 2 : 3));
          if (hit) {
            check("Baron contact follows the struck body center, with free particles",
              hit.followAnchor?.id === hit.hitReceiver && hit.followAnchor?.slot === "center" &&
              hit.actor.track.layers.length === 1 && hit.actor.track.layers[0].name === (ranged ? "Motes" : "flash") &&
              hit.actor.track.layers[0].bind === 0);
            capture("baronHit");
          }
        }
        if (id === "siege_minion" && !pictures.splash) {
          const burst = [...fx.instances.values()].find(item =>
            item.name === "baron/siege_hit" && item.actor?.drawn && tick === item.start + 3);
          if (burst) {
            const heights = new Map();
            for (const [i, batch] of burst.actor.batches) {
              const name = burst.actor.track.layers[i].name;
              if (!batch.mesh.visible || (name !== "handglow" && name !== "Glow")) continue;
              const positions = batch.data.array;
              batch.mesh.updateWorldMatrix(true, false);
              const ys = Array.from({length: batch.mesh.geometry.instanceCount}, (_, n) => {
                const pos = new Vector3().fromArray(positions, n * 40 + 1);
                return pos.applyMatrix4(batch.mesh.matrixWorld).y;
              });
              heights.set(name, ys);
            }
            const white = heights.get("handglow"), purple = heights.get("Glow");
            check("All white impact particles share the purple core's world height",
              white?.length && purple?.length && [...white, ...purple].every(y =>
                approach(y, burst.position.y + 85 * burst.dimensions.scale, .001)));
            capture("splash");
          }
        }
        for (const {name, actor} of fx.instances.values()) {
          if (!actor || !name.startsWith("baron/")) continue;
          const layers = baronLayers.get(name) ?? new Set();
          for (const [index, batch] of actor.batches) {
            if (batch.mesh.visible) layers.add(actor.track.layers[index].name);
          }
          for (const [key, group] of actor.overlays) {
            if (group.meshes.some(mesh => mesh.visible)) layers.add(actor.track.layers[Number(key.split("/")[0])].name);
          }
          baronLayers.set(name, layers);
        }
        const unit = f.units.find(u => u.kind === id && u.equippedSkill);
        if (unit) {
          const start = unit.visual?.skillBuffStart;
          checkBaronAttachment(unit, tick === start + 10, tick, true);
          if (start != null && tick === start + 10) {
            capture("baron");
          }
          if (tick === 54) capture("ordinary");
          if (tick === 170) {
            check("Permanent Baron keeps its original activation tick", start === 55);
            capture("permanent");
          }
        }
        for (const {seq, fact} of f.cues ?? []) {
          const d = fact.data;
          if (fact.kind === "fired" && id === "siege_minion" && d[0] === unit?.id) {
            check("Release never creates a detached cannon charge", !fx.instances.has("muzzle/" + seq));
          }
          if (fact.kind === "projectileHit" && d.source_kind === id) {
            check("Only a Baron missile plays its matching target effect",
              fx.instances.get("hit/" + seq)?.name === (d.baron
                ? (id === "siege_minion" ? "baron/siege_hit" : "baron/ranged_hit") : undefined));
            if (d.splash && id === "siege_minion") {
              const [center, radius, air] = d.splash;
              const burst = fx.instances.get("hit/" + seq);
              const sign = seat ? -1 : 1;
              check("One five-layer shell burst at the recorded splash center",
                radius === 60 && burst?.actor?.track.layers.length === 5 && burst.hitReceiver === d.target && !burst.followAnchor &&
                approach(burst.dimensions?.scale, .3, .00001) &&
                almost(burst.position.toArray(), [sign * (center.x - f.map.width/2), air ? 90 : 0, sign * (center.y - f.map.height/2)]));
            } else if (d.baron) check("The minion impact belongs to the struck target",
              fx.instances.get("hit/" + seq)?.sizeOwner === d.target &&
              approach(fx.instances.get("hit/" + seq)?.dimensions?.scale, .4, .00001));
          }
          if (fact.kind === "damage" && d.target === unit?.id)
            check("Receiving damage never creates a Baron shield flash", !fx.instances.has("baron-guard/" + seq));
        }
        for (const shot of f.shots.filter(s => s.sourceKind === id)) {
          const kind = id === "siege_minion" ? "siege" : "ranged";
          const side = shot.team !== seat ? "chaos" : "order";
          const system = shot.baron ? "baron/" + kind + "_flight" : "sru_" + side + "minion" + kind + "/bolt";
          check("Minion missile retains its launch-time visual", fx.instances.get("shot/" + shot.id)?.name === system);
        }
      }
      if (id === "queen_nest") {
        const nests = f.units.filter(u => u.kind === id);
        const marks = fx.trace().filter(a => a.system === "queen_nest/sleep" || a.system === "queen_nest/anger");
        // The first glow particle can still be transparent at deployment.
        const glows = [...fx.instances].filter(([, a]) => a.name.startsWith("queen_nest/team_"));
        check("destroyed nests leave no team glow", glows.every(([key, a]) =>
          nests.some(u => key === "unit/" + u.id + "/" + a.name + "/Root")));
        check("destroyed nests leave no signs", marks.every(a => nests.some(u => a.key === "nest/" + u.id)));
        for (const u of nests) {
          if (!u.controls.includes("Stasis") && u.hp > 0 && tick >= (u.deployStart ?? 0)) {
            const glow = glows.filter(([, a]) => a.owner === u.id);
            check("one viewer-relative nest glow across deployment and wake", glow.length === 1 &&
              glow[0][1].name === (u.team === seat ? "queen_nest/team_green" : "queen_nest/team_red") &&
              glow[0][1].start === (u.deployStart ?? 0));
            const item = glow[0]?.[1], root = m.actors.get(u.id)?.socket("Root");
            const mouth = new Vector3(u.facing.x * sign, 0, u.facing.y * sign).normalize();
            check("nest glow drifts from Root towards the mouth in both seats", !!item && !!root &&
              item.position.distanceTo(root.getWorldPosition(new Vector3())) < .001 &&
              new Vector3(0, 0, -1).applyQuaternion(item.rotation).dot(mouth) > .999);
            const actor = item?.actor;
            if (actor?.drawn) {
              const batch = actor.batches.get(0);
              for (let p = 0; p < actor.drawn; p++) {
                const offset = new Vector3().fromArray(batch.data.array, 40 * p + 1);
                check("nest smoke stays on the open side of the rocks",
                  offset.applyQuaternion(actor.root.quaternion).dot(mouth) > 0);
              }
            }
          }
          const mark = marks.find(a => a.key === "nest/" + u.id);
          if (tick < u.readyTick || u.controls.includes("Stasis") || (u.alternateForm && tick >= u.castStart + 18)) {
            check("deploying, suspended and empty nests are unmarked", !mark);
          } else if (u.alternateForm) {
            check("only the anger sign remains on wake", mark?.system === "queen_nest/anger" &&
              mark.start === u.castStart && mark.particles === 1);
          } else {
            check("only an occupied nest sleeps", mark?.system === "queen_nest/sleep" &&
              mark.start === u.readyTick);
            const age = tick - u.readyTick;
            if (age < 50) {
              const count = Math.ceil(age * 3 / 50);
              check("sleep starts with one Z and adds the others one at a time", mark?.particles === count);
            } else {
              check("sleep keeps looping without restarting the buildup", mark?.particles >= 2 && mark.particles <= 3);
            }
          }
          if (mark) check("nest signs stay over the entrance", almost(mark.position, world(u, f)));
        }
      }
      if (id === "scarecrow" || id === "fiddlesticks") {
        const caster = f.units.find(u => u.kind === "scarecrow" || u.kind === "fiddlesticks");
        const active = (caster?.visual?.drainTargets ?? []).filter(target =>
          f.units.some(u => u.id === target && !u.controls.includes("Stasis")));
        const contacts = [...fx.instances.values()].filter(i => i.name === "fiddlesticks/drain_target");
        check("each W_Tar emits back along its own 3D tether", contacts.every(hit => {
          const beam = fx.instances.get("tether/" + caster.id + "/" + hit.hitReceiver);
          if (!beam) return false;
          const back = beam.position.clone().sub(hit.position);
          return back.lengthSq() < 1e-10 ||
            new Vector3(0, 0, 1).applyQuaternion(hit.actor?.root.quaternion ?? hit.rotation).dot(back.normalize()) > .99999;
        }));
        check("one contact per active drain link", contacts.length === active.length &&
          active.every(target => {
            const hit = fx.instances.get("channel-end/" + caster.id + "/" + target);
            const beam = fx.instances.get("tether/" + caster.id + "/" + target);
            return hit?.hitReceiver === target && hit.sizeOwner === target && hit.start === caster.since &&
              beam?.start === hit.start && new Vector3(0, 0, beam.beamWorldLength).applyQuaternion(beam.rotation)
                .add(beam.position).distanceTo(hit.position) < .01;
          }));
        const age = caster?.alternateForm ? tick - caster.castStart : Infinity;
        for (const [name, bone, start, end] of [
          ["awaken", "Chest", 0, 32], ["eye_flash", "Head", 4, 8],
        ]) {
          const effect = [...fx.instances.values()].find(i => i.name === "fiddlesticks/" + name);
          if (age < start || age > end) check("no stray " + name, !effect?.actor?.drawn);
          if (age >= start && age <= 6) {
            const socket = m.actors.get(caster.id)?.socket(bone);
            check("transformation " + name + " follows " + bone, effect?.actor?.drawn > 0 &&
              effect.start === caster.castStart && socket?.getWorldPosition(new Vector3()).distanceTo(effect.position) < .01);
          }
        }
        const attachments = {
          respawn_soul: ["fiddlesticks_respawn", "Demon_Soul"],
          hand_sparks: ["fiddlesticks_run", "R_Buffbone_Glb_Hand_Loc"],
          tendrils: ["fiddlesticks_spell2_channel", "C_Buffbone_Glb_Chest_Loc"],
          healing_sparks: ["fiddlesticks_spell2_channel", "C_Buffbone_Glb_Center_Loc"],
        };
        for (const item of fx.instances.values()) {
          if (!item.name.startsWith("fiddlesticks/")) continue;
          const part = attachments[item.name.split("/")[1]];
          if (!part) continue;
          const rig = m.actors.get(item.owner), bone = rig?.socket(part[1]);
          check(item.name + " follows its clip and joint", rig?.playing()?.clip === part[0] &&
            bone && bone.getWorldPosition(new Vector3()).distanceTo(item.position) < .02);
        }
      }
      if (id === "soul_tentacle") {
        const u = f.units.find(u => u.kind === id);
        const items = [...fx.instances.values()];
        const release = f.cues.find(e => e.fact.kind === "attackReleased" && e.effectSource?.kind === id);
        if (release) {
          const expected = f.cues.filter(e => e.fact.kind === "damage" &&
            e.fact.data.source === release.fact.data.source && e.fact.data.contact?.buff);
          const contacts = items.filter(i => i.name === "soul_tentacle/hit" && i.start === release.tick);
          check("only buffed tentacle contacts flash", contacts.length === expected.length &&
            expected.every(e => contacts.some(i => i.hitReceiver === e.fact.data.target)));
        }
        for (const [key, hit] of fx.instances) {
          if (hit.name !== "soul_tentacle/hit" || !hit.actor?.drawn || tick - hit.start !== 2) continue;
          const event = registered.get(Number(key.split("/")[1]));
          const target = m.actors.get(hit.hitReceiver);
          const center = target?.bodyPoint("center", new Vector3());
          const axis = event.fact.data.sourceFacing;
          const forward = new Vector3(sign * axis.x, 0, sign * axis.y);
          check("tentacle flash at body center", center && hit.position.distanceTo(center) < .02 &&
            hit.actor.batches.get(1)?.mesh.visible && approach(hit.actor.root.scale.x, .4, .0001));
          if (center) checkImpactCenter(hit.actor, center);
          check("tentacle sparks follow the locked strip", hit.actor.batches.get(0)?.mesh.visible &&
            new Vector3(0, 0, -1).applyQuaternion(hit.rotation).dot(forward) > .99999);
        }
        const avatar = items.find(a => a.name === "soul_tentacle/avatar");
        const host = m.actors.get(avatar?.owner);
        if (host && avatar.actor?.drawn && !host.hasSurfaceOverride)
          check("transparent tentacle base under all three animated layers",
            avatar.actor.drawn === 3 && host.skinMeshes().length > 0 && host.skinMeshes().every(mesh => !mesh.layers.isEnabled(0)));
        const start = u?.visual?.skillBuffStart;
        if (start != null && tick >= start + 12)
          check("fireLine only flashes once at activation", !items.some(a => a.name === "soul_tentacle/activation" && a.actor?.drawn));
        if (u?.attack && tick >= u.attack.start && tick < u.attack.end && !u.controls.includes("Stasis")) {
          const slam = u.attack.released, ally = u.team === seat;
          const swings = items.filter(a => a.name.startsWith("soul_tentacle/indicator_") ||
            (a.name === "soul_tentacle/slam" && a.start >= u.attack.start));
          const expected = slam ? "slam" : ally ? "indicator_blue" : "indicator_red";
          const width = slam ? 500 : ally ? 240 : 280, length = slam ? 1035 : ally ? 1012 : 1081;
          const [item] = swings;
          check("only the viewer's warning switches to slam on release", swings.length === 1 &&
            item.name === "soul_tentacle/" + expected && item.start === (slam ? u.attack.release : u.attack.start));
          if (item) check("native slam and both indicators cover the attack rectangle",
            approach(item.axes.x * width, 80) && approach(item.axes.z * length, 360));
        }
      }
      if (id === "thorn_spitter") {
        const owner = f.units.find(u => u.kind === id);
        for (const shot of f.shots.filter(s => s.sourceKind === id)) {
          const view = fx.instances.get("shot/" + shot.id);
          check("thorn saves release facing and weapon", shot.releaseFacing && view?.muzzle);
          if (tick === shot.born && owner) {
            const hand = m.actors.get(owner.id).socket("Buffbone_Glb_Weapon_1").getWorldPosition(new Vector3());
            check("thorn leaves weapon at radius " + owner.radius, shot.releaseRadius === owner.radius &&
              view?.muzzle?.distanceTo(hand) < .01 && view.position.distanceTo(hand) < .01);
          }
          if (!view?.muzzle || ![2,4,6].includes(tick - shot.born)) continue;
          const target = !owner ? "gone" : owner.radius !== shot.releaseRadius ? "resized" : "live";
          missileSeeks.push({f, id: shot.id, target, origin: view.muzzle.clone(), head: view.position.clone()});
        }
      }
      if (id === "evolution_turret") {
        const owner = f.units.find(u => u.kind === id);
        const sparks = [...fx.instances.values()].filter(i => i.name === "evolution_turret/spawn");
        const repairing = owner?.castStart > 0 && tick < owner.castStart + 40;
        check("assembly sparks belong exclusively to the repair", repairing ? sparks.length === 1 &&
          sparks[0].start === owner.castStart && approach(sparks[0].scale,turretScale) : sparks.length === 0);
        const visible = fx.trace().filter(e => e.system.startsWith("evolution_turret/"));
        for (const e of visible) {
          const actor = fx.instances.get(e.key).actor;
          const layers = actor.track.layers.map((l, i) => actor.batches.get(i)?.mesh.visible ? l.name : null);
          if (e.system === "evolution_turret/cast" && e.sampleAge < .2) {
            const rig = m.actors.get(owner.id);
            const age = rig.playing(true).time - 8 / 30;
            check("Rocket flash starts at frame 8 and follows the attack clock", approach(e.sampleAge, age, 1e-6));
            if (tick === owner.attack?.release) muzzleSeeks.push({ f, key: e.key, age, count: actor.drawn });
            check("both muzzle layers follow Rocket", layers.join("/") === "muzzle/flash" &&
              rig.socket("Rocket").getWorldPosition(new Vector3()).distanceTo(actor.root.position) < .01);
          }
          if (e.system === "evolution_turret/spawn" && tick === owner.castStart + 4)
            check("repair draws flares and hexagons", layers.join("/") === "flares/rings");
        }
        const shots = f.shots.filter(s => s.sourceKind === id);
        check("no native missile left after contact", visible.filter(e => e.system === "evolution_turret/missile").length === shots.length);
        for (const shot of shots) {
          const view = fx.instances.get("shot/" + shot.id);
          check("Rocket launches the native missile", view?.name === "evolution_turret/missile" &&
            view.muzzle && view.start === shot.born && approach(view.scale, turretScale));
          const actor = view.actor;
          for (const [i, expected] of [[0, -3], [1, 0]]) {
            const batch = actor.batches.get(i);
            const point = new Vector3().fromArray(batch.data.array, 1);
            const delta = actor.root.localToWorld(point).sub(view.position).applyQuaternion(view.rotation.clone().invert());
            check("trail and head share the flight plane from release", batch.mesh.visible &&
              approach(delta.z, expected * turretScale, .001) && approach(delta.y, i ? -40 * turretScale : 0, .001));
          }
          const target = f.units.find(u => u.id === shot.target)?.kind;
          if (view && tick - shot.born >= 3) {
            const key = target === "garen" ? "missile-moving" : "missile";
            if (!pictures[key]) capture(key);
          }
          if (view?.muzzle && [2,4,6].includes(tick - shot.born) && shot.releaseFacing) {
            missileSeeks.push({f, id: shot.id, target, origin: view.muzzle.clone(), head: view.position.clone()});
          }
        }
        if (!pictures.muzzle && visible.some(e => e.system === "evolution_turret/cast" && e.sampleAge >= .08)) capture("muzzle");
        if (repairing && tick === owner.castStart + 4) capture("repair");
      }
      for (const u of f.units) {
        const actor = m.actors.get(u.id);
        if (u.kind === "tombstone" && actor) tombstone.wall(u, f, tick);
        if (["scuttle_crab", "void_scuttle_crab"].includes(u.kind) && [1, 10, 22].includes(tick - u.deployStart)) {
          const dust = [...fx.instances.values()].find(i => i.owner === u.id && i.name === u.kind + "/spawn");
          check("crab Spawn and its tail use the same clock",
            approach(dust?.sampleAge, (tick - u.deployStart) / 20 * 49 / 30, 1e-5));
        }
        if (id === "void_gate" && u.kind === "void_spawn_single" && tick === u.deployStart) {
          const chest = actor?.socket("Thorax")?.getWorldPosition(new Vector3());
          check("the chest emerges below the gate centre", u.visual?.voidGateOrigin && chest?.y < 0 &&
            almost(chest.toArray(), world(u.visual.voidGateOrigin, f, chest.y)));
        }
        const voidEntry = u.kind === "void_spawn" || u.kind === "void_spawn_single";
        if (voidEntry && tick === u.deployStart + 11) {
          const trail = fx.instances.get("unit/" + u.id + "/void_spawn/trail/Thorax");
          const verts = movementVertices(trail);
          const tex = verts?.filter((_, index) => index % 10 === 3);
          check("chest trail uses unwrapped birth distance", tex?.length > 2 &&
            tex[0] > 1 && tex.at(-1) < 1 && tex.every((v, i) => !i || v <= tex[i - 1]));
          const splat = fx.instances.get("spawn-splat/" + u.id);
          const marker = u.deployStart + 18 / 34 * (u.readyTick - u.deployStart);
          check("spawn dust starts at authored frame 18", splat && approach(splat.start, marker));
          check("chest dust and detached splat share the jump clock",
            approach(trail?.sampleAge, 11 / 20 * 34 / 30, 1e-5) && approach(splat?.sampleRate, 34 / 30, 1e-5));
          if (u.kind === "void_spawn") {
            const pair = f.units.filter(other => other.kind === u.kind && other.deployStart === u.deployStart);
            const other = pair.find(other => other.id !== u.id);
            const second = other && fx.instances.get("spawn-splat/" + other.id);
            check("paired spawns have separate trails and landing points", pair.length === 2 &&
              !u.visual?.voidGateOrigin && u.visual?.voidBirthOrigin && trail?.actor?.drawn &&
              splat && second && approach(splat.position.distanceTo(second.position), 48));
          }
          if (splat) entranceMarkers.push({ f, u, marker, at: splat.position.clone(), rotation: splat.rotation.clone() });
        }
        if (voidEntry && [2,6].includes(tick - u.readyTick)) {
          const key = "spawn-splat/" + u.id;
          const splat = fx.instances.get(key);
          check("void spawn leaves its detached entrance after walking", !!splat);
          if (splat) splatSeeks.push({ f, key, at: splat.position.toArray(), start: splat.start, stop: splat.stop });
        }
        if (id === "queen_nest" && ["nest_reksai", "enraged_reksai"].includes(u.kind)) {
          check("both queens spawn ready without an entrance", u.readyTick === u.deployStart &&
            !["Respawn", "Spell2_Knockup"].includes(actor?.playing(true)?.clip) &&
            ![...fx.instances.values()].some(v => v.seen && /^reksai\/(travel|knockup|emerge)/.test(v.name)));
        }
        if (id === "queen_nest" && u.kind === "nest_reksai")
          check("ordinary nest queen uses unempowered attacks", ![...fx.instances.values()].some(v => v.owner === u.id && ["reksai/buff", "reksai/swipe", "reksai/swipe_second"].includes(v.name)));
        if ((id === "void_spawn" || id === "void_gate") && voidEntry && actor) {
          const start = u.visual?.voidEmpowerStart;
          check("Void empowerment owns only its Horn light and surface", start == null
            ? !actor.hornLight?.visible && actor.voidTime.value < 0
            : actor.hornLight?.parent === actor.socket("Horn") && actor.hornLight.visible && approach(actor.voidTime.value, (tick-start)/20));
          if (start != null && tick === start + 10) capture("horn");
        }
        if (id === "demacian_standard" && u.kind === id && actor) {
          const marked = fx.instances.get("unit/" + u.id + "/demacian_standard/shield");
          check("Golden Aegis aura follows its own surviving shield", (u.visual?.goldenAegisStart != null) === !!marked?.seen);
        }
        if ((u.kind === "enraged_reksai" || u.kind === "reksai") && actor && !u.controls.includes("Stasis") && tick >= u.readyTick) {
          check("Queen's Wrath has no ground flash", ![...fx.instances.keys()].some(key =>
            key.startsWith("cast/" + u.id + "/") && key.endsWith("/reksai/buff")));
          for (const bone of ["L_Buffbone_Glb_Hand_Loc", "R_Buffbone_Glb_Hand_Loc"]) {
            const mark = fx.instances.get("unit/"+u.id+"/reksai/buff/"+bone);
            const charged = u.kind === "enraged_reksai" || !!u.visual?.empowered;
            check("only active claws keep Q on both hand bones", charged === !!mark?.seen);
            if (charged) check("claw layers follow the final hand pose without replaying the flash",
              mark?.onlyLayers?.has("Bright_glow") && !mark.onlyLayers.has("ini") && !mark.onlyLayers.has("ini1") &&
              almost(mark.position.toArray(), actor.socket(bone).getWorldPosition(new Vector3()).toArray()));
          }
        }
      }
      if (id === "tombstone") tombstone.collapse(tick);
      if (id === "shurima_guard" && (tick === 1 || tick === 21)) {
        const first = frames.find(v => v.tick === 1);
        const soldiers = first.units.filter(u => u.kind === id);
        const births = [...fx.instances.values()].filter(v => v.name === "azir/spawn");
        check("six soldiers own six fixed ground entrances", soldiers.length === 6 && births.length === 6 &&
          soldiers.every(u => {
            const cue = first.cues.find(e => e.fact.kind === "spawned" && e.fact.data === u.id);
            const dust = fx.instances.get("event/" + cue?.seq);
            return dust?.name === "azir/spawn" && dust.actionOwner === undefined &&
              dust.start === cue.tick && almost(dust.position.toArray(), world(u,first,2.4));
          }));
      }
      for (const e of f.cues ?? []) {
        if (e.fact.kind === "spellPlayed" && e.fact.data.key === "airdrop_bear") castIds.add(e.fact.data.id);
        const h = e.fact.data;
        if (e.fact.kind === "health" && h.heal_cast !== undefined) {
          const key = "heal/" + h.heal_cast + "/" + h.target;
          const pulse = fx.restoration.get(h.target);
          check("Restoration starts only on actual healing", (pulse?.start === e.tick) === (h.change > 0));
          check("one heal per cast and recipient", !healRecipients.has(key));
          healRecipients.add(key);
          if (h.change === 0) shieldsOnly++;
        }
      }
      if (id === "airdrop_bear" && url.includes("--0.jsonl") && [20, 26, 32, 47, 85].includes(tick))
        capture(String(tick));
      if (id === "heal" && [30, 68].includes(tick)) capture(String(tick));
      for (const spell of f.spells) {
        if (spell.key !== "airdrop_bear") continue;
        const falling = m.actors.get(-spell.id);
        const t = 1 - (spell.impact - tick) / 10;
        check("bear appears only during descent", !!falling === (t >= 0 && t < 1));
        if (falling) check("bear descent height", approach(falling.root.position.y - falling.elevation, 320 * (1 - t*t)));
      }
      if (id === "airdrop_bear" || id === "mirror") {
        const warnings = f.spells.filter(s => s.key === "airdrop_bear" && tick >= s.born && tick < s.impact);
        const ground = m.ground.mesh, mark = ground.geometry.getAttribute("mark");
        const live = Array.from({ length: ground.count }, (_, i) => i).filter(i => mark.getW(i) < 0);
        check("one ground warning per pending bear", live.length === warnings.length);
        for (const [index, spell] of warnings.entries()) {
          const i = live[index], p = world(spell.position, f);
          const matrix = ground.instanceMatrix.array;
          check("bear warning center radius and seat", mark.getX(i) === spell.radius &&
            mark.getZ(i) === Number(spell.team === seat) &&
            approach(matrix[16*i+12], p[0]) && approach(matrix[16*i+14], p[2]));
        }
      }
      for (const a of fx.trace()) {
        trace(a.system, tick, a.position, a.scale, a.start, tracks);
        const item = fx.instances.get(a.key);
        if (swingMeshes && /^(aatrox\/(aa_trail_|r_attack_|passive_trail)|jayce\/swipe_|airdrop_bear\/swipe)/.test(a.system))
          await checkSwingMesh(item);
        if ((id === "scuttle_crab" || id === "void_scuttle_crab") &&
            /^scuttle_crab\/(shrine_|void_z_visionring_)/.test(a.system)) {
          const actor = item.actor;
          const layerIndex = actor.track.layers.findIndex(layer => layer.name === "sparkles");
          check("shrine sparkles emit from the original SCB",
            !!actor.track.layers[layerIndex]?.emissionMeshFile);
          const batch = actor.batches.get(layerIndex);
          if (batch?.mesh.visible) {
            for (let i = 0; i < batch.mesh.geometry.instanceCount; i++) {
              const offset = i * 40;
              const x = batch.data.array[offset + 1], z = batch.data.array[offset + 3];
              shrinePositions.add(Math.round(x) + "/" + Math.round(z));
            }
          }
          if (tick === a.start + 40) capture("shrine");
        }
        if (item?.owner !== undefined && a.key.startsWith("unit/")) {
          const unit = f.units.find(u => u.id === item.owner);
          const binding = skinIdleEffects(unit?.kind)?.[Number(a.key.split("/").at(-1))];
          if (binding?.system === a.system) {
            const owner = m.actors.get(item.owner), start = binding.bone ? owner.socket(binding.bone) : owner.root;
            check("skin idle stays on its authored origin", !!start &&
              almost(start.getWorldPosition(new Vector3()).toArray(), a.position));
            if (binding.targetBone) {
              const end = owner.socket(binding.targetBone).getWorldPosition(new Vector3());
              check("body beam reaches its target bone", approach(end.distanceTo(start.getWorldPosition(new Vector3())),
                item.actor.beamLength * a.scale[0]));
            }
            for (const [key, group] of item.actor.overlays) {
              const layer = item.actor.track.layers[Number(key.split("/")[0])];
              if (layer.hostMeshes || layer.alwaysMeshes) {
                const names = group.hosts.flatMap(host => [host.source.material].flat().map(m => m.name));
                const expected = {
                  "yorick/idle_cape_test": ["Yorick_Cape"],
                  "fiddlesticks/idle_scythe_glow": ["Weapon"],
                  "fiddlesticks/idle_demon_arm_fresnel": ["L_Demon_Arm","R_Demon_Arm"],
                  "aurelionsol/idle_skin_override": ["AurelionSolFX"],
                }[a.system];
                if (expected) check("avatar selects the original submesh/" + a.system,
                  names.length > 0 && names.every(n => expected.includes(n)));
              }
            }
          }
        }
        check("finite particle transforms", [...a.position, ...a.scale, ...a.orientation].every(Number.isFinite));
        check("positive size and valid clock", a.scale.every(n => n > 0) && a.start <= tick);
        if (id === "queen_nest") check("nest never plays the champion burrow", !/^reksai\/(?:emerge|knockup|travel)$/.test(a.system));
        if (id === "shurima_guard") check("soldier strike never plays emperor projectile impact", a.system !== "azir/hit");
        if (id === "void_scuttle_crab") check("crab sacrifice leaves its own shrine", a.system !== "void_spawn/burst");
        if (a.system === "void_spawn/spawn") {
          const dustHeight = a.position[1] + (item.layerOffsets.Basic1.y - 130) * a.scale[1];
          check("spawn dust clears the terrain after its native offset", dustHeight > 0 && dustHeight < 2);
        }
        if (a.system === "airdrop_bear/impact" || a.system === "airdrop_bear/aura") {
          const reference = a.system.endsWith("/impact") ? 250 : 280;
          check("bear stage uses its own radius reference", a.scale.every(axis => approach(axis * reference, 100)));
        }
        if (a.system.startsWith("airdrop_bear/swipe")) {
          const bearer = m.actors.get(Number(a.key.split("/")[1]));
          const root = bearer?.socket("Root");
          check("bear swipe at attack root", !!root && almost(a.position, root.getWorldPosition(new Vector3()).toArray()));
        }
      }
      const newShots = f.shots.filter(s => minionShots.has(s.id) && s.born === tick);
      if (newShots.length) {
        const next = frames.find(q => q.tick === tick + 1);
        const clock = new BattleClock();
        clock.push(f, 0);
        clock.push(next, 50);
        for (const ms of [12.5, 25, 37.5]) {
          const sub = clock.sample(100 + ms);
          m.render(sub.frame, sub.tick);
          for (const shot of newShots) {
            const item = fx.instances.get("shot/" + shot.id), sample = minionShots.get(shot.id);
            if (item?.actor?.drawn && sample.firstDraw === undefined) sample.firstDraw = sub.tick;
          }
        }
      }
      continue;
    }
    if (id === "jayce") {
      const u = f.units.find(u => u.kind === "jayce");
      const actor = m.actors.get(u.id);
      if (actor) {
        jayceRig ??= actor.root;
        check("same rig through both swaps", actor.root === jayceRig);
        const pose = actor.playing();
        check("weapon track leaves body free", !pose.clip?.endsWith("_Passive"));
        if (u.attack?.release === tick && u.attack.released) {
          const first = u.attack.first, charged = u.attack.hyperCharge && !first && !u.alternateForm;
          check("host selects the opener even during Hyper Charge",
            u.attack.role === (first ? "first_strike_attack" : charged ? "active_buff_attack" : "attack"));
          const marker = u.alternateForm ? 0.30 : charged ? 0.152 : 0.12;
          check("release samples source marker", approach(pose.time, marker, 0.0001));
          if (first) check("passive attack pose", pose.clip === (u.alternateForm ? "Crit" : "Ranged_Attack2"));
        }
      }
      for (const e of f.cues ?? []) {
        const { kind, data } = e.fact;
        if (kind === "projectileHit" && data.source_kind === "jayce")
          check("cannon impact matches released attack", fx.instances.get("hit/" + e.seq)?.name ===
            (data.first ? "jayce/first_hit_r" : undefined));
        if (kind === "damage" && data.source === u.id && data.contact)
          check("only the first hammer contact after switching has an impact", fx.instances.get("contact/" + e.seq)?.name ===
            (data.contact.first ? "jayce/first_hit_m" : undefined));
      }
      if (actor?.socket("BUFFBONE_CSTM_SHOULDER")) {
        const shoulder = u.alternateForm ? "stance_m" : "stance_r";
        const prefix = "unit/" + u.id + "/jayce/";
        const active = [...fx.instances.values()].filter(item => item.owner === u.id && item.name.startsWith("jayce/stance_"));
        const light = fx.instances.get(prefix + shoulder + "/BUFFBONE_CSTM_SHOULDER");
        const arc = fx.instances.get(prefix + "stance_hammer/BUFFBONE_CSTM_WEAPON_1");
        check("only current form attachments persist", active.length === (u.alternateForm ? 1 : 2) &&
          light?.seen && light.cutoff === undefined && (u.alternateForm ? !arc : arc?.seen && arc.cutoff === undefined));
        if ([155, 318, 468].includes(tick))
          check("stance particles keep drawing beyond six seconds/" + tick,
            active.every(item => item.actor?.drawn > 0 && item.actor.lastAge > 6));
        if (u.alternateForm && u.visual?.firstReady)
          check("hammer passive follows custom weapon socket", fx.instances.get(prefix + "ready_m/BUFFBONE_CSTM_WEAPON_1")?.seen);
      }
      if (actor && u.visual?.firstReady && !u.alternateForm) {
        const prefix = "unit/" + u.id + "/jayce/ready_r/BUFFBONE_CSTM_WEAPON_";
        check("cannon passive follows weapon and both gaps", ["1", "GAP_1", "GAP_2"]
          .every(suffix => fx.instances.get(prefix + suffix)?.seen));
      }
      if (u.visual?.fieldUntil && u.visual?.hyperChargeUntil && actor) {
        const active = [...fx.instances.values()].filter(v => v.seen);
        const prefix = "unit/" + u.id + "/jayce/w_ready2/BUFFBONE_CSTM_WEAPON_GAP_";
        check("cannon W follows both gaps", [1, 2].every(n => fx.instances.get(prefix + n)?.seen));
        check("field and both vents coexist", active.filter(v => v.name === "jayce/w_ready2").length === 2 &&
          active.filter(v => v.name === "jayce/field").length === 1);
      }
    }
    const paths = f.effectPaths ?? [];
    if (id === "kassadin" && (tick === 35 || tick === 97)) {
      const unit = f.units.find(u => u.kind === id);
      const rooted = tick === 35;
      const system = rooted ? "morgana/rooted" : "garen/silence";
      const control = rooted ? "Root" : "Silence";
      const mark = fx.trace().find(a => a.system === system);
      const body = m.actors.get(unit?.id)?.effectBody;
      const p = f.map.projection;
      const height = rooted ? 0 : (m.bars.get(unit?.id) * p + 26) / Math.sqrt(1 - p * p);
      check("Control clock, scale and height/" + control, unit && body && mark &&
        mark.scale.every(v => approach(v, rooted ? .25 * body.designScale * body.growth : .25, 1e-5)) &&
        mark.start === unit.visual.controlStarts[control] &&
        almost(mark.position, world(unit, f, height)));
      if (!rooted) {
        const actor = fx.instances.get(mark?.key)?.actor;
        const draw = actor?.batches.get(0)?.data.array;
        check("Silence artwork is centered above the bar, independent of facing",
          draw && almost(Array.from(draw.slice(1, 4)), [0, 0, 0]));
      }
    }
    for (const a of fx.trace()) {
      trace(a.system, tick, a.position, a.scale, a.start, tracks);
      if (summon && /^(voidfish(_ranged)?\/|airdrop_bear\/swipe)/.test(a.system))
        check("Summon effect initial scale/" + a.system,
          a.scale.every(v => approach(v, a.system === "voidfish_ranged/hit" ? .4 : summon.scale, 1e-5)));
      tracks[a.system].orientation ??= a.orientation;
      tracks[a.system].key ??= a.key;
      check(
        "finite/" + a.system,
        [...a.position, ...a.orientation, ...a.scale].every(Number.isFinite) &&
          a.scale.every((x) => x > 0) &&
          a.start <= tick,
      );
      const [group, stage] = a.system.split("/");
      const statusBone = { "pix/siphon": "spine", "voidfish_ranged/regeneration": "Root", "azir/shield": "Root" }[a.system];
      if (statusBone && a.key.startsWith("unit/")) {
        const joint = m.actors.get(Number(a.key.split("/")[1]))?.socket(statusBone);
        check("status-anchor/" + a.system, joint && almost(a.position, joint.getWorldPosition(new Vector3()).toArray()));
      }
      if (a.system.startsWith("malzahar/grasp_zone")) {
        const area = f.areas.find(v => v.id === Number(a.key.split("/")[1]));
        check("zone anchor and extent", area && almost(a.position, world(area.position, f, 1.2)) &&
          approach(a.scale[0], Object.values(area.shape)[0].radius / 250));
      }
      if (a.system === "stasis/native/body") {
        const u = f.units.find((u) => u.id === Number(a.key.split("/")[1]));
        check(
          "gold surface owner",
          u.controls.includes("Stasis") &&
            fx.instances.get(a.key).actor.sources.length > 0,
        );
      }
      if (
        a.key.startsWith("rewind/") ||
        a.key.startsWith("travel/") ||
        a.key.startsWith("skill-hit/") ||
        a.key.startsWith("portal-end/") ||
        stage === "charged" ||
        stage === "channel" ||
        /^(ready_|stance_)/.test(stage)
      ) {
        const desired =
          a.system === "heimerdinger/charged" ? .3 :
          group === "pantheon" && a.key.startsWith("travel/") ? 240 / 1350 :
          group === "ekko" && stage === "end" ? 140 / 375 :
          group === "ekko" && stage.startsWith("r-RewindPose") ? .538 :
          group === "ekko" && stage === "r-Tar_Impact" ? .4 :
          owners[group] ? art[owners[group]] * 40 : undefined;
        if (desired !== undefined)
          check(
            "size/" + a.system,
            a.scale.every((n) => approach(n, desired, 0.0001)),
          );
      }
      if (group === "jayce" && (stage.startsWith("first_hit") || stage === "field_hit")) {
        const event = registered.get(Number(a.key.split("/")[1]));
        const target = m.actors.get(event.fact.data.target);
        check("target centre/" + stage, target && almost(a.position, target.bodyPoint("center", new Vector3()).toArray()));
        check("impact clock/" + stage, a.start === event.tick);
        if (target) checkImpactCenter(fx.instances.get(a.key).actor, target.bodyPoint("center", new Vector3()));
      }
      if (group === "jayce" && stage.startsWith("swap_")) {
        const actor = fx.instances.get(a.key).actor;
        if ([...actor.overlays.values()].some(v => v.meshes.some(m => m.visible)))
          trace(stage + "/avatar", tick, a.position, a.scale, a.start, composites);
      }
      if (a.key.startsWith("skill-hit/") && a.system !== "jayce/field_hit") {
        const event = registered.get(Number(a.key.split("/")[1]));
        check(
          "target-hit/" + stage,
          event &&
            event.tick === a.start &&
            almost(
              a.position,
              world(event.fact.data.position, f, a.position[1]),
            ),
        );
      }
      if (a.key.startsWith("portal-end/")) {
        const event = registered.get(Number(a.key.split("/")[1]));
        check(
          "portal-close",
          event &&
            a.start === event.tick + 30 &&
            almost(a.position, world(event.fact.data.position, f)),
        );
      }
      if (stage === "charged" && group === "heimerdinger") {
        const shot = f.shots.find((s) => s.id === Number(a.key.split("/")[1]));
        if (shot && tick - shot.born >= 1)
          check("piercing-laser", shot.empowered && !shot.target && a.start === shot.born &&
            almost(a.position, world(shot.position, f, a.position[1])));
      }
      if (a.key.startsWith("tap/")) {
        const [, caster, impact] = a.key.split("/").map(Number);
        check("short Q contact step", impact === a.start + 5);
        check("short Q shared width, spear height and forward reach",
          a.scale.every((s, i) => approach(s, [1/3, .4, 1/3][i], 1e-6)));
        if (tick >= impact) {
          const commit = [...registered.values()].find(e => e.tick === impact &&
            e.fact.kind === "skillImpact" && e.fact.data.caster === caster)?.fact.data;
          check("short Q stays at committed caster center", commit && almost(a.position, world(commit.position, f)));
          check("short Q variant", commit && stage === (commit.enhanced ? "tap_empowered" : "tap"));
          const forward = new Vector3(0, 0, 1).applyQuaternion(new Quaternion().fromArray(a.orientation));
          check("short Q direction", commit && almost(forward.toArray(),
            [sign * commit.direction.x, 0, sign * commit.direction.y]));
        }
      }
      if (group === "pantheon" && stage.startsWith("tap_hit")) {
        const event = registered.get(Number(a.key.split("/")[1]));
        const target = m.actors.get(event.fact.data.target);
        const strike = [...registered.values()].find(e => e.tick === event.tick &&
          e.fact.kind === "skillImpact" && e.fact.data.skill === "pantheon.comet-spear" &&
          e.fact.data.caster === event.fact.data.source.owner)?.fact.data;
        const dir = event.fact.data.direction;
        const trail = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().fromArray(a.orientation));
        check("short Q disperses along the committed thrust", strike && dir &&
          dir.x === strike.direction.x && dir.y === strike.direction.y &&
          almost(trail.toArray(), [sign * dir.x, 0, sign * dir.y]));
        check("short Q recipient", a.hitReceiver === event.fact.data.target && a.start === event.tick);
        if (target) {
          const center = target.bodyPoint("center", new Vector3());
          check("short Q centre", almost(a.position, center.toArray()));
          checkImpactCenter(fx.instances.get(a.key).actor, center);
        }
      }
      if (a.system === "void_gate/idle") {
        const owner = f.units.find((u) => u.kind === "void_gate");
        const bone = owner && m.actors.get(owner.id)?.socket("Buffbone_Ground");
        check("gate lifetime", !!owner && a.start === owner.readyTick);
        check(
          "gate ground bone",
          !!bone &&
            almost(a.position, bone.getWorldPosition(new Vector3()).toArray()),
        );
        const expected = art.void_gate * 40;
        check("gate scale", a.scale.every(n => approach(n, expected, 0.0001)));
      }
      if (a.system === "pillar_of_ice/pillar") {
        const item = fx.instances.get(a.key), actor = item.actor;
        const owner = f.units.find(u => u.id === item.owner);
        const radius = item.fieldRadius;
        if (owner) check("ice pillar field " + owner.visual.slowFieldRadius, approach(pillarFieldRadius(owner, tick), radius));
        const mesh = m.actors.get(item.owner)?.root.getObjectByName("IcePillar");
        check("a single pillar mesh", !!mesh && mesh.visible !== actor.drawsLayer("ice_pillar"));
        check("all enabled PlagueBlock layers", actor.track.layers.length === 11);
        for (const [index, batch] of actor.batches) {
          const layer = actor.track.layers[index].name;
          if (layer === "ice_pillar")
            check(
              "ice pillar body scale",
              approach(batch.mesh.scale.x * a.scale[0], 0.36),
            );
          if (layer === "ice_cracks")
            check(
              "ice cracks radius",
              approach(batch.mesh.scale.x * a.scale[0] * 350, radius),
            );
        }
      }
      if (a.system === "gwen_tristana/rapid" && a.key.startsWith("unit/")) {
        const who = Number(a.key.split("/")[1]);
        const socket = m.actors.get(who)?.socket("Buffbone_Glb_Weapon_1");
        check(
          "rapid fire weapon",
          !!socket &&
            almost(
              a.position,
              socket.getWorldPosition(new Vector3()).toArray(),
            ),
        );
      }
      if (a.system === "fiddlesticks/channel") {
        const unit = f.units.find((u) => u.id === Number(a.key.split("/")[1]));
        check(
          "drain channel",
          unit?.visual?.drainTargets?.length > 0 &&
            almost(a.position, world(unit, f)),
        );
      }
      const path = paths.find(
        (p) =>
          a.key.startsWith("travel/" + p.owner + "/") ||
          a.key.startsWith("burrow/" + p.owner + "/"),
      );
      if (path) {
        const age = tick - path.start;
        if (path.kind === "pantheon") {
          const stage = a.system.split("/")[1];
          const scale = 240 / 1350, launch = .8, plant = 1, dive = 1.15;
          const slam = 1.55, shock = slam + .64;
          const intervals = {
            indicator_blue: [0, shock], indicator_red: [0, shock],
            spear_flight: [launch, 4.3], spear_impact: [plant, 2.6], comet: [dive, 2.7],
            landing: [slam, 2.4], slide: [slam, 2.5], damage: [slam, 2.7], aftershock: [shock, 2.1],
          };
          const [start, duration] = intervals[stage], t = age / 20 - start;
          check("phase/" + stage, t >= 0 && t < duration && Math.abs(a.start - path.start - start * 20) < 1e-6);
          const dir = (path.team === "Blue" ? -1 : 1) * sign, end = world(path.path[0], f);
          const at = (behind, height = 0) => [end[0], height, end[2] - behind * dir];
          if (stage.startsWith("indicator_")) {
            const ally = Number(path.team === "Red") === seat;
            check("indicator follows viewer", stage === (ally ? "indicator_blue" : "indicator_red"));
            check("warning age at deployment", approach(a.sampleAge, t, 1e-6));
            check("stationary indicator at first impact", almost(a.position, at(240)));
            const actor = fx.instances.get(a.key).actor;
            if ([1, 6, 14, 22, 32].includes(age)) {
              const visible = [...actor.batches.values()].filter(b => b.mesh.visible).map(b => b.mesh.name);
              const base = ally ? ["UnderFill1", "base dark", "Ring_A", "Waves_A"] : ["UnderFill", "base", "team_indicator_red"];
              const delays = ally ? { GroundLines4: 5, GroundLines3: 20, "Energy Push": 30 } :
                { GroundLines: 20, GroundLines1: 20, Energy: 30 };
              check("warning base", base.every(n => visible.includes(n)));
              for (const [name, delay] of Object.entries(delays))
                check("warning delay/" + name, visible.includes(name) === (age > delay));
            }
            if (age === 34) {
              const layers = [...actor.batches.values()].filter(b => b.mesh.visible);
              check("complete native warning", layers.length === (ally ? 7 : 6));
              for (const batch of layers) {
                const marker = ["Ring_A", "Waves_A", "team_indicator_red"].includes(batch.mesh.name);
                const point = new Vector3().fromArray(batch.data.array, 1)
                  .multiply(actor.root.scale).applyQuaternion(actor.root.quaternion).add(actor.root.position);
                check("warning layer " + batch.mesh.name, almost(point.toArray(), marker ? end : at(240 - 775 * scale, 10 * scale)));
              }
            }
          }
          if (stage === "spear_flight" || stage === "comet") {
            const spear = stage === "spear_flight", range = spear ? 3350 : 2000;
            const seconds = range / (spear ? 14000 : 5000), remaining = Math.max(0, 1 - t / (spear ? .2 : seconds));
            const arc = (spear ? 25 : 50) * seconds ** 2 * remaining * (1 - remaining);
            check(stage + " trajectory", almost(a.position, at((spear ? 0 : 240) + range * scale * remaining,
              scale * ((spear ? 0 : 50) + .24 * range * remaining + arc))));
            check(stage + " follows velocity", almost(
              new Vector3(0, 1, 0).applyQuaternion(new Quaternion().fromArray(a.orientation)).toArray(),
              new Vector3(0, -.24, dir).normalize().toArray()));
            const release = spear ? .2 : .4;
            check(stage + " release", t + 1e-9 >= release ? approach(a.cutoff, release, 1e-6) : a.cutoff === undefined);
          }
          if (stage === "spear_impact") check("impact stays on spear mark", almost(a.position, end));
          if (stage === "aftershock") {
            const axis = new Vector3(-1, 0, 0).applyQuaternion(new Quaternion().fromArray(a.orientation));
            check("shock inherits the original -450 offset", axis.z * dir > .98 &&
              almost(a.position, new Vector3().fromArray(end).addScaledVector(axis, -80).toArray()));
          }
          if (stage === "slide" || stage === "damage") {
            const u = t >= .633 ? 1 : Math.min(1, (3400 - 2000 * t) * t / 1350);
            const height = scale * 50 * (1350 / (3400 - 4000 * t + 1e-5)) ** 2 * u * (1 - u);
            check(stage + " trajectory", almost(a.position, at(240 * (1 - u), height)));
          }
          if (stage === "landing") check("landing", almost(a.position, at(240)));
        }
        if (
          path.kind === "sacrifice" &&
          tick < path.impact &&
          stage === "trail"
        ) {
          const body = m.actors.get(path.owner),
            joint = body?.socket("Buffbone_Glb_Channel_Loc");
          check(
            "leap socket",
            joint &&
              almost(
                a.position,
                joint.getWorldPosition(new Vector3()).toArray(),
              ),
          );
          check(
            "leap animation",
            body.playing().clip === body.profile.attacks[0].clip,
          );
        }
        if (path.kind === "reksai" && a.system === "reksai/travel") {
          const point = a.position,
            points = path.path.map((p) => world(p, f));
          const dist = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
          check(
            "burrow waypoints",
            points.some(
              (b, i) =>
                i > 0 &&
                Math.abs(
                  dist(point, b) +
                    dist(point, points[i - 1]) -
                    dist(b, points[i - 1]),
                ) < 0.05,
            ),
          );
        }
        if (path.kind === "hook") {
          check(
            "hook-window/" + a.system,
            a.system.endsWith("qcas") ||
              ((a.system.endsWith("qmis")
                ? tick < path.impact
                : tick >= path.impact) &&
                tick < path.end),
          );
          const hand = m.actors
            .get(path.owner)
            ?.socket("R_hand")
            ?.getWorldPosition(new Vector3());
          if (a.system.endsWith("qcas"))
            check("hook-hand", hand && almost(a.position, hand.toArray()));
          else {
            const item = fx.instances.get(a.key);
            check(
              "cable-start",
              hand &&
                item.cableStart &&
                almost(
                  item.cableStart
                    .clone()
                    .multiplyScalar(art.blitzcrank * 40)
                    .applyQuaternion(item.rotation)
                    .add(item.position)
                    .toArray(),
                  hand.toArray(),
                ),
            );
          }
        }
      }
      if (a.key.startsWith("rewind/")) {
        const u = f.units.find((u) => u.kind === "ekko"),
          actor = m.actors.get(u.id),
          kind = a.system.split("/")[1];
        const at = (t) => past.get(Math.max(1, Math.floor(t)));
        if (kind.startsWith("r-RewindPose")) {
          const n = Number(kind.at(-1)),
            pos = at(u.castStart - (80 * n) / 6);
          check(
            "pose-time/" + n,
            approach(a.start, u.castStart + 5 + ((n - 1) * 10) / 6),
          );
          if (pos) check("pose-anchor/" + n, almost(a.position, pos));
        }
        if (kind.startsWith("r-TrailEnd") && tick > 80)
          check("ghost-4s", almost(a.position, at(tick - 80)));
        if (kind === "r-TimeDevice_Active")
          check(
            "device-bone",
            almost(
              a.position,
              actor
                .socket("Weapon_Back_Base")
                .getWorldPosition(new Vector3())
                .toArray(),
            ),
          );
      }
      if (
        a.system.startsWith("jayce/ready") ||
        a.system.startsWith("jayce/stance") || a.system === "jayce/w_ready2"
      ) {
        const [_, unit, hero, stage, bone] = a.key.split("/");
        const joint = m.actors.get(Number(unit))?.socket(bone);
        check(
          "socket/" + stage + "/" + bone,
          joint &&
            almost(a.position, joint.getWorldPosition(new Vector3()).toArray()),
        );
      }
    }
    for (const [, owner] of fx.rocks.owners) {
      const active = [...owner.shards.values()].filter((s) => s.body.visible);
      if (active.length) {
        check(
          "rock skeleton age",
          active.every((s) => s.mixer.time >= 0 && s.mixer.time <= 2.1),
        );
        trace(
          "rock_shards",
          tick,
          owner.root.position.toArray(),
          owner.root.scale.toArray(),
          tick,
          composites,
        );
      }
    }
    for (const p of paths.filter(p => p.kind === "pantheon" && tick >= p.start && tick < p.end)) {
      const owner = p.owner, age = tick - p.start;
      const spear = stage => fx.instances.get("travel/" + owner + "/" + p.start + "/pantheon/spear_" + stage)?.actor;
      const visible = (stage, layer) => spear(stage)?.root.children.some(mesh => mesh.visible && mesh.name === layer);
      check("single flying spear", !!visible("flight", "spear") === (age >= 16 && age < 20));
      for (const layer of ["spear1", "spear2"])
        check("planted spear/" + layer, !!visible("impact", layer) === (age >= 20 && age < 45));
      if (age === 20) check("impact flash on contact", visible("impact", "Hit") && visible("impact", "Hit3"));
      if (age === 18 || age === 19) check("moving spear ribbons", visible("flight", "Pantheon"));
      const arrival = key => fx.instances.get("travel/" + owner + "/" + p.start + "/pantheon/" + key)?.actor;
      if (age === 20 || age === 22) {
        const actor = spear("flight");
        const scale = 240 / 1350;
        const end = world(p.path[0], f);
        const dir = (p.team === "Blue" ? -1 : 1) * sign;
        const axis = new Vector3(0, -.24, dir).normalize();
        for (const [name, offset, tile] of [
          ["Pantheon", 40, 700], ["Pantheon1", 20, 1200], ["Pantheon2", 20, 1200], ["Pantheon4", 40, 700],
        ]) {
          const mesh = actor.root.children.find(m => m.visible && m.name === name);
          check("flying ribbons retained/" + name, !!mesh);
          if (!mesh) continue;
          const { position, p2, uv } = mesh.geometry.attributes;
          const tip = new Vector3().fromBufferAttribute(position, 0)
            .lerp(new Vector3().fromBufferAttribute(position, 1), .5);
          const expected = new Vector3(...end).addScaledVector(axis, offset * scale);
          check("scaled spear ribbon endpoint/" + name, actor.root.localToWorld(tip).distanceTo(expected) < .01);
          check("transparent terminal pair/" + name, p2.getZ(0) === 0 && p2.getZ(1) === 0);
          check("spear UV keeps native arc length/" + name, approach(uv.getX(0) * tile, Math.hypot(3350, 804)));
        }
      }
      if (age >= 45 && age <= 75) {
        const body = m.actors.get(owner);
        check("deployment uses Pantheon body", body?.profile.asset === "pantheon");
        check("deployment grants no full-stack glow", !fx.trace().some(effect => effect.system === "pantheon/enraged"));
      }
      if (age < 16) check("warning alone before launch",
        ["spear_flight", "spear_impact", "comet", "landing", "slide", "damage", "aftershock"].every(stage => !arrival(stage)));
      const own = Number(p.team === "Red") === seat;
      check("only one warning, removed with slide",
        !!arrival("indicator_blue")?.drawn === (own && age <= 43) &&
        !!arrival("indicator_red")?.drawn === (!own && age <= 43));
      for (const [stage, layer, expected] of [
        ["comet", "Temp_Mesh4", age >= 23 && age < 31],
        ["slide", "PantheonSllide", age >= 31 && age <= 43],
      ]) {
        const actor = arrival(stage);
        const mesh = actor?.root.children.find(m => m.name === layer && m.visible);
        check("silhouette-lifetime/" + stage, !!mesh === expected);
        if (mesh) {
          const clip = stage === "comet" ? "pantheon_spell4_fly" : "pantheon_spell4_slide";
          check("animated " + clip, actor.track.shapes[actor.track.layers.findIndex(l => l.name === layer)]
            .userData.poseTimes.length > 1);
          trace(clip, tick, actor.root.position.toArray(), actor.root.scale.toArray(), p.start, composites);
        }
      }
      if (age >= 31 && age <= 43) {
        const slide = arrival("slide").root, wave = arrival("damage").root;
        check("comet and wave share altitude and pitch", slide.position.equals(wave.position) &&
          slide.quaternion.equals(wave.quaternion));
        const crest = wave.children.find(m => m.name === "Temp_Mesh1" && m.visible);
        check("unshifted wave mesh", crest && approach(crest.position.y, 0) && approach(wave.scale.x, 80 / 450, 1e-6));
      }
      for (const e of f.cues ?? []) {
        if (e.fact.kind !== "actionPhase" || e.fact.data.phase !== "deploy:hit" ||
            e.fact.data.source.owner !== owner) continue;
        check("sweep damage has no per-target particle", !fx.instances.has("phase/" + e.seq) &&
          ![...fx.instances.values()].some(i => i.name.startsWith("pantheon/") && i.hitReceiver === e.fact.data.target));
      }
      if (age === 43 || age === 44) {
        const crest = arrival("damage")?.root.children.some(m => m.visible && m.name === "Temp_Mesh1");
        check("wave hands off once to shock", !!crest === (age === 43) &&
          !!arrival("aftershock")?.drawn === (age === 44));
      }
      if (age === 48 || age === 54 || age === 60) {
        const strips = arrival("slide").root.children.filter(m => m.visible && m.name.startsWith("MakerTrench"));
        check("glow expires before dark trenches", strips.length === (age === 48 ? 4 : 2));
        for (const name of ["MakerTrench1", "MakerTrench4"]) {
          const g = strips.find(m => m.name === name).geometry;
          // Points are submitted newest first. The texture dissolves by point
          // age, so the landing end recedes while the spear end is still dark.
          const drive = g.attributes.p9;
          const firstBorn = g.drawRange.count / 3 + 1;
          check(name + " erosion by birth time", drive.getY(0) === 0 &&
            (age === 48 ? drive.getY(firstBorn) === 0 :
              age === 54 ? drive.getY(firstBorn) > .5 && drive.getY(firstBorn) < .75 :
                drive.getY(firstBorn) > 1.4));
        }
      }
      if (age < 45) check("arrival hides troop", !m.actors.has(owner));
    }
    if (id === "pantheon" && tick <= 102) {
      if (tick >= 45) {
        check("no duplicate spear during pickup", ![...fx.instances.values()].some(item => item.name === "pantheon/spear_impact" &&
            item.actor?.root.children.some(m => m.visible && ["spear1", "spear2"].includes(m.name))));
      }
      if (tick === 102)
        check("spear tail released", ![...fx.instances.values()].some(i => i.name.startsWith("pantheon/spear_")));
      const state = arrivalState(tick, true);
      if ([1, 5, 14, 15, 16, 18, 19, 20, 22, 23, 30, 31, 32, 38, 42, 43, 44, 45, 48, 50, 51, 54, 60, 69, 74, 75, 78, 101, 102].includes(tick)) arrivalSeeks.set(tick, [f, state]);
    }
    if (id === "pantheon" && [1, 6, 14, 15, 16, 18, 19, 20, 22, 23, 28, 30, 31, 32, 34, 37, 42, 43, 44, 45, 48, 51, 54, 60, 66, 75, 78, 132].includes(tick))
      capture(String(tick));
    if (id === "ekko" && [96, 106, 111, 115].includes(tick))
      capture(String(tick));
    if (
      [
        "pix",
        "voidfish_ranged",
        "shurima_guard",
        "twisted_fate",
        "twitch",
        "malzahar",
      ].includes(id) &&
      [60, 65, 108].includes(tick)
    )
      capture(String(tick));
  }
  if (baronScenario) {
    if (id !== "siege_minion") check("Enhanced single-target impact was drawn", !!pictures.baronHit);
    check("Enemy Zap still draws on empowered minions", !!tracks["lightning_spells/stormsurge"]);
    for (const [shot, sample] of minionShots) {
      if (!sample.inFlight) continue;
      const tick = sample.born + 2;
      const frame = frames.find(f => f.tick === tick);
      m.reset(frame.presentation.cursor);
      m.render({...frame, cues: []}, tick);
      const item = fx.instances.get("shot/" + shot);
      check("Seeking restores missile size after release", approach(item?.dimensions?.scale, sample.flightScale, .00001));
      sample.seekMuzzleError = item?.muzzle?.distanceTo(new Vector3(...sample.socket));
      sample.seekPositionError = item?.position.distanceTo(new Vector3(...sample.inFlight));
      check("Seeking restores the release socket and flight position", !!item?.muzzle &&
        almost(item.muzzle.toArray(), sample.socket) && almost(item.position.toArray(), sample.inFlight));
      const fired = frames.find(f => f.tick === sample.born).cues
        .find(e => e.fact.kind === "fired" && e.fact.data[2] === shot);
      m.reset(fired.seq - 1);
      const moved = frame.units.map(u => u.id === fired.fact.data[0]
        ? {...u, x: u.x + 32, facing: {x: 1, y: 0}} : u);
      m.render({...frame, units: moved, cues: [fired]}, tick);
      const delayed = fx.instances.get("shot/" + shot);
      check("A delayed release cue keeps the muzzle at the original pose", !!delayed?.muzzle &&
        almost(delayed.muzzle.toArray(), sample.socket));
    }
    for (const tick of [65, 170, 45, 65, 87, 88, 87]) {
      const frame = frames.find(f => f.tick === tick);
      m.reset(frame.presentation.cursor);
      m.render({...frame, cues: []}, tick);
      const soldier = frame.units.find(u => u.kind === id && u.equippedSkill);
      if (soldier) {
        if (tick === 170) check("Seeking past the old Baron timeout preserves its start", soldier.visual?.skillBuffStart === 55);
        checkBaronAttachment(soldier, true, tick);
      }
    }
    if (id === "siege_minion") {
      const f = frames.find(v => v.tick === 87);
      const shooter = f.units.find(u => u.kind === id && u.equippedSkill);
      const cancel = {...shooter, attack: null, activity: "Idle"};
      m.render({...f, units: f.units.map(u => u === shooter ? cancel : u), cues: []}, 87.25);
      checkBaronAttachment(cancel, true, 87.25);
      check("Interrupted windup creates no projectile or muzzle cue",
        ![...fx.instances].some(([k,v]) => v.owner === shooter.id && (v.shot || k.startsWith("muzzle/"))));
    }
  }
  if (id === "kayn_assassin" || id === "kayn_slayer") {
    const prefix = id === "kayn_assassin" ? "kayn/assassin_" : "kayn/";
    const phase = [...registered.values()].find(e => e.fact.kind === "actionPhase" &&
      e.fact.data.source.kind === id && e.fact.data.phase === "active:spin");
    check("dash reaches its native circular slash against a structure", !!tracks[prefix + "dash"] && !!phase &&
      tracks[prefix + "sweep"]?.start === phase.tick && tracks[prefix + "sweep"].first >= phase.tick);
  }
  for (const [tick, [f, continuous]] of arrivalSeeks) {
    m.reset(f.presentation.cursor);
    m.render({ ...f, cues: [] }, tick);
    check("arrival replay restores layers, poses, trail points and UVs at T" + tick,
      arrivalState(tick, false) === continuous);
  }
  if (id === "malphite" && detachedFrames.size) {
    // A seek initializes from one public snapshot with its event cursor advanced.
    for (const [tick, continuous] of [...detachedFrames].filter((_, i) => i % 3 === 0)) {
      const f = frames.find(source => source.tick === tick);
      m.reset(f.presentation.cursor);
      m.render({ ...f, cues: [] }, tick);
      const seek = detachedState();
      check("seek reconstructs every detached E at the same world pose and age", seek.length === continuous.length &&
        seek.every((v, i) => v.key === continuous[i].key && v.drawn === continuous[i].drawn &&
          approach(v.age, continuous[i].age) && approach(v.start, continuous[i].start) &&
          almost(v.position, continuous[i].position) && almost(v.rotation, continuous[i].rotation)));
    }
  }
  if (attacks && id === "malphite") {
    check("moving E fist leaves a fixed effect", checks.has("source bone moves away after detachment"));
    check("seek includes the visible E tail", checks.has("E tail draws after the cast ends"));
  }
  for (const { f, owner, head, contact, scale, key, at, rotation, drawn } of leapSeeks) {
    // During a leap the body must also work without the departed unit's motion.
    m.reset(f.presentation.cursor, contact ? undefined : f.presentation.motion);
    m.render({ ...f, cues: [] }, f.tick);
    const body = m.actors.get(owner);
    if (head) check("seek keeps the remaining hit reaction",
      body?.socket("Head").getWorldPosition(new Vector3()).distanceTo(head) < .01);
    if (contact) check("cold jump restores the original scale and channel joint",
      body?.root.scale.x === scale && body.socket("Buffbone_Glb_Channel_Loc").getWorldPosition(new Vector3()).distanceTo(contact) < .01);
    if (key) {
      const burst = fx.instances.get(key);
      check("seek restores the burst without a second body", !body && drawn > 0 && burst?.actor.drawn === drawn &&
        burst.position.distanceTo(at) < .01 && burst.rotation.angleTo(rotation) < .001 && burst.actor.root.scale.x === scale);
    }
  }
  for (const [stage, {f, key, start, position, rotation, drawn, vertices}] of effectSeeks) {
    m.reset(f.presentation.cursor, f.presentation.motion);
    m.render({...f, cues: []}, f.tick);
    const restored = fx.instances.get(key);
    check("silent seek " + stage, restored?.start === start &&
      restored.position.distanceTo(position) < .02 && restored.rotation.angleTo(rotation) < .001 && restored.actor?.drawn === drawn);
    if (stage === "void_gate/death")
      check("seeking gate death cannot revive the spit", ![...fx.instances.values()].some(e => e.name === "void_gate/spit"));
    if (stage === "soul_tentacle/avatar" || stage === "soul_tentacle/avatar death") {
      const actor = m.actors.get(restored.owner);
      check("rebuild transparent host " + stage, actor.skinMeshes().every(mesh => !mesh.layers.isEnabled(0)));
      const quality = fx.quality;
      fx.quality = "off";
      m.render({...f, cues: []}, f.tick);
      check("visible model with effects off " + stage, actor.skinMeshes().every(mesh => mesh.layers.isEnabled(0)));
      fx.quality = quality;
    }
    if (vertices) {
      const replay = movementVertices(restored);
      check((restored?.walk || stage === "void_spawn/trail" ? "same wake vertices and texture coordinates " : "same detached particles ") + stage, replay?.length === vertices.length &&
        vertices.every((v, i) => Math.abs(replay[i] - v) < .001));
      if (restored?.name === "fiddlesticks/hand_sparks" || restored?.name === "fiddlesticks/drain_target" ||
          restored?.name === "fiddlesticks/awaken") {
        // First paint is 4ms past the tick, with two more display samples
        // before the next tick. All three must agree on earlier births.
        const steps = frames.filter(v => v.tick >= f.tick - 5 && v.tick <= f.tick);
        m.reset(steps[0].presentation.cursor, steps[0].presentation.motion);
        for (let i = 1; i < steps.length; i++) {
          const clock = new BattleClock();
          clock.push(steps[i - 1], 0);
          clock.push(steps[i], 50);
          for (const ms of [104, 104 + 50 / 3, 104 + 100 / 3]) {
            const { frame, tick } = clock.sample(ms);
            m.render(frame, tick);
          }
        }
        m.render(f, f.tick);
        const points = movementVertices(fx.instances.get(key));
        check("interpolated births " + stage, points?.length === vertices.length &&
          vertices.every((v, i) => Math.abs(points[i] - v) < .001));
      }
    }
    if (vertices || stage === "soul_tentacle/avatar death" || stage === "soul_tentacle/base_active death") {
      for (const lag of [1,3,5]) {
        const [prev, ...deltas] = frames.filter(v => v.tick >= f.tick - lag && v.tick <= f.tick);
        if (deltas.length !== lag) continue;
        const stream = new FrameStream();
        let after = prev.presentation.cursor, frame;
        stream.read({...prev, presentation:{...prev.presentation, baseline:true, after, events:[]}});
        for (const next of deltas) {
          const cursor = next.presentation.cursor;
          ({frame} = stream.read({...next, presentation:{after,cursor,events:next.cues}}));
          after = cursor;
        }
        m.reset(baselineCursor(frame), frame.presentation.motion);
        m.render(frame, f.tick);
        const batched = fx.instances.get(key);
        const replay = movementVertices(batched);
        check(lag + " deltas before first paint " + stage, batched?.start === start && batched?.actor?.drawn === drawn &&
          (!vertices || (vertices.length === replay?.length && vertices.every((v,i) => Math.abs(replay[i] - v) < .001))));
      }
    }
  }
  for (const {f, u, marker, at, rotation} of entranceMarkers) {
    m.reset(f.presentation.cursor, f.presentation.motion);
    m.render({...f, cues: []}, marker);
    const overhead = m.actors.get(u.id)?.socket("C_Buffbone_Glb_Overhead_Loc");
    check("spawn dust starts at the overhead joint", overhead &&
      overhead.getWorldPosition(new Vector3()).distanceTo(at) < .01 &&
      overhead.getWorldQuaternion(new Quaternion()).angleTo(rotation) < .001);
    // The system pivot alone cannot tell whether the actual dust is under the feet.
    for (const [frame, layers] of [[21, ["Basic1", "GroundDust1"]], [29, ["GroundDust2"]]]) {
      const time = u.deployStart + frame / 34 * (u.readyTick - u.deployStart);
      const sample = frames.find(v => v.tick === Math.ceil(time));
      if (!sample) continue;
      m.reset(sample.presentation.cursor, sample.presentation.motion);
      m.render({...sample, cues: []}, time);
      const ground = m.actors.get(u.id)?.socket("Buffbone_Glb_Ground_Loc")?.getWorldPosition(new Vector3());
      const dust = fx.instances.get("spawn-splat/" + u.id)?.actor;
      for (const layer of layers) {
        const batch = dust?.batches.get(dust.track.layers.findIndex(l => l.name === layer));
        const centre = batch?.mesh.visible && batch.mesh.localToWorld(new Vector3().fromArray(batch.data.array, 1));
        check("spawn contact " + layer, ground && centre && centre.y > 0 && centre.y < 2 &&
          Math.hypot(ground.x - centre.x, ground.z - centre.z) < .01);
      }
    }
  }
  for (const {f, key, at, start, stop} of splatSeeks) {
    m.reset(f.presentation.cursor);
    m.render({...f, cues: []}, f.tick);
    const splat = fx.instances.get(key);
    check("seek rebuilds detached spawn dust at its original position and age",
      !!splat && almost(at, splat.position.toArray()) && start === splat.start && stop === splat.stop);
  }
  for (const {f, key, at, q, age} of deathSeeks) {
    m.reset(f.presentation.cursor);
    m.render({...f, cues: []}, f.tick);
    const part = fx.instances.get(key);
    if (!part || !almost(at, part.position.toArray()) || !almost(q, part.rotation.toArray()) || !approach(age, part.sampleAge))
      errors.add(JSON.stringify({tick:f.tick, at, q, age, atSeek:part?.position, rotation:part?.rotation, now:part?.sampleAge}));
    check("death particle keeps its source socket and age on direct seek",
      !!part && almost(at, part.position.toArray()) && almost(q, part.rotation.toArray()) && approach(age, part.sampleAge));
  }
  for (const [f, expected] of apexSeeks) {
    m.reset(f.presentation.cursor);
    m.render({ ...f, cues: [] }, f.tick);
    const actual = apexDraw();
    check("shell, splash, laser and collapse births survive a seek at " + f.tick,
      actual.length === expected.length && actual.every(([key, ...row], i) => {
        const [id, ...sample] = expected[i];
        return key === id && row.length === sample.length && almost(row, sample);
      }));
  }
  for (const { f, key, age, count } of muzzleSeeks) {
    m.reset(f.presentation.cursor);
    m.render({...f, cues: []}, f.tick);
    const cast = fx.instances.get(key);
    check("seek restores the same flash on release", cast?.actor?.drawn === count &&
      approach(cast.sampleAge, age, 1e-6) && approach(age, (12.775 - 8) / 30, 1e-6));
  }
  if (sawScatter) check("scatter visible during travel", !!scatterSeek);
  if (scatterSeek) {
    const f = scatterSeek;
    m.reset(f.presentation.cursor);
    m.render({...f, cues: []}, f.tick);
    for (const p of f.effectPaths.filter(p => p.kind === "scatter")) {
      const item = fx.instances.get("scatter/" + p.owner);
      const seg = scatterSegments.get(p.owner);
      check("six tracer midpoints survive a silent seek", item?.actor?.drawn && seg &&
        almost(item.position.toArray(), seg.from.clone().lerp(seg.to, .5).toArray()));
    }
  }
  for (const sample of missileSeeks) {
    m.reset(sample.f.presentation.cursor);
    m.render({...sample.f, cues: []}, sample.f.tick);
    const shot = fx.instances.get("shot/" + sample.id);
    check(id === "thorn_spitter" ? "seek recovers the thorn weapon" : "seek recovers the actual Rocket at the release frame",
      shot?.muzzle && sample.origin.distanceTo(shot.muzzle) < .02);
    if (!shot) continue;
    const measure = missileSeekError[sample.target] ??= {head: 0, samples: 0};
    measure.samples++;
    measure.head = Math.max(measure.head, sample.head.distanceTo(shot.position));
    check("seek recovers the homing missile position", measure.head < .02);
  }
  if (roster && id === "mirror") check("mirror releases the copied spell twice", castIds.size === 2);
  if ((id === "scuttle_crab" || id === "void_scuttle_crab") && Object.entries(tracks).some(([name, track]) =>
    /^scuttle_crab\/(shrine_|void_z_visionring_)/.test(name) && track.last - track.first >= 40))
    check("shrine sparkles occupy distinct positions", shrinePositions.size >= 2);
  if (roster && id === "heal") {
    check("Redemption has an in-range recipient", healRecipients.size > 0);
    check("only overheal marks an unwounded recipient", (shieldsOnly > 0) === url.endsWith("--0.jsonl"));
  }
  if (ranged && summon.replacement) {
    for (const tick of [summon.birth + 6, 70, summon.birth + 16, 120]) {
      const f = frames.find(frame => frame.tick === tick);
      m.reset(f.presentation.cursor);
      m.render({ ...f, cues: [] }, tick);
      checkLights(f);
      if (tick < summon.birth) continue;
      const child = m.actors.get(summon.replacement);
      const effects = [...fx.instances.values()].filter(e => e.owner === summon.replacement);
      const hidden = tick - summon.birth < .72 * 20;
      check("Seeking restores the egg or visible fish without the old status", child?.root.visible === !hidden &&
        effects.some(e => e.name === (hidden ? "voidfish_ranged/spawn" : "voidfish_ranged/idle_teeth") &&
          e.start === summon.birth && e.actor?.drawn));
    }
  }
  if (!roster && id === "jayce") {
    for (const tick of [346, 407, 300, 346]) {
      const f = frames.find(frame => frame.tick === tick);
      m.reset(f.presentation.cursor);
      m.render({ ...f, cues: [] }, tick);
      const live = [...fx.instances.values()];
      const count = name => live.filter(fx => fx.name === "jayce/" + name);
      const overlap = tick === 346;
      const u = f.units.find(u => u.kind === "jayce");
      const stance = live.filter(item => item.name.startsWith("jayce/stance_"));
      check("seek restores current stance", count(u.alternateForm ? "stance_m" : "stance_r").length === 1 &&
        count(u.alternateForm ? "stance_r" : "stance_m").length === 0 && count("stance_hammer").length === Number(!u.alternateForm));
      if (u.visual?.weaponStanceStart !== undefined)
        check("seek retains stance emission phase", stance.every(item => item.start === u.visual.weaponStanceStart));
      check("seek restores field phase", count("field").length === Number(overlap) &&
        (!overlap || count("field")[0].start === 310));
      check("seek restores both vent phases", count("w_ready2").length === (overlap ? 2 : 0) &&
        count("w_ready2").every(v => v.start === 340));
      check("seek restores swap without replaying hits", count("swap_r").length === Number(overlap) &&
        count("swap_r").every(v => v.start === 340) &&
        !live.some(v => v.name.startsWith("jayce/first_hit") || v.name === "jayce/field_hit"));
    }
  }
  return {
    ...tombstone.report(),
    ...(summon && { summon: { ...summon, ids: [...summon.ids] } }),
    ...(swingMeshes && { swingMeshes }),
    ...(id.startsWith("voidfish") && { teeth, regeneration }),
    ...(rageSwings.length && { rageSwings }),
    ...(sequenceCuts.length && { sequenceCuts }),
    ...(chargeFrames.length && {chargeFrames}),
    ...(minionShots.size && {minionShots: [...minionShots.values()]}),
    ...(baronScenario && {baronLayers: Object.fromEntries([...baronLayers].map(([name, layers]) => [name, [...layers]])),
      baronSizing, bodyScales, ...(baronSocket.samples && {baronSocket})}),
    ...(shrinePositions.size && { shrineSamplePositions: shrinePositions.size }),
    ...(missileSeeks.length && {missileSeekError}),
    ...(arrivalSeeks.size && {arrivalLayers}),
    motionEdges: [...motionEdges.values()],
    tracks,
    composites,
    checks: [...checks],
    errors: [...errors],
    pictures,
  };
};
