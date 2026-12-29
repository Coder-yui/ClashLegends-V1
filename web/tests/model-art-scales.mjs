// Distinct values catch cross-wired owners that share the same production A.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import configured from "../src/model-art-scales.json" with { type: "json" };
import rules from "../../content/battle_rules.json" with { type: "json" };
import details from "../src/preparation-data.json" with { type: "json" };
import tiers from "../../content/unit_size_tiers.json" with { type: "json" };

const art = Object.fromEntries(Object.keys(configured).map((kind, i) => [kind, .013 + .001 * i]));
const { outputFiles } = await build({
  bundle: true, write: false, platform: "node", format: "esm",
  plugins: [{ name: "independent-art-scales", setup(build) {
    build.onLoad({ filter: /model-art-scales\.json$/ }, () => ({ contents: JSON.stringify(art), loader: "json" }));
  } }],
  stdin: {
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
    contents: `export { profileFor, followupProfile } from "./motion/index";
      export { specs, piece, sceneScale, saveLayout, loadLayout } from "./workbench/model-comparison-data";
      export { unitSkillRange } from "./workbench/skill-range";
      export { missile, missiles, castBindings, equippedSystems, baronMount, associatedSystems } from "./effects/bindings/units";
      export { attackImpact } from "./effects/bindings/attack-impact";
      export { effectBody, particleDimensions } from "./effects/size/dimensions";
      export { previewScale } from "./workbench/effect-size";
      export { default as baked } from "./model-effect-scales.json";
      export { renderPath } from "./effects/paths";`,
  },
});
const { profileFor, followupProfile, specs, piece, sceneScale, saveLayout, loadLayout, unitSkillRange,
  missile, missiles, castBindings, equippedSystems, baronMount, associatedSystems, attackImpact, effectBody, particleDimensions, previewScale, baked, renderPath } =
  await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const near = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-8, label + ": " + a + " vs " + b);

for (const [kind, rule] of Object.entries(rules)) {
  if (!rule.hp) continue;
  assert.ok(specs.has(kind + "/0/0"), kind);
  for (const stats of [rule, rule.transformed_stats].filter(Boolean))
    assert(!("size_tier" in stats), kind + " should derive its size from radius");
}
for (const [kind, card] of Object.entries(details)) {
  for (const { attributes } of card.sections) {
    const attr = Object.fromEntries(attributes.map(a => [a.name, a.value]));
    if (attr["体型"])
      assert.equal(attr["体型"], tiers.findLast(t => Number(attr["碰撞半径"]) >= t.min).name, kind);
  }
}
for (const s of specs.values()) {
  const p = piece(s, 0, 0);
  assert.ok(s.native > 0, s.id);
  near(sceneScale(p, s), s.profile.scale, s.id);
  const owner = ({
    anivia_egg: "anivia", kayle_ranged: "kayle", nest_reksai: "reksai", enraged_reksai: "reksai",
    shurima_guard: "sand_soldier", fiddlesticks: "scarecrow", olaf_single: "olaf",
    pix_single: "pix", void_spawn_single: "void_spawn", voidfish_ranged_single: "voidfish_ranged",
    voidfish_ranged_army: "voidfish_ranged",
  })[s.kind] ?? (s.kind === "gnar" && s.alternateForm ? "gnar-alt" : s.kind);
  near(p.scale, art[owner], s.id + " A");
  const follow = followupProfile(s.profile);
  if (follow && follow.asset.endsWith("-death"))
    near(follow.scale * baked[follow.asset], art[owner] * 40, follow.asset);
}
near(unitSkillRange("sett", "sett/cast_body").scale, art.sett * 40, "Sett range preview");

for (const team of [0, 1]) {
  for (const kind of Object.keys(missiles)) {
    const profile = profileFor({ kind, team });
    const expected = profile.scale * baked[profile.asset];
    for (const variant of [{}, { volley: true }, { empowered: true }, { direction: { x: 1, y: 0 } },
        { volley: true, id: 1 }, { volley: true, id: 2 }, { empowered: true, bounce: 1 }, { empowered: true, bounce: 2 }]) {
      const shot = missile({ sourceKind: kind, team, ...variant });
      if (shot.system === "sona/wave") continue; // Sized by the skill width.
      near(shot.scale, expected, kind + " / " + shot.system);
      near(previewScale(shot.system, kind, [], team), expected, "inspector / " + shot.system);
    }
  }
  for (const [kind, name, owner = kind] of [
    ["azir", "azir/cast1"], ["azir", "azir/spawn", "sand_soldier"],
    ["ivern", "ivern/spawn", "daisy"], ["ivern", "ivern/slam", "daisy"], ["malzahar", "malzahar/spawn", "voidling"],
    ["void_gate", "void_spawn/trail", "void_spawn"], ["evolution_turret", "evolution_turret/spawn"],
    ["ziggs", "ziggs/passive"], ["vine_lasher", "thorn_spitter/buff"],
    ["xin", "xin_dash/buff"], ["missfortune", "missfortune_w/trail"],
    ["olaf", "olaf/shield"], ["ekko", "ekko/r-TimeDevice_Active"], ["blitzcrank", "blitzcrank/qreturn"],
    ["scarecrow", "fiddlesticks/tether"], ["reksai", "reksai/travel"],
  ]) {
    const expected = art[owner] * 40;
    near(previewScale(name, kind, [], team), expected, kind + " / " + name);
  }
}
for (const kind of ["kayn", "kayn_assassin", "kayn_slayer"]) {
  const [dash] = castBindings("kayn.reaping-slash", kind);
  near(dash.scale, art[kind] * 40, kind);
  near(previewScale(dash.system, kind, [], 0), art[kind] * 40, "inspector / " + kind);
}
const testRig = profileFor({ kind: "olaf", team: 0 });
for (const growth of [.75, 1, 1.5]) {
  const body = effectBody(testRig.asset, 200, testRig.scale, growth);
  for (const [name, tune] of [["olaf/shield", 1], ["olaf/cas", .6], ["olaf/buf_glow", .5]]) {
    const scale = particleDimensions("rig", name, .1, body).scale;
    near(scale, art.olaf * 40 * tune, name + " no double growth");
    near(previewScale(name, "olaf", [], 0), scale, "inspector / " + name);
  }
  near(particleDimensions("targetLayers", "olaf/hit", .7, body).scale, .4, "receiver");
}
for (const [id, names] of Object.entries({
  "twisted_fate.wild-cards": ["twistedfate/fan", "twistedfate/red", "twistedfate/blue"],
  "ziggs.bouncing-bomb": ["ziggs/missile", "ziggs/missile2", "ziggs/missile3", "ziggs/hit"],
  "malzahar.nether-grasp": ["malzahar/grasp", "malzahar/grasp_zone"],
  "xin.audacious-charge": ["xin_dash/buff", "xin_dash/hit"],
  "xin.crescent-guard": ["xinzhao/guard"],
  "sett.haymaker": ["sett/cast_body", "sett/max", "sett/min"],
  "gwen.hallowed-mist": ["gwen_tristana/mist"],
  "teemo.blinding-dart": ["teemo/blind"], "twitch.spray-and-pray": ["twitch/pierce"],
  "corki.missile-barrage": ["corki/rocket", "corki/big_rocket", "corki/blast", "corki/big_blast"],
})) {
  const kind = id.split(".")[0];
  for (const skill of [undefined, ...rules[kind].active_skills.map(s => s.id)]) {
    const warm = equippedSystems(kind, skill);
    if (kind === "xin") assert(warm.includes("xinzhao/crescent"), "The deployment sweep is shared by both loadouts");
    for (const name of names) assert.equal(warm.includes(name), skill === id, name + " / " + skill);
  }
}

for (const [action, variant, radius] of [["active", "", 200], ["active_big", "big_", 300]]) {
  const flight = missile({ sourceKind: "corki", volley: true, action });
  assert.equal(flight.system, "corki/" + variant + "rocket");
  near(flight.scale, art.corki * 40);
  near(previewScale("corki/" + variant + "blast", "corki", [], 0),
    rules.corki.active_skills[0].projectile_explosion_radius / radius);
}
assert.equal(missile({ sourceKind: "corki", action: "active_big" }).system, "corki/bullet");

const saved = new Map();
globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (k, v) => saved.set(k, v) };
const legacy = (kind, scale, radius) => ({ id: kind, spec: kind + "/0/0", col: 1, row: 1, scale, radius });
saved.set("workbench.model-comparison.v2", JSON.stringify([
  legacy("anivia_egg", null, 12), legacy("powder_keg", 1.2, 23), legacy("ashe", .017, 11),
  legacy("pillar_of_ice", null, 21), { ...legacy("powder_keg", null, 20), id: "keg-default" },
]));
const migrated = loadLayout();
near(migrated[0].scale, art.anivia, "egg inherits A");
assert.equal(migrated[0].radius, rules.anivia_egg.radius);
near(migrated[1].scale, 1.2 * .7 / 1.1 / 40, "barrel relative edit");
assert.equal(migrated[1].radius, 23);
assert.deepEqual(migrated[2], legacy("ashe", .017, 11));
for (const [item, kind] of [[migrated[3], "pillar_of_ice"], [migrated[4], "powder_keg"]]) {
  near(item.scale, art[kind], kind + " default A");
  assert.equal(item.radius, rules[kind].radius);
}
saveLayout(migrated);
assert.deepEqual(loadLayout(), migrated);
delete globalThis.localStorage;

for (const [kind, a] of Object.entries(art)) for (const team of [0, 1]) {
  const unit = kind === "gnar-alt" ? { kind: "gnar", alternateForm: true, team } : { kind, team };
  const expected = a * 40;
  const profile = profileFor(unit);
  near(profile.scale * baked[profile.asset], expected, profile.asset);
  if (["tibbers", "voidfish", "voidfish_ranged"].includes(kind)) {
    const ranged = kind === "voidfish_ranged";
    for (const id of ranged ? [kind, "voidfish_ranged_single", "voidfish_ranged_army"] : [kind]) {
      const rig = profileFor({kind: id, team});
      near(rig.scale * baked[rig.asset], expected, id + " body");
      for (const segment of [0, 1]) {
        assert.equal(attackImpact(id, {segment}, team), undefined);
        assert.equal(attackImpact(id, {segment, buff: true}, team),
          ranged ? "voidfish_ranged/hit" : kind === "tibbers" ? "tibbers/hit" : undefined);
      }
      const skill = id === "voidfish_ranged_single" ? "虚空再生" : id + ".void-regeneration";
      const systems = associatedSystems(id, ranged ? [skill] : []);
      assert.deepEqual(systems.filter(s => s.endsWith("/hit") || s.endsWith("/melee_hit")),
        ranged ? ["voidfish_ranged/hit"] : []);
      if (kind === "tibbers") {
        const skill = "airdrop_bear.furious-arrival";
        assert(!equippedSystems("airdrop_bear").includes("tibbers/hit"));
        assert(!equippedSystems(id).includes("tibbers/hit"));
        assert(equippedSystems("airdrop_bear", skill).includes("tibbers/hit"));
        near(previewScale("tibbers/hit", id, [], team), .4, "bear hit");
        near(previewScale("airdrop_bear/arm", id, [], team), expected, "bear flame");
        near(previewScale("airdrop_bear/swipe1", id, [], team), expected, "bear swipe");
      } else {
        const hit = ranged ? "voidfish_ranged/hit" : "voidfish/melee_hit";
        near(previewScale(hit, id, [], team), .4, id + " hit preview");
        assert(!equippedSystems(id).includes(hit));
        if (ranged) assert(equippedSystems(id, skill).includes(hit));
        near(previewScale("voidfish_ranged/spawn", id, [], team), expected, id + " egg");
        const teeth = kind + "/idle_teeth";
        assert(associatedSystems(id, []).includes(teeth), id + " teeth light without a skill");
        near(previewScale(teeth, id, [], team), expected, teeth);
        near(particleDimensions("rigLayers", teeth, .4).scale, expected, teeth);
        if (ranged) {
          near(missile({sourceKind: id}).scale, expected, id + " flight");
          const name = "voidfish_ranged/regeneration";
          near(previewScale(name, id, [], team), expected, name);
          near(particleDimensions("rigLayers", name, .4).scale, expected, name);
        } else for (const source of ["void_summoning", "belveth"])
          near(previewScale("voidfish_ranged/spawn", source, [id], team), expected, source + " egg");
      }
    }
  }
  if (kind === "jinx") {
    const gun = profileFor({ ...unit, alternateForm: true });
    near(gun.scale * baked[gun.asset], expected, "minigun model");
  }
  if (kind === "aatrox") {
    for (const form of [{ alternateForm: true }, { visual: { formStart: 10, formTicks: 15 } }]) {
      const alt = profileFor({ ...unit, ...form }, 11);
      near(alt.scale * baked[alt.asset], expected, "winged model");
    }
    near(particleDimensions("rigLayers", "aatrox/r_attack_01", .4).scale, expected, "R swing");
    near(previewScale("aatrox/passive_trail", kind, [], team), expected, "passive preview");
    near(previewScale("aatrox/passive_hit", kind, [], team), .4, "per-target impact");
  }
  if (kind === "jayce") {
    const hammer = profileFor({ ...unit, alternateForm: true });
    near(hammer.scale * baked[hammer.asset], expected, "hammer model");
    near(missile({sourceKind: kind}).scale, expected, "cannon missile");
    near(previewScale("jayce/swap_m", kind, [], team), expected, "swap preview");
    near(particleDimensions("rigLayers", "jayce/ready_r", .4).scale, expected, "ready light");
    near(previewScale("jayce/first_hit_m", kind, [], team), .4, "hammer impact");
  }
  if (kind.endsWith("_minion")) {
    const hit = kind === "siege_minion" ? "baron/siege_hit" : kind === "ranged_minion" ? "baron/ranged_hit"
      : team ? "baron/red_melee_hit" : "baron/blue_melee_hit";
    assert.equal(attackImpact(kind, {buff: true}, team), undefined);
    assert.equal(attackImpact(kind, {baron: true}, team), hit);
    assert(!equippedSystems(kind).includes(hit));
    assert(equippedSystems(kind, kind + ".hand-of-baron").includes(hit));
    const p = { owner: 2, sourceKind: kind, kind: "minion_birth", team: team ? "Red" : "Blue",
      start: 1, end: 25, impact: 1, path: [{x: 4, y: 9}] };
    const fx = { facing: () => ({}), place: (_key, name, _tick, scale) => {
      near(scale, expected, "detached birth " + kind);
      near(previewScale(name, kind, [], team), expected, "birth preview " + kind);
    } };
    renderPath(fx, p, 5, { units: [] });
    const mount = baronMount(kind, team);
    const scale = kind === "ranged_minion" ? expected * .45 : kind === "siege_minion" ? expected : 1;
    near(mount.scale, scale, mount.system);
    if (mount.system !== "baron/body") near(previewScale(mount.system, kind, [], team), scale, "aura preview");
  }
  if (["ranged_minion", "siege_minion", "princess_tower"].includes(kind)) for (const baron of [false, true]) {
    const shot = missile({ sourceKind: kind, team, baron });
    near(shot.scale, expected, shot.system);
    near(previewScale(shot.system, kind, [], team), expected, "flight preview " + shot.system);
  }
  if (["nexus", "inhibitor", "princess_tower"].includes(kind)) {
    const system = kind === "princess_tower" ? "turret/blue_idle" : kind + "/idle";
    near(previewScale(system, kind, [], team), expected, system);
  }
}
console.log("Distinct A values verified for", Object.keys(art).length, "scale settings, both teams and forms.");
