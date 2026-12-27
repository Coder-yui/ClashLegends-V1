import { Vector3 } from "three";
import { BattleModels } from "../src/models/index";
import { ParticleActor } from "../src/effects/particles/index";
import { mountScene } from "../src/workbench/mount-scene";
import { profileFor } from "../src/motion/index";
import rules from "../../content/battle_rules.json";
import maps from "../../content/maps.json";
import { checkImpactCenter } from "./impact-centers.js";

// Use the battle event consumers and the real mount loop. Record only stationary
// reference layers here: the viewer and the host intentionally use different seeds.
export async function impactMounts(kind, growth, team) {
  const profile = profileFor({ kind, team });
  const unit = { kind, id: 1, team, radius: (rules[kind]?.radius ?? 50) * growth, air: profile.air,
    structure: kind === "princess_tower" || rules[kind]?.type === "building",
    hp: 900, maxHp: 1000, controls: [], activity: "Idle", x: 360, y: 770, facing: {x: 0, y: 1}, since: 0 };
  const source = {...unit, kind: "jayce", id: 2, team: 1-team, x: 220, radius: rules.jayce.radius, air: false, structure: false};
  const frame = {map: maps[0], units: [unit, source], shots: [], spells: [], areas: [], cues: [], presentation: {cursor: 0}};
  const position = {x: unit.x, y: unit.y};
  const contacts = new Map();
  function cue(name, fact, data) {
    contacts.set(name, {seq: contacts.size + 1, tick: 10, fact: { kind: fact, data: {target: 1, position, ...data} }});
  }
  for (const suffix of ["", "_empowered"]) {
    cue("pantheon/tap_hit" + suffix, "actionPhase", {phase: "spear_tap" + suffix + ":hit",
      source: {kind: "pantheon", team: "Blue"}, direction: {x: .6, y: -.8}});
  }
  for (const key of ["final_spark", "explosive_cask", "severing_bolt"]) cue(key + "/hit", "spellContact", {key});
  cue("severing_bolt/passive_hit", "spellContact", {key: "severing_bolt_passive"});
  cue("solar_flare/consume", "actionPhase", {phase: "spell:sunlight", source: {kind: "solar_flare", team: "Blue"}});
  cue("jack_in_the_box/hit", "actionPhase", {phase: "fright:hit", source: {kind: "jack_in_the_box", team: "Blue"}});
  const retained = [...contacts.values()];
  cue("jayce/first_hit_m", "damage", {source: 2, contact: {first: true, form: true}});
  cue("jayce/first_hit_r", "projectileHit", {source_kind: "jayce", projectile: 3, first: true});
  cue("jayce/field_hit", "spellContact", {key: "field_hit"});
  const enabled = new Set([...contacts.keys(), "convergent_pulse/hit", "tidal_wave/hit"]);
  const canvas = () => {
    const el = document.body.appendChild(document.createElement("canvas"));
    el.style.cssText = "width:440px;height:680px";
    return el;
  };
  const scene = new BattleModels(canvas(), 0);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.style.display = "none";
  for (const id of ["overhead","head","surface","top","center","bottom","modelBase","ground","dynamicCenter"]) {
    const g = document.createElementNS(svg.namespaceURI, "g");
    g.dataset.anchor = id;
    svg.appendChild(g);
  }
  const mounted = new Map(), sample = ParticleActor.prototype.sample;
  ParticleActor.prototype.sample = function(...args) {
    if (enabled.has(this.name) && this.root.parent !== scene.effects.root) mounted.set(this.name, this);
    return sample.apply(this, args);
  };
  let error;
  const options = { current: {kind, team, growth, enabled, clip: profile.idle, speed: 1, duration: 2, playing: false} };
  const preview = mountScene(profile, canvas(), document.createElement("canvas"), svg, options, {current: .05},
    {ready(){}, time(){}, fail(e){error = e;}});
  const draw = tick => { frame.tick = tick; scene.render(frame, tick); };
  try {
    for (const name of contacts.keys()) scene.effects.warm(name);
    const start = performance.now();
    do {
      draw(9);
      await new Promise(requestAnimationFrame);
      if (error || performance.now()-start > 15000) throw Error(error || kind + " loading contacts");
    } while (mounted.size !== enabled.size || scene.actors.size < 2 || scene.effects.preparing);
    const center = scene.actors.get(1).bodyPoint("center", new Vector3());
    const inspect = (a, battle) => {
      if (!a?.drawn || Math.abs(a.root.scale.y - .4) > .0001 || a.hitReceiver !== unit.id ||
          Math.abs(a.root.position.y-center.y) > .001 || (battle && a.root.position.distanceTo(center) > .001))
        throw Error(kind + " misplaced " + a?.name + " " + a?.root.position.toArray() + " vs " + center.toArray());
      if (battle && a.name.startsWith("pantheon/tap_hit")) {
        const trail = new Vector3(0, 0, -1).applyQuaternion(a.root.quaternion);
        if (trail.distanceTo(new Vector3(.6, 0, -.8)) > .0001)
          throw Error(kind + " lost thrust direction " + a.name);
      }
      const y = checkImpactCenter(a, center);
      if (!Object.keys(y).length) throw Error("Missing submitted flash " + a.name);
      return JSON.stringify([a.boundHeight, y]);
    };
    frame.cues = [...contacts.values()];
    draw(10);
    draw(11);
    const read = () => new Map([...scene.effects.instances.values()].filter(v => enabled.has(v.name)).map(v => [v.name, v.actor]));
    const live = read();
    for (const [name, a] of mounted) {
      const heights = inspect(a, false);
      if (contacts.has(name) ? inspect(live.get(name), true) !== heights : live.has(name))
        throw Error(kind + " preview differs " + name + " " + heights);
    }
    const before = new Map([...live].map(([name,a]) => [name, inspect(a, true)]));
    // Spells and tap hits have retained facts. Jayce requires replaying the
    // original contact window, with its event IDs and segment/form flags.
    scene.reset();
    frame.impactTails = retained;
    frame.cues = frame.cues.slice(retained.length);
    draw(11);
    const restored = read();
    for (const [name, expected] of before) {
      if (inspect(restored.get(name), true) !== expected) throw Error(kind + " seek differs " + name);
    }
    return {kind, growth, team, y: center.y, bound: restored.get("explosive_cask/hit").boundHeight, contacts: before.size, mounted: mounted.size};
  } finally {
    ParticleActor.prototype.sample = sample;
    preview?.dispose();
    scene.dispose();
  }
}
