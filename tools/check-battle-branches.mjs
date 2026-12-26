// Check the design index against the live roster without inferring mechanics
// from card names, descriptions or a historical count of approved branches.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const { cards } = JSON.parse(read("content/catalog.json"));
const rules = JSON.parse(read("content/battle_rules.json"));
const guide = read("docs/battle/逐卡判定.md");
const groups = { unit: "部队", building: "建筑", spell: "法术" };
const expected = new Map(Object.keys(rules).map(id => [id, "衍生单位"]));
for (const { id, type } of cards) {
  assert(expected.has(id) && groups[type], "Missing rules or unknown card type for " + id);
  expected.set(id, groups[type]);
}
for (const id of ["nexus", "princess_tower"]) expected.set(id, "地图目标");

const branches = new Set();
const objects = new Set();
const sections = new Set(expected.values());
let section;
for (const line of guide.split(/\r?\n/)) {
  if (line.startsWith("## ")) section = line.slice(3).trim();
  if (!sections.has(section) || !line.startsWith("|")) continue;
  if (/^\|\s*(?:卡牌与分支\s*\||:?-{3})/.test(line)) continue;
  const cells = line.split("|").slice(1, -1).map(cell => cell.trim());
  const key = cells[0]?.match(/`([^`/\s]+\/[^`/\s]+)`$/)?.[1];
  assert(key && cells.length === 6 && cells.every(Boolean), "Incomplete branch row " + line);
  const id = key.split("/")[0];
  assert.equal(section, expected.get(id), "Unexpected object or section for " + key);
  assert(!branches.has(key), "Duplicate branch " + key);
  branches.add(key);
  objects.add(id);
}
assert.deepEqual(objects, new Set(expected.keys()), "Missing battle objects in 逐卡判定.md");

// An original design export is optional. Its statuses belong to the review
// and must not be promoted by a passing coverage check.
if (process.argv[2]) {
  const review = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const ids = review.cards.flatMap(card => card.branches.map(branch => branch.id));
  assert.equal(new Set(ids).size, ids.length, "Duplicate review branch");
  assert.deepEqual(branches, new Set(ids), "Branch IDs differ from the selected review");
}
console.log(objects.size, "battle objects,", branches.size, "design branches");
