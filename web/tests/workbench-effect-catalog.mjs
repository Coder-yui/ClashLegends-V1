// Validate the effect picker's declared hosts against the published rigs and action packs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import review from "../src/model-review.json" with { type: "json" };
import { cardSources } from "../src/bindings/card-sources.ts";
import {
  associatedSystems, equippedSystems, receiverHitSystems, sizePolicy, sharedBody, castPack, effectMounts,
  mountLabel, workbenchEffectRange, workbenchEffectGroups, rules, members, systems, objects, previewSystems,
} from "./effect-hosts.mjs";

for (const id of ["imp/q2_ready", "imp/e_speed", "imp/r_ghoul_spawn"]) assert(!systems[id], id);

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
const spellReserves = {
  corrosion: { hit: 7 },
  solar_flare: { hit: 3 },
  heal: { hit: 6 },
  medium_lightning: { hit: 12, hit_right: 4 },
  tidal_wave: { hit: 5 },
};
for (const [kind, skills] of objects) {
  const group = members[kind] ?? [];
  const names = previewSystems(kind);
  // Live preloading is narrower than the workbench. A new binding must still
  // be discoverable in the picker for its owning card, including squad members.
  for (const source of [kind, ...group]) {
    for (const skill of [undefined, ...skills.map(s => s.id || s.name)]) {
      for (const name of equippedSystems(source, skill)) {
        assert.ok(systems[name], "Unpublished live system " + name);
        assert.ok(names.has(name), [kind, source, skill, name].join(" / "));
      }
    }
  }
  const published = [...names].filter(n => systems[n]);
  const groups = workbenchEffectGroups(kind, skills, group, published);
  const byName = Object.fromEntries(groups.map(g => [g.name, g.systems]));
  if (kind === "tombstone") {
    assert(!published.some(n => n.startsWith("tombstone/health")));
    assert.deepEqual(byName["预留素材"], ["tombstone/pass"]);
    assert(!systems["tombstone/ground_end"]);
    for (const [key, groupName, count, teams] of [
      ["birth", "部署 · 常驻", 12, [0]], ["birth_enemy", "部署 · 常驻", 12, [1]],
      ["death", "死亡", 6, [0, 1]], ["damage", "技能 · 亡者集结", 1, [0, 1]],
      ["pass", "预留素材", 4, [0, 1]],
    ]) {
      const name = "tombstone/" + key;
      assert.equal(systems[name].layers, count);
      assert(byName[groupName]?.includes(name), name);
      const live = groupName !== "预留素材";
      assert.equal(equippedSystems(kind).includes(name), live && key !== "damage", name);
      assert.equal(equippedSystems(kind, "tombstone.gather-the-fallen").includes(name), live, name);
      const choices = effectMounts(kind, group, name);
      assert.deepEqual(choices.map(m => m.team), teams, name);
      for (const m of choices) {
        assert.equal(m.profile.asset, kind);
        assert.equal(m.scale, .2);
        assert.deepEqual(m.sockets, [{ground: true}]);
      }
    }
  }
  if (["imp", "tombstone", "yorick"].includes(kind)) {
    const stages = {
      "imp/grave": 8, "imp/grave_enemy": 8, "imp/grave_stop": 6, "imp/grave_stop_enemy": 6,
      "imp/ghoul_activate": 7, "yorick/ghoul_hit": 4,
    };
    for (const [name, count] of Object.entries(stages)) {
      const spawn = name === "imp/ghoul_activate";
      const label = spawn ? (kind === "imp" ? "部署" : "召唤物 · 雾行者") : "预留素材";
      if (!spawn && kind !== "imp") assert(!names.has(name), kind + " " + name);
      else assert(byName[label]?.includes(name), kind + " " + name);
      assert.equal(systems[name].layers, count);
      for (const ids of [[], ...skills.map(s => [s.id])]) {
        assert.equal(equippedSystems(kind, ids[0]).includes(name), spawn && kind === "imp", name);
        assert.equal(associatedSystems(kind, ids, group).includes(name), spawn && kind !== "yorick", name);
        const loaded = cardSources(kind, ids[0]).some(s => equippedSystems(s.kind, s.skill).includes(name));
        assert.equal(loaded, spawn && kind !== "yorick", name);
      }
      if (!spawn && kind !== "imp") continue;
      const hit = name === "yorick/ghoul_hit";
      assert.equal(receiverHitSystems.has(name), hit);
      const mounts = effectMounts(kind, group, name);
      assert.deepEqual(mounts.map(m => m.team), spawn ? [0, 0, 1, 1] : [0, 1]);
      if (spawn) assert.deepEqual(mounts.map(m => m.clip), ["Spawn1", "Spawn2", "Spawn1", "Spawn2"]);
      for (const m of mounts) {
        assert.equal(m.kind, hit ? "super_minion" : "imp");
        assert.equal(m.scale, .4);
        assert.deepEqual(m.sockets, [hit ? {anchor: "center"} : {ground: true}]);
      }
    }
  }
  if (spellReserves[kind]) {
    const variants = [[], ...skills.map(s => [s.id])];
    for (const [suffix, layers] of Object.entries(spellReserves[kind])) {
      const name = kind + "/" + suffix;
      assert(byName["预留素材"]?.includes(name), name);
      assert.equal(systems[name].layers, layers, name);
      assert(receiverHitSystems.has(name), name);
      assert.equal(sizePolicy(name), "targetLayers", name);
      for (const ids of variants) {
        assert(!associatedSystems(kind, ids, group).includes(name), name);
        assert(!equippedSystems(kind, ids[0]).includes(name), name);
      }
      const center = kind === "solar_flare" || kind === "tidal_wave";
      for (const choice of effectMounts(kind, group, name)) {
        assert.equal(choice.scale, .4, name);
        assert.deepEqual(choice.sockets, [center ? {anchor: "center"} : {ground: true}], name);
      }
    }
  }
  if (kind === "airdrop_bear" || kind === "tibbers") {
    assert(byName["技能 · 焚怒降临"]?.includes("tibbers/hit"), kind);
    assert.equal(sizePolicy("tibbers/hit"), "targetLayers");
    for (const choice of effectMounts(kind, group, "tibbers/hit")) {
      assert.equal(choice.scale, .4);
      assert.deepEqual(choice.sockets, [{anchor: "center"}]);
    }
  }
  if (kind === "voidfish" || kind.startsWith("voidfish_ranged") || kind.endsWith("_minion")) {
    const reserved = kind === "voidfish";
    const hits = reserved ? ["voidfish/melee_hit"] : kind.startsWith("voidfish_ranged") ? ["voidfish_ranged/hit"] :
      kind === "siege_minion" ? ["baron/siege_hit"] : kind === "ranged_minion" ? ["baron/ranged_hit"] :
      ["baron/blue_melee_hit", "baron/red_melee_hit"];
    const label = reserved ? "预留素材" : "技能 · " + skills[0].name;
    for (const hit of hits) {
      assert(byName[label]?.includes(hit), kind + " / " + label);
      assert(!byName["普攻"]?.includes(hit));
      if (kind === "siege_minion") continue;
      assert.equal(sizePolicy(hit), "targetLayers");
      for (const choice of effectMounts(kind, group, hit)) {
        assert.equal(choice.scale, .4);
        assert.deepEqual(choice.sockets, [{anchor: "center"}]);
      }
    }
  }
  if (kind === "malzahar" || kind === "voidling") {
    const birth = "malzahar/spawn_override";
    assert.ok(byName[kind === "malzahar" ? "召唤物 · 虚灵" : "部署"].includes(birth));
    assert.ok(equippedSystems("voidling").includes(birth));
    assert.equal(sizePolicy(birth), "surface");
    for (const name of [birth, "malzahar/spawn"])
      assert.deepEqual(effectMounts(kind, group, name).map(m => m.kind), ["voidling", "voidling"]);
  }
  if (kind === "corki" || kind === "sona") {
    const rockets = kind === "corki";
    for (const name of rockets ? ["corki/rocket", "corki/big_rocket"] : ["sona/wave"]) {
      const hosts = effectMounts(kind, group, name);
      assert.deepEqual(hosts.map(m => m.team), [0, 1]);
      for (const m of hosts) {
        assert.equal(m.clip, "Spell4");
        assert.equal(m.sockets[0].bone, rockets ? "C_BUFFBONE_GLB_CENTER_LOC" : "WEAPON");
        assert.equal(m.start, (rockets ? 5.17 : 8.5) / 30);
        assert.deepEqual(m.flight, rockets ? {distance: 300, seconds: .6, volleyOffset: 20}
          : {distance: 320, seconds: .5, volleyOffset: 24});
      }
    }
    if (rockets) for (const [name, size] of [["corki/blast", 200], ["corki/big_blast", 300]]) {
      const { radius, scale } = workbenchEffectRange(kind, name, false);
      assert.equal(radius, size);
      assert.equal(scale, 55 / size);
      assert(!receiverHitSystems.has(name));
      assert.deepEqual(effectMounts(kind, group, name).map(m => m.scale), [scale, scale]);
    }
  }
  if (kind === "malzahar" || kind === "sona") {
    const hands = kind === "malzahar" ? ["C_BUFFBONE_GLB_CHEST_LOC", "R_hand"] : ["WEAPON", "L_hand"];
    const shots = effectMounts(kind, group, kind + "/basic");
    for (const team of [0, 1]) assert.deepEqual(shots.filter(m => m.team === team).map(m => m.sockets[0].bone), hands);
  }
  if (kind === "belveth") for (const n of [1, 2]) {
    const hosts = effectMounts(kind, group, "belveth/swipe_" + n);
    assert.deepEqual(hosts.map(m => m.team), [0, 1]);
    for (const m of hosts) {
      assert.equal(m.start, 1 / 30);
      assert.equal(m.clip, "AttackSwipe" + n + "_in_anm");
      assert.deepEqual(m.continuation, {clip: "AttackSwipe" + n + "_anm", at: .3});
      assert(rig(m.profile.asset).clips.has(m.continuation.clip));
    }
  }
  if (kind === "kayle") {
    const hit = "kayle/wave_hit";
    assert(byName["普攻"].includes(hit));
    assert(!equippedSystems("kayle").includes(hit) && equippedSystems("kayle_ranged").includes(hit));
    assert.equal(sizePolicy(hit), "targetLayers");
    const targets = effectMounts(kind, group, hit);
    assert.deepEqual(targets.map(m => m.team), [0, 1]);
    assert(targets.every(m => m.kind === "super_minion" && m.sockets[0].anchor === "center"));
    const dying = effectMounts(kind, group, "kayle/dissolve");
    assert.deepEqual(dying.map(m => m.profile.asset), ["kayle", "kayle", "kayle_ranged", "kayle_ranged"]);
    assert(dying.every(m => m.motion.key === "death" && m.motion.end === 20));
    for (const n of ["kayle/swipe_passive", "kayle/swipe_passive_2"]) {
      assert.deepEqual(effectMounts(kind, group, n).map(m => m.profile.asset), ["kayle_ranged", "kayle_ranged"]);
    }
  }
  if (kind === "aurelionsol" || kind === "malzahar") {
    const dragon = kind === "aurelionsol";
    const beams = effectMounts(kind, group, dragon ? "aurelionsol_q" : "malzahar/grasp");
    assert.equal(beams.length, 2);
    for (const beam of beams) {
      assert.equal(beam.clip, dragon ? "AurelionSol_Spell1_loop_anm" : "Spell4");
      assert.equal(beam.sockets[0].bone, dragon ? "Jaw" : "head");
      assert.deepEqual(beam.sockets[0].localOffset, dragon ? undefined : [0, 5, 10]);
      assert.equal(beam.sockets[0].beamDistance, rules[kind].range);
      assert.equal(beam.scale, dragon ? .4 : .5);
    }
  }
  if (kind === "aurelionsol") {
    assert.deepEqual(byName["死亡"], ["aurelionsol/death_star", "aurelionsol/crumble", "aurelionsol/death"]);
    const stars = effectMounts(kind, group, "aurelionsol/death_star");
    assert.equal(stars.length, 2);
    for (const m of stars) {
      assert.deepEqual(m.sockets.map(b => [b.bone, b.endFrame]), [["Star2", 22], ["Star1", 42], ["Star3", 56], ["Star4", 59]]);
      assert.equal(m.motion.end, 16);
    }
  }
  if (kind === "thorn_spitter" || kind === "vine_lasher") {
    const skill = rules[kind].active_skills[0];
    const hit = kind + "/hit", buff = "thorn_spitter/buff";
    assert(!equippedSystems(kind).includes(hit));
    assert(equippedSystems(kind, skill.id).includes(hit));
    assert.deepEqual(byName["技能 · " + skill.name], [buff, hit]);
    assert.equal(sizePolicy(hit), "targetLayers");
    assert.deepEqual(effectMounts(kind, group, hit).map(m => m.sockets[0]), [{anchor:"center"}, {anchor:"center"}]);
    const stars = effectMounts(kind, group, buff);
    assert.deepEqual(stars.map(m => m.team), [0, 1]);
    assert(stars.every(m => m.kind === kind && m.duration === skill.duration && m.growth === 1.25 && m.sockets[0].yaw === 0 &&
      m.sockets[0].bone === "C_Buffbone_Glb_Center_Loc"));
    if (kind === "thorn_spitter") {
      const shots = effectMounts(kind, group, "thorn_spitter/missile");
      assert.deepEqual(shots.map(m => [m.team, m.growth]), [[0,1],[0,1.25],[1,1],[1,1.25]]);
      assert(shots.every(m => m.sockets[0].bone === "Buffbone_Glb_Weapon_1" &&
        m.start === .064516 && m.scale === shots[0].scale));
    }
  }
  if (kind === "soul_tentacle") {
    const hit = "soul_tentacle/hit";
    for (const name of published) {
      const mounts = effectMounts(kind, group, name);
      const host = name === hit ? "super_minion" : kind;
      assert.deepEqual(mounts.map(m => [m.team, m.kind]),
        name === "soul_tentacle/enemy" ? [[1, host]] : [[0, host], [1, host]], name);
    }
    for (const part of ["indicator_blue", "indicator_red", "slam"]) {
      const name = kind + "/" + part;
      const guide = workbenchEffectRange(kind, name, false);
      const [[left, near], [right], [, far]] = guide.contours[0].points;
      assert.ok(Math.abs((right - left) * guide.scaleX - 80) < .001, name);
      assert.equal(guide.scaleY, .4);
      for (const { team, clip, motion, sockets: [socket] } of effectMounts(kind, group, name)) {
        assert.equal(clip, "illaoiminion_attack1");
        assert.equal(motion.marker, .933333);
        assert.deepEqual([motion.start, motion.release, motion.end], part === "slam" ? [-10, 0, 43] : [0, 10, 10]);
        assert.ok(socket.ground);
        const z = distance => socket.z + Math.cos(socket.yaw) * distance * guide.scale;
        assert.ok(Math.abs(z(near)) < .001, name);
        assert.ok(Math.abs(z(far) - (team ? 360 : -360)) < .001, name);
      }
    }
    assert(!equippedSystems(kind).includes(hit));
    assert(equippedSystems(kind, "soul_tentacle.faith-beyond-bounds").includes(hit));
    assert.deepEqual(byName["技能 · 过界信仰"], ["soul_tentacle/activation", hit]);
    assert.equal(sizePolicy(hit), "targetLayers");
    assert.deepEqual(effectMounts(kind, group, hit).map(r => r.sockets[0]), [
      { anchor: "center", yaw: Math.PI }, { anchor: "center", yaw: 0 },
    ]);
  }
  if (kind === "target_dummy") {
    const [buff, blast, hit] = ["Buff", "AOE", "Tar"].map(part => "aftershock/native/" + part);
    assert.deepEqual(byName["技能 · 余震"], [buff, blast, hit]);
    const guide = workbenchEffectRange(kind, blast, false);
    assert.equal(guide.label, "半径 120");
    assert.ok(Math.abs(guide.radius * guide.scale - 120) < .001);
    assert.equal(sizePolicy(hit), "targetLayers");
    const receivers = effectMounts(kind, group, hit);
    assert.deepEqual(receivers.map(r => r.team), [0, 1]);
    for (const r of receivers) {
      assert.equal(r.sockets[0].anchor, "center");
      assert.equal(r.scale, .4);
    }
  }
  if (kind === "scarecrow" || kind === "fiddlesticks") {
    const sparks = "fiddlesticks/hand_sparks";
    assert.equal(equippedSystems(kind).includes(sparks), kind === "fiddlesticks");
    assert(equippedSystems(kind, "scarecrow.dread-effigy").includes(sparks));
    const contact = "fiddlesticks/drain_target";
    assert(equippedSystems(kind).includes(contact) && byName["普攻"].includes(contact));
    assert.equal(sizePolicy(contact), "targetLayers");
    const receiver = effectMounts(kind, group, contact);
    assert.equal(receiver.length, 2);
    assert(receiver.every(m => m.kind === "super_minion" && m.sockets[0].anchor === "center"));
    assert.deepEqual(receiver.map(m => m.sockets[0].yaw), [Math.PI, 0]);
    const burst = ["fiddlesticks/awaken", "fiddlesticks/eye_flash"];
    assert.deepEqual(byName[kind === "scarecrow" ? "技能 · 巫骇草人" : "换形 · 巫骇草人"], burst);
    for (const system of burst) {
      assert(!equippedSystems(kind).includes(system));
      assert(equippedSystems("scarecrow", "scarecrow.dread-effigy").includes(system));
      assert.equal(sizePolicy(system), "rig");
    }
    for (const [stage, clip, joint] of [
      ["awaken", "fiddlesticks_idle1", "Chest"],
      ["eye_flash", "fiddlesticks_idle1", "Head"],
      ["respawn_soul", "fiddlesticks_respawn", "Demon_Soul"],
      ["hand_sparks", "fiddlesticks_run", "R_Buffbone_Glb_Hand_Loc"],
      ["channel", "fiddlesticks_spell2_channel", "Buffbone_Glb_Ground_Loc"],
      ["tendrils", "fiddlesticks_spell2_channel", "C_Buffbone_Glb_Chest_Loc"],
      ["healing_sparks", "fiddlesticks_spell2_channel", "C_Buffbone_Glb_Center_Loc"],
    ]) {
      const mounts = effectMounts(kind, group, "fiddlesticks/" + stage);
      assert.equal(mounts.length, 2);
      assert(mounts.every(m => m.clip === clip && m.sockets[0].bone === joint));
    }
  }
  if (["void_gate", "void_spawn_single", "void_spawn"].includes(kind)) {
    const live = cardSources(kind).flatMap(s => equippedSystems(s.kind, s.skill));
    for (const stage of ["spawn", "trail"])
      assert.equal(live.includes("void_spawn/" + stage), kind !== "void_spawn");
    if (kind === "void_gate") for (const [stage, clip] of Object.entries({
      spawn: "Spawn", spit: "Spit", idle: "Idle1", death: "Death",
    })) {
      const choices = effectMounts(kind, group, "void_gate/" + stage);
      assert.equal(choices.length, 2);
      assert(choices.every(m => m.clip === clip && m.sockets[0].bone === "Buffbone_Ground"));
    }
    for (const [stage, joint, start] of [
      ["trail", "Thorax", 0], ["spawn", "C_Buffbone_Glb_Overhead_Loc", 18 / 30],
      ["energy", "C_Buffbone_Glb_Overhead_Loc", 0], ["glow", "Buffbone_Glb_Weapon_1", 0],
      ["burst", "Buffbone_Glb_Channel_Loc", 23 / 30], ["death", "Buffbone_Glb_Channel_Loc", 0],
    ]) {
      const mounts = effectMounts(kind, group, "void_spawn/" + stage);
      assert.equal(mounts.length, 2);
      const born = ["trail", "spawn"].includes(stage);
      const clip = born ? "VoidSpawn_Spawn_anm" : stage === "death" ? "Death" : "VoidSpawn_TurretAttack1_anm";
      assert(mounts.every(m => m.clip === clip && (m.start ?? 0) === start && m.sockets[0].bone === joint));
      if (born) assert(mounts.every(m => m.kind === "void_spawn_single"));
    }
  }
  if (kind === "reksai" || kind === "queen_nest") {
    const mounts = name => effectMounts(kind, group, "reksai/" + name);
    const nest = kind === "queen_nest";
    if (nest) {
      const glows = ["queen_nest/team_green", "queen_nest/team_red"];
      assert.deepEqual(byName["常驻"], ["queen_nest/sleep", ...glows]);
      for (const [team, name] of glows.entries()) {
        assert.equal(sizePolicy(name), "rig");
        assert.deepEqual(effectMounts(kind, group, name).map(m => [m.kind, m.team, m.sockets[0], m.scale]),
          [[kind, team, {bone: "Root", useModelRotation: true}, .48]]);
      }
      assert.ok(byName["技能 · 女王之怒"].includes("queen_nest/anger"));
      for (const sign of ["queen_nest/sleep", "queen_nest/anger"]) {
        published.push(sign);
        assert.deepEqual(effectMounts(kind, group, sign).map(m => [m.kind, m.team, m.alternateForm]),
          [[kind, 0, sign.endsWith("anger")], [kind, 1, sign.endsWith("anger")]]);
      }
    }
    assert.equal(names.has("reksai/emerge_cast"), !nest);
    assert.equal(names.has("reksai/travel"), !nest);
    assert.equal(names.has("reksai/knockup"), !nest);
    assert.equal(names.has("reksai/emerge"), !nest);
    if (!nest) {
      assert.equal(sizePolicy("reksai/emerge"), "targetLayers");
      assert.deepEqual(mounts("emerge").map(m => [m.team, m.scale, m.sockets[0].ground]),
        [[0, .4, true], [1, .4, true]]);
      for (const name of ["emerge", "emerge_cast", "knockup"]) {
        const r = workbenchEffectRange(kind, "reksai/" + name, false);
        assert.equal(r.scale * r.radius, rules.reksai.deploy_sweep_radius);
        assert.equal(r.centerZ, name === "emerge" ? r.radius : 0);
        if (name !== "emerge") {
          const bodies = mounts(name);
          assert.ok(bodies.length);
          for (const m of bodies) {
            assert.equal(m.clip, "Spell2_Knockup");
            assert.equal(m.motion.end, 20);
            assert.deepEqual(m.motion.playback, { tick: 0, seconds: 0, secondsPerTick: 1 / 20 });
          }
        }
      }
    }
    const unit = nest ? rules.enraged_reksai : rules.reksai;
    for (const name of ["swipe", "swipe_second", "q_main_tar", "q_aoe_tar"]) {
      const r = workbenchEffectRange(kind, "reksai/" + name, false);
      const radius = nest ? unit.splash_radius : unit.active_skills[0].radius;
      assert.equal(r.scale * r.radius, radius);
      assert.equal(r.scale * r.centerZ, name.startsWith("swipe") ? 0 : radius);
    }
    const hands = mounts("buff");
    assert.equal(hands.length, 2);
    assert(!equippedSystems(kind).includes("reksai/buff"));
    assert(equippedSystems(kind, kind + ".queen-s-wrath").includes("reksai/buff"));
    for (const m of hands) {
      assert.deepEqual(m.sockets.map(s => s.bone), ["L_Buffbone_Glb_Hand_Loc", "R_Buffbone_Glb_Hand_Loc"]);
      assert.deepEqual([...m.onlyLayers], ["Bright_glow", "Dark_Spark", "Dark_Swirl"]);
    }
    for (const [name, clip] of [["swipe", "Spell1"], ["swipe_second", "Spell1B"]])
      assert.deepEqual([...new Set(mounts(name).map(m => m.clip))], [clip]);
    for (const name of ["q_main_tar", "q_aoe_tar"]) {
      const system = "reksai/" + name;
      assert(byName["技能 · 女王之怒"].includes(system));
      assert(receiverHitSystems.has(system));
      assert(!equippedSystems(kind).includes(system));
      assert(equippedSystems(kind, kind + ".queen-s-wrath").includes(system));
      assert(!equippedSystems("nest_reksai").includes(system));
      assert(equippedSystems("enraged_reksai").includes(system));
      assert.deepEqual(mounts(name).map(m => [m.team, m.scale, m.sockets[0].anchor]),
        [[0, .4, "center"], [1, .4, "center"]]);
    }
  }
  if (kind === "powder_keg") {
    const hit = "powder_keg/hit", burst = "powder_keg/explosion";
    const warnings = ["powder_keg/warning_ally", "powder_keg/warning_enemy"];
    assert.deepEqual(byName["常驻 · 爆炸范围"], warnings);
    assert.deepEqual(byName["技能 · 烈性火药"], [hit]);
    assert(receiverHitSystems.has(hit));
    assert(!equippedSystems(kind).includes(hit));
    assert(equippedSystems(kind, "powder_keg.volatile-powder").includes(hit));
    for (const name of [...warnings, burst]) {
      const {scale, radius} = workbenchEffectRange(kind, name, false);
      assert.equal(scale * radius, rules.powder_keg.death_burst_radius);
      const mounts = effectMounts(kind, group, name);
      assert(mounts.length);
      for (const m of mounts) {
        assert.equal(m.scale, scale);
        if (name === burst) assert.deepEqual([m.clip, m.motion.end], ["Death", 16]);
      }
    }
  }
  if (kind === "gold_ward") {
    const mounts = effectMounts(kind, group, "gold_ward/death");
    assert.deepEqual(mounts.map(m => m.team), [0, 1]);
    for (const m of mounts) {
      const body = rig(m.profile.asset);
      assert(body.bones.has(m.sockets[0].bone.toLowerCase()) && body.clips.has(m.clip));
      assert.deepEqual([m.sockets[0].bone, m.clip, m.motion.key, m.motion.end, m.scale],
        ["Ward_Tip", "sightward_base_idle_death", "death", 16, .72]);
    }
  }
  if (kind === "demacian_standard") {
    const aura = "demacian_standard/haste_aura";
    assert.deepEqual(byName["常驻"], [aura, "demacian_standard/flag", "demacian_standard/buf_green", "demacian_standard/buf_red"]);
    assert(!systems[aura] && !equippedSystems(kind).includes(aura));
    published.push(aura);
    assert.equal(workbenchEffectRange(kind, aura, false).radius, rules.demacian_standard.haste_aura_radius);
    const hosts = effectMounts(kind, group, aura);
    assert.deepEqual(hosts.map(m => m.team), [0, 1]);
    for (const host of hosts) assert.deepEqual(host.sockets, [{ground: true}]);
  }
  if (kind === "pillar_of_ice") {
    const pillar = "pillar_of_ice/pillar";
    assert.deepEqual(published, [pillar]);
    assert.equal(systems[pillar].layers, 11);
    for (const enhanced of [false, true]) {
      const skill = enhanced ? "pillar_of_ice.frozen-domain" : undefined;
      assert.deepEqual(equippedSystems(kind, skill), [pillar]);
      const guide = workbenchEffectRange(kind, pillar, enhanced);
      assert.equal(guide.fieldRadius, enhanced ? rules[kind].debuff_aura_active_radius : rules[kind].debuff_aura_radius);
      assert.ok(Math.abs(guide.radius * guide.scale - guide.fieldRadius) < 1e-6);
    }
  }
  if (kind === "jack_in_the_box") {
    const wave = "jack_in_the_box/aoe", missile = "jack_in_the_box/missile";
    const hit = "jack_in_the_box/hit", spawn = "jack_in_the_box/spawn";
    assert.deepEqual(byName, { "部署": [spawn], "普攻": [missile], "技能 · 惊吓": [wave, hit] });
    assert(receiverHitSystems.has(hit));
    assert.equal(sizePolicy(hit), "targetLayers");
    for (const skill of [undefined, "jack_in_the_box.fright"])
      assert.deepEqual(equippedSystems(kind, skill).sort(), [wave, hit, missile, spawn]);
    const { range, radius } = rules.jack_in_the_box;
    const guide = workbenchEffectRange(kind, wave, false);
    assert.equal(guide.scale * guide.radius, range + radius);
    for (const host of effectMounts(kind, group, wave)) {
      assert.equal(host.scale, guide.scale);
      assert.deepEqual(host.sockets, [{ground: true}]);
    }
    for (const host of effectMounts(kind, group, missile)) {
      assert.deepEqual([host.clip, host.sockets[0].bone], ["Attack1", "head"]);
      assert(Math.abs(host.start - 10 / 30) < 1e-6);
    }
  }
  if (kind === "evolution_turret") {
    const cast = "evolution_turret/cast", missile = "evolution_turret/missile", repair = "evolution_turret/spawn";
    assert.deepEqual(byName, { "普攻": [cast, missile], "技能 · 海克斯修复": [repair] });
    assert(!equippedSystems(kind).includes(repair));
    assert(equippedSystems(kind, "evolution_turret.hextech-repair").includes(repair));
    for (const system of [cast, missile]) {
      assert(equippedSystems(kind).includes(system));
      const mounts = effectMounts(kind, group, system);
      assert.deepEqual(mounts.map(m => m.clip), ["Attack1", "Attack2", "Attack1", "Attack2"]);
      assert.equal(new Set(mounts.map(mountLabel)).size, 4);
      for (const m of mounts) {
        assert.deepEqual([m.sockets[0].bone, m.scale], ["Rocket", .8]);
        assert(Math.abs(m.start - (system === cast ? 8 : 12.775) / 30) < 1e-6);
        assert.deepEqual(m.flight, system === cast ? undefined : {distance: 220, seconds: .44});
      }
    }
    for (const m of effectMounts(kind, group, repair)) assert.deepEqual(m.sockets, [{ground: true}]);
  }
  if (kind === "apex_turret") {
    const shell = "apex_turret/shell", blast = "apex_turret/blast", beam = "heimerdinger/charged";
    assert.deepEqual(byName, {
      "普攻": [shell, blast],
      "技能 · 海克斯穿透激光": ["apex_turret/beam_cast", beam, "apex_turret/beam_hit"],
      "死亡": ["apex_turret/death"],
    });
    // The two procedural draws have no ParticleLibrary entries.
    assert(!systems[shell] && !systems[blast]);
    published.push(shell, blast);
    assert.equal(workbenchEffectRange(kind, blast, false).radius, 40);
    const range = workbenchEffectRange(kind, beam, false);
    assert.deepEqual(range.contours[0].points.map(([x,z]) => [+(x * range.scale).toFixed(6), +(z * range.scale).toFixed(6)]),
      [[-40,0],[40,0],[40,400],[-40,400]]);
    assert(!equippedSystems(kind).includes("apex_turret/beam_hit"));
    assert(equippedSystems(kind, "apex_turret.hextech-piercing-laser").includes("apex_turret/beam_hit"));
    for (const system of [shell, blast, beam, "apex_turret/death"]) {
      const mounts = effectMounts(kind, group, system);
      assert.deepEqual(mounts.map(m => m.team), [0, 1]);
      for (const m of mounts) {
        const first = m.sockets[0], body = rig(m.profile.asset);
        if (system === blast) {
          assert.deepEqual(first, { ground: true, z: 220 });
          continue;
        }
        assert(body.bones.has(first.bone.toLowerCase()));
        if (system === "apex_turret/death") {
          assert.deepEqual([first.bone, m.clip, m.motion.end, m.scale], ["Root", "Death", 16, .6]);
          continue;
        }
        const laser = system === beam;
        assert.equal(first.bone, "Buffbone_Glb_Weapon_1");
        assert.equal(m.clip, laser ? "Attack_Beam" : "Attack1");
        assert(body.clips.has(m.clip) || rig(castPack(m.profile, m.skill)).clips.has(m.clip));
        assert(Math.abs(m.start - (laser ? 13 : 12.95) / 30) < 1e-6);
        assert.deepEqual([m.flight.distance, m.scale], laser ? [400, range.scale] : [220, 1]);
      }
    }
  }
  if (kind === "pantheon") {
    const selected = equippedSystems(kind, "pantheon.comet-spear");
    assert(!byName["死亡"] && !byName["常驻"]);
    const tap = rules.pantheon.active_skills.find(s => s.id === "pantheon.comet-spear");
    assert.equal(tap.length * 120, tap.near_width * 600);
    assert.equal(tap.far_width, tap.near_width);
    assert.deepEqual(byName["普攻"], ["pantheon/anim_ba_1_swipe", "pantheon/anim_ba_2_swipe"]);
    for (const indicator of ["pantheon/indicator_blue", "pantheon/indicator_red"]) {
      assert(byName["部署"].includes(indicator) && selected.includes(indicator) && equippedSystems(kind).includes(indicator));
    }
    assert(!systems["pantheon/spear"] && !names.has("pantheon/spear"));
    for (const system of byName["技能 · 贯星长枪"]) {
      assert(selected.includes(system) && !equippedSystems(kind).includes(system));
    }
    for (const system of ["pantheon/tap", "pantheon/tap_empowered"]) {
      const { scale, scaleX, scaleY, contours, flight } = workbenchEffectRange(kind, system, false);
      assert(!flight);
      assert.deepEqual([scaleX, scaleY, scale], [1/3, .4, 1/3]);
      assert.deepEqual(contours[0].points.map(([x, z]) => [x * scaleX, z * scale]),
        [[-20, 0], [20, 0], [20, 200], [-20, 200]]);
    }
  }
  // The project grants an empowered attack and movement speed, no silence.
  if (kind === "garen") {
    assert.deepEqual(byName["公共控制 · 沉默"], ["garen/silence"]);
    assert.ok(!equippedSystems(kind, "garen.decisive-strike").includes("garen/silence"));
  }
  assert.equal(groups.length, Object.keys(byName).length, kind);
  assert.ok(groups.every(g => g.name && g.name !== "其他" && g.systems.length), kind);
  assert.deepEqual(groups.flatMap(g => g.systems).sort(), published.sort(), kind);
  if (kind === "sun_disc") assert.deepEqual(byName, {
    "部署": ["sun_disc/spawn"],
    "普攻": ["sun_disc/cast", "sun_disc/bolt", "sun_disc/hit"],
    "技能 · 日耀庇护": ["locket", "sun_disc/shield", "sun_disc/pop"],
    "死亡": ["sun_disc/death"],
  });
  if (kind === "xin") {
    assert.deepEqual(byName["技能 · 新月护卫"], ["xinzhao/crescent", "xinzhao/guard"]);
    assert.deepEqual(byName["技能 · 无畏冲锋"], ["xin_dash/buff", "xin_dash/hit"]);
  }
  if (kind === "olaf_single") assert.ok(byName["技能 · 诸神黄昏"].includes("olaf/r_cas"));
  if (kind === "lulu") assert.ok(byName["召唤物 · 皮克斯"].includes("lulu/pix"));
  if (kind === "pix_single") assert.ok(byName["普攻"].includes("lulu/pix"));
  if (kind === "jinx") {
    assert.ok(byName["普攻 · 火箭炮"].includes("jinx/rocket"));
    assert.ok(byName["技能 · 枪炮交响曲！"].includes("jinx/bullet"));
    assert.ok(byName["被动"].includes("jinx/passive_on_kill"));
  }
  if (kind === "stellar_convergence") assert.deepEqual(byName["技能 · 黑洞吞噬"], ["stellar_convergence/execute"]);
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
    if (["gnar/wallop_area", "gnar/swoosh", "gnar/wallop_cracks"].includes(name)) {
      assert.equal(choices.length, 4);
      const direction = name.endsWith("cracks") ? -1 : 1;
      const { scale, scaleX, contours } = ranges[0];
      assert.equal(scale, .4);
      assert.equal(scaleX, scale);
      assert.deepEqual(contours[0].points.map(([x,z]) => [x * scale, direction * z * scale || 0]),
        [[-40, 0], [40, 0], [40, 220], [-40, 220]]);
      for (const team of [0, 1]) {
        assert.deepEqual(choices.filter(c => c.team === team).map(c => c.clip),
          ["GnarBig_Spell2_anm", "gnar_runtime_Rage_Spell2_Transform"]);
      }
      for (const c of choices) {
        assert.equal(c.scale, .4);
        assert.equal(c.sockets[0].x ?? 0, 0);
        assert.equal(c.sockets[0].z ?? 0, 0);
        if (name.endsWith("cracks")) assert.equal(c.start, .6);
        else assert.deepEqual([c.motion.marker, c.motion.release, c.motion.end], [.6, 12, 24]);
      }
    }
    if (kind === "sun_disc") {
      if (name === "sun_disc/spawn") {
        assert.equal(choices.length, 2);
        assert.ok(choices.every(c => c.clip === "Spawn" && c.motion?.start === 0 && c.motion.end === 60));
      }
      if (name === "sun_disc/death") {
        assert.equal(choices.length, 2);
        assert.ok(choices.every(c => c.clip === "Death" && c.motion?.clipEnd === 2 && c.motion.end === 16));
      }
      if (name === "locket") {
        const ring = workbenchEffectRange(kind, name, false);
        assert.equal(ring.scale * ring.radius, 270);
        assert.equal(ring.radius, 614);
      }
      if (name === "sun_disc/hit") {
        assert.ok(receiverHitSystems.has(name));
        assert.equal(choices.length, 2);
        for (const c of choices) {
          assert.equal(c.kind, "super_minion");
          assert.equal(c.scale, 0.4);
          assert.deepEqual(c.sockets, [{ anchor: "center" }]);
        }
        assert.deepEqual(Object.values(systems[name].sizeLayers).map(r =>
          [Number(r.size.toFixed(3)), r.offset]), [[0.005, undefined], [0.005, undefined], [0.003, undefined]]);
      }
      if (/^sun_disc\/(shield|pop)$/.test(name)) {
        assert.deepEqual(choices.map(c => c.kind), ["super_minion", "super_minion"]);
        assert.ok(choices.every(c => c.sockets[0].anchor === "dynamicCenter" && c.sockets[0].nativeY === 100));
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
    if (["sion_w/Shield", "nocturne/shield", "olaf/shield", "malphite/shield", "demacian_standard/shield"].includes(name)) {
      assert.ok(choices.length && choices.every(c => c.kind !== "super_minion" && !c.sockets[0].ground), key);
    }
    if (name === "sivir/shield_impact" || name === "sivir/shield") {
      assert.ok(kind === "sivir" || (kind === "nocturne" && name === "sivir/shield_impact"), key);
      assert.deepEqual(choices.map(c => c.kind), [kind, kind], key);
      assert.ok(choices.every(c => c.sockets[0].anchor === "shieldRest" && c.sockets[0].nativeY === 85), key);
    } else if (name === "void_spawn/burst") {
      assert.deepEqual(choices.map(c => c.profile.asset), ["void_spawn", "void_spawn"], key);
    } else if (receiverHitSystems.has(name) && !name.startsWith("medium_lightning/tower_")) {
      receivers++;
      assert.deepEqual(choices.map(c => c.profile.asset), ["super-order", "super-chaos"], key);
    }
    assert.equal(new Set(choices.map(mountLabel)).size, choices.length, key);
    for (const { profile, scale, sockets, clip, start, skill, kind: host, radius, alternateForm, review: reviewClip } of choices) {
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
      if (reviewClip) {
        assert(!body.clips.has(clip), key);
        assert(review[profile.asset].review.some(hash => {
          const bytes = gunzipSync(readFileSync(new URL("../public/review-animations/" + hash + ".glb.gz", import.meta.url)));
          return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12))).animations.some(a => a.name === clip);
        }), key + " " + clip);
      } else if (clip && !body.clips.has(clip)) {
        const pack = castPack(profile, skill);
        assert.ok(pack && rig(pack).clips.has(clip), key + " " + clip);
      }
    }
  }
}
console.log({ objects: objects.size, stages, mounted, receivers, spells, guides });
