import assert from "node:assert/strict";
import { equippedSystems, receiverHitSystems, sizePolicy, workbenchEffectRange, rules, systems, objects } from "../effect-hosts.mjs";

export function troops(test) {
  test(["anivia", "anivia_egg"], ({ kind, byName, mountsFor, loadouts }) => {
    for (const [name, host] of [["egg_timer", "anivia_egg"], ["rebirth", "anivia"]]) {
      const choices = mountsFor("anivia/" + name);
      assert.deepEqual(choices.map(m => m.kind), [host, host]);
      assert(choices.every(m => m.sockets[0].ground));
    }
    if (kind !== "anivia") return;
    assert.deepEqual(byName["预留素材"], ["anivia/hit"]);
    const [base, equipped] = loadouts();
    assert(base.loaded.has("anivia/egg_timer") && base.loaded.has("anivia/rebirth"));
    assert(!base.loaded.has("anivia/hit") && !equipped.loaded.has("anivia/hit"));
    for (const suffix of ["storm", "storm_red", "storm_hit", "storm_full"]) {
      const name = "anivia/" + suffix;
      assert(!base.loaded.has(name) && equipped.loaded.has(name));
      assert(byName["技能 · 冰雪风暴"].includes(name));
    }
    assert(receiverHitSystems.has("anivia/storm_hit"));
    for (const [i, name] of ["anivia/storm", "anivia/storm_red"].entries()) {
      assert.deepEqual(mountsFor(name).map(m => m.team), [i]);
      assert.equal(systems[name].layers, 19);
    }
  });

  test(["ivern", "daisy", "rift_herald", "voidmite"], ({ kind, byName, mountsFor }) => {
    const daisy = kind === "ivern" || kind === "daisy";
    const stages = daisy ? [
      ["daisy/spawn", 0, "Buffbone_Glb_Ground_Loc"],
      ["daisy/ready_flash", 29, undefined],
      ["ivern/spawn", 29, "Root"],
    ] : [["voidmite/hatch", 0, "HEAD"]];
    const clip = daisy ? "IvernMinion_spawn_anm" : "SRU_Horde_Mini_Hatch_anm";
    for (const [name, frame, bone] of stages) {
      if (kind === "daisy" || kind === "voidmite") assert(byName["部署"].includes(name));
      const mounts = mountsFor(name);
      assert.deepEqual(mounts.map(m => m.team), [0, 1]);
      for (const m of mounts) {
        assert.equal(m.kind, daisy ? "daisy" : "voidmite");
        assert.deepEqual(m.motion, { key: "deploy", clip, start: 0, end: daisy ? 26 : 20 });
        assert.equal(m.start, frame / 30);
        assert.equal(m.sockets[0].bone, bone);
        assert(m.sockets[0].scaleTime);
      }
    }
  });

  test(["sett"], ({ byName, mountsFor }) => {
    assert(byName["部署"].includes("sett/gleam"));
    const [gleam] = mountsFor("sett/gleam");
    assert.equal(gleam.clip, "Respawn");
    assert.equal(gleam.start, 51 / 30);
    assert.equal(gleam.sockets[0].bone, "R_Buffbone_Glb_Hand_Loc");
  });
  test(["scuttle_crab", "void_scuttle_crab"], ({ kind, mountsFor }) => {
    const choices = mountsFor(kind + "/spawn");
    assert.equal(choices.length, 2);
    for (const m of choices) {
      assert(m.sockets[0].scaleTime);
      assert.deepEqual(m.motion, { key: "deploy", clip: "Crab_Spawn", start: 0, end: 20 });
    }
  });

  test(["airdrop_bear", "tibbers"], ({ kind, byName, mountsFor }) => {
    assert(byName["技能 · 焚怒降临"]?.includes("tibbers/hit"), kind);
    assert.equal(sizePolicy("tibbers/hit"), "targetLayers");
    for (const n of [1, 2]) {
      const choices = mountsFor("airdrop_bear/swipe" + n);
      assert.equal(choices.length, 2);
      for (const { clip, start, sockets } of choices) {
        assert.equal(clip, "annietibbers_attack" + n);
        assert.equal(start, 9 / 30);
        assert.deepEqual(sockets.map(s => s.bone), ["Root"]);
      }
    }
  });

  const minions = [...objects.keys()].filter(kind =>
    kind === "voidfish" || kind.startsWith("voidfish_ranged") || kind.endsWith("_minion"));
  test(minions, ({ kind, skills, byName }) => {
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
    }
  });

  test(["malzahar", "voidling"], ({ kind, byName, mountsFor }) => {
    const birth = "malzahar/spawn_override";
    assert.ok(byName[kind === "malzahar" ? "召唤物 · 虚灵" : "部署"].includes(birth));
    assert.ok(equippedSystems("voidling").includes(birth));
    assert.equal(sizePolicy(birth), "surface");
    for (const name of [birth, "malzahar/spawn"])
      assert.deepEqual(mountsFor(name).map(m => m.kind), ["voidling", "voidling"]);
  });

  test(["ashe", "twisted_fate"], ({kind, mountsFor}) => {
    const ashe = kind === "ashe";
    const {projectile_count: count, arc_degrees, projectile_spawn_offset, length} = rules[kind].active_skills[0];
    const systems = ashe ? ["ashe/volley"] : ["twistedfate/fan", "twistedfate/red", "twistedfate/blue"];
    for (const team of [0, 1]) {
      const rays = systems.flatMap(name => {
        const mount = mountsFor(name).find(m => m.team === team);
        assert.equal(mount.flight.distance, length);
        assert.equal(mount.sockets.length, ashe ? count : 1);
        return mount.sockets.map(s => {
          assert.equal(s.bone, ashe ? "Bow_01" : "R_Hand");
          return s.ray;
        });
      });
      for (const [i, {x, z, angle}] of rays.entries()) {
        assert.equal(x, 0);
        assert.ok(Math.abs(z - projectile_spawn_offset) < .001);
        assert.ok(Math.abs(angle * 180 / Math.PI - arc_degrees * (.5 - i / (count - 1))) < .001);
      }
    }
  });

  test(["teemo", "twitch", "samira"], ({kind, mountsFor}) => {
    const releases = {
      teemo: [["teemo/bolt", "Attack1_ToIdle"], ["teemo/blind", "Spell1_ToIdle"]],
      twitch: [["twitch/bolt", "Attack1"], ["twitch/pierce", "Spell4"]],
      samira: [["samira/bullet", "Attack1_Gun_Hit_anm"]],
    };
    for (const [name, clip] of releases[kind]) {
      const mounts = mountsFor(name);
      assert.deepEqual(mounts.map(m => m.team), [0, 1]);
      for (const m of mounts) {
        assert.equal(m.clip, clip);
        if (kind === "twitch") assert.ok(m.start > 0);
        else assert.equal(m.start, 0);
        if (name === "twitch/pierce") {
          assert.equal(m.flight.spawnOffset, 25.5);
          assert.equal(m.flight.distance / m.flight.seconds, 1040);
        }
      }
    }
  });

  test(["corki", "sona"], ({ kind, mountsFor }) => {
    const rockets = kind === "corki";
    for (const name of rockets ? ["corki/rocket", "corki/big_rocket"] : ["sona/wave"]) {
      const hosts = mountsFor(name);
      assert.deepEqual(hosts.map(m => m.team), [0, 1]);
      for (const m of hosts) {
        assert.equal(m.clip, "Spell4");
        assert.equal(m.sockets[0].bone, rockets ? "C_BUFFBONE_GLB_CENTER_LOC" : "WEAPON");
        assert.equal(m.start, (rockets ? 5.17 : 8.5) / 30);
        assert.deepEqual(m.flight, rockets ? {distance: 300, seconds: .6} : {distance: 320, seconds: .5});
        assert.deepEqual(m.sockets.map(s => s.ray), [{x: 0, z: rockets ? 20 : 24, angle: 0}]);
      }
    }
    if (rockets) for (const [name, size] of [["corki/blast", 200], ["corki/big_blast", 300]]) {
      const { radius, scale } = workbenchEffectRange(kind, name, false);
      assert.equal(radius, size);
      assert.equal(scale, 55 / size);
      assert(!receiverHitSystems.has(name));
      assert.deepEqual(mountsFor(name).map(m => m.scale), [scale, scale]);
    }
  });

  test(["malzahar", "sona"], ({ kind, mountsFor }) => {
    const hands = kind === "malzahar" ? ["C_BUFFBONE_GLB_CHEST_LOC", "R_hand"] : ["WEAPON", "L_hand"];
    const shots = mountsFor(kind + "/basic");
    for (const team of [0, 1]) assert.deepEqual(shots.filter(m => m.team === team).map(m => m.sockets[0].bone), hands);
  });

  test(["belveth"], ({ mountsFor }) => {
    for (const n of [1, 2]) {
      const hosts = mountsFor("belveth/swipe_" + n);
      assert.deepEqual(hosts.map(m => m.team), [0, 1]);
      for (const m of hosts) {
        assert.equal(m.start, 1 / 30);
        assert.equal(m.clip, "AttackSwipe" + n + "_in_anm");
        assert.deepEqual(m.continuation, {clip: "AttackSwipe" + n + "_anm", at: .3});
      }
    }
  });

  test(["kayle"], ({ byName, mountsFor }) => {
    const hit = "kayle/wave_hit";
    assert(byName["普攻"].includes(hit));
    assert(!equippedSystems("kayle").includes(hit) && equippedSystems("kayle_ranged").includes(hit));
    assert.equal(sizePolicy(hit), "targetLayers");
    const dying = mountsFor("kayle/dissolve");
    assert.deepEqual(dying.map(m => m.profile.asset), ["kayle", "kayle", "kayle_ranged", "kayle_ranged"]);
    assert(dying.every(m => m.motion.key === "death" && m.motion.end === 20));
    for (const n of ["kayle/swipe_passive", "kayle/swipe_passive_2"]) {
      assert.deepEqual(mountsFor(n).map(m => m.profile.asset), ["kayle_ranged", "kayle_ranged"]);
    }
  });

  test(["aurelionsol", "malzahar"], ({ kind, mountsFor }) => {
    const dragon = kind === "aurelionsol";
    const beams = mountsFor(dragon ? "aurelionsol_q" : "malzahar/grasp");
    assert.equal(beams.length, 2);
    for (const beam of beams) {
      assert.equal(beam.clip, dragon ? "AurelionSol_Spell1_loop_anm" : "Spell4");
      assert.equal(beam.sockets[0].bone, dragon ? "Jaw" : "head");
      assert.deepEqual(beam.sockets[0].localOffset, dragon ? undefined : [0, 5, 10]);
      assert.equal(beam.sockets[0].beamDistance, rules[kind].range);
      assert.equal(beam.scale, dragon ? .4 : .5);
    }
  });

  test(["aurelionsol"], ({ byName, mountsFor }) => {
    assert.deepEqual(byName["死亡"], ["aurelionsol/death_star", "aurelionsol/crumble", "aurelionsol/death"]);
    const stars = mountsFor("aurelionsol/death_star");
    assert.equal(stars.length, 2);
    for (const m of stars) {
      assert.deepEqual(m.sockets.map(b => [b.bone, b.endFrame]), [["Star2", 22], ["Star1", 42], ["Star3", 56], ["Star4", 59]]);
      assert.equal(m.motion.end, 16);
    }
  });

  test(["pantheon"], ({ kind, byName, names }) => {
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
  });

  // The empowered attack grants movement speed without applying silence.
  test(["garen"], ({ kind, byName }) => {
    assert.deepEqual(byName["公共控制 · 沉默"], ["garen/silence"]);
    assert.ok(!equippedSystems(kind, "garen.decisive-strike").includes("garen/silence"));
  });

  test(["xin"], ({ byName }) => {
    assert.deepEqual(byName["技能 · 新月护卫"], ["xinzhao/crescent", "xinzhao/guard"]);
    assert.deepEqual(byName["技能 · 无畏冲锋"], ["xin_dash/buff", "xin_dash/hit"]);
  });

  test(["olaf_single"], ({ byName }) => {
    assert.ok(byName["技能 · 诸神黄昏"].includes("olaf/r_cas"));
  });

  test(["lulu"], ({ byName }) => {
    assert.ok(byName["召唤物 · 皮克斯"].includes("lulu/pix"));
  });

  test(["pix_single"], ({ byName }) => {
    assert.ok(byName["普攻"].includes("lulu/pix"));
  });

  test(["jinx"], ({ byName }) => {
    assert.ok(byName["普攻 · 火箭炮"].includes("jinx/rocket"));
    assert.ok(byName["技能 · 枪炮交响曲！"].includes("jinx/bullet"));
    assert.ok(byName["被动"].includes("jinx/passive_on_kill"));
  });

  test(["sivir", "nocturne"], ({ kind, names, byName, mountsFor, loadouts }) => {
    for (const [name, leg, seconds] of [["sivir/blade", "out", .45], ["sivir/return", "back", .5]]) {
      assert.equal(names.has(name), kind === "sivir", name);
      for (const { loaded, associated } of loadouts()) {
        assert.equal(loaded.has(name), kind === "sivir", name);
        assert.equal(associated.has(name), kind === "sivir", name);
      }
      if (kind !== "sivir") continue;
      assert(byName["普攻"].includes(name));
      const mounts = mountsFor(name);
      assert.deepEqual(mounts.map(m => m.team), [0, 1]);
      for (const m of mounts) {
        assert.equal(m.clip, "Spell1");
        assert.equal(m.sockets[0].bone, "Buffbone_Glb_Channel_Loc");
        assert.deepEqual(m.flight, { distance: rules.sivir.returning_attack_distance, seconds, blade: leg });
        assert.equal(m.continuation?.clip, leg === "back" ? "Spell1_Catch" : undefined);
      }
    }
    assert.equal(names.has("sivir/shield"), kind === "sivir");
    assert(names.has("sivir/shield_impact"));
    for (const name of ["sivir/shield", "sivir/shield_impact"]) {
      if (!names.has(name)) continue;
      const choices = mountsFor(name);
      assert.deepEqual(choices.map(c => c.kind), [kind, kind], name);
      assert(choices.every(c => c.sockets[0].anchor === "shieldRest" && c.sockets[0].nativeY === 85), name);
    }
  });

  test(["gnar"], ({ kind, mountsFor }) => {
    for (const name of ["gnar/wallop_area", "gnar/swoosh", "gnar/wallop_cracks"]) {
      const choices = mountsFor(name);
      assert.equal(choices.length, 4);
      const direction = name.endsWith("cracks") ? -1 : 1;
      const { scale, scaleX, contours } = workbenchEffectRange(kind, name, false);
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
  });
}
