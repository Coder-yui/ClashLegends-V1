import assert from "node:assert/strict";
import test from "node:test";
import maps from "../../content/maps.json" with { type: "json" };
import cases from "../../battle-core/tests/deployment-cases.json" with { type: "json" };
import { deploymentCard, placementAt, playCost, rules } from "../src/battle/deployment-preview.ts";

const map = maps[0];

test("mirror resolves the hand form and enhancement cost independently of gold", () => {
  const frame = { hand: ["mirror"], lastCard: "kayle", costs: [6], gold: 4 };
  assert.equal(deploymentCard(frame, 0).form, "kayle_ranged");
  assert.equal(deploymentCard({ ...frame, handForms: ["kayle"] }, 0).form, "kayle");
  assert.equal(deploymentCard({ ...frame, lastCard: null }, 0), undefined);
  const skill = "zap.multi-zap";
  const spell = { ...frame, lastCard: "zap", costs: [2], spellOptions: [{ skill, cost: 1 }] };
  assert.equal(deploymentCard(spell, 0).key, "zap");
  assert.equal(playCost(spell, 0), 2);
  assert.equal(playCost(spell, 0, skill), 3);
});

test(`preview and release agree with the core on ${cases.length} deployment cases and their mirrors`, () => {
  for (const { card, side, point, ruin, members, occupant, release } of cases) {
    const zone =
      rules[card].deploy_zone === "global"
        ? [{ x: 0, y: 0, width: map.width / map.tile, height: map.height / map.tile }]
        : map.home.map(([x, y, width, height]) => ({
            x: side ? map.width / map.tile - width - x : x,
            y: side ? map.height / map.tile - height - y : y,
            width,
            height,
          }));
    const units = occupant
      ? [
          {
            kind: occupant.key,
            x: occupant.point[0],
            y: occupant.point[1],
            controls: occupant.stasis ? ["Stasis"] : [],
            radius: rules[occupant.key].radius,
            structure: rules[occupant.key].type === "building",
          },
        ]
      : [];
    // The paired Rust fixture starts with both sides' towers and removes only the specified ruin.
    for (const x of map.towerColumns)
      for (const y of [map.towerDepth, map.height - map.towerDepth]) {
        if (x !== ruin?.[0] || y !== ruin?.[1])
          units.push({ kind: "princess_tower", x, y, radius: 50, structure: true, controls: [] });
      }
    for (const played of [card, "mirror"]) {
      const frame = {
        map,
        hand: [played],
        lastCard: card,
        costs: [1],
        gold: 10,
        units,
        deployment: [zone],
        ruinedTowers: ruin ? [{ x: ruin[0], y: ruin[1] }] : [],
      };
      const preview = placementAt(frame, 0, { x: point[0], y: point[1] }, side);
      const label = played === card ? card : `mirror of ${card}`;
      assert.equal(preview?.state, members ? "legal" : "invalid", label);
      if (!members && occupant) {
        const empty = placementAt({ ...frame, units: [] }, 0, { x: point[0], y: point[1] }, side);
        assert.equal(empty.state, "legal", label);
        assert.deepEqual([preview.x, preview.y], [empty.x, empty.y], label);
      }
      if (release !== undefined) {
        const settled = placementAt(frame, 0, { x: point[0], y: point[1] }, side, undefined, "release");
        if (release) assert.deepEqual([settled.state, settled.x, settled.y], ["legal", ...release], label);
        else assert.equal(settled.state, "invalid", label);
      }
      if (members)
        assert.deepEqual(
          preview.members.map((p) => [p.x, p.y]),
          members,
          label,
        );
    }
  }
});

test("stealthed boxes still occupy their public footprint on both seats", () => {
  for (const side of [0, 1]) {
    const point = { x: 360, y: side ? 400 : 880 };
    const box = {
      ...point,
      kind: "jack_in_the_box",
      structure: true,
      controls: [],
      hidden: true,
      team: 1 - side,
      radius: rules.jack_in_the_box.radius,
    };
    for (const card of ["melee_minion", "target_dummy", "mirror"]) {
      const frame = {
        map,
        hand: [card],
        lastCard: "target_dummy",
        costs: [1],
        gold: 10,
        units: [box],
        deployment: [[{ x: 0, y: 0, width: map.width / map.tile, height: map.height / map.tile }]],
      };
      assert.equal(placementAt(frame, 0, point, side).state, "invalid");
      assert.equal(placementAt({ ...frame, units: [] }, 0, point, side).state, "legal");
    }
  }
});

test("sun disc snaps to the original off-grid ruin before grid rounding", () => {
  const dock = maps.find((m) => m.id === "lowtide-dock");
  for (const side of [0, 1]) {
    for (const [x, y] of dock.landmarks.flatMap((l) => l.towers)) {
      const frame = {
        map: dock,
        hand: ["sun_disc"],
        costs: [7],
        gold: 7,
        deployment: [[{ x: 0, y: 0, width: 34, height: 54 }]],
        units: [],
        ruinedTowers: [{ x, y }],
      };
      for (const dx of [-1, 0, 1])
        for (const dy of [-1, 0, 1]) {
          const aim = { x: x + dx * dock.tile, y: y + dy * dock.tile };
          const site = placementAt(frame, 0, aim, side);
          assert.deepEqual([site.state, site.ruin, site.x, site.y], ["legal", true, x, y]);
        }
      const outside = { x: x + (x < dock.width / 2 ? 1 : -1) * 2 * dock.tile, y };
      assert.equal(placementAt(frame, 0, outside, side).state, "invalid");
    }
  }
});
