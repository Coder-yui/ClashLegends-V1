// Exercise the actual picker, both rigs and per-layer controls in the workbench.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import referenceHeights from "../src/effect-reference-heights.json" with { type: "json" };
import art from "../src/model-art-scales.json" with { type: "json" };
import shields from "../src/model-shields.json" with { type: "json" };
import { profileFor } from "../src/motion/index.ts";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto((process.env.LOBBY_URL ?? "http://127.0.0.1:4317") + "/play/workbench");
  const button = name => page.getByRole("button", { name, exact: true });
  const choose = async (label, name) => {
    await page.getByRole("combobox", {name: label}).click();
    await page.getByRole("option", {name, exact: true}).click();
  };
  const seek = async seconds => {
    if (await button("暂停特效").isVisible()) await button("暂停特效").click();
    await page.getByRole("slider", {name: "特效时间"}).evaluate((slider, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, value);
      slider.dispatchEvent(new Event("input", {bubbles: true}));
    }, String(seconds));
    await page.waitForFunction(() => document.querySelector(".wb-fx-stage button") &&
      [...document.querySelectorAll(".wb-fx-stage button")].some(b => b.textContent === "播放特效"));
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  await button("特效预览").click();
  await button("选择对象").click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('[data-value="apex_turret"]').click();
  await dialog.getByRole("button", {name: "关闭"}).click();
  const turret = async (system, age, mounted = true) => {
    const canvas = page.locator('canvas[data-system="' + system + '"]' +
      (mounted ? '[data-model="apex_turret"]' : ':not([data-model])'));
    await canvas.waitFor({timeout: 8000});
    await seek(age);
    assert.ok(Number(await canvas.getAttribute("data-particles")) > 0, system + " at " + age);
    return canvas;
  };
  const attach = button("挂载到模型");
  await turret("apex_turret/shell", .16, false);
  await attach.click();
  await turret("apex_turret/shell", .16);
  await choose("特效选择", "自制 · 范围爆炸");
  const blast = await turret("apex_turret/blast", .10);
  assert.equal(await blast.getAttribute("data-particles"), "2");
  for (const layer of ["GROUND", "BURST"]) {
    const box = page.getByRole("checkbox", {name: layer, exact: true});
    await box.uncheck();
    await page.waitForFunction(() => document.querySelector("canvas[data-model]")?.dataset.particles === "1");
    await box.check();
    await page.waitForFunction(() => document.querySelector("canvas[data-model]")?.dataset.particles === "2");
  }
  await attach.click();
  await turret("apex_turret/blast", .1, false);
  await choose("特效选择", "heimerdinger/charged");
  await turret("heimerdinger/charged", .15, false);
  assert.match(await page.locator(".wb-size-basis").innerText(), /弹体倍率 0\.3/);
  await attach.click();
  for (const side of ["蓝方", "红方"]) {
    await choose("挂载模型", side + " · H-28Q尖端炮台");
    const beam = await turret("heimerdinger/charged", .15);
    assert.equal(Number(await beam.getAttribute("data-scale")), .3);
    await turret("heimerdinger/charged", .65);
    await turret("heimerdinger/charged", .05);
  }
  await choose("特效选择", "apex_turret/beam_cast");
  const cast = await turret("apex_turret/beam_cast", .05);
  assert.equal(Number(await cast.getAttribute("data-scale")), .3);
  await choose("特效选择", "apex_turret/beam_hit");
  await page.locator('canvas[data-model="super-order"][data-system="apex_turret/beam_hit"]').waitFor();
  await seek(.15);
  const burst = page.locator('canvas[data-system="apex_turret/beam_hit"]');
  assert.equal(Number(await burst.getAttribute("data-scale")), .4);
  const hitNotes = await page.locator(".wb-size-basis").innerText();
  assert.match(hitNotes, /通用受击倍率 0\.4/);
  assert.match(hitNotes, /尺寸和偏移均不随体型变化/);
  assert(Number(await burst.getAttribute("data-particles")) > 0);
  assert.equal(await page.locator(".wb-emitter-list input").count(), 4);
  await choose("特效选择", "apex_turret/death");
  await turret("apex_turret/death", .05);
  assert.equal(await page.locator(".wb-emitter-list input").count(), 4);
  assert.equal(await page.getByRole("checkbox", {name: /Smoke/i}).count(), 0);
  await turret("apex_turret/death", .82);
  await turret("apex_turret/death", .05);
  await button("选择对象").click();
  await dialog.locator('[data-value="evolution_turret"]').click();
  await dialog.getByRole("button", {name: "关闭"}).click();
  for (const stage of ["cast", "missile", "spawn"]) {
    const system = "evolution_turret/" + stage;
    await choose("原生特效", system);
    const sample = async model => {
      const canvas = page.locator('canvas[data-system="' + system + '"]' +
        (model ? '[data-model="evolution_turret"]' : ':not([data-model])'));
      await canvas.waitFor({timeout: 8000});
      await seek(.12);
      assert(Number(await canvas.getAttribute("data-particles")) > 0, system);
      assert.equal(await page.locator(".wb-emitter-list input").count(), 2);
    };
    await sample(false);
    await attach.click();
    if (stage === "spawn") await sample(true);
    else for (const side of ["蓝方", "红方"]) for (const attack of [1, 2]) {
      await choose("挂载模型", side + " · H-28G进化炮台 · 普攻 " + attack);
      await sample(true);
    }
    await attach.click();
  }
  for (const [kind, systems] of [
    ["target_dummy", [["aftershock/native/Tar", "super", .1]]],
    ["thorn_spitter", [
      ["thorn_spitter/buff", "thorn_spitter", .8], ["thorn_spitter/missile", "thorn_spitter", .1],
      ["thorn_spitter/hit", "super", .05],
    ]],
    ["vine_lasher", [["thorn_spitter/buff", "vine_lasher", .8], ["vine_lasher/hit", "super", .05]]],
    ["soul_tentacle", [
      ["soul_tentacle/avatar", "soul_tentacle", 1.7], ["soul_tentacle/base_active", "soul_tentacle", .6],
      ["soul_tentacle/indicator_blue", "soul_tentacle", .32], ["soul_tentacle/indicator_red", "soul_tentacle", .32],
      ["soul_tentacle/slam", "soul_tentacle", .12], ["soul_tentacle/activation", "soul_tentacle", .27],
      ["soul_tentacle/hit", "super", .1],
    ]],
    ["void_gate", [
      ["void_gate/spawn", "void_gate", .25], ["void_gate/idle", "void_gate", .6],
      ["void_gate/spit", "void_gate", .15], ["void_gate/death", "void_gate", .2],
      ["void_spawn/trail", "void_spawn", .42], ["void_spawn/spawn", "void_spawn", .12],
      ["void_spawn/death", "void_spawn", .17],
    ]],
    ["void_spawn", [
      ["void_spawn/trail", "void_spawn", .42], ["void_spawn/spawn", "void_spawn", .12],
      ["void_spawn/energy", "void_spawn", .22], ["void_spawn/glow", "void_spawn", .52],
      ["void_spawn/burst", "void_spawn", .12],
    ]],
    ["ivern", [
      ["daisy/spawn", "daisy", .25], ["daisy/ready_flash", "daisy", .08], ["ivern/spawn", "daisy", .12],
    ]],
    ["rift_herald", [["voidmite/hatch", "voidmite", .35]]],
    ["scarecrow", [
      ["fiddlesticks/respawn_soul", "scarecrow", .25], ["fiddlesticks/hand_sparks", "scarecrow", .45],
      ["fiddlesticks/tendrils", "scarecrow", .6], ["fiddlesticks/healing_sparks", "scarecrow", .6],
      ["fiddlesticks/awaken", "scarecrow", .15], ["fiddlesticks/eye_flash", "scarecrow", .25],
      ["fiddlesticks/drain_target", "super", .4],
    ]],
  ]) {
    await button("选择对象").click();
    await dialog.locator('[data-value="' + kind + '"]').click();
    await dialog.getByRole("button", {name: "关闭"}).click();
    if (kind === "target_dummy") {
      await choose("原生特效", "aftershock/native/AOE");
      const guide = button("显示作用范围");
      if (await guide.getAttribute("aria-pressed") !== "true") await guide.click();
      assert.match(await page.locator(".wb-fx-measure").innerText(), /半径 120（战场单位）/);
      await seek(.1);
      const area = page.locator('canvas[data-system="aftershock/native/AOE"]');
      assert.ok(Number(await area.getAttribute("data-particles")) > 0);
      await guide.click();
    }
    for (const [system, asset, age] of systems) {
      await choose(/^(原生特效|特效选择)$/, system);
      if (await attach.getAttribute("aria-pressed") !== "true") await attach.click();
      for (const side of ["蓝方", "红方"]) {
        const rig = asset === "super" ? (side === "蓝方" ? "super-order" : "super-chaos") : asset;
        const canvas = page.locator('canvas[data-model="' + rig + '"][data-system="' + system + '"]');
        await page.getByRole("combobox", {name: "挂载模型"}).click();
        const thorn = system === "thorn_spitter/missile";
        await page.getByRole("option", {name: new RegExp("^" + side + " · " + (thorn ? "荆棘喷射者$" : ""))}).click();
        await canvas.waitFor({ timeout: 8000 });
        if (system === "fiddlesticks/eye_flash") {
          await seek(.15);
          assert.equal(Number(await canvas.getAttribute("data-particles")), 0);
        }
        await seek(age);
        assert.ok(Number(await canvas.getAttribute("data-particles")) > 0, side + " " + system + " at " + age);
        if (system === "void_spawn/trail" || system === "void_spawn/spawn") {
          // A nonzero particle count can still leave the whole jump outside the camera.
          const { x, y, width, height } = await canvas.boundingBox();
          const middle = () => page.screenshot({ clip: {
            x: x + width / 4, y: y + height / 6, width: width / 2, height: height * 2 / 3,
          } });
          const first = await middle();
          await seek(system === "void_spawn/trail" ? .35 : .32);
          assert.ok(!first.equals(await middle()), side + " visible motion " + system);
          await seek(age);
          assert.ok(first.equals(await middle()), side + " scrub " + system);
        }
        if (thorn) {
          const scale = await canvas.getAttribute("data-scale");
          await choose("挂载模型", side + " · 荆棘喷射者 · 致命棘刺");
          await canvas.waitFor({ timeout: 8000 });
          await seek(age);
          assert.equal(await canvas.getAttribute("data-scale"), scale);
          assert.ok(Number(await canvas.getAttribute("data-particles")) > 0);
        }
        if (system === "soul_tentacle/activation") {
          const flash = page.locator(".wb-emitter-list input[type=checkbox]");
          await flash.uncheck();
          await page.waitForFunction(() => document.querySelector("canvas[data-model]")?.dataset.particles === "0");
          await flash.check();
          await page.waitForFunction(() => document.querySelector("canvas[data-model]")?.dataset.particles === "1");
        }
        if (system === "fiddlesticks/hand_sparks") {
          await seek(1.35);
          const stride = await canvas.screenshot();
          await seek(.1);
          await seek(.8);
          await seek(1.35);
          assert.ok(stride.equals(await canvas.screenshot()), side + " hand scrape after scrubbing");
        }
      }
    }
  }
  await button("选择对象").click();
  await dialog.locator('[data-value="siege_minion"]').click();
  await dialog.getByRole("button", {name: "关闭"}).click();
  await choose("原生特效", "baron/siege_glow");
  const toggle = button("挂载到模型");
  await toggle.click();
  for (const [team, asset, factor] of [["蓝方", "siege-order", 1.103915], ["红方", "siege-chaos", 1.120728]]) {
    await choose("挂载模型", team + " · 炮车兵");
    const canvas = page.locator('canvas[data-model="' + asset + '"]');
    await canvas.waitFor();
    await seek(.22);
    await page.waitForFunction(asset => Number(document.querySelector('canvas[data-model="' + asset + '"]')?.dataset.particles) > 0, asset);
    assert.equal(Number(await canvas.getAttribute("data-scale")), .4);
    assert.ok(Math.abs(Number(await canvas.getAttribute("data-bound-size")) * .005 - factor) < .000001);
    const glow = page.getByRole("checkbox", {name: "handglow"});
    const bubble = page.getByRole("checkbox", {name: /HitBubble/});
    assert.equal(await glow.count(), 0);
    await bubble.uncheck();
    await page.waitForFunction(() => document.querySelector("canvas[data-model]")?.dataset.particles === "0");
    await bubble.check();
    await page.waitForFunction(() => Number(document.querySelector("canvas[data-model]")?.dataset.particles) > 0);
    if (process.env.CLASH_MOUNT_SCREENSHOTS) await page.locator(".wb-fx").screenshot({path: process.env.CLASH_MOUNT_SCREENSHOTS + "/" + team + "炮筒光挂载.png"});
    await choose("原生特效", "baron/siege_cast");
    await canvas.waitFor();
    await seek(.2);
    await page.waitForFunction(() => Number(document.querySelector("canvas[data-model]")?.dataset.particles) > 0);
    if (process.env.CLASH_MOUNT_SCREENSHOTS) await page.locator(".wb-fx").screenshot({path: process.env.CLASH_MOUNT_SCREENSHOTS + "/" + team + "炮口蓄力挂载.png"});
    await seek(.5);
    assert.equal(await canvas.getAttribute("data-particles"), "0");
    await choose("原生特效", "baron/siege_glow");
    await canvas.waitFor();
  }
  await button("播放特效").click();
  await page.waitForFunction(() => Number(document.querySelector('input[aria-label="特效时间"]').value) > 8.2 &&
    Number(document.querySelector("canvas[data-model]")?.dataset.particles) > 0);
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  await choose("原生特效", "baron/siege_flight");
  await toggle.click();
  await page.locator('canvas[data-model="siege-chaos"][data-system="baron/siege_flight"]').waitFor();
  await choose("原生特效", "baron/siege_hit");
  await page.locator('canvas[data-model="super-order"][data-system="baron/siege_hit"]').waitFor();
  await page.getByRole("checkbox", {name: /handglow/}).waitFor();
  await toggle.click();
  for (const [kind, system, asset] of [
    ["melee_minion", "baron/body", "melee-order"],
    ["ranged_minion", "baron/blue_ranged_glow", "ranged-order"],
    ["super_minion", "baron/body", "super-order"],
  ]) {
    await button("选择对象").click();
    await dialog.locator('[data-value="' + kind + '"]').click();
    await dialog.getByRole("button", {name: "关闭"}).click();
    await choose("原生特效", system);
    await toggle.click();
    await page.waitForFunction(asset => Number(document.querySelector('canvas[data-model="' + asset + '"]')?.dataset.particles) > 0, asset);
  }
  await button("选择对象").click();
  await dialog.locator('[data-value="jinx"]').click();
  await dialog.getByRole("button", {name: "关闭"}).click();
  for (const stage of ["rocket_cast", "bullet_cast_close", "bullet_cast_short", "bullet_cast_medium",
    "bullet_cast_long", "passive_on_kill", "passive_buff"]) {
    await choose("原生特效", "jinx/" + stage);
    if (stage === "rocket_cast") await toggle.click();
    const asset = stage.startsWith("bullet_") ? "jinx-alt" : "jinx";
    const canvas = page.locator('canvas[data-model="' + asset + '"]');
    await canvas.waitFor();
    await seek(.05);
    assert.equal(Number(await canvas.getAttribute("data-scale")), .4, stage);
    assert.ok(Number(await canvas.getAttribute("data-particles")) > 0, stage);
  }
  await choose("原生特效", "jinx/bullet");
  const bullet = page.locator('canvas[data-model="jinx-alt"][data-system="jinx/bullet"]');
  await bullet.waitFor();
  await seek(.1);
  assert.ok(Number(await bullet.getAttribute("data-particles")) > 0);
  await button("选择对象").click();
  await dialog.locator('[data-value="aatrox"]').click();
  await dialog.getByRole("button", {name: "关闭"}).click();
  for (const [stage, asset] of [["aa_trail_01", "aatrox"], ["r_attack_01", "aatrox-alt"], ["passive_hit", "super-order"]]) {
    await choose("原生特效", "aatrox/" + stage);
    if (stage === "aa_trail_01") await toggle.click();
    const canvas = page.locator(`canvas[data-model="${asset}"][data-system="aatrox/${stage}"]`);
    await canvas.waitFor();
    await seek(.1);
    assert.ok(Number(await canvas.getAttribute("data-particles")) > 0, stage);
  }
  await button("选择对象").click();
  await dialog.locator('[data-value="gnar"]').click();
  await dialog.getByRole("button", {name: "关闭"}).click();
  await choose("原生特效", "gnar/slam");
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  const receiver = page.locator('canvas[data-model="super-order"][data-system="gnar/slam"]');
  await receiver.waitFor();
  await seek(.1);
  assert.equal(Number(await receiver.getAttribute("data-scale")), .4);
  assert.ok(Number(await receiver.getAttribute("data-bound-size")) > 200);
  assert.ok(Number(await receiver.getAttribute("data-particles")) > 0);
  assert.equal(await page.getByRole("checkbox", {name: "WhiteFlash"}).count(), 1);
  await choose("挂载模型", "红方 · 超级兵");
  await page.locator('canvas[data-model="super-chaos"][data-system="gnar/slam"]').waitFor();
  await choose("原生特效", "gnar/boomerang");
  for (const segment of [1, 2]) {
    await choose("挂载模型", "蓝方 · 纳尔 · 普攻 " + segment);
    const shot = page.locator('canvas[data-model="gnar"][data-system="gnar/boomerang"]');
    await shot.waitFor();
    await seek(.1);
    assert.ok(Number(await shot.getAttribute("data-particles")) > 0);
  }
  for (const [system, seconds] of [["gnar/wallop_area", .4], ["gnar/swoosh", .6], ["gnar/wallop_cracks", .1]]) {
    await choose("原生特效", system);
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
    for (const pose of ["蓝方 · 大纳尔 · 重击", "红方 · 纳尔 · 变身重击"]) {
      await choose("挂载模型", pose);
      const cast = page.locator(`canvas[data-model="gnar-alt"][data-system="${system}"]`);
      await cast.waitFor();
      await seek(seconds);
      assert.equal(Number(await cast.getAttribute("data-scale")), .4);
      const count = Number(await cast.getAttribute("data-particles"));
      assert.ok(count > 0, system);
      if (system === "gnar/swoosh") {
        assert.equal(count, 1);
        await seek(.4);
        assert.equal(Number(await cast.getAttribute("data-particles")), 0);
      }
    }
  }
  // Her personal spell shield retains the calibrated full-model height policy.
  const sivirShield = .3 * 58.535 / referenceHeights.sivir;
  const superMinion = profileFor({ kind: "super_minion", team: 0 });
  for (const [kind, part, expected, time] of [
    ["demacian_standard", "haste_aura", 1, 1.1],
    ["demacian_standard", "flag", art.demacian_standard * 40, 2],
    ["demacian_standard", "shield", art.demacian_standard * 40, .3],
    ["gold_ward", "death", art.gold_ward * 40, .25],
    ["gold_ward", "stasis/native/body", .25, 0],
    ["sivir", "shield", sivirShield, .3],
    ["sivir", "shield_impact", sivirShield, .1],
    ["pool_of_reflection", "shield", shields[superMinion.asset].radius * superMinion.scale / 103.759, .3],
    ["explosive_cask", "hit", .4, .1],
    ["final_spark", "hit", .4, .1],
    ["solar_flare", "mark", .4, .3],
    ["severing_bolt", "passive_hit", .4, .1],
    ["medium_lightning", "tower_hit", 50 / 325, .1],
    ["airdrop_bear", "arm", art.tibbers * 40, .4],
    ["airdrop_bear", "aura", 100 / 280, .4],
    ["airdrop_bear", "swipe1", art.tibbers * 40, .1],
    ["airdrop_bear", "swipe2", art.tibbers * 40, .1],
    ["airdrop_bear", "tibbers/hit", .4, .1],
    ["tibbers", "hit", .4, .1],
    ["melee_minion", "baron/blue_melee_hit", .4, .15],
    ["super_minion", "baron/red_melee_hit", .4, .15],
    ["voidfish", "melee_hit", .4, .1],
    ["voidfish_ranged", "hit", .4, .1],
    ["voidfish", "idle_teeth", art.voidfish * 40, 1.15],
    ["voidfish_ranged", "idle_teeth", art.voidfish_ranged * 40, 1.15],
    ["voidfish_ranged", "regeneration", art.voidfish_ranged * 40, .1],
  ]) {
    await button("选择对象").click();
    await dialog.locator('[data-value="' + kind + '"]').click();
    await dialog.getByRole("button", {name: "关闭"}).click();
    const system = part.includes("/") ? part : kind + "/" + part;
    await choose(kind === "demacian_standard" ? "特效选择" : "原生特效",
      part === "haste_aura" ? "自制 · 攻速光环" : system);
    if (part.startsWith("swipe")) {
      const attack = part === "swipe1" ? "Attack1 · 右爪下扫" : "Attack2 · 左爪上撩";
      await page.getByText(attack + " · 挂点 Root · 动作开始后 0.3 秒", {exact: true}).waitFor();
    }
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
    const canvas = page.locator('canvas[data-model][data-system="' + system + '"]');
    await canvas.waitFor();
    await seek(time);
    if (kind === "sivir") assert.equal(await canvas.getAttribute("data-model"), "sivir");
    if (expected) assert.ok(Math.abs(Number(await canvas.getAttribute("data-scale")) - expected) < 1e-5, system + " " + await canvas.getAttribute("data-scale"));
    assert.ok(Number(await canvas.getAttribute("data-particles")) > 0, system);
    if (kind === "gold_ward") {
      const end = part === "death" ? .8 : 2.5;
      assert.equal(Number(await page.getByRole("slider", {name: "特效时间"}).getAttribute("max")), end);
      await seek(end);
      assert.equal(await canvas.getAttribute("data-particles"), "0", system);
      await seek(time);
      assert.ok(Number(await canvas.getAttribute("data-particles")) > 0, system);
      if (part === "death") {
        const all = Number(await canvas.getAttribute("data-particles"));
        for (const name of ["IceShards", "Flare", "Snowsparkle"]) {
          const layer = page.getByRole("checkbox", {name, exact: true});
          await layer.uncheck();
          await seek(time);
          assert.ok(Number(await canvas.getAttribute("data-particles")) < all, name);
          await layer.check();
        }
      }
    }
    if (part === "haste_aura") {
      for (const [side, team] of [["红方", "1"], ["蓝方", "0"]]) {
        await choose("挂载模型", side + " · 德邦军旗");
        await page.locator('canvas[data-model="demacian_standard"][data-team="' + team + '"]').waitFor();
        await seek(1.1);
        assert.equal(await canvas.getAttribute("data-particles"), "31");
      }
      await seek(.3);
      assert.equal(await canvas.getAttribute("data-particles"), "52");
      const wave = page.getByRole("checkbox", {name: "鼓舞能量波", exact: true});
      await wave.uncheck();
      await seek(.3);
      assert.equal(await canvas.getAttribute("data-particles"), "0");
      await wave.check();
      await seek(1.5);
      assert.equal(await canvas.getAttribute("data-particles"), "27");
      await button("重播建立").click();
      await button("暂停特效").waitFor();
      const rim = page.getByRole("checkbox", {name: "范围金边", exact: true});
      await rim.uncheck();
      await seek(1.1);
      assert.equal(await canvas.getAttribute("data-particles"), "30");
      await rim.check();
      await choose("画质", "低");
      await seek(1.1);
      assert.equal(await canvas.getAttribute("data-particles"), "22");
      await choose("画质", "高");
      await toggle.click();
      await page.locator('canvas[data-system="' + system + '"]:not([data-model])').waitFor();
      await choose("光环阵营", "红方 · 德邦军旗");
      await page.locator('canvas[data-team="1"]:not([data-model])').waitFor();
      await seek(1.1);
      await toggle.click();
    }
    if (part === "regeneration") {
      const lights = button("自制持续光");
      await seek(1.2);
      assert.ok(Number(await canvas.getAttribute("data-particles")) > 0);
      await lights.click();
      await seek(1.2);
      assert.equal(Number(await canvas.getAttribute("data-particles")), 0);
      await lights.click();
      await seek(.1);
      assert.ok(Number(await canvas.getAttribute("data-particles")) > 0);
    }
  }
  for (const [kind, label] of [["void_spawn", "虚空兽"], ["void_spawn_single", "虚空兽（单只）"], ["void_gate", "虚空兽（单只）"]]) {
    // The standalone object's skill list arrives over the workbench socket.
    await page.goto((process.env.LOBBY_URL ?? "http://127.0.0.1:4317") +
      "/play/workbench?model=" + kind + "&view=effects&effect=void_spawn/empowerment");
    const canvas = page.locator('canvas[data-system="void_spawn/empowerment"][data-model="void_spawn"]');
    await canvas.waitFor({ timeout: 8000 });
    await seek(.21);
    assert.equal(await canvas.getAttribute("data-growth"), "1.25");
    const both = await canvas.screenshot();
    const toggleLayer = async (name, count) => {
      await page.getByRole("checkbox", {name, exact: true}).click();
      await page.waitForFunction(n => Number(document.querySelector("canvas[data-system]")?.dataset.particles) === n, count);
      return canvas.screenshot();
    };
    const horn = await toggleLayer("体表轮廓", 1);
    const plain = await toggleLayer("额角光球", 0);
    const rim = await toggleLayer("体表轮廓", 1);
    assert(!plain.equals(horn) && !plain.equals(rim) && !both.equals(horn) && !both.equals(rim));
    assert(both.equals(await toggleLayer("额角光球", 2)));
    await choose("挂载模型", "红方 · " + label + " · 跑动");
    await seek(.12);
    const run = await canvas.screenshot();
    await seek(.27);
    assert(!run.equals(await canvas.screenshot()));
    await seek(.12);
    assert(run.equals(await canvas.screenshot()));
  }
  // A sampled emitter can still draw nothing if the GLB is at file scale,
  // the floor occludes it, or the relevant joint is outside the idle bounds.
  for (const [system, age, mounted] of [
    ["azir/idle_right_shoulder_glow", 1.425, false],
    ["ornn/charge", .09, false],
    ["samira/anim_muzzle", .09, false],
    ["hecarim/anim_weapon", .09, false],
    ["scuttle_crab/normal_ward_antenna_wake", .25, true],
    ["ivern/anim_r_cas_highfive", .09, true],
    ["gwen/anim_ba_weapontrail01", .25, true],
    ["yorick/anim_q1_swipe", .09, true],
    ["voidmite/hatch", .65, true],
    ["jax/idle_weapon_vfx", 6.2, true],
  ]) {
    const kind = system.split("/")[0];
    await page.goto((process.env.LOBBY_URL ?? "http://127.0.0.1:4317") +
      "/play/workbench?model=" + kind + "&view=effects&effect=" + system + (mounted ? "&mount=1" : ""));
    const canvas = page.locator('canvas[data-system="' + system + '"]' + (mounted ? '[data-model]' : ':not([data-model])'));
    await canvas.waitFor({ timeout: 8000 });
    await seek(.03);
    await seek(age);
    const first = await canvas.screenshot();
    await seek(age + .1);
    await seek(age);
    assert(first.equals(await canvas.screenshot()), system + " rewind changed the frame");
    for (const layer of await page.locator(".wb-emitter-list input").all()) await layer.uncheck();
    await page.waitForFunction(() => document.querySelector(".wb-fx canvas")?.dataset.particles === "0");
    const changed = await page.evaluate(async images => {
      const frames = await Promise.all(images.map(async data => {
        const png = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
        const ctx = new OffscreenCanvas(png.width, png.height).getContext("2d");
        ctx.drawImage(png, 0, 0);
        return new Uint32Array(ctx.getImageData(0, 0, png.width, png.height).data.buffer);
      }));
      return frames[0].reduce((n, pixel, i) => n + Number(pixel !== frames[1][i]), 0);
    }, [first, await canvas.screenshot()].map(b => b.toString("base64")));
    assert(changed > 16, system + " only changed " + changed + " pixels");
  }
  assert.deepEqual(errors, []);
  console.log("Gold ward death and stasis, standard aura, cloth and native W, apex fire, laser and impact, evolution turret muzzle, missile and repair, void gate and spawn, scarecrow, mounted minions, Jinx casts and flight, both Aatrox forms, Gnar releases and swings, Tibbers fire and swipes, voidfish lights and regeneration, and super minion receivers passed.");
} finally {
  await browser.close();
}
