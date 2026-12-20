import { Quaternion, Vector3 } from "three";
import { BattleModels, ModelResources } from "../src/models/index";
import { BattleAudio } from "../src/audio/player";
import { getMixer } from "../src/platform/mixer";
import { profileFor } from "../src/motion/index";

const canvas = document.createElement("canvas");
canvas.style.cssText = "width:600px;height:660px";
document.body.append(canvas);
const resources = new ModelResources();
const seat = Number(new URLSearchParams(location.search).get("seat"));
const battle = new BattleModels(canvas, seat, true, resources);
const systems = new Set([
  "turret/break_1",
  "turret/break_2",
  "turret/break_3",
  "gold_ward/death",
]);
const captureTicks = new Map([
  [56, "turret/break_2"],
  [83, "gold_ward/death"],
]);
const seekTicks = [20, 21, 36, 40, 63, 69, 70, 76, 83, 103, 104, 119, 142, 194, 216, 226, 264, 280, 290, 320, 322, 405, 1221];

// A finished match holds the authority tick while its death animation continues.
async function checkNexusAudio(frames, team) {
  const trace = [];
  const audio = new BattleAudio(seat, event => trace.push(event));
  try {
    await getMixer().context.resume();
    audio.prepare(frames[0]);
    for (let i = 0; i < 1200 && audio.preparing; i++) await new Promise(r => setTimeout(r, 5));
    const draw = (frame, shown = frame.tick, visual = shown) =>
      audio.render(frame, shown, 1, true, frame.presentation.cursor, visual);
    draw(frames[0]);
    draw(frames[0]);
    draw(frames[0]);
    const opening = trace.filter(e => e.action === "layerStart" && e.sound?.phase === "spawn");
    if (opening.length !== 2 || new Set(opening.map(e => e.sound.owner)).size !== 2 ||
        opening.some(e => e.offset !== 0)) throw Error("Nexus opening audio missing or duplicated");
    audio.reset(frames[80].presentation.cursor);
    draw(frames[80]);
    const resumed = trace.filter(e => e.action === "layerStart" && e.sound?.phase === "spawn" && e.offset === 4);
    if (resumed.length !== 2) throw Error("Nexus opening audio restarted after seek");
    draw(frames[119]);
    const terminal = { ...frames[120], result: { winner: 1 - team } };
    for (let tick = 120; tick <= 280; tick++) draw(terminal, 120, tick);
    const pieces = trace.filter(e => e.action === "layerStart" && e.sound?.phase === "fragment:trail");
    const events = trace.filter(e => e.action === "terminal" && e.sound?.phase === "death");
    if (events.length !== 1 || pieces.length !== 5 || pieces.some(e => e.sound.team !== team ||
        e.shown < e.tick || e.shown - e.tick >= 1)) throw Error("Terminal nexus audio lost its animation clock");
    return { openingClips: opening.map(e => e.clip), seekOffsets: resumed.map(e => e.offset),
      terminalDeath: events[0].sound.team, fragmentStarts: pieces.map(e => [e.tick, e.shown, e.clip]) };
  } finally {
    audio.dispose();
  }
}

window.replay = async (url) => {
  const frames = (await (await fetch(url)).text())
    .trim()
    .split("\n")
    .map(JSON.parse);
  const team = Number(url.match(/-(\d)\.jsonl$/)[1]);
  const initial = frames[0].units;
  const mine = initial.filter((u) => u.team === team);
  const tower = mine.find((u) => u.kind === "princess_tower").id;
  const nexus = mine.find((u) => u.kind === "nexus").id;
  const gate = mine.find(u => u.kind === "inhibitor").id;
  const faction = team !== seat ? "red" : "blue";
  const idle = "turret/" + faction + "_idle";
  const bolt = "turret/" + faction + "_bolt";
  const hit = "turret/" + faction + "_hit";
  const explosion = team !== seat ? "turret/red_explosion" : "turret/explosion";
  const nexusIdle = team !== seat ? "nexus/red_idle" : "nexus/idle";
  const nexusDeath = team !== seat ? "nexus/red_explosion" : "nexus/explosion";
  const inhibitorDeath = team !== seat ? "inhibitor/explosion" : "inhibitor/blue_explosion";
  captureTicks.set(77, inhibitorDeath);
  const activation = team !== seat ? "inhibitor/activation" : "inhibitor/blue_activation";
  const minionBirth = team !== seat ? "minion/red_birth" : "minion/blue_birth";
  const expected = new Set([...systems, inhibitorDeath, activation, minionBirth, team !== seat ? "inhibitor/idle" : "inhibitor/blue_idle", idle, explosion, nexusIdle, nexusDeath]);
  const nexusLayers = {}, nexusPoses = {}, lateIdle = {}, trailPixels = {};
  const release = frames.find(f => f.shots.some(s => s.owner === tower));
  const shot = release.shots.find(s => s.owner === tower);
  const contact = frames.flatMap(f => f.cues).find(e =>
    e.fact.kind === "projectileHit" && e.fact.data.projectile === shot.id);
  const middle = Math.floor((release.tick + contact.tick) / 2);
  const attack = {};
  const baseScales = { models: {}, effects: {} };
  captureTicks.set(118, explosion);
  captureTicks.set(6, idle);
  for (const tick of [119, 152, 204, 222, 280]) captureTicks.set(tick, tick < 120 ? nexusIdle : nexusDeath);
  const tracks = {},
    errors = [],
    pictures = {},
    centers = {},
    checks = [];
  const sequence = new Map();
  function picture(tick, position) {
    const ndc = new Vector3(...position).project(battle.camera);
    centers[tick] = [((ndc.x + 1) * canvas.width) / 2, ((1 - ndc.y) * canvas.height) / 2];
    pictures[tick] = canvas.toDataURL().split(",")[1];
  }
  const models = new Map(
    initial
      .map((u) => profileFor(u, undefined, seat))
      .filter(Boolean)
      .map((p) => [p.asset, p]),
  );
  await resources.prepare([...models.keys()]);
  for (const p of models.values()) battle.load(p);
  await new Promise((resolve) => setTimeout(resolve, 0));
  battle.reset();
  battle.effects.prepare(frames[0], [
    "princess_tower",
    "nexus",
    "gold_ward",
    "inhibitor",
  ]);

  async function draw(frame, towerScale = 0.4) {
    battle.render(frame, frame.tick, frame.tick);
    if (battle.effects.preparing) {
      for (let i = 0; i < 1200 && battle.effects.preparing; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      battle.render(frame, frame.tick, frame.tick);
    }
    const effects = {};
    for (const [key, item] of battle.effects.instances) {
      if (!item.actor?.drawn) continue;
      const owner = Number(key.split("/")[1]);
      if (owner === tower && item.name.endsWith("explosion") && item.name.startsWith("turret/") && item.name !== explosion)
        errors.push("Wrong faction explosion at " + frame.tick);
      if (owner === nexus && item.name.startsWith("nexus/") && !expected.has(item.name))
        errors.push("Wrong nexus faction at " + frame.tick);
      if (!expected.has(item.name)) continue;
      if (item.name.startsWith("turret/") && owner !== tower) continue;
      if (item.name.startsWith("nexus/") && owner !== nexus) continue;
      if (item.name.startsWith("turret/") && Math.abs(item.actor.root.scale.x - towerScale) > 1e-6)
        errors.push("Wrong tower scale for " + item.name);
      effects[key] = {
        name: item.name,
        start: item.start,
        position: item.position.toArray(),
        rotation: item.rotation.toArray(),
        particles: item.actor.drawn,
      };
    }
    const actor = battle.actors.get(tower);
    const debris = [...(actor?.debris ?? [])]
      .filter(([, d]) => d.mesh.visible && d.start !== undefined)
      .map(([stage, d]) => [stage, d.start, d.action.time]);
    const crystal = battle.actors.get(nexus);
    const socket = crystal?.socket(frame.tick < 120 ? "crystal" : "bone_cp2");
    const nexusPose = socket && {
      clip: crystal.playing().clip, time: crystal.playing().time,
      position: socket.getWorldPosition(new Vector3()).toArray(),
      rotation: socket.getWorldQuaternion(new Quaternion()).toArray(),
    };
    const trails = crystal?.nexusTrails.root.children.filter(mesh => mesh.visible).map(mesh => mesh.name);
    const gateBone = battle.actors.get(gate)?.socket("Tower");
    const gatePose = gateBone && { point: gateBone.getWorldPosition(new Vector3()),
      rotation: gateBone.getWorldQuaternion(new Quaternion()) };
    return { effects, debris, stage: actor?.towerStage, nexusPose, trails, gatePose };
  }

  for (const frame of frames) {
    const sample = await draw(frame);
    if (frame.tick === 25) {
      for (const [id, kind, expectedModel] of [[tower, "princess_tower", .36], [nexus, "nexus", .2], [gate, "inhibitor", .26 / .0085]]) {
        const actual = battle.actors.get(id)?.root.scale.x;
        baseScales.models[kind] = actual;
        if (actual === undefined || Math.abs(actual - expectedModel) > 1e-5)
          errors.push("Wrong base model scale for " + kind);
      }
    }
    for (const item of battle.effects.instances.values()) {
      if (!item.actor?.drawn || baseScales.effects[item.name] !== undefined) continue;
      const basis = {turret: .4, nexus: .2, inhibitor: .26, minion: .4}[item.name.split("/")[0]];
      if (basis === undefined) continue;
      baseScales.effects[item.name] = item.actor.root.scale.x;
      if (Math.abs(item.actor.root.scale.x - basis) > 1e-6)
        errors.push("Wrong base particle scale for " + item.name);
    }
    const flash = (frame.effectPaths ?? []).filter(p => p.kind === "inhibitor_reinforcements" && p.owner === gate);
    if ((frame.tick < 120 && flash.length !== Number(frame.tick >= 40)) || flash.some(p => p.start !== 40 || p.impact !== 70))
      errors.push("Reinforcement flash must belong only to the skill cast at tick 40");
    if (frame.tick >= 40 && frame.tick < 72) {
      const supers = frame.units.filter(u => u.team === team && u.kind === "super_minion");
      if (supers.length !== Number(frame.tick >= 70) || supers.some(u => !(frame.effectPaths ?? [])
        .some(p => p.kind === "minion_birth" && p.owner === u.id && p.start === 70)))
        errors.push("Super minion and its birth effect must arrive together at tick 70");
    }
    if (frame.tick === 226) {
      const crystal = battle.actors.get(nexus);
      const root = crystal.nexusTrails.root;
      const gl = battle.renderer.getContext();
      const pixels = () => {
        battle.renderer.render(battle.scene, battle.camera);
        const bytes = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
        gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        return bytes;
      };
      const complete = pixels();
      picture("226-trails", crystal.root.position.toArray());
      for (const mesh of root.children) {
        mesh.visible = false;
        const without = pixels();
        mesh.visible = true;
        let changed = 0;
        for (let i = 0; i < without.length; i += 4)
          if ([0, 1, 2].some(c => Math.abs(complete[i + c] - without[i + c]) > 2)) changed++;
        trailPixels[mesh.name] = changed;
        if (!changed) errors.push("Invisible nexus ribbon " + mesh.name);
      }
      root.visible = false;
      pixels();
      picture("226-without", crystal.root.position.toArray());
      root.visible = true;
      pixels();
    }
    if (frame.tick >= 206 && frame.tick <= 265) {
      const events = [[130, "bone_cp2"], [132, "bone_cp15"], [135, "bone_cp8"], [138, "bone_cp12"], [147, "bone_cp10"]];
      const crystal = battle.actors.get(nexus);
      for (const [start, name] of events) {
        const elapsed = (frame.tick - 120) / 20 - start / 30;
        const mesh = crystal.nexusTrails.root.children.find(m => m.name === name);
        if (mesh.visible !== (elapsed > 0 && elapsed < 2.29)) errors.push("Ribbon lifetime " + name + " at " + frame.tick);
        if (elapsed <= 0 || elapsed >= .99) continue;
        const path = mesh.geometry.attributes.position;
        const t = elapsed * 100, lo = Math.floor(t);
        const point = new Vector3().fromBufferAttribute(path, 2 * lo)
          .lerp(new Vector3().fromBufferAttribute(path, 2 * (lo + 1)), t - lo);
        mesh.localToWorld(point);
        if (point.distanceTo(crystal.socket(name).getWorldPosition(new Vector3())) > .3)
          errors.push("Ribbon detached from " + name + " at " + frame.tick);
      }
    }
    if ([0, 35, 102, 103, 104, 105, 120, 200, 280, 322].includes(frame.tick)) {
      nexusPoses[frame.tick] = sample.nexusPose;
      if (frame.tick < 120) picture(frame.tick, sample.nexusPose.position);
    }
    for (const [key, item] of battle.effects.instances) {
      if (!item.name.startsWith("nexus/") || Number(key.split("/")[1]) !== nexus || !item.actor) continue;
      for (const [i, batch] of item.actor.batches) {
        if (!batch.mesh.visible) continue;
        const layer = item.name + "/" + item.actor.track.layers[i].name;
        const row = nexusLayers[layer] ??= { first: frame.tick, last: frame.tick, peak: 0 };
        row.last = frame.tick;
        row.peak = Math.max(row.peak, batch.mesh.geometry.instanceCount);
      }
    }
    if (frame.tick === 201 || frame.tick === 301) {
      const staff = [...battle.effects.instances.values()].find(item => item.name === idle)?.actor;
      if (!staff) throw Error("Missing idle on surviving " + faction + " tower");
      const reference = staff.track.createLive(staff.seed);
      reference.advanceTo(frame.tick / 20);
      const count = reference.offsets.at(-1);
      if (staff.drawn !== count || !reference.rows.subarray(0, count * staff.track.width)
        .every((value, i) => value === staff.live.rows[i]))
        errors.push("Tower idle rewound or stopped at " + frame.tick);
    }
    if ([403, 404, 405, 450].includes(frame.tick)) {
      const surviving = frame.units.find(u => u.kind === "nexus");
      const item = battle.effects.instances.get("nexus-idle/" + surviving.id);
      const actor = item.actor;
      const reference = actor.track.createLive(actor.seed);
      reference.advanceTo((frame.tick - item.start) / 20);
      const count = reference.offsets.at(-1);
      lateIdle[frame.tick] = actor.drawn;
      if (!count || count !== actor.drawn || !reference.rows.subarray(0, count * actor.track.width)
          .every((value, i) => value === actor.live.rows[i]))
        errors.push("Nexus idle rewound at " + frame.tick);
    }
    if (frame.tick === release.tick || frame.tick === middle) {
      const item = battle.effects.instances.get("shot/" + shot.id);
      const staff = battle.actors.get(tower).socket("joint2").getWorldPosition(new Vector3());
      if (item?.name !== bolt || !item.muzzle || item.muzzle.distanceTo(staff) > 0.001 ||
          Math.abs(item.actor.root.scale.x - 0.4) > 1e-6)
        errors.push("Tower projectile did not use the scaled staff at " + frame.tick);
      if (frame.tick === release.tick && item.position.distanceTo(staff) > 0.001)
        errors.push("Projectile did not start at the crystal");
      attack[frame.tick] = { system: item.name, position: item.position.toArray(), muzzle: staff.toArray(),
        scale: item.actor.root.scale.x, particles: item.actor.drawn };
    }
    if (frame.tick === contact.tick + 1) {
      const item = battle.effects.instances.get("hit/" + contact.seq);
      const center = battle.actors.get(shot.target).bodyPoint("center", new Vector3());
      if (item?.name !== hit || item.hitReceiver !== shot.target || item.position.distanceTo(center) > 0.001 ||
          Math.abs(item.actor.root.scale.x - 0.4) > 1e-6 || !item.actor.drawn)
        errors.push("Tower impact did not reach the target center");
      attack[frame.tick] = { system: item.name, position: item.position.toArray(),
        scale: item.actor.root.scale.x, particles: item.actor.drawn };
      picture(frame.tick, item.position.toArray());
    }
    if (seekTicks.includes(frame.tick)) sequence.set(frame.tick, sample);
    for (const part of Object.values(sample.effects)) {
      const stat = (tracks[part.name] ??= {
        start: part.start,
        first: frame.tick,
        last: frame.tick,
        peak: 0,
      });
      stat.last = frame.tick;
      stat.peak = Math.max(stat.peak, part.particles);
      if (captureTicks.get(frame.tick) === part.name) picture(frame.tick, part.position);
    }
  }
  const endPose = nexusPoses[103], idlePose = nexusPoses[104];
  const angle = new Quaternion().fromArray(endPose.rotation).angleTo(new Quaternion().fromArray(idlePose.rotation));
  if (angle > 3 * Math.PI / 180 || Math.abs(idlePose.time - 1 / 30) > 0.0001 ||
      new Vector3(...endPose.position).distanceTo(new Vector3(...idlePose.position)) > 0.1)
    errors.push("Nexus crystal jumped on entering Idle1_Base");
  if (nexusLayers[nexusDeath + "/shards1"]?.first !== 201 || Object.keys(nexusLayers).length !== 37)
    errors.push("Nexus destruction or crystal fragment layers missing");
  for (const system of expected)
    if (!tracks[system]) errors.push("Missing " + system);
  const inFlight = frames.find(f => f.tick === middle);
  battle.reset(inFlight.presentation.cursor);
  await draw({ ...inFlight, cues: [] });
  const restored = battle.effects.instances.get("shot/" + shot.id);
  if (!restored || restored.position.distanceTo(new Vector3(...attack[middle].position)) > 0.001)
    errors.push("Projectile moved on direct seek");
  for (const [tick, before] of sequence) {
    const frame = frames.find((f) => f.tick === tick);
    battle.reset(frame.presentation.cursor);
    const after = await draw({ ...frame, cues: [] });
    if ((tick === 20 || tick === 21) && (!before.gatePose || !after.gatePose ||
        before.gatePose.point.distanceTo(after.gatePose.point) > .001 ||
        before.gatePose.rotation.angleTo(after.gatePose.rotation) > .001))
      errors.push("Inhibitor deployment blend differs on direct seek at " + tick);
    if (String(before.trails) !== String(after.trails)) errors.push("Ribbon differs on direct seek at " + tick);
    if (!before.nexusPose || !after.nexusPose ||
        before.nexusPose.clip !== after.nexusPose.clip ||
        Math.abs(before.nexusPose.time - after.nexusPose.time) > 0.00001 ||
        new Vector3(...before.nexusPose.position).distanceTo(new Vector3(...after.nexusPose.position)) > 0.001)
      errors.push("Nexus pose differs on direct seek at " + tick);
    const keys = Object.keys(before.effects);
    const consistent =
      keys.length === Object.keys(after.effects).length &&
      keys.every((key) => {
        const first = before.effects[key],
          other = after.effects[key];
        return (
          other &&
          first.start === other.start &&
          first.particles === other.particles &&
          first.position.every(
            (v, i) => Math.abs(v - other.position[i]) < 0.001,
          ) &&
          first.rotation.every(
            (v, i) => Math.abs(v - other.rotation[i]) < 0.001,
          )
        );
      });
    const debrisMatch =
      JSON.stringify(before.debris) === JSON.stringify(after.debris) &&
      before.stage === after.stage;
    if (!consistent) errors.push("Particles differ on direct seek at " + tick);
    if (!debrisMatch)
      errors.push("Tower debris differs on direct seek at " + tick);
    if (
      tick === 320 &&
      !after.debris.some(([stage, born]) => stage === 3 && born === 94)
    )
      errors.push("Missing third break at native age 11.3 seconds");
    if (tick === 322 && (after.debris.length || after.stage !== 3))
      errors.push("Rubble should remain after fragments finish");
    checks.push({
      tick,
      particlesCompared: keys.length,
      consistent,
      debrisMatch,
      debris: after.debris,
      stage: after.stage,
    });
  }
  // Change the tower's base model scale, keeping the same host frames and target.
  const profile = profileFor(mine.find(u => u.id === tower), undefined, seat);
  const base = profile.scale;
  const resized = {};
  try {
    profile.scale *= 1.25;
    battle.reset();
    for (const tick of [middle, contact.tick, contact.tick + 1, 56, 118]) {
      await draw(frames[tick], 0.5);
      for (const [key, item] of battle.effects.instances) {
        if (!item.actor?.drawn || !item.name.startsWith("turret/")) continue;
        if (key === "shot/" + shot.id || key === "hit/" + contact.seq ||
            (expected.has(item.name) && Number(key.split("/")[1]) === tower))
          resized[item.name] = item.actor.root.scale.x;
      }
    }
    for (const system of [idle, bolt, hit, "turret/break_1", "turret/break_2", "turret/break_3", explosion])
      if (Math.abs((resized[system] ?? 0) - (system === hit ? 0.4 : 0.5)) > 1e-6)
        errors.push("Wrong response to base scale change for " + system);
  } finally {
    profile.scale = base;
  }
  const crystalProfile = profileFor(mine.find(u => u.id === nexus), undefined, seat);
  const scale = crystalProfile.scale;
  try {
    crystalProfile.scale *= 1.25;
    battle.reset();
    for (const [tick, name] of [[119, nexusIdle], [205, nexusDeath]]) {
      await draw(frames[tick]);
      const item = [...battle.effects.instances.values()].find(i => i.name === name);
      resized[name] = item?.actor?.root.scale.x;
      if (!item?.actor?.drawn || Math.abs(resized[name] - scale * 1.25) > 1e-6)
        errors.push("Nexus particles did not follow base scale at " + tick);
    }
  } finally {
    crystalProfile.scale = scale;
  }
  const nexusAudio = await checkNexusAudio(frames, team);
  return { tracks, errors, checks, attack, baseScales, resized, centers, pictures, nexusPoses, nexusLayers, lateIdle, trailPixels, nexusAudio, composites: {} };
};
