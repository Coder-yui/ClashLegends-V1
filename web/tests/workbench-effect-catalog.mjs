// No arguments runs the full audit. --common and card IDs select disjoint checks.
import assert from "node:assert/strict";
import { cardSources } from "../src/bindings/card-sources.ts";
import {
  associatedSystems, equippedSystems, effectMounts, workbenchEffectGroups, members, systems, objects, previewSystems,
} from "./effect-hosts.mjs";
import { checkCommon } from "./effect-catalog/common.mjs";
import { buildings } from "./effect-catalog/buildings.mjs";
import { troops } from "./effect-catalog/troops.mjs";
import { spells } from "./effect-catalog/spells.mjs";
import { tombstone } from "./effect-catalog/tombstone.mjs";

function catalog(kind) {
  const skills = objects.get(kind);
  const group = members[kind] ?? [];
  const names = previewSystems(kind);
  const published = [...names].filter(n => systems[n]);
  const groups = workbenchEffectGroups(kind, skills, group, published);
  const byName = Object.fromEntries(groups.map(g => [g.name, g.systems]));
  const mounts = new Map();
  function mountsFor(name) {
    if (!mounts.has(name)) mounts.set(name, effectMounts(kind, group, name));
    return mounts.get(name);
  }
  let variants;
  function loadouts() {
    return variants ??= [undefined, ...skills.map(s => s.id || s.name)].map(skill => {
      const equipped = new Set(equippedSystems(kind, skill));
      return {
        skill, equipped,
        squad: new Set([...equipped, ...group.flatMap(source => equippedSystems(source, skill))]),
        associated: new Set(associatedSystems(kind, skill ? [skill] : [], group)),
        loaded: new Set(cardSources(kind, skill).flatMap(s => equippedSystems(s.kind, s.skill))),
      };
    });
  }
  return { kind, skills, names, published, groups, byName, mountsFor, loadouts };
}

const checks = new Map();
function test(kinds, check) {
  for (const kind of kinds) {
    assert(objects.has(kind), "Unknown card in catalog test: " + kind);
    if (!checks.has(kind)) checks.set(kind, []);
    checks.get(kind).push(check);
  }
}
for (const register of [buildings, troops, spells, tombstone]) register(test);

const args = new Set(process.argv.slice(2));
const commonOnly = args.has("--common");
if (commonOnly) assert.equal(args.size, 1, "Use --common or card IDs");
else for (const kind of args) assert(checks.has(kind), "No dedicated catalog test for " + kind);

const focused = args.size > 0 && !commonOnly;
const totals = { stages: 0, mounted: 0, receivers: 0, spells: 0, guides: 0, procedural: 0, reserves: 0 };
let dedicated = 0;
for (const kind of focused ? args : objects.keys()) {
  const card = catalog(kind);
  if (!focused) checkCommon(card, totals);
  if (commonOnly) continue;
  for (const check of checks.get(kind) ?? []) {
    try {
      check(card);
    } catch (error) {
      throw new Error("Catalog check failed for " + kind, { cause: error });
    }
    dedicated++;
  }
}
console.log(focused ? { cards: [...args], dedicated } : { objects: objects.size, ...totals, dedicated });
