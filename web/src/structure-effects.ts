// Map11 Skin0 tower fragments already play as NativeBreak1/2/3 on the tower model.
// The CVFX bindings add the corresponding dust and debris sprites.
const structureStages: Readonly<Record<string, readonly string[]>> = {
  tower_break_1: ["turret/break_1"],
  tower_break_2: ["turret/break_2"],
  princess_tower: ["turret/break_3", "turret/explosion"],
  inhibitor: ["inhibitor/explosion"],
  nexus: ["nexus/explosion"],
  gold_ward: ["gold_ward/death"],
};

const redTowerDeath = ["turret/break_3", "turret/red_explosion"];
export function structureStage(kind: string, team: number) {
  return kind === "princess_tower" && team === 1 ? redTowerDeath : structureStages[kind];
}

export function structureSystems(kind: string) {
  if (kind === "princess_tower")
    return [
      "turret/blue_idle",
      "turret/red_idle",
      ...structureStages.tower_break_1,
      ...structureStages.tower_break_2,
      ...structureStages.princess_tower,
      "turret/red_explosion",
    ];
  if (kind === "nexus") return ["nexus/idle", ...structureStages.nexus];
  return structureStages[kind] ?? [];
}
