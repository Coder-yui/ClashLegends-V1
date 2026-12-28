import assert from "node:assert/strict";
import { receiverHitSystems, sizePolicy, systems } from "../effect-hosts.mjs";

const spellReserves = {
  corrosion: { hit: 7 },
  solar_flare: { hit: 3 },
  heal: { hit: 6 },
  medium_lightning: { hit: 12, hit_right: 4 },
  tidal_wave: { hit: 5 },
};

export function spells(test) {
  test(Object.keys(spellReserves), ({ kind, byName }) => {
    for (const [suffix, layers] of Object.entries(spellReserves[kind])) {
      const name = kind + "/" + suffix;
      assert(byName["预留素材"]?.includes(name), name);
      assert.equal(systems[name].layers, layers, name);
      assert(receiverHitSystems.has(name), name);
      assert.equal(sizePolicy(name), "targetLayers", name);
    }
  });

  test(["stellar_convergence"], ({ byName }) => {
    assert.deepEqual(byName["技能 · 黑洞吞噬"], ["stellar_convergence/execute"]);
  });
}
