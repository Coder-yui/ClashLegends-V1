// Validate the shipped GLBs, actual green workbench rows and cold battle requests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

const fx = json("src/battle-effect-assets.json").systems;
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [slots, equipped] of [
    [["heal", "zap", "aatrox"], false], [["aatrox", "heal", "zap"], true],
    [["mirror", "heal", "aatrox"], true], [["heal", "zap", "mirror", "aatrox"], false],
  ]) {
    const page = await browser.newPage();
    await page.context().addCookies([{ url: base, name: "clash_account", value: "guest" }]);
    // Resolve the frozen deck with the actual match endpoint, including mirror.
    const api = async (path, body) => {
      const url = base + "/api/" + path;
      const res = body ? await page.request.post(url, { data: body }) : await page.request.get(url);
      assert.ok(res.ok(), await res.text());
      return res.json();
    };
    await api("session");
    const catalog = await api("battle/catalog");
    const cards = [...slots, "melee_minion", "ranged_minion", "siege_minion", "super_minion", "jinx"].slice(0, 8);
    const skills = Object.fromEntries(cards.flatMap(id => {
      const card = catalog.cards.find(c => c.id === id);
      return card.skills.length ? [[id, card.skills[0].id]] : [];
    }));
    const room = await api("rooms", { kind: "ai", mode: "classic", map: catalog.modes.find(m => m.id === "classic").mapIds[0], deck: {cards, skills} });
    const ready = await api("rooms/" + room.id, { action: "ready", ready: true, round: room.round,
      deckVersion: room.deckVersion, settingsVersion: room.settingsVersion });
    const match = await api("matches/" + ready.matchId);
    assert.equal(match.activeSkills.aatrox === "aatrox.world-ender", equipped);
    assert.equal(match.modelResources.includes("aatrox-world-ender"), equipped);
    const paths = new Set();
    page.on("response", res => {
      if (res.ok()) paths.add(new URL(res.url()).pathname.split("/").pop());
    });
    const prepared = page.waitForEvent("websocket", ws => ws.url().endsWith("/matches/" + match.id + "/live"))
      .then(ws => ws.waitForEvent("framesent", f => JSON.parse(f.payload).type === "ready"));
    await page.goto(base + "/play/matches/" + match.id);
    await prepared;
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
  console.log("Verified 19 ground and 9 World Ender workbench bindings, four frozen-deck cold preloads including active and inactive mirror and shared audio.");
} finally {
  await browser.close();
}
