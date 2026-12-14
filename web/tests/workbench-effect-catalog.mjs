// Validate the effect picker's declared hosts against the published rigs and action packs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { associatedSystems, receiverHitSystems } from "./effect-bindings";
      export { sizePolicy } from "./effect-size-policy";
      export { sharedBody, castPack } from "./battle-motion";
      export { effectMounts, mountLabel } from "./workbench-effect-mount";
      export { workbenchEffectRange } from "./workbench-effect-range";`,
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
  },
  bundle: true, platform: "node", format: "esm", write: false,
});
const { associatedSystems, receiverHitSystems, sizePolicy, sharedBody, castPack,
  effectMounts, mountLabel, workbenchEffectRange } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);
const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const { cards } = json("../../content/catalog.json");
const rules = json("../../content/battle_rules.json");
const members = json("../src/model-members.json");
const { systems } = json("../src/battle-effect-assets.json");
const objects = new Map(cards.map(card => [card.id, card.skills]));
for (const [kind, rule] of Object.entries(rules)) {
  if (rule.selectable === false && typeof rule.hp === "number" && !objects.has(kind))
    objects.set(kind, rule.active_skills ?? []);
}
for (const kind of ["princess_tower", "nexus"]) objects.set(kind, []);

const assets = new Map();
function rig(name) {
  if (!assets.has(name)) {
    const bytes = readFileSync(new URL("../public/media/models/" + name + ".glb", import.meta.url));
    const gltf = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
    assets.set(name, {
      bones: new Set(gltf.nodes.map(node => node.name?.toLowerCase())),
      clips: new Set(gltf.animations?.map(clip => clip.name)),
    });
  }
  return assets.get(name);
}

let spells = 0, stages = 0, mounted = 0, receivers = 0, guides = 0;
for (const [kind, skills] of objects) {
  const group = members[kind] ?? [];
  const names = new Set([...associatedSystems(kind, skills.map(s => s.id ?? s.name), group),
    ...Object.keys(systems).filter(name => name === kind || name.startsWith(kind + "/"))]);
  for (const name of names) {
    if (!systems[name]) continue;
    const key = kind + " " + name;
    const ranges = [false, true].map(enhanced => workbenchEffectRange(kind, name, enhanced)).filter(Boolean);
    if (sizePolicy(name) === "range") assert.ok(ranges.length, key);
    if (ranges.length) guides++;
    for (const range of ranges) {
      assert.ok(range.radius > 0 || (range.width > 0 && range.length > 0) || range.contours?.length, key);
      assert.ok(range.contours?.every(c => c.points.length && c.points.flat().every(Number.isFinite)) ?? true, key);
      for (const v of [range.scale, range.scaleX, range.scaleY, range.radius, range.width, range.length])
        if (v !== undefined) assert.ok(v > 0 && Number.isFinite(v), key);
    }
    const choices = effectMounts(kind, group, name);
    if (kind === "sun_disc") {
      if (name === "locket") {
        const ring = workbenchEffectRange(kind, name, false);
        assert.equal(ring.scale * ring.radius, 270);
        assert.equal(ring.radius, 614);
      }
      if (/^sun_disc\/(shield|block|pop)$/.test(name)) {
        assert.deepEqual(choices.map(c => c.kind), ["super_minion", "super_minion"]);
        assert.ok(choices.every(c => c.sockets[0].anchor === "shieldBone"));
      }
      if (name === "sun_disc/bolt" || name === "sun_disc/cast") {
        assert.equal(choices.length, 2);
        assert.ok(choices.every(c => c.sockets[0].bone === "joint2" && c.radius === 50));
      }
    }
    if (rules[kind]?.type === "spell") {
      spells++;
      const tower = /^medium_lightning\/(tower_hit|tower_crack|disabled)$/.test(name);
      const bear = /^airdrop_bear\/(aura|body|arm|foot|leg|hand|swipe1|swipe2)$/.test(name);
      const wearer = /^(medium_lightning\/shield|tidal_wave\/haste|pool_of_reflection\/(shield|break)|solar_flare\/mark)$/.test(name);
      const fish = kind === "void_summoning" && name === "voidfish/idle_teeth";
      const bound = fish || tower || bear || wearer || receiverHitSystems.has(name);
      assert.equal(choices.length, bound ? 2 : 0, key);
      if (!bound) continue;
      for (const choice of choices)
        assert.equal(choice.kind, fish ? "voidfish" : tower ? "princess_tower" : bear ? "tibbers" : "super_minion", key);
    }
    stages++;
    if (choices.length) mounted++;
    if (receiverHitSystems.has(name) && !name.startsWith("medium_lightning/tower_")) {
      receivers++;
      assert.deepEqual(choices.map(c => c.profile.asset), ["super-order", "super-chaos"], key);
    }
    assert.equal(new Set(choices.map(mountLabel)).size, choices.length, key);
    for (const { profile, scale, sockets, clip, start, skill, kind: host, radius, alternateForm } of choices) {
      if (alternateForm && rules[host]?.transformed_stats?.radius)
        assert.equal(radius, rules[host].transformed_stats.radius, key);
      if (name.startsWith("airdrop_bear/swipe")) {
        assert.equal(clip, name.endsWith("1") ? "annietibbers_attack1" : "annietibbers_attack2", key);
        assert.equal(start, 9 / 30, key);
        assert.deepEqual(sockets.map(s => s.bone), ["Root"], key);
      }
      const body = rig(sharedBody(profile.asset));
      assert.ok(Number.isFinite(scale) && scale > 0 && sockets.length, key);
      for (const { bone, targetBone } of sockets)
        for (const joint of [bone, targetBone])
          if (joint) assert.ok(body.bones.has(joint.toLowerCase()), key + " " + joint);
      if (clip && !body.clips.has(clip)) {
        const pack = castPack(profile, skill);
        assert.ok(pack && rig(pack).clips.has(clip), key + " " + clip);
      }
    }
  }
}
console.log({ objects: objects.size, stages, mounted, receivers, spells, guides });
