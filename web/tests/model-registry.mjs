// Cross-check body ownership and attachment names against published GLBs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { modelProfiles, modelBinding, reachableProfiles, skillPacks, profileFor } from "../src/motion/index.ts";
import { revealedSkill, reusesRig } from "../src/motion/rig.ts";
import shieldFits from "../src/model-shields.json" with { type: "json" };
import shieldBases from "../tools/shield-bases.json" with { type: "json" };

const files = new Map();
function glb(name) {
  if (!files.has(name)) {
    const data = readFileSync(new URL("../public/media/models/" + name + ".glb", import.meta.url));
    files.set(name, JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12))));
  }
  return files.get(name);
}
const packs = new Map();
const shields = new Set();
function checkShield(profile, mesh) {
  const asset = profile.asset;
  const fit = shieldFits[asset];
  assert.ok(fit?.radius > 0 && Number.isFinite(fit.radius) && typeof fit.joint === "string",
    asset + " missing shield fit, run npm run fit:shields");
  if (fit.joint) assert.ok(mesh.nodes.some(n => n.name?.toLowerCase() === fit.joint), asset + "/" + fit.joint);
  const base = shieldBases[asset];
  if (base) {
    assert.equal(fit.joint, base.joint, asset + " changed shield joint");
    // Outline correction precedes the height allowance. Large shells get no allowance.
    const maxAllowance = Math.min(1, Math.max(0, (80 - base.baseRadius * profile.scale) / 32));
    const upper = base.baseRadius * 1.14 * (1 + 0.38 * maxAllowance);
    assert.ok(fit.radius >= base.baseRadius && fit.radius <= upper + 1e-6, asset + " shield padding");
  }
  shields.add(asset);
}
let sockets = 0, deaths = 0;
for (const profile of modelProfiles) {
  assert.equal(profile.death.blend, 0, profile.asset + " death entry fallback");
  const { body, rig, followup } = modelBinding(profile);
  const mesh = glb(body.asset);
  checkShield(profile, mesh);
  for (const socket of profile.hands ?? (profile.hand ? [profile.hand] : [])) {
    assert.ok(mesh.nodes.some(n => n.name === socket), profile.asset + "/" + socket);
    sockets++;
  }
  if (rig.release) assert.ok(rig.release === "hands" ? profile.hands?.length : profile.hand);
  if (followup) {
    const { body } = modelBinding(followup);
    checkShield(followup, glb(body.asset));
    assert.ok(glb(body.asset).animations.some(a => a.name === profile.followup.clip), followup.asset);
    deaths++;
  }
  for (const skill of skillPacks(profile)) {
    const { pack } = modelBinding(profile, skill);
    assert.ok(pack, profile.asset + "/" + skill);
    // Several distinct meshes intentionally consume a common motion pack.
    // The correction policy and target nodes must be compatible for all.
    if (packs.has(pack)) {
      assert.equal(packs.get(pack).rig.correction, rig.correction, pack);
      for (const target of [mesh, packs.get(pack).mesh]) {
        const nodes = new Set(target.nodes.map(n => n.name));
        for (const action of glb(pack).animations) {
          for (const { target } of action.channels) {
            const name = glb(pack).nodes[target.node].name;
            assert.ok(nodes.has(name), pack + "/" + name);
          }
        }
      }
    }
    packs.set(pack, { mesh, rig });
    const names = new Set(glb(pack).animations.map(a => a.name));
    for (const name of profile.packs?.[skill] ?? [profile.casts[skill].clip])
      assert.ok(names.has(name) || mesh.animations.some(a => a.name === name), pack + "/" + name);
  }
}

assert.deepEqual(shields, new Set(Object.keys(shieldFits)), "stale shield assets");
assert.deepEqual(shieldFits.jinx, shieldFits["jinx-alt"], "weapon swap must preserve shield size");

// The same two claw clips belong to Q on the champion and to basic attacks on the angry summon.
const queen = profileFor({ kind: "reksai", team: 0 });
assert.deepEqual(queen.roles.empowered_attack, ["Spell1", "Spell1B", "Spell1"]);
assert.equal(queen.deploy, "Spell2_Knockup");
for (const [kind, attacks] of [
  ["enraged_reksai", ["Spell1", "Spell1B"]],
  ["nest_reksai", ["Attack1", "Attack2"]],
]) {
  const summon = profileFor({ kind, team: 0 });
  assert.equal(modelBinding(summon).body, queen);
  assert.equal(summon.deploy, undefined);
  assert.equal(summon.roles.deploy, undefined);
  assert.deepEqual(summon.roles.attack, attacks);
  assert.equal(summon.roles.empowered_attack, undefined);
}

for (const [kind, shared, reuse, gated] of [
  ["aatrox", true, true, true], ["jinx", true, true, true],
  ["jayce", true, true, false], ["gnar", false, false, false], ["sion", true, false, false],
]) {
  for (const team of [0, 1]) {
    const base = profileFor({ kind, team });
    const alt = profileFor({ kind, team, alternateForm: true });
    const { rig, partner } = modelBinding(base);
    assert.equal(partner, alt);
    assert.equal(modelBinding(alt).partner, base);
    assert.equal(modelBinding(alt).body, shared ? base : alt);
    assert.equal(reusesRig(base.asset, alt.asset), reuse);
    assert.equal(reusesRig(alt.asset, base.asset), reuse);
    assert.equal(reusesRig("ashe", alt.asset), false);
    assert.deepEqual(reachableProfiles(kind, team, null), gated ? [base] : [base, alt]);
    if (gated) {
      assert.deepEqual(reachableProfiles(kind, team, "unknown"), [base]);
      assert.equal(revealedSkill({ kind, alternateForm: true }), rig.skill);
      assert.ok(modelBinding(alt, rig.skill).pack);
    }
    assert.deepEqual(reachableProfiles(kind, team, rig.skill), [base, alt]);
  }
}
console.log(modelProfiles.length, "profiles,", packs.size, "packs,", sockets, "sockets,", deaths, "death bodies");
