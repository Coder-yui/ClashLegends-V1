import rules from "../../../content/battle_rules.json" with { type: "json" };

// The rule that creates a unit determines whether it inherits the active slot.
// This traversal also feeds the offline model manifest. Never inspect unselected skills.
const spawns = new Set([
  "assist_conversion_unit_id", "assist_conversion_building_id",
  "spawn_id", "death_spawn_id", "rush_spawn_id",
]);
const replacements = new Set([
  "growth_ranged_id", "growth_melee_id", "deployment_upgrade_id",
  "timed_revival_id", "death_replacement_id",
]);

type Source = { kind: string; skill?: string | null };
const cache = new Map<string, readonly Source[]>();

export function cardSources(card: string, skill?: string | null): readonly Source[] {
  const key = card + "/" + (skill ?? "");
  const known = cache.get(key);
  if (known) return known;
  const sources: Source[] = [];
  const seen = new Set<string>();
  function visit(kind: string, active?: string | null) {
    const id = kind + "/" + (active ?? "");
    if (seen.has(id)) return;
    seen.add(id);
    sources.push({ kind, skill: active });
    function walk(value: unknown) {
      if (!value || typeof value !== "object") return;
      for (const [field, child] of Object.entries(value)) {
        if (field === "active_skills") {
          if (active) walk(child.find((s: { id?: string; name: string }) => (s.id ?? s.name) === active));
        } else if (field === "spawn_plan") {
          for (const member of child.members) visit(member, active);
        } else if (replacements.has(field)) visit(child, active);
        else if (spawns.has(field)) visit(child);
        else walk(child);
      }
    }
    walk(rules[kind as keyof typeof rules]);
  }
  visit(card, skill);
  cache.set(key, sources);
  return sources;
}
