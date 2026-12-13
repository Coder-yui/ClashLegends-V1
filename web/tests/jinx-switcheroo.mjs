// Exercise both weapon directions through the actual workbench and battle renderer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1080, height: 820 },
  });
  const assets = JSON.parse(readFileSync(new URL("../src/battle-effect-assets.json", import.meta.url))).systems;
  const requested = new Set();
  const errors = [];
  const models = new Set();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const file = new URL(request.url()).pathname.split("/").pop();
    if (file.endsWith(".vfx.gz")) requested.add(file);
    if (file.startsWith("jinx") && file.endsWith(".glb")) models.add(file);
  });
  await page.addInitScript(() => {
    const scenes = [];
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
      if (detail.isScene) scenes.push(detail);
    });
    const rigById = (rig) =>
      scenes
        .map((scene) => scene.getObjectById(rig))
        .find(Boolean);
    window.footPose = (rig) =>
      rigById(rig)?.getObjectByName("L_Foot")
        ?.quaternion.toArray()
        .join(",");
    window.stride = (rig, facing) => {
      const model = rigById(rig);
      const foot = side => model.getObjectByName(side + "_Foot").getWorldPosition(model.position.clone());
      const delta = foot("R").sub(foot("L"));
      return delta.x * facing.x + delta.z * facing.y;
    };
    window.barrel = (rig) => rigById(rig).getObjectByName("Minigun_Barrel1").scale.z;
    window.rocketFlightGeometry = (rig) => {
      const scene = scenes.find(s => s.getObjectById(rig));
      const rocket = scene.getObjectByName("jinx/rocket");
      const light = rocket?.getObjectByName("Projected");
      const trail = rocket?.getObjectByName("ORA_TRAILYUS");
      if (!light?.visible || !trail?.visible) return;
      const row = light.geometry.getAttribute("p0");
      const center = light.position.clone().set(row.getY(0), row.getZ(0), row.getW(0));
      return {
        offset: light.localToWorld(center).sub(rocket.getWorldPosition(rocket.position.clone())).toArray(),
        turn: light.getWorldQuaternion(light.quaternion.clone()).angleTo(light.quaternion.clone().identity()),
        indices: trail.geometry.drawRange.count,
      };
    };
    window.castDirection = (rig, system) => {
      const scene = scenes.find(s => s.getObjectById(rig));
      const root = scene.getObjectByName(system);
      return root?.position.clone().set(0, 0, system === "jinx/rocket_cast" ? 1 : -1).applyQuaternion(root.quaternion).toArray();
    };
    window.smokeOutlet = rig => {
      const scene = scenes.find(s => s.getObjectById(rig));
      const smoke = scene.getObjectByName("jinx/rocket_cast")?.getObjectByName("Explosion_Smoke");
      return smoke?.localToWorld(smoke.position.clone().set(0, 0, -75)).toArray();
    };
    window.darkTrail = (rig) => {
      const scene = scenes.find(s => s.getObjectById(rig));
      const trail = scene.getObjectByName("jinx/bullet")?.getObjectByName("Trail_Darkness");
      if (!trail?.visible) return;
      const count = trail.geometry.drawRange.count;
      const uv = trail.geometry.getAttribute("uv");
      return count >= 6 && Math.abs(uv.getX(0) - uv.getX(2)) > 0.00001;
    };
    window.receiverBlast = (rig) => {
      const scene = scenes.find(s => s.getObjectById(rig));
      return ["jinx/rocket_hit", "jinx/rocket_ground"].every(name => {
        const group = scene.getObjectByName(name);
        return group?.renderOrder === 0 && group.children.length && group.children.every(mesh =>
          mesh.position.lengthSq() === 0 && mesh.material.transparent &&
          mesh.material.defines.HIT_OCCLUSION && !mesh.material.depthWrite);
      });
    };
    window.layerInstances = (rig, system, layer) => {
      const scene = scenes.find(scene => scene.getObjectById(rig));
      const centers = [];
      scene.traverse(mesh => {
        if (mesh.parent?.name !== system || mesh.name !== layer || !mesh.visible) return;
        const data = mesh.geometry.getAttribute("p0");
        for (let i = 0; i < mesh.geometry.instanceCount; i++)
          centers.push({ id: data.getX(i), position: [data.getY(i), data.getZ(i), data.getW(i)],
            world: mesh.localToWorld(mesh.position.clone().set(data.getY(i), data.getZ(i), data.getW(i))).toArray() });
      });
      return centers;
    };
    window.muzzle = (rig, name) => {
      const bone = rigById(rig).getObjectByName(name);
      return bone.getWorldPosition(bone.position.clone()).toArray();
    };
    const Socket = WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        let resolve, reject;
        window.edit = (command) =>
          new Promise((ok, fail) => {
            resolve = ok;
            reject = fail;
            this.send(JSON.stringify(command));
          });
        this.addEventListener("message", (e) => {
          const data = JSON.parse(e.data);
          if (data.type === "error") reject?.(Error(data.message));
          if (data.type === "frame") {
            window.frame = data;
            resolve?.();
          }
        });
      }
    };
    document.addEventListener(
      "battle-render",
      (e) => {
        window.paint = e.detail;
      },
      true,
    );
  });
  await page.goto(
    (process.env.LOBBY_URL ?? "http://127.0.0.1:4317") +
      "/play/workbench?animationTrace",
  );
  await page.getByRole("button", { name: "暂停战斗" }).click();
  await page.waitForFunction(() => window.frame.lab.paused);
  const result = await page.evaluate(async () => {
    const edit = window.edit;
    const unit = () => window.frame.units.find((u) => u.kind === "jinx");
    const pose = () => window.paint?.actions?.find((a) => a.id === unit()?.id);
    const effects = new Set();
    const shots = [];
    function check(value, reason) {
      if (!value)
        throw Error(
          reason +
            " " +
            JSON.stringify({
              tick: window.frame.tick,
              unit: unit(),
              pose: pose(),
            }),
        );
    }
    async function painted() {
      for (let i = 0; i < 180; i++) {
        await new Promise(requestAnimationFrame);
        if (window.paint?.tick === window.frame.tick && pose()) {
          for (const fx of window.paint.effects ?? [])
            if (fx.particles > 0) effects.add(fx.system);
          return;
        }
      }
      check(false, "missing battlefield render");
    }
    async function step() {
      await edit({ action: "step" });
      await painted();
    }
    async function until(test, limit = 130) {
      for (let i = 0; i < limit && !test(); i++) await step();
      check(test(), "battle condition timed out");
    }
    function weaponFrame(start, gun) {
      const age = window.frame.tick - start;
      const clip = gun ? "launcher_spell1_weapon_anm" : "minigun_spell1_weapon_GunOnly_anm";
      if (age === 20) {
        check(unit().visual?.weaponSwapStart === undefined && !pose().weapon, "weapon did not finish");
      } else {
        check(unit().visual.weaponSwapStart === start && pose().weapon === clip &&
          Math.abs(pose().weaponTime - age / 20) < 1e-6, "weapon clock");
        if (age >= 8) check(unit().visual.formStart === undefined, "body lock extended");
      }
      return window.barrel(pose().rig);
    }
    function checkBarrel(scales, gun) {
      check(gun ? scales[8] < 0.52 && scales[14] > 0.96 :
        scales[8] > 0.94 && scales[14] < 0.42, "barrel curve " + JSON.stringify(scales));
      check(Math.abs(scales[20] - scales[19]) < 0.09, "barrel handoff " + JSON.stringify(scales));
    }
    function checkBlast(hit, fx, elevation = 0) {
      check(fx.hitReceiver === hit.fact.data.target, "rocket splash receiver differs from primary target");
      const [center, radius] = hit.fact.data.splash;
      const { width, height } = window.frame.map;
      check(radius === 45 && Math.abs(fx.scale[0] * 250 - radius) < 0.001 &&
        fx.scale.every(s => s === fx.scale[0]), "Q splash radius");
      check(Math.hypot(fx.position[0] - (center.x - width / 2), fx.position[1] - elevation,
        fx.position[2] - (center.y - height / 2)) < 0.001, "blast drifted from the damage center");
    }
    async function checkRunEntrance(gun) {
      const entry = gun ? "Jinx_minigun_run_in_anm" : "Jinx_Rlauncher_run_in_anm";
      const run = gun ? "Run_Base" : "Jinx_Rlauncher_run_anm";
      await until(() => pose()?.clip === entry);
      const start = window.frame.tick;
      await until(() => pose().clip === run, 12);
      check(window.frame.tick === start + 10, "wrong entrance length " + entry);
      for (let i = 0; i <= 2; i++) {
        if (i) await step();
        check(pose().clip === run && Math.abs(pose().time - i / 20) < 1e-5, "wrong stride phase " + run);
        check(window.stride(pose().rig, unit().facing) > 0, "feet crossed during entrance blend " + run);
      }
    }
    // The minigun is reached by switching in place. Remove the target to
    // trigger a fresh start instead of the continuous stride of a moving swap.
    await edit({ action: "clear" });
    await edit({ action: "deploy", card: "training_unit_dummy", team: 1, x: 380, y: 740 });
    const dummy = window.frame.lab.selected;
    await edit({ action: "deploy", card: "jinx", team: 0, skill: "jinx.switcheroo", x: 380, y: 820 });
    await until(() => window.frame.tick >= unit().readyTick + 2);
    await edit({ action: "cast" });
    await until(() => unit().alternateForm && window.frame.tick > unit().castStart + 20);
    await edit({ action: "select", id: dummy });
    await edit({ action: "kill", id: dummy });
    await checkRunEntrance(true);
    await edit({ action: "clear" });
    await edit({
      action: "deploy",
      card: "jinx",
      team: 0,
      skill: "jinx.switcheroo",
      x: 140,
      y: 1140,
    });
    await checkRunEntrance(false);
    const rig = pose().rig;
    for (const [alternate, upper] of [
      [true, "launcher_spell1_weapon2_anm"],
      [false, "minigun_spell1_weapon2_anm"],
    ]) {
      await edit({ action: "select", id: unit().id });
      if (!alternate) {
        const ready = unit().castStart + 80;
        await until(() => window.frame.tick >= ready);
      }
      await edit({ action: "cast" });
      await step();
      const first = unit().visual.formStart;
      const startY = unit().y;
      let lastTime;
      const feet = new Set();
      while (window.frame.tick < first + 8) {
        weaponFrame(first, alternate);
        check(
          unit().visual.formTicks === 8 &&
            !!unit().alternateForm === alternate &&
            !unit().attack,
          "swap lock",
        );
        check(
          pose().rig === rig &&
            pose().clip === upper + ":upper" &&
            pose().gait?.endsWith(":legs"),
          "moving layers",
        );
        check(lastTime !== pose().gaitTime, "stride stopped");
        lastTime = pose().gaitTime;
        feet.add(window.footPose(rig));
        await step();
      }
      check(feet.size >= 4, "foot bone did not follow the stride");
      check(
        Math.abs(unit().y - startY) > 2 && pose().rig === rig,
        "motion or rig changed",
      );
      const run = alternate ? "Run_Base" : "Jinx_Rlauncher_run_anm";
      check(pose().clip === run, "run restarted with an entrance clip");
      const scales = [];
      for (let age = 8; age <= 20; age++) {
        if (age > 8) await step();
        scales[age] = weaponFrame(first, alternate);
        if (!alternate && age === 12) {
          const before = pose().rig;
          document.dispatchEvent(new Event("visibilitychange"));
          await painted();
          check(pose().rig !== before && Math.abs(weaponFrame(first, alternate) - scales[age]) < 1e-5,
            "fresh rig did not recover the barrel at 0.6s");
        }
      }
      checkBarrel(scales, alternate);
    }
    await edit({
      action: "scene",
      scene: "dummy",
      card: "jinx",
      skill: "jinx.switcheroo",
      team: 0,
    });
    await until(() => effects.has("jinx/rocket_hit"));
    const stationaryRig = pose().rig;
    for (const alternate of [true, false]) {
      if (!alternate) {
        const ready = unit().castStart + 80;
        await until(() => window.frame.tick >= ready);
      }
      const oldShot = () =>
        window.frame.shots.find(
          (s) => s.sourceKind === "jinx" && s.form !== alternate,
        );
      await until(oldShot);
      const projectile = oldShot().id;
      await edit({ action: "cast" });
      const start = unit().visual.formStart;
      let impact;
      let drawn = false;
      while (window.frame.tick < start + 8) {
        await step();
        if (window.frame.tick < start + 8) {
          check(
            unit().activity === "Transforming" &&
              !unit().attack &&
              pose().rig === stationaryRig,
            "stationary attack lock",
          );
          check(
            pose().clip ===
              (alternate
                ? "launcher_spell1_weapon2_anm"
                : "minigun_spell1_weapon2_anm") && !pose().gait,
            "standing swap pose",
          );
        }
        impact ??= window.frame.presentation.events.find(
          (e) =>
            e.fact.kind === "projectileHit" &&
            e.fact.data.projectile === projectile &&
            !!e.fact.data.form !== alternate,
        );
        const hit = window.paint.effects.find(fx => fx.key === "hit/" + impact?.seq);
        if (hit) {
          check(alternate && hit.system === "jinx/rocket_hit", "unexpected hit particles");
          checkBlast(impact, hit);
          drawn = true;
        }
      }
      check(impact && drawn === alternate, "in-flight shot used the wrong impact after switching");
      check(unit().attack?.start === start + 8, "first attack missed the unlock step");
      const release = unit().attack.release;
      check(release < start + 20, "release outside the weapon animation");
      const scales = [], socketName = alternate ? "Cstm_Buffbone_Minigun" : "Cstm_Buffbone_Rocket_Launcher";
      let muzzle, fired, muzzleError;
      for (let age = 8; age <= 20; age++) {
        if (age > 8) await step();
        scales[age] = weaponFrame(start, alternate);
        if (window.frame.tick === release) {
          fired = window.frame.presentation.events.find(e => e.tick === release &&
            e.fact.kind === "fired" && e.fact.data[0] === unit().id);
          check(fired, "no first shot on release");
          muzzle = window.muzzle(stationaryRig, socketName);
        }
        if (fired && muzzleError === undefined) {
          const muzzleFx = window.paint.effects.find(fx => alternate
            ? fx.key === "shot/" + fired.fact.data[2] && fx.system === "jinx/bullet"
            : fx.key === "muzzle/" + fired.seq && fx.system === "jinx/rocket_cast");
          if (muzzleFx) {
            const expected = alternate ? muzzle : window.muzzle(stationaryRig, socketName);
            muzzleError = Math.hypot(...muzzleFx.position.map((v, i) => v - expected[i]));
          }
        }
      }
      checkBarrel(scales, alternate);
      check(muzzleError < 0.01, "first shot missed its sampled muzzle: " + muzzleError);
      shots.push({ gun: alternate ? "minigun" : "rocket", release: release - start, muzzleError,
        barrelAtUnlock: scales[8], barrelAtRelease: scales[release - start], barrelAtEnd: scales[20] });
    }
    const checkSmokeOrigin = () => {
      const muzzle = window.muzzle(pose().rig, "Cstm_Buffbone_Rocket_Launcher");
      const direction = window.castDirection(pose().rig, "jinx/rocket_cast");
      const outlet = window.smokeOutlet(pose().rig);
      check(outlet && Math.hypot(...outlet.map((v,i) => v - muzzle[i] + 75 * 0.4 * direction[i])) < 0.01,
        "smoke did not use the native -75 offset from the launcher");
    };
    for (const [from, to] of [
      [[260, 740], [480, 740]],
      [[380, 960], [380, 740]],
    ]) {
      await edit({ action: "clear" });
      await edit({ action: "deploy", card: "training_dummy", team: 1, x: to[0], y: to[1] });
      await edit({ action: "deploy", card: "jinx", team: 0, x: from[0], y: from[1] });
      await until(() => window.frame.shots.some(s => s.sourceKind === "jinx"));
      await step();
      const muzzle = window.muzzle(pose().rig, "Cstm_Buffbone_Rocket_Launcher");
      const layer = name => window.layerInstances(pose().rig, "jinx/rocket_cast", name);
      checkSmokeOrigin();
      const directionAtRelease = window.castDirection(pose().rig, "jinx/rocket_cast");
      const signedDistance = p => p.world.reduce((sum, v, i) => sum + (v - muzzle[i]) * directionAtRelease[i], 0);
      const flames = layer("MuzzleFlash"), smoke = layer("Explosion_Smoke"), flare = layer("Flash");
      check(flames.length && flames.every(p => Math.hypot(...p.world.map((v,i) => v - muzzle[i])) < 0.01) &&
        flare.length && flare.every(p => signedDistance(p) > 10) && smoke.length && smoke.every(p => signedDistance(p) < 0),
        "expected muzzle fire, forward flare and rear exhaust in the rendered particles");
      for (let i = 0; i < 2; i++) await step();
      const flash = window.paint.effects.find(fx => fx.system === "jinx/rocket_cast");
      check(flash && Math.hypot(...flash.position.map((v, i) =>
        v - window.muzzle(pose().rig, "Cstm_Buffbone_Rocket_Launcher")[i])) < 0.01, "detached rocket muzzle");
      const direction = window.castDirection(pose().rig, flash.system);
      const projected = (direction[0] * (to[0] - from[0]) + direction[2] * (to[1] - from[1])) /
        Math.hypot(to[0] - from[0], to[1] - from[1]);
      check(projected > 0.8, "rocket muzzle is not directed toward the target");
      const flight = window.rocketFlightGeometry(pose().rig);
      check(flight && Math.hypot(flight.offset[0], flight.offset[1] + 20, flight.offset[2]) < 0.01 &&
        flight.turn < 0.001 && flight.indices >= 6, "rocket light tipped with the missile or trail disappeared");
    }
    // Different-sized moving targets must leave the same ground ring behind.
    for (const card of ["garen", "sion", "nocturne"]) {
      await edit({ action: "clear" });
      await edit({ action: "deploy", card, team: 1, x: 380, y: 620 });
      const victim = window.frame.lab.selected;
      const ready = window.frame.units.find(u => u.id === victim).readyTick;
      await edit({ action: "deploy", card: "jinx", team: 0, x: 380, y: 820 });
      const firstHit = () => window.frame.presentation.events.find(e =>
        e.tick > ready && e.fact.kind === "projectileHit" &&
        e.fact.data.source_kind === "jinx" && e.fact.data.target === victim);
      await until(firstHit);
      const impact = firstHit(), center = impact.fact.data.splash[0];
      const air = card === "nocturne";
      check(impact.fact.data.splash[2] === air, "incorrect impact layer for " + card);
      let moved = false;
      for (let n = 0; n < 7; n++) {
        await step();
        const fx = window.paint.effects.find(fx => fx.key === "hit/" + impact.seq);
        if (!fx) continue;
        checkBlast(impact, fx, air ? 90 : 0);
        const ground = window.paint.effects.find(fx => fx.key === "hit/" + impact.seq + "/ground");
        if (!ground) continue;
        checkBlast(impact, ground, air ? 90 : 0);
        const target = window.frame.units.find(u => u.id === victim);
        moved ||= target && Math.hypot(target.x - center.x, target.y - center.y) > 2;
      }
      check(moved, "moving target did not leave its burst: " + card);
    }
    await edit({ action: "clear" });
    const dummies = [];
    for (const x of [380, 420, 460]) {
      await edit({ action: "deploy", card: "training_dummy", team: 1, x, y: 740 });
      dummies.push(window.frame.lab.selected);
    }
    await edit({ action: "deploy", card: "jinx", team: 0, x: 380, y: 820 });
    const hits = () => window.frame.presentation.events.filter(e =>
      e.fact.kind === "damage" && e.fact.data.source === unit().id);
    await until(() => hits().some(e => e.fact.data.target === dummies[0]));
    const loss = dummies.map(id => hits().find(e => e.fact.data.target === id)?.fact.data.lost ?? 0);
    check(loss[0] > 0 && loss[1] === loss[0] && loss[2] === 0, "splash boundary: " + loss);
    await step();
    const explosion = window.paint.effects.filter(fx =>
      fx.system === "jinx/rocket_hit" || fx.system === "jinx/rocket_ground");
    check(explosion.length === 2 && new Set(explosion.map(fx => fx.system)).size === 2,
      "one rocket must play both systems exactly once across both victims");
    check(explosion[0].start === explosion[1].start &&
      explosion[0].position.every((v,i) => v === explosion[1].position[i]) &&
      explosion[0].scale.every((v,i) => v === explosion[1].scale[i]), "blast layers separated");
    await edit({ action: "clear" });
    await edit({ action: "deploy", card: "training_dummy", team: 1, x: 380, y: 740 });
    await edit({ action: "deploy", card: "jinx", skill: "jinx.switcheroo", team: 0, x: 380, y: 780 });
    await until(() => window.frame.tick >= unit().readyTick);
    await edit({ action: "cast" });
    const release = () => window.frame.presentation.events.find(e => e.tick === window.frame.tick &&
      e.fact.kind === "fired" && e.fact.data[0] === unit().id && unit().alternateForm);
    await until(release);
    const pointBlank = release().fact.data[2];
    const impact = window.frame.presentation.events.find(e => e.tick === window.frame.tick &&
      e.fact.kind === "projectileHit" && e.fact.data.projectile === pointBlank);
    check(impact &&
      !window.frame.shots.some(s => s.id === pointBlank), "expected same-tick impact");
    check(window.paint.effects.some(fx => fx.key === "shot/" + pointBlank && fx.system === "jinx/bullet"),
      "point-blank minigun lost its projectile");
    const noHit = () => !window.paint.effects.some(fx => fx.key === "hit/" + impact.seq || fx.key.startsWith("hit/" + impact.seq + "/"));
    check(noHit(), "ordinary minigun impact emitted a hit effect");
    const bullets = window.layerInstances(pose().rig, "jinx/bullet", "bullet");
    check(bullets.length === 2 && Math.hypot(...bullets[0].position.map((v,i) => v - bullets[1].position[i])) > 1,
      "expected two spatially distinct rendered missile heads");
    const releaseTick = window.frame.tick;
    const damage = window.frame.presentation.events.filter(e => e.fact.kind === "damage" &&
      e.fact.data.source === unit().id && e.tick === releaseTick);
    check(damage.length === 1, "bullet burst resolved damage more than once");
    await step();
    check(noHit(), "ordinary minigun impact emitted a delayed hit effect");
    check(!window.paint.effects.some(fx => fx.key === "shot/" + pointBlank), "point-blank bullet lingered");
    const flash = window.paint.effects.find(fx => fx.start === releaseTick && fx.system.startsWith("jinx/bullet_cast_"));
    check(flash?.system === "jinx/bullet_cast_close", "missing close-range gun flash");
    const barrelMuzzle = window.muzzle(pose().rig, "Cstm_Buffbone_Minigun");
    check(Math.hypot(...flash.position.map((v,i) => v - barrelMuzzle[i])) < 0.01,
      "gun flash detached from the recoiling muzzle");
    const layer = name => window.layerInstances(pose().rig, flash.system, name);
    check(layer("Muzzle_Flash").length && layer("bullet_Shell").length, "missing gun flash or shell ejection");
    const tracers = new Set(layer("bullet").map(p => p.id));
    await step();
    for (const p of layer("bullet")) tracers.add(p.id);
    check(tracers.size >= 2, "missing successive muzzle tracers");
    // The four Cas systems have their own tracers. Each shot also has one
    // independent Mis system, including the same-tick impact checked above.
    for (const [distance, variant] of [[80, "close"], [120, "short"], [160, "medium"], [200, "long"]]) {
      await edit({ action: "clear" });
      await edit({ action: "deploy", card: "training_dummy", team: 1, x: 380, y: 740 });
      await edit({ action: "deploy", card: "jinx", skill: "jinx.switcheroo", team: 0, x: 380, y: 740 + distance });
      await until(() => window.frame.tick >= unit().readyTick);
      await edit({ action: "cast" });
      await until(release);
      const {seq, tick, fact} = release();
      const missile = window.paint.effects.filter(fx => fx.key === "shot/" + fact.data[2]);
      check(missile.length === 1 && missile[0].system === "jinx/bullet" &&
        window.layerInstances(pose().rig, "jinx/bullet", "bullet").length === 2,
        "expected one missile with two heads at " + distance);
      await step();
      const casts = window.paint.effects.filter(fx => fx.start === tick && fx.system.startsWith("jinx/bullet_cast_"));
      check(casts.length === 1 && casts[0].key === "muzzle/" + seq &&
        casts[0].system === "jinx/bullet_cast_" + variant, "wrong muzzle burst at " + distance);
      for (const layer of ["Muzzle_Flash", "Flash", "bullet", "bullet_Shell"])
        check(window.layerInstances(pose().rig, casts[0].system, layer).length,
          "missing " + variant + " layer " + layer);
      if (distance === 200) {
        await step();
        check(window.darkTrail(pose().rig), "dark missile trail has no strip or moving texture coordinates");
      }
    }
    for (const alternate of [false, true]) {
      await edit({ action: "clear" });
      await edit({ action: "deploy", card: "nocturne", team: 1, x: 380, y: 690 });
      const target = window.frame.lab.selected;
      await edit({ action: "deploy", card: "jinx", skill: "jinx.switcheroo", team: 0, x: 380, y: 850 });
      await until(() => window.frame.tick >= unit().readyTick);
      if (alternate) await edit({ action: "cast" });
      const aimedShot = () => window.frame.presentation.events.find(e => e.tick === window.frame.tick &&
        e.fact.kind === "fired" && e.fact.data[0] === unit().id && e.fact.data[1] === target);
      await until(aimedShot);
      const fired = aimedShot(), origin = window.muzzle(pose().rig,
        alternate ? "Cstm_Buffbone_Minigun" : "Cstm_Buffbone_Rocket_Launcher");
      const victim = window.frame.units.find(u => u.id === target);
      const dx = victim.x - window.frame.map.width / 2 - origin[0];
      const dz = victim.y - window.frame.map.height / 2 - origin[2];
      await step();
      const cast = window.paint.effects.find(fx => fx.key === "muzzle/" + fired.seq);
      if (!alternate) checkSmokeOrigin();
      const direction = cast && window.castDirection(pose().rig, cast.system);
      if (alternate) {
        check(direction?.[1] > 0.1 && origin[1] < 140, "minigun failed to aim up at an airborne unit");
      } else {
        const targetHeight = origin[1] + direction[1] * Math.hypot(dx, dz) / Math.hypot(direction[0], direction[2]);
        check(Math.abs(targetHeight - 140) < 1, "rocket muzzle aimed at height " + targetHeight);
      }
    }
    for (const team of [0, 1]) {
      await edit({ action: "clear" });
      const tower = window.frame.units.find(u => u.kind === "princess_tower" && u.team !== team);
      await edit({ action: "deploy", card: "jinx", team, x: tower.x, y: tower.y + (team ? -145 : 145) });
      const towerHit = () => window.frame.presentation.events.find(e => e.fact.kind === "projectileHit" &&
        e.fact.data.source_kind === "jinx" && e.fact.data.target === tower.id);
      await until(towerHit);
      const hit = towerHit();
      await step();
      const burst = window.paint.effects.find(fx => fx.key === "hit/" + hit.seq);
      const ground = window.paint.effects.find(fx => fx.key === "hit/" + hit.seq + "/ground");
      checkBlast(hit, ground);
      checkBlast(hit, burst);
      check(burst.start === ground.start && window.receiverBlast(pose().rig),
        "tower explosion must apply receiver occlusion to both systems");
      await step();
      const later = window.paint.effects.find(fx => fx.key === burst.key);
      check(later.position.every((v,i) => v === burst.position[i]), "tower impact drifted");
    }
    await edit({ action: "clear" });
    await edit({ action: "deploy", card: "pix_single", team: 1, x: 380, y: 740 });
    const pix = window.frame.lab.selected;
    await edit({ action: "deploy", card: "jinx", team: 0, x: 380, y: 820 });
    const killingHit = () => window.frame.presentation.events.find(e => e.fact.kind === "projectileHit" &&
      e.fact.data.source_kind === "jinx" && e.fact.data.target === pix);
    await until(killingHit);
    const fatal = killingHit();
    check(fatal.fact.data.splash[2] && window.frame.presentation.events.some(e =>
      e.tick === fatal.tick && e.fact.kind === "died" && e.fact.data === pix), "expected lethal airborne hit");
    await step();
    for (const suffix of ["", "/ground"])
      checkBlast(fatal, window.paint.effects.find(fx => fx.key === "hit/" + fatal.seq + suffix), 90);
    await edit({ action: "clear" });
    await edit({ action: "deploy", card: "demacian_standard", team: 1, x: 380, y: 740 });
    await edit({ action: "deploy", card: "jinx", team: 0, x: 380, y: 880 });
    const excited = () => unit()?.visual?.structureHaste;
    const activeFx = system => window.paint.effects.filter(fx => fx.system === "jinx/" + system && fx.particles > 0);
    await until(excited);
    const [onset, initialEnd] = excited();
    check(initialEnd - onset === 120, "incorrect passive window");
    await step();
    check(activeFx("passive_on_kill").length === 1 && activeFx("passive_buff").length === 1,
      "missing passive activation or speed lines after a structure kill");
    check(window.layerInstances(pose().rig, "jinx/passive_on_kill", "Cloud").length &&
      window.layerInstances(pose().rig, "jinx/passive_on_kill", "Flash").length, "missing native activation layers");
    const center = window.muzzle(pose().rig, "C_Buffbone_Glb_Center_Loc");
    const burst = activeFx("passive_on_kill")[0], streak = activeFx("passive_buff")[0];
    const nativeScale = 0.4;
    check([burst, streak].every(fx => fx.scale.every(k => Math.abs(k - nativeScale) < 1e-5)) &&
      Math.hypot(...burst.position.map((v,i) => v - center[i])) < 0.01, "passive scale or center attachment");
    const lines = window.layerInstances(pose().rig, streak.system, "Streaks");
    check(Math.abs(streak.position[1]) < 0.01 && lines.length &&
      lines.every(p => p.position[1] >= 100 && p.position[1] <= 200 && p.position[2] >= 69 && p.position[2] <= 81),
      "unexpected native speed line offsets " + JSON.stringify([streak, lines]));
    await edit({ action: "deploy", card: "demacian_standard", team: 1, x: 380, y: 740 });
    await until(() => excited()?.[1] > initialEnd);
    const refreshed = window.frame.tick;
    await step();
    const reflash = activeFx("passive_on_kill");
    check(excited()[0] === onset && reflash.length === 1 && reflash[0].start === refreshed &&
      activeFx("passive_buff").length === 1 && activeFx("passive_buff")[0].start === onset,
      "a refresh must flash again without restarting the speed lines");
    check(window.layerInstances(pose().rig, "jinx/passive_on_kill", "Cloud").length &&
      window.layerInstances(pose().rig, "jinx/passive_on_kill", "Flash").length, "missing refreshed blue burst");
    document.dispatchEvent(new Event("visibilitychange"));
    await painted();
    await until(() => activeFx("passive_on_kill").length > 0, 5);
    check(activeFx("passive_on_kill").length === 1 && activeFx("passive_on_kill")[0].start === refreshed,
      "recovering during a refresh duplicated the blue flash or reset its clock");
    await until(() => window.frame.tick > refreshed + 20);
    document.dispatchEvent(new Event("visibilitychange"));
    await painted();
    await until(() => activeFx("passive_buff").length > 0, 12);
    check(!activeFx("passive_on_kill").length, "recovered renderer replayed the passive activation");
    const end = excited()[1];
    await until(() => window.frame.tick >= end);
    check(!excited() && activeFx("passive_buff").every(fx => fx.cutoff !== undefined), "expired passive kept emitting");
    // Recheck new casts and passive particles while Wild Growth is active.
    await edit({action: "clear"});
    await edit({action: "deploy", card: "demacian_standard", team: 1, x: 380, y: 740});
    await edit({action: "deploy", card: "jinx", skill: "jinx.switcheroo", team: 0, x: 380, y: 880});
    await edit({action: "deploy", card: "lulu", skill: "lulu.wild-growth", team: 0, x: 400, y: 910});
    await until(() => window.frame.tick >= 24);
    await edit({action: "cast"});
    await until(() => unit().radius > 23);
    const grownAt = window.frame.tick;
    const grownEffects = new Set();
    for (let i = 0; i < 80; i++) {
      for (const fx of window.paint.effects) {
        if (!fx.system.startsWith("jinx/") || fx.start < grownAt || !fx.particles) continue;
        check(unit().radius > 23, "growth expired before sampling");
        const splash = ["jinx/rocket_hit", "jinx/rocket_ground"].includes(fx.system);
        check(fx.scale.every(k => Math.abs(k - (splash ? 0.18 : nativeScale)) < 1e-5), "unexpected grown scale " + fx.system);
        grownEffects.add(fx.system);
      }
      if (grownEffects.has("jinx/passive_buff") && !unit().alternateForm) {
        await edit({action: "deploy", card: "training_dummy", team: 1, x: 380, y: 740});
        await edit({action: "select", id: unit().id});
        await edit({action: "cast"});
      }
      if ([...grownEffects].some(s => s.startsWith("jinx/bullet_cast_"))) break;
      await step();
    }
    for (const system of ["rocket_cast", "rocket", "rocket_hit", "rocket_ground", "passive_on_kill", "passive_buff", "bullet"])
      check(grownEffects.has("jinx/" + system), "no grown sample " + system);
    check([...grownEffects].some(s => s.startsWith("jinx/bullet_cast_")), "no grown minigun cast");
    return { effects: [...effects].filter((id) => id.startsWith("jinx/")).sort(), shots };
  });
  assert.deepEqual(
    result.effects,
    [
      "bullet",
      "bullet_cast_close",
      "bullet_cast_long",
      "bullet_cast_medium",
      "bullet_cast_short",
      "passive_buff",
      "passive_on_kill",
      "rocket",
      "rocket_cast",
      "rocket_ground",
      "rocket_hit",
    ].map((k) => "jinx/" + k),
  );
  for (const name of result.effects) {
    assert.ok(requested.has(assets[name].file), name + " definition was not loaded");
  }
  assert.deepEqual([...models].sort(), ["jinx-switcheroo.glb", "jinx.glb"]);
  assert.deepEqual(errors, []);
  console.table(result.shots);
  console.log(
    "Verified both weapon swaps, muzzle aim and recoil, multi-bullet fire and trails, rocket impacts at ground and air height, and structure haste activation, refresh, recovery and expiry.",
  );
} finally {
  await browser.close();
}
