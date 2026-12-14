import artScales from "./model-art-scales.json";

// Map11 Skin0 tower fragments already play as NativeBreak1/2/3 on the tower model.
// The CVFX bindings add the corresponding dust and debris sprites.
const structureStages: Readonly<Record<string, readonly string[]>> = {
  tower_break_1: ["turret/break_1"],
  tower_break_2: ["turret/break_2"],
  princess_tower: ["turret/break_3", "turret/explosion"],
  inhibitor: ["inhibitor/explosion"],
  nexus: ["nexus/explosion"],
  gold_ward: ["gold_ward/death"],
  sun_disc: ["sun_disc/death"],
};

const redTowerDeath = ["turret/break_3", "turret/red_explosion"];
const minionBirth = ["minion/blue_birth", "minion/red_birth"];
const blueInhibitorDeath = ["inhibitor/blue_explosion"];
const redNexusDeath = ["nexus/red_explosion"];
export function structureStage(kind: string, team: number) {
  if (kind === "inhibitor" && team === 0) return blueInhibitorDeath;
  if (kind === "nexus" && team === 1) return redNexusDeath;
  return kind === "princess_tower" && team === 1 ? redTowerDeath : structureStages[kind];
}

export function isLaneMinion(kind?: string): kind is Extract<keyof typeof artScales, `${string}_minion`> {
  return !!kind && kind.endsWith("_minion") && Object.hasOwn(artScales, kind);
}

export function structureSystems(kind: string) {
  if (isLaneMinion(kind)) return minionBirth;
  if (kind === "sun_disc")
    return ["sun_disc/spawn", "sun_disc/ready", "sun_disc/cast", ...structureStages.sun_disc];
  if (kind === "princess_tower")
    return [
      "turret/blue_idle",
      "turret/red_idle",
      ...structureStages.tower_break_1,
      ...structureStages.tower_break_2,
      ...structureStages.princess_tower,
      "turret/red_explosion",
    ];
  if (kind === "inhibitor") return [...minionBirth, "inhibitor/blue_activation", "inhibitor/activation", "inhibitor/blue_idle", "inhibitor/idle", ...blueInhibitorDeath, ...structureStages.inhibitor];
  if (kind === "nexus") return [...minionBirth, "nexus/idle", "nexus/red_idle", ...structureStages.nexus, ...redNexusDeath];
  return structureStages[kind] ?? [];
}

// Map11 Characters/Nexus/Animations/Skin0, Death particle events (30 fps).
export const nexusFragmentEvents = [
  [130, "bone_cp2"], [132, "bone_cp15"], [135, "bone_cp8"],
  [138, "bone_cp12"], [147, "bone_cp10"],
] as const;
