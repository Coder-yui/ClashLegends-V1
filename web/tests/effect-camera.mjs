// Exercise the actual inspector while a particle frame is paused.
import assert from "node:assert/strict";
import artScales from "../src/model-art-scales.json" with { type: "json" };
import rules from "../../content/battle_rules.json" with { type: "json" };
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [kind, system] of [["final_spark", "final_spark/beam"], ["jinx", "jinx/rocket_hit"]]) {
    const page = await browser.newPage({
      baseURL: process.env.LOBBY_URL ?? "http://127.0.0.1:4317",
      viewport: { width: 1200, height: 800 },
    });
    await page.addInitScript(() => {
      window.__THREE_DEVTOOLS__ = new EventTarget();
      window.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
        if (detail.domElement?.getAttribute("aria-label") !== "原生粒子预览") return;
        const render = detail.render;
        detail.render = function (scene, camera) {
          window.fxCamera = camera;
          window.fxScene = scene;
          return render.call(this, scene, camera);
        };
      });
    });
    await page.goto("/play/workbench?view=effects&model=" + kind);
    await page.getByRole("combobox", { name: "原生特效" }).click();
    await page.getByRole("option").and(page.locator('[data-value="' + system + '"]')).click();
    await page.getByText("战场尺寸 · 按玩法范围校准，忽略单位增幅", {exact: true}).waitFor();
    const canvas = page.getByLabel("原生粒子预览");
    await page.waitForFunction(id => window.fxCamera &&
      document.querySelector(".wb-fx canvas")?.dataset.system === id, system);
    const time = page.getByLabel("特效时间"), zoom = page.getByLabel("缩放", { exact: true });
    await time.fill("0.17");
    await page.waitForFunction(() => Number(document.querySelector(".wb-fx canvas").dataset.particles) > 0);
    const read = () => page.evaluate(() => ({
      position: window.fxCamera.position.toArray(),
      quaternion: window.fxCamera.quaternion.toArray(),
      zoom: window.fxCamera.zoom,
    }));
    const start = await read();
    const toggle = page.getByRole("button", { name: "显示作用范围" });
    const guideVisible = visible => page.waitForFunction(v =>
      window.fxScene.getObjectByName("workbench-effect-range")?.visible === v, visible);
    const guideDimensions = () => page.evaluate(() => {
      const guide = window.fxScene.getObjectByName("workbench-effect-range");
      return guide.children.filter(o => o.visible).map(o => o.scale.toArray());
    });
    const gridStep = () => page.evaluate(() => {
      const grid = window.fxScene.getObjectByProperty("type", "GridHelper");
      const lines = grid.geometry.getAttribute("position");
      return (lines.getZ(4) - lines.getZ(0)) * grid.matrixWorld.elements[10];
    });
    await page.getByText("每格 40 × 40 战场单位").waitFor();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    const box = await canvas.boundingBox();
    // Compare the paused canvas below the floating controls, excluding all labels.
    const sample = () => page.screenshot({ clip: {
      x: box.x + 2, y: box.y + box.height * 0.38,
      width: box.width - 4, height: box.height * 0.60,
    } });
    const withoutGuide = await sample();
    await toggle.focus();
    await toggle.press("Space");
    await guideVisible(true);
    const scales = await guideDimensions();
    assert.equal(scales.length, 1);
    if (kind === "jinx") assert.ok(Math.abs(scales[0][0] - 250) < 0.001);
    else {
      assert.deepEqual(scales[0], [165, 1, 3410]);
      const [width, length] = await page.evaluate(() => {
        const beam = window.fxScene.getObjectByName("workbench-effect-range").children[2];
        return [beam.matrixWorld.elements[0], beam.matrixWorld.elements[10]];
      });
      const step = await gridStep();
      assert.ok(Math.abs(width / step - 1) < 1e-6 && Math.abs(length / step - 20) < 1e-6,
        "40 by 800 battlefield units cover one by twenty square cells");
    }
    assert.deepEqual(await read(), start);
    assert.ok(!withoutGuide.equals(await sample()), "range guide paints the paused canvas");
    const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 90, y - box.height * 0.24, { steps: 8 });
    await page.mouse.up();
    await page.mouse.wheel(0, -150);
    await page.waitForFunction(() => window.fxCamera.zoom > 1.05);
    const moved = await read();
    assert.ok(Math.abs(moved.position[0] - start.position[0]) > 50);
    assert.ok(Math.abs(moved.position[1] - start.position[1]) > 50);
    assert.ok(Math.abs(Number(await zoom.inputValue()) - moved.zoom) <= 0.051);
    const reset = page.getByRole("button", { name: "复位视角" });
    await zoom.focus();
    await zoom.press("End");
    assert.equal((await read()).zoom, 4);
    await reset.focus();
    await reset.press("Enter");
    const restored = await read();
    for (const prop of ["position", "quaternion"])
      restored[prop].forEach((v, i) => assert.ok(Math.abs(v - start[prop][i]) < 1e-7, prop));
    assert.equal(restored.zoom, 1);
    assert.equal(Number(await zoom.inputValue()), 1);
    assert.equal(Number(await time.inputValue()), 0.17);
    await page.getByRole("button", { name: "播放特效" }).waitFor();
    const pick = async (card, effect, hasRange = true) => {
      await page.getByRole("button", { name: "选择对象" }).click();
      await page.getByRole("dialog").locator('[data-value="' + card + '"]').click();
      await page.getByRole("button", { name: "关闭", exact: true }).click();
      await page.getByRole("combobox", { name: "原生特效" }).click();
      await page.getByRole("option").and(page.locator('[data-value="' + effect + '"]')).click();
      await page.waitForFunction(id => document.querySelector(".wb-fx canvas")?.dataset.system === id, effect);
      // Selecting a card mounts a playing inspector. Filling zero when the
      // thumb is already at zero is a no-op and leaves playback running.
      const pause = page.getByRole("button", { name: "暂停特效" });
      if (await pause.isVisible()) await pause.click();
      await page.getByRole("button", { name: "播放特效" }).waitFor();
      assert.equal(await toggle.count(), hasRange ? 1 : 0, effect);
      await guideVisible(hasRange);
      if (!hasRange) assert.equal(await page.locator(".wb-fx-measure").count(), 0);
    };
    if (kind === "jinx") {
      const basis = page.getByLabel("实战缩放依据");
      assert.match(await basis.innerText(), /RocketAoERadius/);
      await pick("siege_minion", "baron/siege_hit");
      assert.equal((await guideDimensions())[0][0] / await gridStep(), 1.5, "60-unit splash radius covers one and a half 40-unit map tiles");
      for (const system of ["baron/siege_flight", "baron/siege_glow"]) {
        await pick("siege_minion", system, false);
        assert.ok(Math.abs(await gridStep() - 1 / artScales.siege_minion) < .01, "40 battlefield units in native particle space");
      }
      const mount = page.getByRole("button", { name: "挂载到模型" });
      await mount.click();
      await page.waitForFunction(() => document.querySelector("canvas[data-model]")?.dataset.system === "baron/siege_glow");
      assert.equal(await gridStep(), 40, "mounted rig uses battlefield units directly");
      await mount.click();
      await page.locator('canvas[data-system="baron/siege_glow"]:not([data-model])').waitFor();
      await guideVisible(false);
      assert.ok(Math.abs(await gridStep() - 1 / artScales.siege_minion) < .01);
      // The timer starts above the egg. The hatch is at ground level even
      // when the mounted bird is already flying above the burst.
      for (const effect of ["anivia/egg_timer", "anivia/rebirth"]) {
        await pick("anivia", effect, false);
        for (const mounted of [false, true]) {
          if (mounted) await mount.click();
          const host = mounted ? "[data-model]" : ":not([data-model])";
          await page.locator(`canvas[data-system="${effect}"]${host}`).waitFor();
          await time.fill("0.25");
          const samples = await page.evaluate(name => {
            const root = window.fxScene.getObjectByName(name);
            const points = name === "anivia/egg_timer"
              ? [[0, 0, 0], [0, 1000, 0], [0, 19.246 * 60, 0]]
              : [[0, 0, 0], [-110, 14, 0], [110, 70, 0], [0, 350, 0]];
            return points.map(p => root.localToWorld(root.position.clone().fromArray(p))
              .project(window.fxCamera).toArray());
          }, effect);
          assert(samples.every(([x, y]) => Math.abs(x) < .95 && Math.abs(y) < .95),
            effect + " clipped at default zoom " + JSON.stringify(samples));
        }
        await mount.click();
        await page.locator(`canvas[data-system="${effect}"]:not([data-model])`).waitFor();
      }
      // The idle bounds miss the entrance arc, the top of a leap and the
      // airborne death burst. Check the submitted particles in clip space.
      for (const [card, effect, age] of [
        ["ivern", "daisy/spawn", 0.34],
        ["garen", "garen/anim_q_jump_blur", 0.24],
        ["teemo", "teemo/death_explosion", 0.91],
      ]) {
        await pick(card, effect, false);
        await zoom.press("End");
        await mount.click();
        await page.locator(`canvas[data-system="${effect}"][data-model]`).waitFor();
        await reset.click();
        await page.waitForFunction(() => window.fxCamera.zoom === 1);
        const before = await read();
        await time.fill(String(age));
        await page.waitForFunction(() => Number(document.querySelector(".wb-fx canvas").dataset.particles) > 0);
        const [inside, total] = await page.evaluate(name => {
          const root = window.fxScene.getObjectByName(name);
          let inside = 0, total = 0;
          root.traverseVisible(mesh => {
            if (!mesh.geometry?.isInstancedBufferGeometry) return;
            const p = mesh.geometry.getAttribute("p0");
            for (let i = 0; i < mesh.geometry.instanceCount; i++) {
              const v = mesh.position.clone().set(p.getY(i), p.getZ(i), p.getW(i));
              mesh.localToWorld(v).project(window.fxCamera);
              if (Math.abs(v.x) < .97 && Math.abs(v.y) < .97 && Math.abs(v.z) <= 1) inside++;
              total++;
            }
          });
          return [inside, total];
        }, effect);
        assert.ok(total > 0 && inside >= .9 * total, effect + " in view " + inside + "/" + total);
        assert.deepEqual(await read(), before);
        await mount.click();
        await page.locator(`canvas[data-system="${effect}"]:not([data-model])`).waitFor();
      }
      // Inspect the posed bone as well as the root. A split hit clip can
      // snap a weapon after mixing, and a fan has no centre ray to stand in
      // for the other seven. Scrub back through release on the same actor.
      for (const [card, system, bone, count, ready] of [
        ["ashe", "ashe/volley", "Bow_01", 8, true],
        ["graves", "graves/missile", "buffbone_cstm_weapona", 6, true],
        ["twisted_fate", "twistedfate/blue", "R_Hand", 1, true],
        ["teemo", "teemo/blind", "Blowgun1", 1, true],
        ["samira", "samira/bullet", "Pistol_Muzzle", 1, false],
        ["tristana", "gwen_tristana/missile", "Buffbone_Glb_Weapon_1", 1, true],
      ]) {
        await pick(card, system, card === "ashe" || card === "twisted_fate");
        await mount.click();
        await page.locator(`canvas[data-system="${system}"][data-model]`).waitFor();
        const sample = async age => {
          await time.fill(String(age));
          return page.evaluate(async ([system, bone]) => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const scene = window.fxScene;
            const point = o => o.getWorldPosition(o.position.clone());
            const socket = point(scene.getObjectByName(bone));
            const roots = scene.getObjectsByProperty("name", system);
            return { distances: roots.map(r => point(r).distanceTo(socket)), x: roots.map(r => point(r).x),
              drawn: Number(document.querySelector(".wb-fx canvas").dataset.particles) };
          }, [system, bone]);
        };
        const first = await sample(0);
        assert.equal(first.distances.length, count, system);
        assert.ok(first.distances.every(d => d < .001), system + " release joint " + first.distances);
        assert.equal(first.drawn > 0, ready, system);
        const later = await sample(.1);
        assert.ok(later.drawn > 0, system + " in flight");
        if (card === "ashe") {
          assert.equal(new Set(later.x).size, 8);
          assert.ok(Math.min(...later.x) < -38 && Math.max(...later.x) > 38);
        }
        if (card === "graves") {
          assert.equal(new Set(later.x).size, 6);
          assert.ok(Math.abs(Math.max(...later.x) - 220 * Math.sin(14 * Math.PI / 180)) < .001);
        }
        if (card === "twisted_fate") assert.ok(later.x[0] < -27, "blue card takes the left ray");
        assert.deepEqual(await sample(0), first, system + " seek back to release");
        await mount.click();
        await page.locator(`canvas[data-system="${system}"]:not([data-model])`).waitFor();
      }
      for (const [system, start, end, seconds] of [
        ["ziggs/basic", 18, 160, .4], ["ziggs/missile", 18, 160, .4],
        ["ziggs/missile2", 160, 220, .2], ["ziggs/missile3", 220, 280, .2],
      ]) {
        await pick("ziggs", system, false);
        await mount.click();
        await page.locator(`canvas[data-system="${system}"][data-model]`).waitFor();
        const sample = async t => {
          await time.fill(String(t));
          return page.evaluate(async name => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const root = window.fxScene.getObjectByName(name);
            return [...root.position.toArray(), Number(document.querySelector(".wb-fx canvas").dataset.particles)];
          }, system);
        };
        const first = await sample(0);
        assert.equal(first[2], start, system);
        assert.ok(first[3] > 0 && (start === 18 ? first[1] > 28 : first[1] === 0));
        const middle = await sample(.05);
        assert.ok(middle[1] > first[1] && middle[2] > start);
        const landing = await sample(seconds);
        assert.ok(Math.abs(landing[1]) < .001 && Math.abs(landing[2] - end) < .001 && landing[3] > 0);
        assert.deepEqual(await sample(0), first);
        await mount.click();
        await page.locator(`canvas[data-system="${system}"]:not([data-model])`).waitFor();
      }
      // Q offsets the blade by opposite amounts on the two legs. Measure
      // the submitted blade, not just its moving particle system.
      let throwHeight;
      for (const system of ["sivir/blade", "sivir/return"]) {
        await pick("sivir", system, false);
        await mount.click();
        await page.locator(`canvas[data-system="${system}"][data-model]`).waitFor();
        const sample = async t => {
          await time.fill(String(t));
          return page.evaluate(async name => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const scene = window.fxScene;
            const root = scene.getObjectByName(name);
            const mesh = root.getObjectByName("blade");
            const held = scene.getObjectByName("ReturningWeapon").visible;
            if (!mesh?.visible) return { held };
            const p = mesh.geometry.getAttribute("p0");
            const blade = mesh.localToWorld(mesh.position.clone().set(p.getY(0), p.getZ(0), p.getW(0)));
            const joint = scene.getObjectByName("Buffbone_Glb_Channel_Loc");
            return { held, y: blade.y, z: blade.z, gap: blade.distanceTo(joint.getWorldPosition(joint.position.clone())) };
          }, system);
        };
        const first = await sample(0);
        assert.equal(first.held, false);
        if (system === "sivir/blade") {
          assert.ok(first.gap < .001, "release at the original joint");
          throwHeight = first.y;
          assert.ok(Math.abs((await sample(.2)).z - 100) < .001);
          assert.deepEqual(await sample(.45), { held: false });
        } else {
          assert.ok(Math.abs(first.y - throwHeight) < .001 && Math.abs(first.z - 200) < .001);
          assert.ok(Math.abs((await sample(.25)).z - 100) < .001);
          assert.deepEqual(await sample(.5), { held: true });
        }
        assert.deepEqual(await sample(0), first, system + " seek back");
        await mount.click();
        await page.locator(`canvas[data-system="${system}"]:not([data-model])`).waitFor();
      }
      // Read the uniforms submitted for the connection itself. The open
      // missile's particle origin is offset from the end of the cable.
      let turn;
      for (const system of ["azir/beam", "blitzcrank/qmis", "blitzcrank/qreturn"]) {
        const azir = system === "azir/beam";
        await pick(azir ? "azir" : "blitzcrank", system, false);
        await mount.click();
        await page.locator(`canvas[data-system="${system}"][data-model]`).waitFor();
        const sample = async t => {
          await time.fill(String(t));
          return page.evaluate(async ([name, beam]) => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const scene = window.fxScene;
            const root = scene.getObjectByName(name);
            const socket = scene.getObjectByName(beam ? "Buffbone_Glb_Weapon_1" : "R_hand");
            const start = socket.getWorldPosition(root.position.clone());
            let link;
            root.traverseVisible(o => {
              const u = o.material?.uniforms;
              if (beam ? u?.beamLength?.value > 0 : u?.cable?.value) link = u;
            });
            if (!link) throw Error(name + " missing beam");
            const a = beam ? root.position.clone() : root.localToWorld(link.cableStart.value.clone());
            const b = root.localToWorld(beam ? a.clone().set(0, 0, link.beamLength.value) : link.cableEnd.value.clone());
            return { gap: a.distanceTo(start), tip: b.toArray(),
              hidden: scene.getObjectByName("R_hand_grab")?.matrix.determinant() === 0 };
          }, [system, azir]);
        };
        const mid = await sample(.15);
        assert.ok(mid.gap < .001, system + " wrist");
        if (azir) {
          assert.ok(Math.abs(mid.tip[0]) < .001 && Math.abs(mid.tip[2] - 240) < .001);
        } else {
          assert.ok(mid.hidden, system + " duplicate hand");
          const flip = await sample(system === "blitzcrank/qmis" ? .3 : 0);
          assert.ok(flip.gap < .001 && flip.hidden && Math.abs(flip.tip[2] - 180) < .001);
          if (turn) assert.ok(flip.tip.every((x, i) => Math.abs(x - turn[i]) < .001));
          turn = flip.tip;
          assert.deepEqual(await sample(.15), mid);
        }
        await mount.click();
        await page.locator(`canvas[data-system="${system}"]:not([data-model])`).waitFor();
      }
      await pick("jayce", "jayce/field");
      assert.match(await basis.innerText(), /95 ÷ 250 = 0.38.*亮环实测/);
      await pick("aatrox", "aatrox/aa_trail_01", false);
      assert.ok((await basis.innerText()).includes(`A ${artScales.aatrox} × 40 = ${Number((artScales.aatrox * 40).toFixed(5))}`));
      await pick("aatrox", "aatrox/passive_hit", false);
      assert.match(await basis.innerText(), /受击初值 0\.4/);
      await page.locator(".wb-emitter-list small").filter({hasText: "尺寸 0.005 · 偏移 0.005"}).first().waitFor();
      await pick("freeze", "freeze/iceborn");
      assert.equal(await mount.count(), 0);
      assert.match(await basis.innerText(), /减速外缘半径 137.5/);
      await pick("sett", "sett/warning");
      const measure = await page.locator(".wb-fx-measure").boundingBox();
      assert.ok(measure.x >= 0 && measure.x + measure.width <= page.viewportSize().width);
      assert.equal((await guideDimensions()).length, 2);
    } else {
      for (const [card, stages, source, target] of [
        ["severing_bolt", ["warning", "warning_red", "impact"], 244, 65],
        ["pool_of_reflection", ["area", "area_red"], 317, 110],
      ]) {
        for (const stage of stages) {
          await pick(card, card + "/" + stage);
          assert.ok(Math.abs((await guideDimensions())[0][0] - source) < .001);
          assert.ok(Math.abs(source / await gridStep() - target / 40) < 1e-6);
          assert.match(await page.getByLabel("实战缩放依据").innerText(), /Ring_A/);
        }
      }
      for (const stage of ["warning", "cage", "meteor", "impact"]) {
        const e = stage === "warning" || stage === "cage";
        const source = e ? 348 : 199, target = e ? 120 : 65;
        for (const suffix of ["", "_red"]) {
          await pick("event_horizon", "event_horizon/" + stage + suffix);
          await page.getByText("半径 " + target + "（战场单位）").waitFor();
          assert.ok(Math.abs((await guideDimensions())[0][0] - source) < .001);
          assert.ok(Math.abs(source / await gridStep() - target / 40) < 1e-6);
          assert.match(await page.getByLabel("实战缩放依据").innerText(), e ? /GroundRing/ : /Range2/);
        }
      }
      await pick("convergent_pulse", "convergent_pulse/pulse");
      await page.getByText("半径 105（战场单位）").waitFor();
      assert.ok(Math.abs((await guideDimensions())[0][0] - 378.6847) < 0.001);
      assert.ok(Math.abs(378.6847 / await gridStep() - 105 / 40) < 1e-6);
      await page.getByRole("button", { name: "强化", exact: true }).click();
      await page.getByText("半径 130（战场单位）").waitFor();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.ok(Math.abs(378.6847 / await gridStep() - 130 / 40) < 1e-6);
      await pick("convergent_pulse", "convergent_pulse/hit", false);
      assert.match(await page.getByLabel("实战缩放依据").innerText(), /仅供展台预览/);
      await time.fill("0.1");
      await page.waitForFunction(() => window.fxScene.getObjectByName("convergent_pulse/hit")
        ?.getObjectByName("Hit_Flare")?.visible);
      for (const system of ["area", "area_red", "cast"]) {
        await pick("corrosion", "corrosion/" + system);
        assert.match(await page.getByLabel("实战缩放依据").innerText(), /110 ÷ 264 = 0\.41667/);
        assert.equal((await guideDimensions())[0][0], 264);
      }
      await pick("tidal_wave", "tidal_wave/wave");
      // The carrier reaches 440 at 1.375 s. Bound meshes stay through the
      // last active tick, disappear at release, and return on backward seek.
      for (const [age, z, active] of [[0.45, 450, true], [1.35, 1350, true], [1.38, 1375, true],
        [1.4, 1375, false], [0.45, 450, true]]) {
        await time.fill(String(age));
        await page.waitForFunction(({ z, active }) => {
          const wave = window.fxScene.getObjectByName("tidal_wave/wave");
          return wave && Math.abs(wave.position.z - z) < 0.001 &&
            wave.getObjectByName("foam_R")?.visible &&
            ["WaterBlend", "WaterAdd1", "WaterAdd3"].every(name =>
              wave.getObjectByName(name)?.visible === active);
        }, { z, active });
      }
      await pick("tidal_wave", "tidal_wave/hit", false);
      assert.match(await page.getByLabel("实战缩放依据").innerText(), /仅供展台预览/);
      await time.fill("0.1");
      await page.waitForFunction(() => window.fxScene.getObjectByName("tidal_wave/hit")
        ?.getObjectByName("Flash1")?.visible);
      await pick("tidal_wave", "tidal_wave/haste", false);
      assert.match(await page.getByLabel("实战缩放依据").innerText(), /踏浪而行.*持续 2 秒/);
      const mount = page.getByRole("button", { name: "挂载到模型" });
      await mount.click();
      await page.locator('canvas[data-system="tidal_wave/haste"][data-model]').waitFor();
      await time.fill("0.3");
      await page.waitForFunction(() => window.fxScene.getObjectByName("tidal_wave/haste")
        ?.getObjectByName("Temp_Mesh")?.visible);
      await mount.click();
      await page.locator('canvas[data-system="tidal_wave/haste"]:not([data-model])').waitFor();
      await pick("mega_inferno_bomb", "mega_inferno_bomb/warning_enemy");
      assert.match(await page.getByLabel("实战缩放依据").innerText(), /外围 160 ÷ 476\.0616[\s\S]*中心 80 ÷ 226\.696/);
      const radii = (await guideDimensions()).map(v => v[0]);
      assert.equal(radii.length, 2);
      assert.ok(Math.abs(radii[0] - 476.0616) < 1e-6 && Math.abs(radii[1] - 238.0308) < 1e-6);
      await pick("mega_inferno_bomb", "mega_inferno_bomb/hit", false);
      assert.match(await page.getByLabel("实战缩放依据").innerText(), /强化逐目标受击基础倍率 0\.4，/);
      await pick("mega_inferno_bomb", "mega_inferno_bomb/missile");
      await time.fill("0.4");
      await page.waitForFunction(() => {
        const root = window.fxScene.getObjectByName("mega_inferno_bomb/missile");
        return root?.position.y > 800 && root.getObjectByName("TrailCenter_Dark")?.visible;
      });
      await time.fill("0.9");
      await page.waitForFunction(() => {
        const root = window.fxScene.getObjectByName("mega_inferno_bomb/missile");
        return root?.position.length() < 0.001 && !root.getObjectByName("Bomb")?.visible && root.getObjectByName("TrailCenter_Dark")?.visible;
      });
      await pick("stasis", "stasis/native/flight");
      await time.fill("0.2");
      await page.waitForFunction(() => {
        const root = window.fxScene.getObjectByName("stasis/native/flight");
        return root?.position.y > 500 && root.getObjectByName("Basic1")?.visible && root.getObjectByName("Basic2")?.visible;
      });
      await time.fill("0.45");
      await page.waitForFunction(() => {
        const root = window.fxScene.getObjectByName("stasis/native/flight");
        return root?.position.length() < 0.001 && !root.getObjectByName("Basic")?.visible && root.getObjectByName("Basic2")?.visible;
      });
      // Compare the actual floor-line vertices, in the selected particle's own
      // coordinates. Cracks face opposite the cast and the warning has an off-axis pivot.
      const outlines = () => page.evaluate(() => window.fxScene.getObjectByName("workbench-effect-range")
        .children.filter(o => o.visible).map(o => {
          const a = o.geometry.getAttribute("position");
          return Array.from({ length: a.count }, (_, i) => [a.getX(i) * o.scale.x, a.getZ(i) * o.scale.z]);
        }));
      const close = (a, b) => assert.ok(Math.abs(a - b) < 0.002, a + " vs " + b);
      const queen = rules.reksai;
      for (const [stage, radius, center] of [
        ["knockup", queen.deploy_sweep_radius, 0],
        ["emerge_cast", queen.deploy_sweep_radius, 0],
        ["emerge", queen.deploy_sweep_radius, queen.deploy_sweep_radius],
        ["swipe", queen.active_skills[0].radius, 0],
        ["swipe_second", queen.active_skills[0].radius, 0],
        ["q_main_tar", queen.active_skills[0].radius, queen.active_skills[0].radius],
        ["q_aoe_tar", queen.active_skills[0].radius, queen.active_skills[0].radius],
      ]) {
        const effect = "reksai/" + stage;
        await pick("reksai", effect);
        const mount = page.getByRole("button", {name: "挂载到模型"});
        for (const mounted of [false, true]) {
          if (mounted) await mount.click();
          const mode = mounted ? "[data-model]" : ":not([data-model])";
          await page.locator(`canvas[data-system="${effect}"]${mode}`).waitFor();
          await guideVisible(true);
          const [radiusX, radiusZ, z] = await page.evaluate(() => {
            const guide = window.fxScene.getObjectByName("workbench-effect-range");
            const ring = guide.children[0], matrix = ring.matrixWorld.elements;
            return [matrix[0], matrix[10], matrix[14]];
          });
          const unit = 40 / await gridStep();
          close(radiusX * unit, radius);
          close(radiusZ * unit, radius);
          close(z * unit, center);
          if (stage === "knockup") {
            await time.fill("0.15");
            const spikes = page.getByText("rockShard_Spike", {exact: true});
            await spikes.waitFor();
            await page.waitForFunction(() => window.fxScene.getObjectsByProperty("isSkinnedMesh", true)
              .some(mesh => mesh.visible && mesh.material.isMeshBasicMaterial));
            // On mount the rocks may already be visible at the previous time.
            // Compare counts only after the renderer has sampled the requested seek.
            const before = await canvas.evaluate(c => new Promise(resolve =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve(Number(c.dataset.particles))))));
            await spikes.click();
            await page.waitForFunction(n => Number(document.querySelector(".wb-fx canvas").dataset.particles) < n, before);
            await spikes.click();
            await page.waitForFunction(n => Number(document.querySelector(".wb-fx canvas").dataset.particles) === n, before);
          }
        }
        await mount.click();
        await page.locator(`canvas[data-system="${effect}"]:not([data-model])`).waitFor();
      }
      for (const effect of ["sett/warning", "sett/min", "sett/max"]) {
        await pick("sett", effect);
        const [boundary, center] = await outlines();
        close(boundary[0][1], 47);
        close((boundary[1][0] - boundary[0][0]) * 0.25, 79);
        close((boundary[2][0] - boundary[3][0]) * 0.25, 194);
        close((boundary[2][1] - boundary[1][1]) * 0.25, 183);
        close((center[1][0] - center[0][0]) * 0.25, 37);
      }
      for (const effect of ["gnar/wallop_area", "gnar/swoosh", "gnar/wallop_cracks"]) {
        await pick("gnar", effect);
        const [boundary] = await outlines(), scale = 0.4;
        const sign = effect.endsWith("cracks") ? -1 : 1;
        close((boundary[1][0] - boundary[0][0]) * scale, 80);
        close(sign * (boundary[2][1] - boundary[1][1]) * scale, 220);
        close((boundary[1][0] + boundary[0][0]) / 2, 0);
        close(boundary[0][1], 0);
        const mount = page.getByRole("button", { name: "挂载到模型" });
        await mount.click();
        await page.locator(`canvas[data-model="gnar-alt"][data-system="${effect}"]`).waitFor();
        await guideVisible(true);
        const corners = await page.evaluate(() => {
          const line = window.fxScene.getObjectByName("workbench-effect-range").children.find(c => c.visible);
          const points = line.geometry.getAttribute("position");
          return Array.from({length: points.count}, (_, i) => {
            const p = line.localToWorld(line.position.clone().fromBufferAttribute(points, i));
            return [p.x, p.z];
          });
        });
        for (const [i, [x, z]] of corners.entries()) {
          close(x, sign * [-40, 40, 40, -40][i]);
          close(z, i < 2 ? 0 : 220);
        }
        await mount.click();
        await page.locator(`canvas[data-system="${effect}"]:not([data-model])`).waitFor();
      }
      for (const effect of ["pantheon/indicator_blue", "pantheon/indicator_red"]) {
        await pick("pantheon", effect);
        const lines = await outlines();
        assert.equal(lines.length, 2);
        const scale = 40 / await gridStep();
        for (const [x, z] of lines[0]) close(Math.hypot(x, z) * scale, 36);
        const [[left, back], [right, rear], ...arc] = lines[1].map(([x, z]) => [x * scale, z * scale]);
        close(left, -80);
        close(right, 80);
        close(back, 260);
        close(rear, 260);
        close(arc[0][0], right);
        close(arc.at(-1)[0], left);
        close(Math.min(...arc.map(p => p[1])), -80);
        for (const [x, z] of arc) {
          assert(z <= .001);
          close(Math.hypot(x, z), 80);
        }
        await toggle.click();
        await guideVisible(false);
        await toggle.click();
        await guideVisible(true);
        assert.deepEqual(await outlines(), lines);
      }
      await pick("pantheon", "pantheon/spear_impact");
      const [plant] = await outlines(), plantScale = 40 / await gridStep();
      for (const [x, z] of plant) close(Math.hypot(x, z) * plantScale, 36);
      for (const effect of ["pantheon/tap", "pantheon/tap_empowered"]) {
        await pick("pantheon", effect);
        const mount = page.getByRole("button", { name: "挂载到模型" });
        for (const mounted of [false, true]) {
          if (mounted) await mount.click();
          const model = mounted ? '[data-model="pantheon"]' : ':not([data-model])';
          await page.locator(`canvas[data-system="${effect}"]${model}`).waitFor();
          await time.fill("0.25");
          await guideVisible(true);
          const { axes, corners } = await page.evaluate(name => {
            const root = window.fxScene.getObjectByName(name);
            const axes = root.getWorldScale(root.scale.clone()).toArray();
            const line = window.fxScene.getObjectByName("workbench-effect-range").children.find(c => c.visible);
            const points = line.geometry.getAttribute("position");
            const corners = Array.from({length: points.count}, (_, i) => {
              const p = line.localToWorld(line.position.clone().fromBufferAttribute(points, i));
              return [p.x, p.z];
            });
            return { axes, corners };
          }, effect);
          const unit = mounted ? 1 : 1/3;
          axes.forEach((axis, i) => close(axis * unit, [1/3, .4, 1/3][i]));
          for (const [i, [x, z]] of corners.entries()) {
            close(x * unit, [-20, 20, 20, -20][i]);
            close(z * unit, i < 2 ? 0 : 200);
          }
        }
        await mount.click();
        await page.locator(`canvas[data-system="${effect}"]:not([data-model])`).waitFor();
      }
      await pick("gwen", "gwen/snip");
      const [fan, band] = await outlines();
      const snipOrigin = rules.gwen.radius / 0.4;
      close(Math.hypot(fan[1][0], fan[1][1] - snipOrigin) * 0.4, 135);
      close(Math.atan2(-fan[1][0], fan[1][1] - snipOrigin) * 360 / Math.PI, 78);
      close(Math.max(...band.map(p => p[0])) * 0.8, 30);
      await pick("gwen", "gwen_tristana/mist");
      close((await guideDimensions())[0][0], 425.593);
      await pick("ashe", "ashe/volley");
      assert.equal((await outlines()).length, 8);
      await pick("garen", "garen/spin");
      close((await guideDimensions())[0][0], 90 / 0.4);
      await pick("kayn_assassin", "kayn/assassin_dash");
      await page.getByText("冲刺宽 40 · 最远 120（战场单位）", { exact: true }).waitFor();
      await pick("kayn_assassin", "kayn/assassin_sweep");
      close((await guideDimensions())[0][0], 65 / 0.4);
      await pick("jinx", "jinx/bullet", false);
      await pick("gnar", "gnar/slam", false);
      await pick("jinx", "jinx/rocket_ground");
      await page.getByRole("button", { name: "挂载到模型" }).click();
      await page.waitForFunction(() => document.querySelector("canvas[data-model]")?.dataset.model === "super-order");
      await guideVisible(true);
      const radius = await page.evaluate(() => {
        const ring = window.fxScene.getObjectByName("workbench-effect-range").children[0];
        return ring.getWorldScale(ring.scale.clone()).x;
      });
      close(radius, 45);
    }
    await toggle.click();
    await guideVisible(false);
    console.log(system, "mouse and keyboard", "orbit, zoom and reset passed");
    await page.close();
  }
} finally {
  await browser.close();
}
