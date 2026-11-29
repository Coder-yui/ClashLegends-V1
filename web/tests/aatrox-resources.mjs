// Validate the shipped GLBs, actual green workbench rows and cold battle requests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const root = new URL("../", import.meta.url);
const base = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
const json = path => JSON.parse(readFileSync(new URL(path, root)));
const clips = file => {
  const bytes = readFileSync(new URL("public/media/models/" + file + ".glb", root));
  return JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12))).animations.map(a => a.name).sort();
};
const ground = clips("aatrox"), air = clips("aatrox-world-ender");
assert.equal(ground.length, 19);
assert.equal(air.length, 7);
assert(!ground.includes("Passive_Idle") && !air.includes("ULT_out_to_passive_idle"));
const manifest = json("../content/model_resources.json").aatrox[0];
const fx = json("src/battle-effect-assets.json").systems;
const harness = await build({
  stdin: { resolveDir: fileURLToPath(root), contents: `
    import {ModelResources} from './src/battle-models';
    import {BattleEffects} from './src/battle-effects';
    import {BattleAudio} from './src/battle-audio';
    window.prepareSword = async (files, equipped) => {
      const models = new ModelResources(), effects = new BattleEffects(0), audio = new BattleAudio(0);
      const frame = { hand:['aatrox'], units:[], shots:[], spells:[] };
      effects.prepare(frame, frame.hand, equipped);
      audio.prepare(frame, frame.hand, equipped);
      await models.prepare(files);
      window.ready = () => !effects.preparing && !audio.preparing;
    };` },
  bundle: true, write: false,
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const equipped of [false, true]) {
    const page = await browser.newPage();
    const paths = new Set();
    page.on("response", res => { if (res.ok()) paths.add(new URL(res.url()).pathname.split("/").pop()); });
    await page.route("**/aatrox-preload-check", route => route.fulfill({ contentType:"text/html", body:"<html></html>" }));
    await page.goto(base + "/aatrox-preload-check");
    await page.addScriptTag({ content: harness.outputFiles[0].text });
    await page.evaluate(([files, equipped]) => window.prepareSword(files, equipped),
      [[...manifest.base, ...(equipped ? manifest["aatrox.world-ender"] : [])], equipped]);
    await page.waitForFunction(() => window.ready());
    for (const name of ["aa_trail_01","aa_trail_02","aa_trail_03","passive_sheathe","passive_ready","passive_hit","passive_trail"])
      assert(paths.has(fx["aatrox/" + name].file), name);
    for (const name of ["r_fear","r_attack_01","r_attack_02","empowered"])
      assert.equal(paths.has(fx["aatrox/" + name].file), equipped, name);
    for (const name of ["aatrox-world-ender.glb","aatrox_base_r_body_mask.png","gradient_test_01.png","aatrox_base_r_wing_mask.png","aatrox_base_r_mat_gradient.png"])
      assert.equal(paths.has(name), equipped, name);
    assert(paths.has("aatrox.glb") && paths.has("aatrox_base_p_sword_mask.png"));
    const banks = [...paths].filter(n => n.startsWith("units-aatrox-") && n.endsWith(".flac"));
    assert.equal(banks.length, equipped ? 3 : 2);
    assert.equal(banks.some(name => name.includes("world-ender")), equipped);
    await page.close();
  }
  const page = await browser.newPage();
  await page.goto(base + "/play/workbench?view=models&model=aatrox");
  const list = page.getByRole("listbox", { name: "动作片段" });
  for (const alternate of [false, true]) {
    if (alternate) {
      await page.getByRole("combobox", {name:"形态",exact:true}).click();
      await page.getByRole("listbox", {name:"形态",exact:true}).locator('[data-value="alternate"]').click();
    }
    await list.locator('[data-value="' + (alternate ? "Spell4" : "Attack2") + '"][data-bound="true"]').waitFor();
    const actual = await list.locator('[data-bound="true"]').evaluateAll(options => options.map(o => o.dataset.value).sort());
    assert.deepEqual(actual, alternate ? [...air,"Death","Aatrox_ULT_anm"].sort() : ground);
    for (const name of ["Passive_Idle","ULT_out_to_passive_idle"])
      assert.equal(await list.locator('[data-value="' + name + '"]').getAttribute("data-bound"), "false");
  }
  console.log("Verified 19 ground and 9 World Ender workbench bindings, both cold preloads and shared audio.");
} finally {
  await browser.close();
}
