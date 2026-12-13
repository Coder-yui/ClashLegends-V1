// Distinct values catch cross-wired owners that share the same production A.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import configured from "../src/model-art-scales.json" with { type: "json" };

const art = Object.fromEntries(Object.keys(configured).map((kind, i) => [kind, .013 + .001 * i]));
const { outputFiles } = await build({
  bundle: true, write: false, platform: "node", format: "esm",
  plugins: [{ name: "independent-art-scales", setup(build) {
    build.onLoad({ filter: /model-art-scales\.json$/ }, () => ({ contents: JSON.stringify(art), loader: "json" }));
  } }],
  stdin: {
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
    contents: `export { profileFor } from "./battle-motion";
      export { missile, baronMount, associatedSystems } from "./effect-bindings";
      export { attackImpact } from "./attack-impact";
      export { particleDimensions } from "./effect-size";
      export { previewScale } from "./workbench-effect-size";
      export { default as baked } from "./model-effect-scales.json";
      export { BattleEffects } from "./battle-effects";`,
  },
});
const { profileFor, missile, baronMount, associatedSystems, attackImpact, particleDimensions, previewScale, baked, BattleEffects } =
  await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const near = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-8, label + ": " + a + " vs " + b);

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
      for (const segment of [0, 1]) assert.equal(attackImpact(id, {segment}, team), undefined);
      const systems = associatedSystems(id, ranged ? [id + ".void-regeneration"] : []);
      assert(!systems.some(s => s.endsWith("/hit") || s.endsWith("/melee_hit")));
      if (kind === "tibbers") {
        near(previewScale("airdrop_bear/arm", id, [], team), expected, "bear flame");
        near(previewScale("airdrop_bear/swipe1", id, [], team), expected, "bear swipe");
      } else {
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
    const p = { owner: 2, sourceKind: kind, kind: "minion_birth", team: team ? "Red" : "Blue",
      start: 1, end: 25, impact: 1, path: [{x: 4, y: 9}] };
    const fx = { facing: () => ({}), place: (_key, name, _tick, scale) => {
      near(scale, expected, "detached birth " + kind);
      near(previewScale(name, kind, [], team), expected, "birth preview " + kind);
    } };
    BattleEffects.prototype.renderPath.call(fx, p, 5, { units: [] });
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
