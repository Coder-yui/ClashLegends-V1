import assert from "node:assert/strict";
import { equippedSystems, receiverHitSystems, systems } from "../effect-hosts.mjs";

const spawn = "imp/ghoul_activate";
const walkerReserves = {
  "imp/grave": 8, "imp/grave_enemy": 8, "imp/grave_stop": 6, "imp/grave_stop_enemy": 6,
  "yorick/ghoul_hit": 4,
};

export function tombstone(test) {
  test(["tombstone"], ({ kind, byName, published, mountsFor }) => {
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
      if (key !== "pass") {
        assert.equal(equippedSystems(kind).includes(name), key !== "damage", name);
        assert(equippedSystems(kind, "tombstone.gather-the-fallen").includes(name), name);
      }
      const choices = mountsFor(name);
      assert.deepEqual(choices.map(m => m.team), teams, name);
      for (const m of choices) {
        assert.equal(m.profile.asset, kind);
        if (key.startsWith("birth"))
          assert.deepEqual(m.motion, { key: "deploy", clip: "Spawn", start: 0, end: 20 });
        assert.equal(m.scale, .2);
        assert.deepEqual(m.sockets, [{ground: true}]);
      }
    }
  });

  test(["imp", "tombstone", "yorick"], ({ kind, byName, names, loadouts }) => {
    const owner = kind === "imp";
    assert(byName[owner ? "部署" : "召唤物 · 雾行者"]?.includes(spawn), kind);
    for (const { equipped, associated, loaded } of loadouts()) {
      assert.equal(equipped.has(spawn), owner, kind);
      assert.equal(associated.has(spawn), kind !== "yorick", kind);
      assert.equal(loaded.has(spawn), kind !== "yorick", kind);
      if (!owner) for (const name of Object.keys(walkerReserves)) {
        assert(!equipped.has(name) && !associated.has(name) && !loaded.has(name), kind + " " + name);
      }
    }
    for (const name of Object.keys(walkerReserves)) assert.equal(names.has(name), owner, kind + " " + name);
  });

  test(["imp"], ({ byName, mountsFor }) => {
    for (const id of ["imp/q2_ready", "imp/e_speed", "imp/r_ghoul_spawn"]) assert(!systems[id], id);
    assert.deepEqual([...byName["预留素材"]].sort(), Object.keys(walkerReserves).sort());
    const births = mountsFor(spawn);
    assert.deepEqual(births.map(m => [m.team, m.clip]), [[0, "Spawn1"], [0, "Spawn2"], [1, "Spawn1"], [1, "Spawn2"]]);
    for (const [name, count] of Object.entries({ [spawn]: 7, ...walkerReserves })) {
      assert.equal(systems[name].layers, count, name);
      const hit = name === "yorick/ghoul_hit";
      assert.equal(receiverHitSystems.has(name), hit, name);
      if (hit) continue;
      if (name !== spawn) assert.deepEqual(mountsFor(name).map(m => m.team), [0, 1]);
      for (const m of mountsFor(name)) {
        assert.equal(m.kind, "imp");
        assert.equal(m.scale, .4);
        assert.deepEqual(m.sockets, [{ground: true}]);
      }
    }
  });
}
