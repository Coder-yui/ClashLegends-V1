// Build the match's public asset index from the same action profiles as the renderer.
import { cardSources } from "../web/src/bindings/card-sources.ts";
import { readFileSync, writeFileSync } from "node:fs";
// --clips feeds the blend importer, so it must not load its generated graph.
import { clipRoles } from "../web/src/motion/inspection.ts";
import {
  reachableProfiles,
  modelBinding,
  profileFor,
  modelProfiles,
  castPack,
  skillPacks,
} from "../web/src/motion/profiles.ts";
function writeIndex(file, content) {
  if (!process.argv.includes("--check")) return writeFileSync(file, content);
  if (readFileSync(file, "utf8") !== content)
    throw Error("模型清单已过期 " + file.pathname + "，请运行 node tools/model-resources.mjs");
}
const profiles = modelProfiles.map((p) => [
  p.asset,
  {
    clips: [...clipRoles(p).keys()],
    casts: Object.fromEntries(
      Object.entries(p.casts ?? {}).map(([skill, action]) => [
        castPack(p, skill),
        action.clip,
      ]),
    ),
  },
]);
if (process.argv.includes("--review-packs")) {
  const packs = {};
  for (const profile of modelProfiles) {
    const files = skillPacks(profile).map((skill) => castPack(profile, skill));
    packs[profile.asset] = [...new Set([...(packs[profile.asset] ?? []), ...files])].sort();
    if (profile.followup) packs[profile.followup.asset] ??= [];
  }
  console.log(JSON.stringify(packs));
} else if (process.argv.includes("--clips")) {
  console.log(JSON.stringify(Object.fromEntries(profiles)));
} else {
  const rules = JSON.parse(
    readFileSync(new URL("../content/battle_rules.json", import.meta.url)),
  );
  function assets(root, team, skill) {
    const result = new Set();
    for (const { kind, skill: active } of cardSources(root, skill)) {
      for (const profile of reachableProfiles(kind, team, active)) {
        const { body, followup, pack } = modelBinding(profile, active);
        result.add(body.asset);
        if (followup) result.add(followup.asset);
        if (pack) result.add(pack);
      }
    }
    return [...result].sort();
  }
  const members = {};
  const photoGroups = {};
  for (const [id, rule] of Object.entries(rules)) {
    if (rule.spawn_plan?.members?.length)
      photoGroups[id] = rule.spawn_plan.members;
    else if (rule.deployment_count > 1)
      photoGroups[id] = Array(rule.deployment_count).fill(id);
    if (profileFor({ kind: id, team: 0 })) continue;
    const ids = [
      ...new Set(
        rule.spawn_plan?.members ?? (rule.spawn_id ? [rule.spawn_id] : []),
      ),
    ];
    if (ids.length) members[id] = ids;
  }
  writeIndex(
    new URL("../web/src/model-members.json", import.meta.url),
    JSON.stringify(members, null, 2) + "\n",
  );
  writeIndex(
    new URL("../web/src/photo-groups.json", import.meta.url),
    JSON.stringify({ ...members, ...photoGroups }, null, 2) + "\n",
  );
  const index = {};
  for (const id of [...Object.keys(rules), "princess_tower", "nexus"]) {
    const sides = [0, 1].map((team) => {
      const base = assets(id, team, null),
        variants = {};
      for (const option of rules[id]?.active_skills ?? []) {
        const skill = option.id ?? option.name;
        if (!skill) continue;
        const extra = assets(id, team, skill).filter(
          (name) => !base.includes(name),
        );
        if (extra.length) variants[skill] = extra;
      }
      return { base, ...variants };
    });
    if (sides.some((side) => Object.values(side).some((files) => files.length)))
      index[id] = sides;
  }
  writeIndex(
    new URL("../content/model_resources.json", import.meta.url),
    JSON.stringify(index, null, 2) + "\n",
  );
}
