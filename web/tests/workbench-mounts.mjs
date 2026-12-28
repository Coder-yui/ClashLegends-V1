// Exercise the same preview instance while switching wearers, forms and effects.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({channel:"chrome"});
try {
  const page = await browser.newPage({viewport:{width:1366,height:768}});
  const errors = [];
  page.setDefaultTimeout(9000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => {if (/GL_INVALID|THREE.WebGLProgram/.test(m.text())) errors.push(m.text());});
  const preview = (process.env.LOBBY_URL ?? "http://127.0.0.1:4317") + "/play/workbench?view=mounts&model=";
  await page.goto(preview + "ashe");
  const button = name => page.getByRole("button", {name, exact:true});
  const click = name => button(name).click();
  const canvas = page.getByLabel("通用特效挂载预览");
  const model = name => page.waitForFunction(name =>
    document.querySelector(".wb-mounts canvas")?.dataset.model === name, name);
  const system = name => page.waitForFunction(name => {
    const data = document.querySelector(".wb-mounts canvas")?.dataset;
    return data?.systems?.split(",").includes(name) && Number(data?.particles)>0;
  }, name);
  const choose = async (label, id) => {
    await page.getByRole("combobox", {name:label}).click();
    await page.locator('[role=option][data-value="'+id+'"]').click();
  };
  const pick = async kind => {
    await click("选择对象");
    await page.getByRole("dialog").locator('[data-value="'+kind+'"]').click();
    await click("关闭");
  };
  const slider = (name, v) => page.getByRole("slider",{name}).evaluate((el,v)=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,v);
    el.dispatchEvent(new Event("input",{bubbles:true}));
  }, String(v));
  const hud = () => page.locator(".wb-mount-hud").evaluate(c =>
    c.getContext("2d").getImageData(0,0,c.width,c.height).data.filter((v,i)=>i%4===3 && v>0).length);
  // Read the WebGL image alone. HUD and anchor labels survive an occluded model.
  const bodyPixels = (color = false) => canvas.evaluate(async (c, color) => {
    await new Promise(requestAnimationFrame);
    const copy = document.createElement("canvas");
    copy.width = c.width;
    copy.height = c.height;
    const ctx = copy.getContext("2d");
    ctx.drawImage(c, 0, 0);
    const rgba = ctx.getImageData(0, 0, c.width, c.height).data;
    let count = 0;
    if (color) {
      for (let i = 0; i < rgba.length; i += 4) count += rgba[i] - rgba[i + 2];
      return count;
    }
    // The background is now opaque. Count local detail absent from the smooth gradient.
    for (let i = 4; i < rgba.length; i += 4) {
      if (i % (4 * c.width) === 0) continue;
      if (Math.abs(rgba[i] - rgba[i-4]) + Math.abs(rgba[i+1] - rgba[i-3]) +
          Math.abs(rgba[i+2] - rgba[i-2]) > 24) count++;
    }
    return count;
  }, color);
  async function inspectFromBelow(kind) {
    const {x, y, width, height} = await canvas.boundingBox();
    const above = await bodyPixels();
    await page.mouse.move(x + width / 2, y + height * .65);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y + height * .39, {steps: 8});
    await page.mouse.up();
    const below = await bodyPixels();
    await click("复位视角");
    const reset = await bodyPixels();
    console.log(kind, {above, below, reset});
    assert.ok(above > 200 && below > above * .1 && reset > 200, kind + " lost during orbit");
  }
  await model("ashe");
  await inspectFromBelow("ashe");
  // At 75 ms the roll crosses zero in the second half of the flash.
  await slider("挂载时间轴", .075);
  const normal = await bodyPixels(true);
  await click("通用受击");
  await slider("挂载时间轴", .075);
  const blue = await bodyPixels(true);
  await page.keyboard.press("q");
  const red = await bodyPixels(true);
  assert.ok(blue < normal - 10000 && red > normal + 10000, JSON.stringify({blue, normal, red}));
  await page.keyboard.press("q");
  await click("通用受击");
  const bar = await hud();
  assert.ok(bar>0);
  const overlay = page.locator(".wb-mount-hud");
  await overlay.evaluate(c => {
    const ctx = c.getContext("2d");
    const {fillRect, fillText, clearRect, drawImage} = ctx;
    ctx.clearRect = function(...args) {
      c.marks = {};
      return clearRect.apply(this, args);
    };
    ctx.fillRect = function(...args) {
      if (args[3] === 6) c.marks.bar = this.globalAlpha;
      return fillRect.apply(this, args);
    };
    ctx.fillText = function(...args) {
      c.marks.label = [args[0], this.globalAlpha];
      const {e, f} = this.getTransform();
      c.marks.center = [e * c.clientWidth / c.width, f * c.clientHeight / c.height];
      return fillText.apply(this, args);
    };
    ctx.drawImage = function(image, ...args) {
      if (image.src) c.marks.icon = new URL(image.src).pathname;
      return drawImage.call(this, image, ...args);
    };
  });
  const notices = ["减速免疫", "控制免疫", "闪避", "未命中", "不可阻挡"];
  for (const name of notices) {
    await click(name);
    await slider("挂载时间轴", .25);
    await page.waitForFunction(name => {
      const mark = document.querySelector(".wb-mount-hud").marks?.label;
      return mark?.[0] === name && mark[1] === 1;
    }, name);
    if (name === "未命中" && process.env.RESISTANCE_CAPTURE)
      await page.screenshot({path:process.env.RESISTANCE_CAPTURE + "/mount-missed.png"});
    assert.equal(await page.locator(".wb-mount-group").filter({hasText:"战斗提示"})
      .locator('[aria-pressed=true]').count(), 1);
  }
  if (process.env.RESISTANCE_CAPTURE) await page.screenshot({path:process.env.RESISTANCE_CAPTURE + "/mount.png"});
  await click("特效挂点");
  for (const growth of [1, 1.5]) {
    await slider("体型", growth);
    await page.waitForFunction(growth => {
      const c = document.querySelector(".wb-mount-hud");
      const dot = document.querySelector('[data-anchor=center] circle');
      const [x, y] = c.marks.center;
      return Number(document.querySelector(".wb-mounts canvas").dataset.growth) === growth &&
        Math.hypot(x - dot.cx.baseVal.value, y - dot.cy.baseVal.value) < 1;
    }, growth);
  }
  await click("特效挂点");
  await slider("体型", 1);
  await slider("挂载时间轴", .65);
  await page.waitForFunction(() => Math.abs(document.querySelector(".wb-mount-hud").marks.label?.[1] - .5) < .001);
  await slider("挂载时间轴", .8);
  await page.waitForFunction(() => !document.querySelector(".wb-mount-hud").marks.label);
  await slider("挂载时间轴", .25);
  await click("凝滞");
  await system("stasis/native/body");
  assert.equal(await hud(), 0);
  await click("凝滞");
  await page.waitForFunction(() => document.querySelector(".wb-mount-hud").marks.label?.[0] === "不可阻挡");
  await click("不可阻挡");
  const waitIcon = name => page.waitForFunction(name =>
    document.querySelector(".wb-mount-hud").marks?.icon === "/play/media/battle/" + name + ".webp", name);
  await click("技能就绪");
  await waitIcon("ashe_0");
  await click("阵营盘");
  await slider("挂载时间轴", .5);
  const diskColor = async () => canvas.evaluate(async c => {
    await new Promise(requestAnimationFrame);
    const copy = document.createElement("canvas");
    copy.width = c.width; copy.height = c.height;
    const ctx = copy.getContext("2d");
    ctx.drawImage(c, 0, 0);
    const {data} = ctx.getImageData(0, c.height / 2, c.width, Math.floor(c.height / 2));
    let blue = 0, red = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i+2] - data[i] > 115) blue++;
      if (data[i] - data[i+2] > 115) red++;
    }
    return blue - red;
  });
  assert.ok(await diskColor() > 1000);
  await page.keyboard.press("q");
  await page.waitForFunction(() => !document.querySelector(".wb-mount-hud").marks?.icon);
  assert.ok(await diskColor() < -1000);
  await page.keyboard.press("q");
  await waitIcon("ashe_0");
  await slider("挂载时间轴", .35);
  await click("凝滞");
  await system("stasis/native/body");
  assert.equal(await hud(), 0);
  // Gold itself passes the red threshold. A shared model at the same paused
  // time should have identical colours on both sides with the disks hidden.
  const goldColor = await diskColor();
  await page.keyboard.press("q");
  await model("ashe");
  await system("stasis/native/body");
  assert.ok(Math.abs(await diskColor() - goldColor) < 100, "team disk visible during stasis");
  await page.keyboard.press("q");
  await click("凝滞");
  await waitIcon("ashe_0");
  assert.ok(await diskColor() > 1000);
  await click("阵营盘");
  await click("技能就绪");
  async function statusDetail(toggle, protectedBody) {
    if (toggle) await click(toggle);
    await slider("挂载时间轴", .2);
    await button("继续").waitFor();
    const pixels = await bodyPixels();
    const marks = await overlay.evaluate(c => c.marks);
    assert.ok(Math.abs(marks.bar - (protectedBody ? .58 : 1)) < .001, JSON.stringify(marks));
    assert.deepEqual(marks.label, protectedBody ? ["不可选中", 1] : undefined);
    return pixels;
  }
  const solid = await statusDetail(null, false);
  const stealth = await statusDetail("隐身", false);
  const both = await statusDetail("不可选中", true);
  const untargetable = await statusDetail("隐身", true);
  const restored = await statusDetail("不可选中", false);
  const detail = JSON.stringify({solid, stealth, both, untargetable, restored});
  assert.ok(stealth > 200 && stealth < solid * .9 && untargetable > 200 && untargetable < solid * .9, detail);
  assert.ok(Math.abs(both / untargetable - 1) < .02 && Math.abs(restored / solid - 1) < .02, detail);
  async function fitsOnScreen() {
    for (const [width, height] of [[1470,721], [1366,650], [1280,720], [1180,700], [1024,600], [1440,900]]) {
      await page.setViewportSize({width,height});
      const overflow = await page.locator(".wb-mounts .wb-tools").evaluate(tools =>
        [document.documentElement, tools].map(el => Math.max(0, el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth)));
      if (width === 1024 && process.env.RESISTANCE_CAPTURE)
        await page.screenshot({path:process.env.RESISTANCE_CAPTURE + "/compact.png"});
      assert.deepEqual(overflow, [0,0], "mount controls must fit " + width + " × " + height);
    }
    await page.setViewportSize({width:1366,height:768});
  }
  await fitsOnScreen();
  await click("减移速");
  await system("status/move_slow");
  assert.equal(await canvas.getAttribute("data-clip"), "Run");
  const trace = async (time, min, max) => {
    await slider("挂载时间轴", time);
    await page.waitForFunction(([lo,hi]) => {
      const n = Number(document.querySelector(".wb-mounts canvas")?.dataset.particles);
      return n >= lo && n <= hi;
    }, [min, max]);
  };
  await trace(2.9, 143, 145);
  await trace(4, 83, 85);
  assert.notEqual(await canvas.getAttribute("data-clip"), "Run");
  await trace(5, 23, 25);
  await trace(5.4, 0, 0);
  await trace(.5, 29, 31);
  await click("移动加速");
  await system("status/move_haste");
  assert.doesNotMatch(await canvas.getAttribute("data-systems"), /move_slow/);
  await click("移动加速");
  for (const name of ["奥恩的锤子","重伤","眩晕","致盲","特效挂点","减攻速","回血","庇护清泉","中型雷电","太阳圆盘","黄金圣盾"]) await click(name);
  await system("status/attack_slow");
  for (const name of ["pool_of_reflection/shield","medium_lightning/shield","sun_disc/shield","demacian_standard/shield"]) await system(name);
  assert.ok(await hud()>bar);
  await fitsOnScreen();
  await slider("挂载时间轴", .35);
  await button("继续").waitFor();
  await slider("体型", 1.3);
  await page.waitForFunction(()=>document.querySelector(".wb-mounts canvas")?.dataset.growth==="1.3");
  await pick("nocturne");
  await model("nocturne");
  await system("sun_disc/shield");
  await page.waitForFunction(()=>document.querySelector('[data-anchor="dynamicCenter"] circle')?.hasAttribute("cy"));
  assert.equal(await page.locator(".wb-anchor-overlay g").count(),9);
  assert.match(await page.locator('[data-anchor="center"] text').textContent(), /静态主体中心/);
  assert.match(await page.locator('[data-anchor="dynamicCenter"] text').textContent(), /动态主体中心/);
  await click("清空挂载");
  await inspectFromBelow("nocturne");
  await click("冰冻");
  await click("不可选中");
  for (const id of ["回血", "减攻速", "黄金圣盾", "日光标记", "禁锢", "浪潮加速", "沉默"]) await click(id);
  await choose("受击特效", "ashe/hit");
  await slider("挂载时间轴", .35);
  const mounts = ["status/attack_slow", "demacian_standard/shield", "solar_flare/mark", "morgana/rooted",
    "tidal_wave/haste", "garen/silence", "ashe/hit"];
  for (const name of mounts) await system(name);
  await click("凝滞");
  await system("stasis/native/body");
  assert.equal(await canvas.getAttribute("data-systems"), "stasis/native/body");
  assert.equal(await canvas.getAttribute("data-particles"), "1");
  assert.equal(await button("冰冻").getAttribute("aria-pressed"),"true");
  assert.equal(await hud(),0);
  await click("凝滞");
  for (const name of mounts) await system(name);
  assert.equal(await page.getByRole("slider",{name:"挂载时间轴"}).inputValue(), "0.35");
  assert.ok(await hud()>0);
  await click("清空挂载");
  await pick("garen");
  await model("garen");
  await click("技能就绪");
  await waitIcon("garen_0");
  await choose("就绪技能", "garen.judgment");
  await waitIcon("garen_1");
  await click("清空挂载");
  await pick("gnar");
  await model("gnar");
  assert.equal(await button("阵营盘").count(), 1);
  await choose("形态","alternate");
  await model("gnar-alt");
  assert.equal(await button("阵营盘").count(), 1);
  await pick("heavy_minion_squad");
  await model("super-order");
  assert.equal(await button("阵营盘").count(), 0);
  await page.keyboard.press("q");
  await model("super-chaos");
  await page.setViewportSize({width:1024,height:640});
  await choose("编队成员", "siege_minion");
  await model("siege-chaos");
  const list = page.getByRole("combobox",{name:"受击特效"});
  await list.click();
  const ids = await page.getByRole("option").evaluateAll(els=>els.map(el=>el.dataset.value).filter(Boolean));
  assert.ok(ids.length>=80 && ids.includes("sun_disc/hit") && !ids.includes("sivir/shield_impact"));
  await page.keyboard.press("Escape");
  for(const id of ["teemo/blind_hit","sun_disc/hit","jinx/rocket_hit"]) {
    await choose("受击特效",id);
    await system(id);
  }
  await page.getByLabel("搜索受击特效").fill("太阳圆盘");
  await click("下一个受击特效");
  await system("sun_disc/hit");
  await click("庇护清泉");
  await page.locator(".wb-shield-fit").waitFor();
  await fitsOnScreen();
  await click("清空挂载");
  await pick("princess_tower");
  await model("princess_tower-red");
  assert.equal(await button("阵营盘").count(), 0);
  assert.equal(await button("技能就绪").count(), 0);
  assert.equal(await button("黄金圣盾").count(), 0);
  await inspectFromBelow("princess_tower");
  assert.ok(await canvas.isVisible());
  const shieldFit = (joint, radius) => page.waitForFunction(([joint,radius]) => {
    const data = document.querySelector(".wb-mounts canvas")?.dataset;
    return data?.shieldJoint === joint && Math.abs(Number(data.shieldRadius) - radius) < .001;
  }, [joint,radius]);
  await page.goto(preview + "rift_herald&mount=medium_lightning/shield");
  await model("rift_herald");
  await system("medium_lightning/shield");
  await shieldFit("spine2",96);
  await click("参考球");
  await page.waitForFunction(() => {
    const c = document.querySelector(".wb-mount-hud");
    return c.getContext("2d").getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3 && v>0);
  });
  await choose("动态主体中心", "spine1");
  await slider("护盾半径", 110);
  await slider("体型", 1.25);
  await shieldFit("spine1",132);
  await click("恢复标定");
  await shieldFit("spine2",120);
  await slider("护盾半径", 80);
  await pick("pix");
  await model("pix");
  await shieldFit("chest",22.8721 * 1.25);
  for (const [kind, joint, radius, asset = kind] of [
    ["ranged_minion", "c_buffbone_glb_center_loc", 26.696, "ranged-order"],
    ["melee_minion", "c_buffbone_glb_chest_loc", 30.5, "melee-order"],
    ["ziggs", "chest", 29.134], ["teemo", "neck", 37.455],
    ["sett", "spine1", 58.375], ["darius", "pelvis", 56.719], ["malzahar", "c_buffbone_glb_center_loc", 51.313],
    ["nocturne", "c_buffbone_glb_chest_loc", 52.213], ["anivia", "chest", 46.074], ["pix", "chest", 22.872],
    ["aatrox", "c_buffbone_glb_center_loc", 68.361], ["belveth", "c_buffbone_glb_center_loc", 60.920],
  ]) {
    await page.goto(preview + kind + "&mount=medium_lightning/shield");
    await model(asset);
    await system("medium_lightning/shield");
    await shieldFit(joint, radius);
    assert.equal(await button("中型雷电").getAttribute("aria-pressed"), "true");
  }
  // The folded turret holds a static pose. Opposite wave phases brighten
  // some of its pixels while dimming others, even with the clock paused.
  await page.goto(preview + "evolution_turret&mount=untargetable");
  await model("evolution_turret");
  await choose("挂载动作", "Deactivate_Idle");
  const compare = async (t, save = false) => {
    await slider("挂载时间轴", t);
    await button("继续").waitFor();
    return canvas.evaluate(async (c, save) => {
      await new Promise(requestAnimationFrame);
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.canvas.width = c.width;
      ctx.canvas.height = c.height;
      ctx.drawImage(c, 0, 0);
      const rgba = ctx.getImageData(0, 0, c.width, c.height).data;
      if (save) c.reference = rgba;
      let lighter = 0, darker = 0;
      for (let i = 2; i < rgba.length; i += 4) {
        const delta = rgba[i] - c.reference[i];
        if (delta > 16) lighter++;
        if (delta < -16) darker++;
      }
      return [lighter, darker];
    }, save);
  };
  await compare(.2, true);
  assert.ok((await compare(1.1)).every(n => n > 500), "no travelling veil on a held pose");
  assert.deepEqual(await compare(2), [0,0], "flow loop seam");
  assert.deepEqual(await compare(.2), [0,0], "flow changed after a seek");
  await click("不可选中");
  await click("隐身");
  await compare(.2, true);
  assert.deepEqual(await compare(.8), [0,0], "stealth must stay uniform");
  await page.goto(preview + "imp");
  await model("imp");
  await choose("受击特效", "yorick/ghoul_hit");
  await system("yorick/ghoul_hit");
  for (const host of ["tombstone", "yorick"]) {
    await pick(host);
    await model(host);
    await list.click();
    assert.equal(await page.locator('[role=option][data-value="yorick/ghoul_hit"]').count(), 0);
    await page.keyboard.press("Escape");
    assert(!(await canvas.getAttribute("data-systems")).split(",").includes("yorick/ghoul_hit"));
  }
  assert.deepEqual(errors,[]);
  console.log("Mounted effects verified", ids.length);
} finally {await browser.close();}
