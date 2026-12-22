// Exercise the actual match and mount render loops with the same recipient and grant tick.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

async function inspect(BattleModels, ActorModel, ParticleActor, mountScene, profileFor, rules, map, fieldMargin, kind) {
  const next = () => new Promise(requestAnimationFrame);
  const canvas = height => {
    const c = document.body.appendChild(document.createElement("canvas"));
    c.style.cssText = "width:520px;height:" + height + "px";
    return c;
  };
  const view = new BattleModels(canvas((map.height + 2 * fieldMargin) * map.projection / 2), 0);
  const unit = {kind, id:1, team:0, radius:rules[kind].radius, hp:900, maxHp:1000, controls:[], skill:null,
    activity:"Idle", x:360, y:800, facing:{x:0,y:1}, since:0, shield:180, visual:{lightningShieldStart:0}};
  const frame = { map, units:[unit], shots:[], spells:[], areas:[], cues:[], presentation:{cursor:0,events:[]} };
  const draw = tick => {frame.tick = tick; view.render(frame,tick);};
  const name = "medium_lightning/shield";
  const live = () => view.effects.instances.get("unit/1/" + name)?.actor;
  const profile = profileFor(unit);
  const opts = { current:{kind, team:0, alternateForm:false, clip:profile.idle, growth:1, playing:false,
    speed:1, duration:3, enabled:new Set([name])} };
  const clock = {current:0};
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.style.display = "none";
  for (const id of ["overhead","head","surface","top","center","bottom","modelBase","ground","dynamicCenter"]) {
    const group = document.createElementNS(svg.namespaceURI,"g");
    group.dataset.anchor = id;
    svg.appendChild(group);
  }
  const c = canvas((map.height + 2 * map.backMargin) * map.projection / 2);
  let mounted, rig, error;
  const sample = ParticleActor.prototype.sample, surface = ActorModel.prototype.updateSurface;
  ParticleActor.prototype.sample = function(...args) {
    if (this.name === name && this !== live()) mounted = this;
    return sample.apply(this,args);
  };
  ActorModel.prototype.updateSurface = function(...args) {
    if (this !== view.actors.get(1)) rig = this;
    return surface.apply(this,args);
  };
  const scene = mountScene(profile,c,document.createElement("canvas"),svg,opts,clock,
    {ready(){},time(){},fail(e){error=e;}});
  const start = performance.now();
  do {
    draw(0);
    await next();
    if(error || performance.now()-start > 12000) throw Error(error || "timeout " + [!!live(),!!mounted,!!rig]);
  } while (!live() || !mounted || !rig || !view.actors.has(1));
  const layers = actor => {
    const ids = [];
    for (const [i,b] of actor.batches) if (b.mesh.visible) ids.push(i);
    for (const [key,group] of actor.overlays) if (group.meshes.some(m=>m.visible)) ids.push(Number(key.split("/")[0]));
    return ids.sort((a,b)=>a-b);
  };
  let capture, camera;
  rig.root.parent.onAfterRender = (renderer,_,cam) => {
    if (renderer.getRenderTarget()) return;
    camera = cam;
    if (capture) {capture(); capture = undefined;}
  };
  const rendered = () => new Promise(resolve => {capture = resolve;});
  const seen = new Set(), mismatch = [];
  let maxError = 0;
  for (let i=0;i<60;i++) {
    clock.current = i/20;
    draw(i);
    await rendered();
    const a = live(), b = mounted;
    for(const id of layers(b)) seen.add(id);
    if (layers(a).join() !== layers(b).join()) mismatch.push([i,layers(a),layers(b)]);
    for (const [fx,host] of [[a,view.actors.get(1)],[b,rig]]) {
      const p = host.bodyPoint("dynamicCenter",fx.root.position.clone());
      maxError = Math.max(maxError,p.distanceTo(fx.root.position),Math.abs(a.root.scale.x - b.root.scale.x));
    }
  }
  const screen = document.createElement("canvas");
  screen.width = c.width; screen.height = c.height;
  const ctx = screen.getContext("2d",{willReadFrequently:true});
  const read = async only => {
    if (only) mounted.onlyLayers = new Set(only);
    await rendered();
    ctx.drawImage(c,0,0);
    return ctx.getImageData(0,0,c.width,c.height).data;
  };
  const floor = rig.root.parent.children.find(m=>m.material?.colorWrite===false);
  const shell = ["darkBubbleBack","StartWipe","etheralWaves","edgeGlow"];
  clock.current = 1.5;
  const none = await read([]), dark = await read(["darkBubbleBack"]);
  let shaded = 0, clipped = 0, edge = 0;
  for(let i=0;i<none.length;i+=4) {
    if (none[i]+none[i+1]+none[i+2] - dark[i]-dark[i+1]-dark[i+2] > 2) shaded++;
  }
  // Isolate the shell so the floor can still clip the model's feet.
  rig.root.visible = false;
  const position = camera.position.clone(), rotation = camera.quaternion.clone();
  const center = camera.getWorldDirection(position.clone()).multiplyScalar(3000).add(position);
  for (const side of [false,true]) {
    if (side) {
      camera.position.copy(center);
      camera.position.z += 3000;
      camera.lookAt(center);
    }
    for (const t of [8,30,58]) {
      clock.current = t/20;
      const base = await read([]), all = await read(shell);
      floor.visible = false;
      const above = await read(shell);
      floor.visible = true;
      for (let y=0;y<c.height;y++) for(let x=0;x<c.width;x++) {
        const i = (y*c.width+x)*4;
        const changed = other => Math.abs(other[i]-all[i])>2 || Math.abs(other[i+1]-all[i+1])>2 || Math.abs(other[i+2]-all[i+2])>2;
        if (!side && changed(above)) clipped++;
        if ((!x || !y || x===c.width-1 || y===c.height-1) && changed(base)) edge++;
      }
    }
  }
  rig.root.visible = true;
  camera.position.copy(position);
  camera.quaternion.copy(rotation);
  opts.current.enabled = new Set(["Freeze"]);
  unit.controls = ["Freeze"];
  unit.visual = {controlStarts:{Freeze:52}};
  unit.frozen = true;
  clock.current = .4;
  draw(60);
  await rendered();
  const flake = (model,cam) => {
    const u = model.flakes.material.uniforms;
    const pixels = u.viewportHeight.value * cam.projectionMatrix.elements[5] / 2;
    const scale = u.bodyScale.value, zoom = u.pixelScale.value;
    const reference = model.effectBody.height * pixels / zoom;
    const px = Math.min(16,Math.max(2.5,reference/scale*.138))*scale;
    return {seconds:u.seconds.value, zoom, reference, px};
  };
  const battle = flake(view.actors.get(1),view.camera), preview = flake(rig,camera);
  const snowPixels = async () => {
    rig.flakes.material.colorWrite = false;
    const base = await read();
    rig.flakes.material.colorWrite = true;
    const snow = await read();
    let total = 0;
    for (let i=0;i<base.length;i+=4) if (snow[i]-base[i] > 8) total++;
    return total;
  };
  const closePixels = await snowPixels();
  camera.zoom = .7;
  camera.updateProjectionMatrix();
  await rendered();
  const zoomed = flake(rig,camera), farPixels = await snowPixels();
  scene.dispose();
  view.dispose();
  return {kind,seen:seen.size,mismatches:mismatch.length,first:mismatch[0],maxError,shaded,clipped,edge,closePixels,farPixels,battle,preview,zoomed};
}
const web = new URL("../", import.meta.url);
const bundle = await build({ bundle: true, write: false, stdin: {
  resolveDir: fileURLToPath(web),
  contents: `import { BattleModels, ActorModel } from "./src/models/index";
    import { ParticleActor } from "./src/effects/particles/index";
    import { mountScene } from "./src/workbench/mount-scene";
    import { fieldMargin } from "./src/battle/projection";
    import { profileFor } from "./src/motion/index";
    import rules from "../content/battle_rules.json"; import maps from "../content/maps.json";
    import { impactMounts } from "./tests/impact-mounts.js";
    window.impactMounts = impactMounts;
    window.inspect = kind => (${inspect})(BattleModels, ActorModel, ParticleActor, mountScene, profileFor, rules, maps[0], fieldMargin, kind);`,
} });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (/THREE.WebGLProgram|GL_INVALID/.test(m.text())) errors.push(m.text()); });
  await page.route("http://mounts.test/**", r => {
    const p = new URL(r.request().url()).pathname;
    if (p === "/") return r.fulfill({ contentType: "text/html", body: '<script defer src="/test.js"></script>' });
    if (p === "/test.js") return r.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text });
    if (p.startsWith("/play/")) return r.fulfill({ path: fileURLToPath(new URL("public/" + p.slice(6), web)) });
    return r.abort();
  });
  for (const args of [
    ["training_unit_dummy", 1, 1], ["melee_minion", 1, 0], ["super_minion", 1.3, 1],
    ["aatrox", .75, 0], ["aatrox", 1.3, 1], ["inhibitor", 1, 0],
    ["princess_tower", 1, 0], ["princess_tower", 1, 1], ["anivia", 1, 1],
  ]) {
    await page.goto("http://mounts.test/");
    const result = await page.evaluate(args => window.impactMounts(...args), args);
    console.log("contacts", JSON.stringify(result));
    assert.equal(result.contacts, 10);
    assert.equal(result.mounted, 12);
  }
  for (const kind of [
    "pix","ranged_minion","melee_minion","ziggs","teemo","scuttle_crab","hecarim",
    "sett","darius","malzahar","ashe","sion","nocturne","anivia","rift_herald",
  ]) {
    await page.goto("http://mounts.test/");
    const result = await page.evaluate(kind => window.inspect(kind), kind);
    const {seen, mismatches, first, maxError, shaded, clipped, edge, battle, preview, zoomed, closePixels, farPixels} = result;
    console.log(kind, {seen, mismatches, maxError, shaded, clipped, edge, closePixels, farPixels});
    assert.equal(seen, 18, "incomplete lightning shield");
    assert.equal(mismatches, 0, JSON.stringify(first));
    assert.ok(maxError < .001, "shield attachment or scale");
    assert.ok(shaded > 1000, "missing darkBubbleBack modulation");
    assert.equal(clipped, 0, "floor clipping the shell");
    assert.equal(edge, 0, "camera cropping the shell");
    assert.equal(battle.zoom, 1);
    assert.equal(battle.seconds, .4);
    for (const f of [preview,zoomed]) {
      assert.equal(f.seconds, battle.seconds);
      assert.ok(Math.abs(f.reference - battle.reference) < .1, "different reference projection");
      assert.ok(Math.abs(f.px - battle.px) < .02, "different flake diameter at battle scale");
    }
    assert.ok(farPixels > 50 && closePixels > 1.4 * farPixels, "flake pixels did not follow zoom");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
