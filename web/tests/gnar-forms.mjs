// Real host snapshots, native model tracks and particles on the workbench battlefield.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

import { motionBlendTicks, MotionSequence, profileFor } from "../src/battle-motion.ts";

for (const alternateForm of [false, true]) {
  const profile = profileFor({ kind: "gnar", team: 0, alternateForm });
  const sequence = new MotionSequence(profile, () => 0.5);
  const [first, second] = profile.roles.attack;
  sequence.resolve({ key: "swing:1", clip: first, start: 1, segment: 0 }, 3);
  const run = { key: "run", clip: profile.run, start: 4 };
  assert.equal(sequence.resolve(run, 4).clip, alternateForm ? "Run_Base" : "Run1_In");
  assert.equal(sequence.resolve(run, 14).clip, "Run_Base");
  const idle = { key: "idle", clip: profile.idle, start: 20 };
  assert.equal(sequence.resolve(idle, 20).clip, alternateForm ? "Idle1_In" : "Idle1_In2");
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
      check(Math.abs(rig.getObjectByName("Model").scale.x - (u.alternateForm ? 0.01 : 0.0105)) < 1e-7,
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
        const bone = rig.getObjectByName("R_Buffbone_Glb_Hand_Loc");
        const origin = bone.getWorldPosition(bone.position.clone());
        const weapon = rig.getObjectByName("Weapon").getWorldPosition(bone.position.clone());
        const left = rig.getObjectByName("L_Buffbone_Glb_Hand_Loc").getWorldPosition(bone.position.clone());
        check(weapon.distanceTo(origin) < weapon.distanceTo(left) / 2, "wrong hand for visible weapon");
        const launch = missiles.find(o => o.position.distanceTo(origin) < 0.1);
        check(launch && count(launch, "trail") === 0, "wrong launch socket or premature trail");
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
            check(Math.abs(fx.scale[0] - 0.4) < 0.001, "wrong skill particle scale " + fx.system);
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
            impacts.add(e.seq);
          }
        }
        if (frame.tick === u.impactTick)
          check(Math.abs(pose().time - 17 / 30) < 0.002, "W pose missed native frame 17");
        if (frame.tick >= u.castEnd) break;
        check(!u.attack && u.x === before.x && u.y === before.y, "walk or auto during skill");
        check(pose().clip === (fromSmall ? "gnar_runtime_Rage_Spell2_Transform" : "GnarBig_Spell2_anm"), "wrong slam action");
      } while (window.frame.tick < started + 30);
      check(impacts.size === 1 && hitSounds.size === 1 && ["gnar/wallop_area", "gnar/swoosh", "gnar/wallop_cracks"].every(fx => observed.has(fx)),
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
  assert.deepEqual(report.systems.sort(), ["gnar/boomerang", "gnar/grow", "gnar/revert", "gnar/swoosh", "gnar/transform", "gnar/wallop_area", "gnar/wallop_cracks"]);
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
