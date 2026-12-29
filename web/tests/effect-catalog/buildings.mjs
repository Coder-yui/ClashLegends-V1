import assert from "node:assert/strict";
import { equippedSystems, receiverHitSystems, sizePolicy, workbenchEffectRange, rules, systems } from "../effect-hosts.mjs";

export function buildings(test) {
  test(["thorn_spitter", "vine_lasher"], ({ kind, byName, mountsFor }) => {
    const skill = rules[kind].active_skills[0];
    const hit = kind + "/hit", buff = "thorn_spitter/buff";
    assert(!equippedSystems(kind).includes(hit));
    assert(equippedSystems(kind, skill.id).includes(hit));
    assert.deepEqual(byName["技能 · " + skill.name], [buff, hit]);
    assert.equal(sizePolicy(hit), "targetLayers");
    const stars = mountsFor(buff);
    assert.deepEqual(stars.map(m => m.team), [0, 1]);
    assert(stars.every(m => m.kind === kind && m.duration === skill.duration && m.growth === 1.25 && m.sockets[0].yaw === 0 &&
      m.sockets[0].bone === "C_Buffbone_Glb_Center_Loc"));
    if (kind === "thorn_spitter") {
      const shots = mountsFor("thorn_spitter/missile");
      assert.deepEqual(shots.map(m => [m.team, m.growth]), [[0,1],[0,1.25],[1,1],[1,1.25]]);
      assert(shots.every(m => m.sockets[0].bone === "Buffbone_Glb_Weapon_1" &&
        m.start === .064516 && m.scale === shots[0].scale));
    }
  });

  test(["soul_tentacle"], ({ kind, byName, published, mountsFor }) => {
    const hit = "soul_tentacle/hit";
    for (const name of published) {
      const mounts = mountsFor(name);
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
      for (const { team, clip, motion, sockets: [socket] } of mountsFor(name)) {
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
    assert.deepEqual(mountsFor(hit).map(r => r.sockets[0].yaw), [Math.PI, 0]);
  });

  test(["target_dummy"], ({ kind, byName }) => {
    const [buff, blast, hit] = ["Buff", "AOE", "Tar"].map(part => "aftershock/native/" + part);
    assert.deepEqual(byName["技能 · 余震"], [buff, blast, hit]);
    const guide = workbenchEffectRange(kind, blast, false);
    assert.equal(guide.label, "半径 120");
    assert.ok(Math.abs(guide.radius * guide.scale - 120) < .001);
    assert.equal(sizePolicy(hit), "targetLayers");
  });

  test(["scarecrow", "fiddlesticks"], ({ kind, names, byName, mountsFor }) => {
    const entrance = "fiddlesticks/respawn_soul";
    assert.equal(equippedSystems(kind).includes(entrance), kind === "scarecrow");
    assert.equal(names.has(entrance), kind === "scarecrow");
    if (kind === "scarecrow") assert(byName["部署"].includes(entrance));
    else assert(!byName["部署"]);
    const sparks = "fiddlesticks/hand_sparks";
    assert.equal(equippedSystems(kind).includes(sparks), kind === "fiddlesticks");
    assert(equippedSystems(kind, "scarecrow.dread-effigy").includes(sparks));
    const contact = "fiddlesticks/drain_target";
    assert(equippedSystems(kind).includes(contact) && byName["普攻"].includes(contact));
    assert.equal(sizePolicy(contact), "targetLayers");
    const receiver = mountsFor(contact);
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
      if (stage === "respawn_soul" && kind === "fiddlesticks") continue;
      const mounts = mountsFor("fiddlesticks/" + stage);
      assert.equal(mounts.length, 2);
      assert(mounts.every(m => m.clip === clip && m.sockets[0].bone === joint));
      if (stage === "respawn_soul" && kind === "scarecrow")
        assert(mounts.every(m => m.sockets[0].scaleTime && m.motion.start === 0 && m.motion.end === 40));
    }
  });

  test(["void_gate", "void_spawn_single", "void_spawn"], ({ kind, byName, mountsFor, loadouts }) => {
    const empowered = "void_spawn/empowerment";
    assert(loadouts().every(l => !l.loaded.has(empowered)));
    const host = kind === "void_gate" ? "void_spawn_single" : kind;
    assert.deepEqual(byName[kind === "void_gate" ? "技能 · 虚空迸发" : "技能 · 虚空强化"], [empowered]);
    const mounts = mountsFor(empowered);
    assert.deepEqual(mounts.map(m => [m.team, m.clip]), [[0, "Idle1"], [0, "Run"], [1, "Idle1"], [1, "Run"]]);
    assert(mounts.every(m => m.kind === host && m.sockets[0].bone === "Horn" &&
      m.growth === rules[host].active_skills[0].body_scale_multiplier));
    assert.deepEqual(mountsFor("void_spawn/burst").map(c => c.profile.asset), ["void_spawn", "void_spawn"]);
    for (const system of ["void_spawn/spawn", "void_spawn/trail"]) {
      assert(loadouts().every(l => l.loaded.has(system)));
      assert(byName[kind === "void_gate" ? "召唤物 · 虚空兽" : "部署"].includes(system));
    }
    if (kind === "void_gate") for (const [stage, clip] of Object.entries({
      spawn: "Spawn", spit: "Spit", idle: "Idle1", death: "Death",
    })) {
      const choices = mountsFor("void_gate/" + stage);
      assert.equal(choices.length, 2);
      assert(choices.every(m => m.clip === clip && m.sockets[0].bone === "Buffbone_Ground"));
      if (stage === "spawn") assert(choices.every(m => m.motion.end === 34 &&
        m.motion.playback.tick === 0 && m.motion.playback.secondsPerTick === 1 / 20));
    }
    for (const [stage, joint, start] of [
      ["trail", "Thorax", 0], ["spawn", "C_Buffbone_Glb_Overhead_Loc", 18 / 30],
      ["energy", "C_Buffbone_Glb_Overhead_Loc", 0], ["glow", "Buffbone_Glb_Weapon_1", 0],
      ["burst", "Buffbone_Glb_Channel_Loc", 23 / 30], ["death", "Buffbone_Glb_Channel_Loc", 0],
    ]) {
      const mounts = mountsFor("void_spawn/" + stage);
      assert.equal(mounts.length, 2);
      const born = ["trail", "spawn"].includes(stage);
      const clip = born ? "VoidSpawn_Spawn_anm" : stage === "death" ? "Death" : "VoidSpawn_TurretAttack1_anm";
      assert(mounts.every(m => m.clip === clip && (m.start ?? 0) === start && m.sockets[0].bone === joint));
      if (born) assert(mounts.every(m => m.kind === (kind === "void_gate" ? "void_spawn_single" : kind)));
      if (stage === "spawn") assert(mounts.every(m => m.sockets[0].yaw === undefined));
    }
  });

  test(["reksai", "queen_nest"], ({ kind, byName, names, mountsFor }) => {
    const mounts = name => mountsFor("reksai/" + name);
    const nest = kind === "queen_nest";
    if (nest) {
      const glows = ["queen_nest/team_green", "queen_nest/team_red"];
      assert.deepEqual(byName["常驻"], ["queen_nest/sleep", ...glows]);
      for (const [team, name] of glows.entries()) {
        assert.equal(sizePolicy(name), "rig");
        assert.deepEqual(mountsFor(name).map(m => [m.kind, m.team, m.sockets[0], m.scale]),
          [[kind, team, {bone: "Root", useModelRotation: true}, .48]]);
      }
      assert.ok(byName["技能 · 女王之怒"].includes("queen_nest/anger"));
      for (const sign of ["queen_nest/sleep", "queen_nest/anger"]) {
        assert.deepEqual(mountsFor(sign).map(m => [m.kind, m.team, m.alternateForm]),
          [[kind, 0, sign.endsWith("anger")], [kind, 1, sign.endsWith("anger")]]);
      }
    }
    assert.equal(names.has("reksai/emerge_cast"), !nest);
    assert.equal(names.has("reksai/travel"), !nest);
    assert.equal(names.has("reksai/knockup"), !nest);
    assert.equal(names.has("reksai/emerge"), !nest);
    if (!nest) {
      assert.equal(sizePolicy("reksai/emerge"), "targetLayers");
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
    }
  });

  test(["powder_keg"], ({ kind, byName, mountsFor }) => {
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
      const mounts = mountsFor(name);
      assert(mounts.length);
      for (const m of mounts) {
        assert.equal(m.scale, scale);
        if (name === burst) assert.deepEqual([m.clip, m.motion.end], ["Death", 16]);
      }
    }
  });

  test(["gold_ward"], ({ mountsFor }) => {
    const mounts = mountsFor("gold_ward/death");
    assert.deepEqual(mounts.map(m => m.team), [0, 1]);
    for (const m of mounts) {
      assert.deepEqual([m.sockets[0].bone, m.clip, m.motion.key, m.motion.end, m.scale],
        ["Ward_Tip", "sightward_base_idle_death", "death", 16, .72]);
    }
  });

  test(["demacian_standard"], ({ kind, byName, mountsFor }) => {
    const aura = "demacian_standard/haste_aura";
    assert.deepEqual(byName["常驻"], [aura, "demacian_standard/flag", "demacian_standard/buf_green", "demacian_standard/buf_red"]);
    assert(!equippedSystems(kind).includes(aura));
    assert.equal(workbenchEffectRange(kind, aura, false).radius, rules.demacian_standard.haste_aura_radius);
    const hosts = mountsFor(aura);
    assert.deepEqual(hosts.map(m => m.team), [0, 1]);
    for (const host of hosts) assert.deepEqual(host.sockets, [{ground: true}]);
  });

  test(["pillar_of_ice"], ({ kind, published }) => {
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
  });

  test(["jack_in_the_box"], ({ kind, byName, mountsFor }) => {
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
    for (const host of mountsFor(wave)) {
      assert.equal(host.scale, guide.scale);
      assert.deepEqual(host.sockets, [{ground: true}]);
    }
    for (const host of mountsFor(missile)) {
      assert.deepEqual([host.clip, host.sockets[0].bone], ["Attack1", "head"]);
      assert(Math.abs(host.start - 10 / 30) < 1e-6);
    }
  });

  test(["evolution_turret"], ({ kind, byName, mountsFor }) => {
    const cast = "evolution_turret/cast", missile = "evolution_turret/missile", repair = "evolution_turret/spawn";
    assert.deepEqual(byName, { "普攻": [cast, missile], "技能 · 海克斯修复": [repair] });
    assert(!equippedSystems(kind).includes(repair));
    assert(equippedSystems(kind, "evolution_turret.hextech-repair").includes(repair));
    for (const system of [cast, missile]) {
      assert(equippedSystems(kind).includes(system));
      const mounts = mountsFor(system);
      assert.deepEqual(mounts.map(m => m.clip), ["Attack1", "Attack2", "Attack1", "Attack2"]);
      for (const m of mounts) {
        assert.deepEqual([m.sockets[0].bone, m.scale], ["Rocket", .8]);
        assert(Math.abs(m.start - (system === cast ? 8 : 12.775) / 30) < 1e-6);
        assert.deepEqual(m.flight, system === cast ? undefined : {distance: 220, seconds: .44});
      }
    }
    for (const m of mountsFor(repair)) assert.deepEqual(m.sockets, [{ground: true}]);
  });

  test(["apex_turret"], ({ kind, byName, mountsFor }) => {
    const shell = "apex_turret/shell", blast = "apex_turret/blast", beam = "heimerdinger/charged";
    assert.deepEqual(byName, {
      "普攻": [shell, blast],
      "技能 · 海克斯穿透激光": ["apex_turret/beam_cast", beam, "apex_turret/beam_hit"],
      "死亡": ["apex_turret/death"],
    });
    assert.equal(workbenchEffectRange(kind, blast, false).radius, 40);
    const range = workbenchEffectRange(kind, beam, false);
    assert.deepEqual(range.contours[0].points.map(([x,z]) => [+(x * range.scale).toFixed(6), +(z * range.scale).toFixed(6)]),
      [[-40,0],[40,0],[40,400],[-40,400]]);
    assert(!equippedSystems(kind).includes("apex_turret/beam_hit"));
    assert(equippedSystems(kind, "apex_turret.hextech-piercing-laser").includes("apex_turret/beam_hit"));
    for (const system of [shell, blast, beam, "apex_turret/death"]) {
      const mounts = mountsFor(system);
      assert.deepEqual(mounts.map(m => m.team), [0, 1]);
      for (const m of mounts) {
        const first = m.sockets[0];
        if (system === blast) {
          assert.deepEqual(first, { ground: true, z: 220 });
          continue;
        }
        if (system === "apex_turret/death") {
          assert.deepEqual([first.bone, m.clip, m.motion.end, m.scale], ["Root", "Death", 16, .6]);
          continue;
        }
        const laser = system === beam;
        assert.equal(first.bone, "Buffbone_Glb_Weapon_1");
        assert.equal(m.clip, laser ? "Attack_Beam" : "Attack1");
        assert(Math.abs(m.start - (laser ? 13 : 12.95) / 30) < 1e-6);
        assert.deepEqual([m.flight.distance, m.scale], laser ? [400, range.scale] : [220, 1]);
      }
    }
  });

  test(["sun_disc"], ({ kind, byName, published, mountsFor }) => {
    assert.deepEqual(byName, {
      "部署": ["sun_disc/spawn"],
      "普攻": ["sun_disc/cast", "sun_disc/bolt", "sun_disc/hit"],
      "技能 · 日耀庇护": ["locket", "sun_disc/shield", "sun_disc/pop"],
      "死亡": ["sun_disc/death"],
    });
    for (const name of published) {
      const choices = mountsFor(name);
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
  });
}
