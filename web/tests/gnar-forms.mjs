// Real host snapshots, native model tracks and particles on the workbench battlefield.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

import { motionBlendTicks, MotionSequence, profileFor } from "../src/motion/index.ts";

for (const alternateForm of [false, true]) {
  const profile = profileFor({ kind: "gnar", team: 0, alternateForm });
  const sequence = new MotionSequence(profile, () => 0.5);
  const [first, second] = profile.roles.attack;
  sequence.resolve({ key: "swing:1", clip: first, start: 1, segment: 0 }, 3);
  const run = { key: "run", clip: profile.run, start: 4 };
  assert.equal(sequence.resolve(run, 4).clip, alternateForm ? "Run_Base" : "Run1_In");
  assert.equal(sequence.resolve(run, 14).clip, "Run_Base");
  const idle = { key: "idle", clip: profile.idle, start: 20 };
  assert.equal(sequence.resolve(idle, 20).clip, "Idle1_Base");
  assert.equal(motionBlendTicks(profile, first, { clip: second }), alternateForm ? 2 : 0);
  assert.equal(motionBlendTicks(profile, first, { ...run, blend: 0 }), 2);
  if (alternateForm) {
    assert.equal(motionBlendTicks(profile, "gnar_runtime_Rage_Transform", { clip: "gnar_runtime_Rage_Stop_Transform" }), 0);
  } else {
    assert.equal(motionBlendTicks(profile, "Run1_In", run), 0);
  }
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 820 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    const scenes = [];
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
      if (detail.isScene) scenes.push(detail);
    });
    window.scenes = scenes;
    window.rig = id => scenes.map(s => s.getObjectById(id)).find(Boolean);
    const Native = WebSocket;
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        let pending;
        window.edit = cmd => new Promise((resolve, reject) => {
          pending = { resolve, reject };
          this.send(JSON.stringify(cmd));
        });
        this.addEventListener("message", ({ data }) => {
          const f = JSON.parse(data);
          if (f.type === "error") pending?.reject(Error(f.message));
          if (f.type !== "frame") return;
          window.frame = f;
          pending?.resolve();
          pending = undefined;
        });
      }
    };
    document.addEventListener("battle-render", e => { window.paint = e.detail; }, true);
  });
  await page.goto((process.env.LOBBY_URL ?? "http://127.0.0.1:4317") + "/play/workbench?animationTrace");
  await page.getByRole("button", { name: "暂停战斗" }).click();
  await page.waitForFunction(() => window.frame?.lab.paused);
  const report = await page.evaluate(async () => {
    const { edit } = window;
    const unit = () => window.frame.units.find(u => u.kind === "gnar");
    const pose = () => window.paint?.actions?.find(a => a.id === unit()?.id);
    const systems = new Set(), hits = new Map(), clips = new Set(), hands = new Set();
    const scales = { grow: [], shrink: [] };
    const drawnLayers = { "gnar/grow": new Set(), "gnar/revert": new Set() };
    let sawRock = false, flight = false, releases = 0, maxTrails = 0;
    function check(value, what) {
      if (!value) throw Error(what + " @ " + JSON.stringify({ tick: window.frame.tick, pose: pose(), unit: unit() }));
    }
    async function step() {
      await edit({ action: "step" });
      const f = window.frame;
      for (let n = 0; n < 180 && (window.paint?.tick !== f.tick || !pose()); n++)
        await new Promise(requestAnimationFrame);
      const p = pose(), u = unit();
      check(p && window.paint.tick === f.tick, "missing render");
      clips.add(p.clip);
      const rig = window.rig(p.rig);
      check(rig, "missing rig");
      // Reversion retains the fourth attack's contact on the old model for one tick.
      const contact = u.visual?.formContact;
      if (contact) check(p.asset === "gnar-alt" && p.motionKey.startsWith("swing:") &&
        f.tick === u.visual.formStart, "missing final mega contact");
      check(Math.abs(rig.getObjectByName("Model").scale.x - (u.alternateForm || contact ? 0.01 : 0.0105)) < 1e-7,
        "wrong model scale");
      check(rig.getObjectByName("Model").position.y === 0, "legacy display offset raises Gnar above the floor");
      check(u.radius === (u.alternateForm ? 30 : 16), "wrong form collision radius");
      const form = u.visual?.formStart !== undefined;
      if (form) {
        check(!u.attack, "attack during form change");
        if (p.clip.startsWith("gnar_runtime")) {
          const node = rig.getObjectByName(u.alternateForm ? "Root" : "Root_Upper");
          if (!u.alternateForm) {
            check(Math.abs(rig.getObjectByName("Root_Lower").scale.x - 1) < 0.01, "overlay leaked onto unmasked legs");
            if (p.time < 0.15)
              check(rig.getObjectByName("Spine1").position.y > 7, "overlay collapsed the body pose");
          }
          scales[u.alternateForm ? "grow" : "shrink"].push(node.scale.x);
        }
      }
      if (p.clip === "Run_In" || p.clip.startsWith("gnar_runtime_Rage")) {
        rig.traverse(mesh => {
          if (mesh.material?.name === "GnarBig_Rock") {
            sawRock = true;
            check(!mesh.visible, "visible boulder during " + p.clip);
          }
        });
      }
      const fresh = f.shots.filter(s => s.owner === u.id && s.born === f.tick);
      let scene = rig; while (scene.parent) scene = scene.parent;
      const missiles = [];
      scene.traverse(o => { if (o.name === "gnar/boomerang" && o.visible) missiles.push(o); });
      function count(root, name) {
        const mesh = root.getObjectByName(name);
        return mesh?.visible ? mesh.geometry.instanceCount : 0;
      }
      if (fresh.length) {
        releases++;
        check(fresh.length === 1 && !fresh[0].volley, "multiple projectiles for one attack");
        const point = name => rig.getObjectByName(name).getWorldPosition(rig.position.clone());
        const left = point("L_Buffbone_Glb_Hand_Loc"), right = point("R_Buffbone_Glb_Hand_Loc");
        const weapon = point("Weapon");
        check(weapon.distanceTo(right) < weapon.distanceTo(left) / 2, "wrong hand for visible weapon");
        const origin = p.clip === "Gnar_Attack1_anm" ? left : right;
        const launch = missiles.find(o => o.position.distanceTo(origin) < 0.1);
        check(launch && count(launch, "Bone_Weapon") === 0 && count(launch, "trail") === 0, "wrong launch socket or premature trail");
        hands.add(p.clip);
      }
      for (const fx of window.paint.effects ?? []) {
        systems.add(fx.system);
        if (fx.system in drawnLayers && form) {
          check(fx.system === (u.alternateForm ? "gnar/grow" : "gnar/revert"), "opposite transition effect");
          check(fx.start === u.visual.formStart, "transform effects restarted");
          check(Math.abs(fx.scale[0] - 0.4) < 0.001,
            "wrong form particle scale " + fx.scale);
          const actor = scene.getObjectByName(fx.system);
          actor?.traverse(mesh => {
            if (mesh.visible && mesh.geometry?.instanceCount > 0) drawnLayers[fx.system].add(mesh.name);
          });
        }
        if (fx.system === "gnar/boomerang") {
          const shot = f.shots.find(s => fx.key === "shot/" + s.id);
          const missile = missiles.find(o => o.position.distanceTo(o.position.clone().fromArray(fx.position)) < 0.001);
          check(missile, "native missile system missing");
          const bodies = count(missile, "Bone_Weapon"), trails = count(missile, "trail");
          if (shot) check(bodies === 1, "expected one visible weapon per flying projectile");
          if (!shot) check(bodies === 0, "weapon survived projectile impact");
          maxTrails = Math.max(maxTrails, trails);
          flight ||= bodies === 1 && trails > 1;
        }
      }
      for (const e of f.presentation.events) {
        const d = e.fact.data;
        if (e.fact.kind === "damage" && d.source === u.id) hits.set(e.seq, d.requested);
      }
    }
    async function until(fn, limit = 190) {
      for (let i = 0; i < limit && !fn(); i++) await step();
      check(fn(), "timed out: " + fn);
    }
    async function deploy(target, y = 820, targetY = 700) {
      await edit({ action: "clear" });
      if (target) await edit({ action: "deploy", card: target, team: 1, x: 380, y: targetY });
      await edit({ action: "deploy", card: "gnar", team: 0, skill: "gnar.rage-burst", x: 380, y });
      await step();
    }
    await deploy("training_unit_dummy", 900, 710);
    await until(() => unit().alternateForm);
    const changeTick = window.frame.tick;
    const startY = unit().y;
    check(unit().target != null && unit().activity === "Chase", "lost pursuit on sixth hit");
    const pursuit = unit().target;
    let movingTicks = 0, lastTransformY = startY;
    const rigZ = window.rig(pose().rig).position.z;
    while (unit().visual?.formStart !== undefined) {
      const before = unit().y;
      await step();
      if (unit().visual?.formStart === undefined) break;
      check(unit().y < before && unit().target === pursuit, "stopped short of melee range");
      check(pose().clip === "gnar_runtime_Rage_Transform", "stationary transform while chasing");
      lastTransformY = unit().y;
      check(Math.abs(window.rig(pose().rig).position.z - rigZ - (lastTransformY - startY)) < 0.01,
        "model did not travel with authoritative position");
      movingTicks++;
    }
    const travel = { changeTick, movingTicks, startY, lastTransformY, endY: unit().y };
    check(movingTicks === 29 && startY - unit().y > 70, "range-edge travel");
    await deploy("training_dummy");
    await until(() => unit().alternateForm);
    const at = unit().y;
    await until(() => clips.has("gnar_runtime_Rage_Transform") && pose()?.clip === "gnar_runtime_Rage_Stop_Transform");
    check(Math.abs(unit().y - at) > 10 && clips.has("gnar_runtime_Rage_Transform"), "moving-to-standing rage");
    await until(() => !unit().alternateForm);
    await until(() => unit().visual?.formStart === undefined);
    check(clips.has("GnarBig_Turret_Attack01_anm") && sawRock, "tower action / rock mesh");
    check(flight && hands.has("Gnar_Attack1_anm") && hands.has("Gnar_Attack2_anm") && systems.has("gnar/transform"), "native missile / transform");
    check([...hits.values()].filter(x => x === 128).length === 4 && [...hits.values()].includes(50), "building damage " + [...hits.values()]);
    check(Math.min(...scales.grow) < 0.55 && Math.max(...scales.grow) > 0.98 &&
      Math.max(...scales.shrink) > 3 && Math.min(...scales.shrink) < 1.02, "native root scale curves");
    await deploy();
    await until(() => unit().activity === "March" || unit().activity === "Chase");
    await edit({ action: "select", id: unit().id });
    const castChecks = [];
    // Apply the actual SCB particle basis and offsets from the instance buffer.
    // An origin-only check also passes when the entire arc is behind the caster.
    function checkSwing(u, fromSmall, elapsed) {
      const rig = window.rig(pose().rig);
      let scene = rig;
      while (scene.parent) scene = scene.parent;
      const mesh = scene.getObjectByName("gnar/swoosh")?.getObjectByName("Swoosh");
      check(mesh?.visible && mesh.geometry.instanceCount === 1, "missing swing during downswing");
      const origin = rig.getWorldPosition(rig.position.clone());
      const forward = p => (p.x - origin.x) * u.facing.x + (p.z - origin.z) * u.facing.y;
      const hand = rig.getObjectByName(fromSmall ? "R_Hand" : "L_Hand").getWorldPosition(origin.clone());
      const { position, p0 } = mesh.geometry.attributes, row = p0.data.array;
      const point = origin.clone();
      let top = -Infinity, bottom = Infinity, highZ, lowZ;
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i) * row[4], y = position.getY(i) * row[5], z = position.getZ(i) * row[6];
        const project = j => row[1 + j] + row[12 + j * 3] * x + row[13 + j * 3] * y + row[14 + j * 3] * z;
        mesh.localToWorld(point.set(project(0), project(1), project(2)));
        check(forward(point) > 0, "swing behind caster");
        if (point.y > top) { top = point.y; highZ = forward(point); }
        if (point.y < bottom) { bottom = point.y; lowZ = forward(point); }
      }
      check(lowZ > highZ && forward(hand) > 0, "swing does not extend in the punching direction");
      // At 0.55 s the right hand is already dropping (139 out of 176 units).
      if (elapsed === 11) check(hand.y > top * .75 && forward(hand) < lowZ / 2, "wrong raised fist");
      if (elapsed === 12) check(hand.y < 10 && forward(hand) > lowZ * .7, "fist missed the ground on impact");
    }
    async function castLocked(fromSmall) {
      const before = { x: unit().x, y: unit().y };
      const started = window.frame.tick;
      const observed = new Set(), impacts = new Set(), hitSounds = new Set();
      const facing = unit().facing;
      await edit({ action: "deploy", card: "training_unit_dummy", team: 1,
        x: before.x + 90 * facing.x, y: before.y + 90 * facing.y });
      await edit({ action: "select", id: unit().id });
      await edit({ action: "cast" });
      do {
        await step();
        const u = unit(), frame = window.frame;
        for (const fx of window.paint.effects ?? []) {
          if (fx.start >= started && fx.system.startsWith("gnar/")) {
            observed.add(fx.system);
            check(fx.scale.every(v => Math.abs(v - .4) < .001), "wrong skill particle scale " + fx.system);
            if (["gnar/wallop_area", "gnar/swoosh", "gnar/wallop_cracks"].includes(fx.system))
              check(Math.abs(fx.position[0] - before.x + frame.map.width / 2) < .001 &&
                Math.abs(fx.position[2] - before.y + frame.map.height / 2) < .001, "off-centre " + fx.system);
          }
          if (fx.system === "gnar/wallop_cracks")
            check(fx.start === started + 12, "wrong impact particle time");
        }
        for (const e of frame.presentation.events) {
          if (e.tick >= started && e.fact.kind === "actionPhase" && e.fact.data.source.owner === u.id &&
              e.fact.data.phase === (fromSmall ? "transform_active:hit" : "active:hit")) {
            check(e.tick === started + 12, "wrong impact sound time");
            hitSounds.add(e.seq);
          }
          if (e.tick >= started && e.fact.kind === "skillImpact" && e.fact.data.caster === u.id) {
            check(e.tick === started + 12 && e.tick === u.impactTick, "impact outside cast marker");
            const { position } = e.fact.data;
            check(position.x === before.x && position.y === before.y, "W impact did not use caster centre");
            impacts.add(e.seq);
          }
        }
        const elapsed = frame.tick - started;
        if (elapsed >= 11 && elapsed <= 13) checkSwing(u, fromSmall, elapsed);
        if (frame.tick === started + 13) {
          const contacts = frame.presentation.events.filter(e => e.tick === started + 12 &&
            e.fact.kind === "spellContact" && e.fact.data.key === "gnar_wallop_hit");
          const slams = window.paint.effects.filter(fx => fx.system === "gnar/slam");
          check(contacts.length === 1 && slams.length === 1 && slams[0].key === "skill-hit/" + contacts[0].seq &&
            slams[0].position[1] === 0 && slams[0].start === started + 12 && slams[0].particles > 0,
            "missing or duplicated Gnar W contact");
        }
        if (elapsed < 24)
          check(Math.abs(pose().time - elapsed / 20) < .002, "W must run at native speed");
        if (frame.tick >= u.castEnd) break;
        check(!u.attack && u.x === before.x && u.y === before.y, "walk or auto during skill");
        check(pose().clip === (fromSmall ? "gnar_runtime_Rage_Spell2_Transform" : "GnarBig_Spell2_anm"), "wrong slam action");
      } while (window.frame.tick < started + 30);
      check(impacts.size === 1 && hitSounds.size === 1 && ["gnar/wallop_area", "gnar/swoosh", "gnar/wallop_cracks", "gnar/slam"].every(fx => observed.has(fx)),
        "missing cast stage " + JSON.stringify([...observed]));
      castChecks.push({ fromSmall, ticks: unit().castEnd - started, hitSounds: hitSounds.size, observed: [...observed] });
    }
    await castLocked(true);
    await deploy();
    await edit({ action: "select", id: unit().id });
    await edit({ action: "transform" });
    await step();
    await until(() => unit().alternateForm && unit().visual?.formStart === undefined);
    await castLocked(false);
    const dummy = window.frame.units.find(u => u.kind === "training_unit_dummy").id;
    await edit({ action: "select", id: dummy });
    await edit({ action: "kill", id: dummy });
    await edit({ action: "select", id: unit().id });
    await until(() => unit().alternateForm && pose()?.clip === "Run_Base", 20);
    check(!clips.has("Run_In"), "unexpected mega run entrance");
    await edit({ action: "transform" });
    await step();
    const revertY = unit().y;
    await until(() => unit().visual?.formStart === undefined);
    check(Math.abs(unit().y - revertY) > 10 && clips.has("gnar_runtime_Revert_Transform"), "walking revert");
    await deploy("training_unit_dummy");
    await until(() => clips.has("GnarBig_Attack1_anm") && clips.has("GnarBig_Attack2_anm") && [...hits.values()].includes(85), 240);
    check([...hits.values()].includes(85), "unit damage");
    const layers = Object.fromEntries(Object.entries(drawnLayers).map(([k, v]) => [k, [...v].sort()]));
    return { travel, castChecks, releases, maxTrails, layers, clips: [...clips], systems: [...systems].filter(s => s.startsWith("gnar/")), hits: [...new Set(hits.values())] };
  });
  for (const layers of Object.values(report.layers))
    assert.deepEqual(layers, ["Distortion", "Flash", "RadiaDisc_noflash", "Zap_ani_1", "Zap_ani_2", "Zap_ani_3", "fur"]);
  assert.deepEqual(report.systems.sort(), ["gnar/boomerang", "gnar/grow", "gnar/revert", "gnar/slam", "gnar/swoosh", "gnar/transform", "gnar/wallop_area", "gnar/wallop_cracks"]);
  // The long-distance forms test above only sees shots that survive the release tick.
  // This diagnostic also samples retired projectiles, growth and a rebuilt renderer.
  if (process.argv.includes("--audit-effects")) {
    const audit = await page.evaluate(async () => {
      const { edit } = window;
      const gnar = () => window.frame.units.find(u => u.kind === "gnar");
      const effects = () => window.paint.effects.filter(f => f.system.startsWith("gnar/"));
      const deploy = (card, team, x, y, skill) => edit({ action: "deploy", card, team, x, y, skill });
      async function step() {
        await edit({ action: "step" });
        for (let i = 0; i < 180; i++) {
          await new Promise(requestAnimationFrame);
          if (window.paint?.tick === window.frame.tick && window.paint.actions?.some(a => a.id === gnar().id))
            return window.frame;
        }
        throw Error("Gnar effect audit timed out at " + window.frame.tick);
      }
      // Rebuilding in flight samples the original release pose without a live fired cue.
      const launches = [];
      await edit({ action: "clear" });
      await deploy("training_unit_dummy", 1, 380, 740);
      await deploy("gnar", 0, 380, 900);
      for (let i = 0; i < 70 && launches.length < 2; i++) {
        const f = await step();
        const shot = f.shots.find(s => s.owner === gnar().id && s.born === f.tick);
        if (!shot) continue;
        const pose = window.paint.actions.find(a => a.id === gnar().id);
        const rig = window.rig(pose.rig);
        const bone = (launches.length ? "R" : "L") + "_Buffbone_Glb_Hand_Loc";
        const origin = rig.getObjectByName(bone).getWorldPosition(rig.position.clone());
        let scene = rig;
        while (scene.parent) scene = scene.parent;
        const delta = scene.getObjectByName("gnar/boomerang").position.distanceTo(origin);
        await step();
        await step();
        const position = () => effects().find(fx => fx.key === "shot/" + shot.id)?.position;
        const before = position();
        document.dispatchEvent(new Event("visibilitychange"));
        for (let j = 0; j < 12; j++) await new Promise(requestAnimationFrame);
        launches.push({ clip: pose.clip, cycle: shot.cycle, born: shot.born, bone, origin: origin.toArray(),
          delta, before, after: position() });
      }
      const shots = [];
      for (const [x, y] of [[380, 860], [420, 860], [380, 820]]) {
        await edit({ action: "clear" });
        await deploy("training_unit_dummy", 1, x, y);
        await deploy("gnar", 0, 380, 900);
        let shot;
        for (let i = 0; i < 36; i++) {
          const f = await step();
          const events = f.presentation.events.filter(e => e.tick === f.tick);
          const fired = events.find(e => e.fact.kind === "fired" && e.fact.data[0] === gnar().id);
          if (fired) shot = { projectile: fired.fact.data[2], release: f.tick, bodies: [], trails: [] };
          if (!shot) continue;
          const pose = window.paint.actions.find(a => a.id === gnar().id);
          let scene = window.rig(pose.rig);
          if (fired) scene.traverseVisible(o => {
            if (o.material?.name === "Gnar_Weapon") throw Error("held weapon overlapped release");
          });
          while (scene.parent) scene = scene.parent;
          scene.traverseVisible(o => {
            if (o.parent?.name !== "gnar/boomerang" || !o.geometry?.instanceCount) return;
            if (o.name === "Bone_Weapon") shot.bodies.push(f.tick);
            if (o.name === "trail") shot.trails.push(f.tick);
          });
          if (events.some(e => e.fact.kind === "projectileHit" && e.fact.data.projectile === shot.projectile))
            shot.hit = f.tick;
          if (shot.hit && f.tick >= shot.hit + 4) break;
        }
        if (!shot?.hit) throw Error("Missing Gnar shot or impact");
        shots.push(shot);
      }

      await edit({ action: "clear" });
      await deploy("training_unit_dummy", 1, 380, 740);
      await deploy("gnar", 0, 380, 900, "gnar.rage-burst");
      await deploy("lulu", 0, 420, 940, "lulu.wild-growth");
      const scales = {};
      let start, impact, recovery;
      for (let i = 0; i < 105; i++) {
        const f = await step(), u = gnar();
        // Equal-cost Lulu grows herself first, then the nearby ally.
        if (f.tick === 24 || (f.tick === 48 && u.radius === 16)) await edit({ action: "cast" });
        if (!start && u.radius > 20 && f.shots.some(s => s.owner === u.id && s.born === f.tick)) {
          await edit({ action: "select", id: u.id });
          await edit({ action: "cast" });
          start = f.tick;
        }
        if (!start) continue;
        for (const fx of effects()) if (fx.start >= start) scales[fx.system] = fx.scale[0];
        const hit = f.presentation.events.find(e => e.tick === f.tick &&
          e.fact.kind === "skillImpact" && e.fact.data.caster === u.id);
        if (hit) impact = hit.tick;
        if (impact && f.tick === impact + 2) {
          const cracks = () => effects().filter(fx => fx.system === "gnar/wallop_cracks").map(fx => fx.start);
          const before = cracks();
          document.dispatchEvent(new Event("visibilitychange"));
          for (let j = 0; j < 12; j++) await new Promise(requestAnimationFrame);
          recovery = { tick: f.tick, before, after: cracks() };
        }
        if (f.tick === start + 32) {
          await edit({ action: "select", id: u.id });
          await edit({ action: "transform" });
        }
        if (scales["gnar/revert"]) break;
      }
      const casts = [];
      for (const targets of [0, 1, 2]) {
        await edit({ action: "clear" });
        for (let i = 0; i < targets; i++) await deploy("training_unit_dummy", 1, 380, 740 + i * 80);
        await deploy("gnar", 0, 380, 900, "gnar.rage-burst");
        for (let i = 0; i < 25; i++) await step();
        const visual = () => effects().filter(fx => ["gnar/wallop_cracks", "gnar/slam", "gnar/boomerang"].includes(fx.system))
          .map(({ key, start, position, particles }) => ({ key, start, position, particles })).sort((a, b) => a.key.localeCompare(b.key));
        await edit({ action: "select", id: gnar().id });
        await edit({ action: "cast" });
        const cast = { targets, restores: [] };
        for (let t = 26; t <= (targets === 2 ? 78 : 38); t++) {
          const f = await step();
          if (t === 38) {
            const events = f.presentation.events.filter(e => e.tick === 37);
            cast.impacts = events.filter(e => e.fact.kind === "skillImpact" && e.fact.data.caster === gnar().id).length;
            cast.contacts = events.filter(e => e.fact.kind === "spellContact" && e.fact.data.key === "gnar_wallop_hit")
              .map(e => {
                const { target, position } = e.fact.data;
                const fx = effects().find(o => o.key === "skill-hit/" + e.seq);
                const expected = [position.x - f.map.width / 2, 0, position.y - f.map.height / 2];
                if (fx?.system !== "gnar/slam" || fx.start !== e.tick ||
                    fx.position.some((v, i) => Math.abs(v - expected[i]) > .001))
                  throw Error("Wallop missed target footprint " + JSON.stringify({target, fx, expected}));
                return target;
              });
            cast.victims = events.filter(e => e.fact.kind === "damage" && e.fact.data.source === gnar().id &&
              e.fact.data.requested === 120).map(e => e.fact.data.target);
            cast.slams = effects().filter(fx => fx.system === "gnar/slam" && fx.particles).map(fx => fx.position);
            cast.cracks = effects().filter(fx => fx.system === "gnar/wallop_cracks" && fx.particles).length;
            cast.sounds = events.filter(e => e.fact.kind === "actionPhase" && e.fact.data.source.owner === gnar().id &&
              e.fact.data.phase === "transform_active:hit").length;
          }
          if (targets === 2 && [39, 63, 78].includes(t)) {
            const before = visual();
            document.dispatchEvent(new Event("visibilitychange"));
            for (let j = 0; j < 12; j++) await new Promise(requestAnimationFrame);
            const after = visual();
            if (!before.length || JSON.stringify(before) !== JSON.stringify(after) || f.impactTails.some(e => e.sounds))
              throw Error("W changed on restore at " + t + JSON.stringify({ before, after }));
            cast.restores.push({ tick: t, effects: after });
          }
        }
        casts.push(cast);
      }
      return { launches, shots, scales, start, impact, recovery, casts };
    });
    console.log(JSON.stringify(audit));
    assert.deepEqual(audit.launches.map(l => l.clip), ["Gnar_Attack1_anm", "Gnar_Attack2_anm"]);
    for (const launch of audit.launches) {
      assert.ok(launch.delta < 0.1 && launch.before && launch.after, JSON.stringify(launch));
      assert.ok(launch.before.every((v, i) => Math.abs(v - launch.after[i]) < 0.001), JSON.stringify(launch));
    }
    assert.deepEqual(audit.shots.map(s => s.hit - s.release), [0, 1, 2]);
    assert.equal(audit.impact, audit.start + 12);
    for (const c of audit.casts) {
      assert.equal(c.cracks, 1);
      assert.equal(c.impacts, 1);
      assert.deepEqual(c.contacts, c.victims);
      assert.equal(c.slams.length, c.targets);
      assert.equal(c.sounds, c.targets ? 1 : 0);
      assert.equal(new Set(c.victims).size, c.targets);
    }
    assert.deepEqual(audit.casts[2].restores.map(r =>
      r.effects.filter(fx => fx.key.startsWith("skill-hit/")).length), [2, 2, 0]);
    assert.deepEqual(audit.recovery.before, [audit.impact]);
    assert.deepEqual(Object.keys(audit.scales).sort(), report.systems);
    for (const name of ["wallop_area", "swoosh", "wallop_cracks"])
      assert.equal(audit.scales["gnar/" + name], 0.4);
    for (const [name, scale] of Object.entries(audit.scales))
      assert.ok(Math.abs(scale - .4) < .00001, name);
    assert.deepEqual(audit.recovery.after, [audit.impact]);
    // Only real in-flight samples may draw the mesh. Do not synthesize a release frame.
    for (const shot of audit.shots) {
      assert.ok(shot.trails.every(t => t > shot.release));
      assert.ok(shot.bodies.every(t => t > shot.release && t < shot.hit));
    }
    assert.deepEqual(audit.shots[0].trails, []);
    assert.deepEqual(audit.shots[2].bodies, [audit.shots[2].release + 1]);
  }
  await page.goto((process.env.LOBBY_URL ?? "http://127.0.0.1:4317") + "/play/workbench?view=models&model=gnar");
  const library = page.getByRole("listbox", { name: "动作片段" });
  assert.equal(await library.locator('[data-value="Run1_In"]').getAttribute("data-bound"), "true");
  await page.getByRole("combobox", { name: "形态", exact: true }).click();
  await page.getByRole("option", { name: "变身形态", exact: true }).click();
  const runIn = library.locator('[data-value="Run_In"]');
  await runIn.click();
  assert.equal(await runIn.getAttribute("data-bound"), "false");
  await page.waitForFunction(() => window.scenes.some(scene => {
    const rocks = [];
    scene.traverse(o => { if (o.material?.name === "GnarBig_Rock") rocks.push(o); });
    return rocks.length && rocks.every(rock => !rock.visible);
  }));
  assert.deepEqual(errors, []);
  console.log(report);
} finally {
  await browser.close();
}
