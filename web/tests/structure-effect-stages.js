import { Vector3 } from "three";
import { BattleModels, ModelResources } from "../src/battle-models";
import { profileFor } from "../src/battle-motion";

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
  "nexus/idle",
  "nexus/explosion",
  "inhibitor/explosion",
  "gold_ward/death",
]);
const captureTicks = new Map([
  [56, "turret/break_2"],
  [77, "inhibitor/explosion"],
  [83, "gold_ward/death"],
  [204, "nexus/explosion"],
]);
const seekTicks = [36, 63, 76, 83, 103, 142, 194, 216, 290, 320, 322];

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
  const faction = team ? "red" : "blue";
  const idle = "turret/" + faction + "_idle";
  const bolt = "turret/" + faction + "_bolt";
  const hit = "turret/" + faction + "_hit";
  const explosion = team ? "turret/red_explosion" : "turret/explosion";
  const expected = new Set([...systems, idle, explosion]);
  const release = frames.find(f => f.shots.some(s => s.owner === tower));
  const shot = release.shots.find(s => s.owner === tower);
  const contact = frames.flatMap(f => f.cues).find(e =>
    e.fact.kind === "projectileHit" && e.fact.data.projectile === shot.id);
  const middle = Math.floor((release.tick + contact.tick) / 2);
  const attack = {};
  captureTicks.set(118, explosion);
  captureTicks.set(6, idle);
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
      .map((u) => profileFor(u))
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
    return { effects, debris, stage: actor?.towerStage };
  }

  for (const frame of frames) {
    const sample = await draw(frame);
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
  const profile = profileFor(mine.find(u => u.id === tower));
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
  return { tracks, errors, checks, attack, resized, centers, pictures, composites: {} };
};
