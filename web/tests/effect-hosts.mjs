// One list of real hosts for the static attachment audit and browser inspector.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { associatedSystems, equippedSystems, receiverHitSystems } from "./effects/bindings/units";
      export { sizePolicy } from "./effects/size/policy";
      export { sharedBody, castPack } from "./motion/index";
      export { effectMounts, mountLabel } from "./workbench/effect-mount";
      export { workbenchEffectGroups } from "./workbench/effect-groups";
      export { previewEmissionEnd, workbenchEffectRange } from "./workbench/effect-range";`,
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
export const {
  associatedSystems,
  equippedSystems,
  receiverHitSystems,
  sizePolicy,
  sharedBody,
  castPack,
  effectMounts,
  mountLabel,
  previewEmissionEnd,
  workbenchEffectRange,
  workbenchEffectGroups,
} = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const { cards } = json("../../content/catalog.json");
export const rules = json("../../content/battle_rules.json");
export const members = json("../src/model-members.json");
export const { systems } = json("../src/battle-effect-assets.json");
export const objects = new Map(cards.map((card) => [card.id, card.skills]));
for (const [kind, rule] of Object.entries(rules)) {
  if (rule.selectable === false && typeof rule.hp === "number" && !objects.has(kind))
    objects.set(kind, rule.active_skills ?? []);
}
for (const kind of ["princess_tower", "nexus"]) objects.set(kind, []);

export function previewSystems(kind) {
  const skills = objects.get(kind).map((s) => s.id || s.name);
  return new Set([
    ...associatedSystems(kind, skills, members[kind] ?? []),
    ...Object.keys(systems).filter((name) => name === kind || name.startsWith(kind + "/")),
  ]);
}

// Select a registered host for every published system. Shared control overlays
// and standalone previews without a card use a representative receiving body.
export function inspectorGroups() {
  const owners = new Map();
  for (const kind of objects.keys()) {
    for (const name of previewSystems(kind)) {
      if (!owners.has(name) || name.startsWith(kind + "/")) owners.set(name, kind);
    }
  }
  const groups = new Map();
  for (const name of Object.keys(systems)) {
    const kind = owners.get(name) ?? "super_minion";
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind).push(name);
  }
  return groups;
}
