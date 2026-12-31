// Audit each declared binding once, including procedural stages without a particle file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import review from "../../src/model-review.json" with { type: "json" };
import {
  customEffectLabels, receiverHitSystems, sizePolicy, sharedBody, castPack, mountLabel, workbenchEffectRange, rules, systems,
} from "../effect-hosts.mjs";

const assets = new Map();
function rig(name, reviewClip = false) {
  const path = reviewClip ? "review-animations/" + name + ".glb.gz" : "media/models/" + name + ".glb";
  if (!assets.has(path)) {
    const file = readFileSync(new URL("../../public/" + path, import.meta.url));
    const bytes = reviewClip ? gunzipSync(file) : file;
    const gltf = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
    assets.set(path, {
      bones: new Set(gltf.nodes.map(node => node.name?.toLowerCase())),
      clips: new Set(gltf.animations?.map(clip => clip.name)),
    });
  }
  return assets.get(path);
}

const groundHits = new Set([
  "corrosion/hit", "darius/execute_hit", "gnar/slam", "heal/hit", "medium_lightning/hit",
  "medium_lightning/hit_right", "mega_inferno_bomb/hit", "reksai/emerge", "stellar_convergence/execute",
  "twistedfate/wild_cards_hit",
]);

function checkReceiver(name, choices, key) {
  assert.deepEqual(choices.map(c => c.profile.asset), ["super-order", "super-chaos"], key);
  if (sizePolicy(name) !== "targetLayers") return;
  assert.deepEqual(choices.map(c => c.team), [0, 1], key);
  for (const { kind, scale, sockets } of choices) {
    assert.equal(kind, "super_minion", key);
    assert.equal(scale, .4, key);
    const expected = groundHits.has(name) ? { ground: true } : { anchor: "center" };
    if (name === "teemo/blind_hit") expected.anchor = "head";
    if (name === "solar_flare/consume") expected.nativeY = 0;
    // Heading overrides are verified with their owning attack.
    const oriented = name === "soul_tentacle/hit" || name === "fiddlesticks/drain_target";
    assert.deepEqual(oriented ? sockets.map(({ yaw, ...socket }) => socket) : sockets, [expected], key);
  }
}

function checkMounts(choices, key) {
  assert.equal(new Set(choices.map(mountLabel)).size, choices.length, key);
  for (const { profile, scale, sockets, clip, continuation, skill, kind: host, radius, alternateForm, review: reviewClip } of choices) {
    if (alternateForm && rules[host]?.transformed_stats?.radius)
      assert.equal(radius, rules[host].transformed_stats.radius, key);
    const body = rig(sharedBody(profile.asset));
    if (continuation) assert(body.clips.has(continuation.clip), key + " " + continuation.clip);
    assert.ok(Number.isFinite(scale) && scale > 0 && sockets.length, key);
    for (const { bone, targetBone } of sockets)
      for (const joint of [bone, targetBone])
        if (joint) assert.ok(body.bones.has(joint.toLowerCase()), key + " " + joint);
    if (reviewClip) {
      assert(!body.clips.has(clip), key);
      assert(review[profile.asset].review.some(hash => rig(hash, true).clips.has(clip)), key + " " + clip);
    } else if (clip && !body.clips.has(clip)) {
      const pack = castPack(profile, skill);
      assert.ok(pack && rig(pack).clips.has(clip), key + " " + clip);
    }
  }
}

export function checkCommon(card, totals) {
  const { kind, names, published, groups, byName, mountsFor, loadouts } = card;
  const reserved = byName["预留素材"] ?? [];
  for (const { skill, equipped, associated, loaded, squad } of loadouts()) {
    for (const name of squad) {
      assert.ok(systems[name], "Unpublished live system " + name);
      assert.ok(names.has(name), [kind, skill, name].join(" / "));
      // A preview supplied by the file prefix can conceal a missing live binding.
      assert.ok(associated.has(name), "Unbound system " + [kind, skill, name].join(" / "));
    }
    for (const name of reserved) {
      const key = [kind, skill, name].join(" / ");
      assert(!equipped.has(name), "Reserve equipped: " + key);
      assert(!associated.has(name), "Reserve in live catalog: " + key);
      assert(!loaded.has(name), "Reserve preloaded by a card source: " + key);
    }
  }
  const procedural = Object.keys(customEffectLabels).filter(name => name.startsWith(kind + "/"));
  if (kind === "void_spawn_single" || kind === "void_gate") procedural.push("void_spawn/empowerment");
  for (const name of procedural) assert(!systems[name], "Unexpected native asset for " + name);
  const stages = [...published, ...procedural];
  totals.procedural += procedural.length;
  totals.reserves += reserved.length;
  assert.equal(groups.length, Object.keys(byName).length, kind);
  assert.ok(groups.every(g => g.name && g.name !== "其他" && g.systems.length), kind);
  assert.deepEqual(groups.flatMap(g => g.systems).sort(), [...stages].sort(), kind);
  for (const name of stages) {
    const key = kind + " " + name;
    const choices = mountsFor(name);
    checkMounts(choices, key);
    if (!systems[name]) continue;
    const policy = sizePolicy(name);
    if (policy === "targetLayers" && name !== "solar_flare/mark" && name !== "tidal_wave/haste")
      assert(receiverHitSystems.has(name), key);
    const ranges = [false, true].map(enhanced => workbenchEffectRange(kind, name, enhanced)).filter(Boolean);
    if (policy === "range") assert.ok(ranges.length, key);
    if (ranges.length) totals.guides++;
    for (const range of ranges) {
      assert.ok(range.radius > 0 || (range.width > 0 && range.length > 0) || range.contours?.length, key);
      assert.ok(range.contours?.every(c => c.points.length && c.points.flat().every(Number.isFinite)) ?? true, key);
      for (const v of [range.scale, range.scaleX, range.scaleY, range.radius, range.width, range.length])
        if (v !== undefined) assert.ok(v > 0 && Number.isFinite(v), key);
    }
    if (rules[kind]?.type === "spell") {
      totals.spells++;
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
    totals.stages++;
    if (choices.length) totals.mounted++;
    if (["sion_w/Shield", "nocturne/shield", "olaf/shield", "malphite/shield", "demacian_standard/shield"].includes(name))
      assert.ok(choices.length && choices.every(c => c.kind !== "super_minion" && !c.sockets[0].ground), key);
    if (name.startsWith("sivir/shield"))
      assert(kind === "sivir" || (kind === "nocturne" && name === "sivir/shield_impact"), key);
    if (receiverHitSystems.has(name) && name !== "void_spawn/burst" &&
        name !== "sivir/shield_impact" && !name.startsWith("medium_lightning/tower_")) {
      totals.receivers++;
      checkReceiver(name, choices, key);
    }
  }
}
