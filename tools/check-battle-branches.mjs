// Check the design index against the live roster without inferring mechanics
// from card names, descriptions or a historical count of approved branches.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const { cards } = JSON.parse(read("content/catalog.json"));
const rules = JSON.parse(read("content/battle_rules.json"));
const details = JSON.parse(read("web/src/preparation-data.json"));
const guide = read("docs/battle/逐卡判定.md");
const groups = { unit: "部队", building: "建筑", spell: "法术" };
const expected = new Map(Object.keys(rules).map(id => [id, "衍生单位"]));
// Compare the two public projections with the rules used by the host.
// The order of selectable skills matters when deploying by choice index.
assert.deepEqual(new Set(Object.keys(details)), new Set(cards.map(c => c.id)));
for (const [key, spec] of Object.entries(rules)) {
  assert.equal(spec.selectable ?? true, key in details, key + " selectable");
}
let choices = 0;
for (const { id, type, cost, skills } of cards) {
  assert(expected.has(id) && groups[type], "Missing rules or unknown card type for " + id);
  expected.set(id, groups[type]);
  const rule = rules[id];
  const options = rule.active_skills ?? [];
  const ids = options.map(s => s.id);
  assert.equal(rule.type, type, id + " catalog type");
  assert.equal(rule.cost, cost, id + " catalog cost");
  const label = rule.spawn_plan ? "地面编队" : rule.is_air ? "空军" : "地面";
  assert.equal(details[id].type, type === "unit" ? label : groups[type], id + " detail type");
  assert.equal(details[id].air, rule.is_air ?? false, id + " air");
  assert.deepEqual(skills.map(s => s.id), ids, id + " catalog choices");
  assert.deepEqual(details[id].skills.map(s => s.id), ids, id + " detail choices");
  const group = !!rule.spawn_plan || rule.deployment_count > 1;
  for (const [index, spec] of options.entries()) {
    const sk = details[id].skills[index];
    const shown = [sk.cost, sk.costByUse, sk.cooldown, sk.uses, sk.unlimited, sk.group];
    assert.deepEqual(shown, [spec.cost, spec.cost_by_use ?? [], spec.cooldown ?? 0,
      spec.max_uses ?? 1, spec.unlimited_uses ?? false, group], spec.id);
    choices++;
  }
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
console.log(objects.size, "battle objects,", branches.size, "design branches,", choices, "selectable skills");
