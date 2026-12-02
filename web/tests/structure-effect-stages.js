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
  "turret/explosion",
  "turret/blue_idle",
  "turret/red_idle",
  "nexus/idle",
  "nexus/explosion",
  "inhibitor/explosion",
  "gold_ward/death",
]);
const captureTicks = new Map([
  [56, "turret/break_2"],
  [77, "inhibitor/explosion"],
  [83, "gold_ward/death"],
  [118, "turret/explosion"],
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
  const tracks = {},
    errors = [],
    pictures = {},
    centers = {},
    checks = [];
  const sequence = new Map();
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

  async function draw(frame) {
    battle.render(frame, frame.tick, frame.tick);
    if (battle.effects.preparing) {
      for (let i = 0; i < 1200 && battle.effects.preparing; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      battle.render(frame, frame.tick, frame.tick);
    }
    const effects = {};
    for (const [key, item] of battle.effects.instances) {
      if (!systems.has(item.name) || !item.actor?.drawn) continue;
      const owner = Number(key.split("/")[1]);
      if (item.name.startsWith("turret/") && owner !== tower) continue;
      if (item.name.startsWith("nexus/") && owner !== nexus) continue;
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
      if (captureTicks.get(frame.tick) === part.name) {
        const ndc = new Vector3(...part.position).project(battle.camera);
        centers[frame.tick] = [
          ((ndc.x + 1) * canvas.width) / 2,
          ((1 - ndc.y) * canvas.height) / 2,
        ];
        pictures[frame.tick] = canvas.toDataURL().split(",")[1];
      }
    }
  }
  for (const system of [...systems].filter(
    (s) => s !== (team === 0 ? "turret/red_idle" : "turret/blue_idle"),
  ))
    if (!tracks[system]) errors.push("Missing " + system);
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
  return { tracks, errors, checks, centers, pictures, composites: {} };
};
