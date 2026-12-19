import rules from "../../../../content/battle_rules.json" with { type: "json" };
import { ticksAt } from "../../battle/time";
import type { Frame, Unit } from "../../battle/frame";
import { sourceSize } from "../size/spell-references";
import type { EffectScene } from "../scene";

export const towerDisableSystem = "medium_lightning/disabled";
export const towerDisableSeconds = rules.medium_lightning.stun_duration;
export const towerHitSystems = ["medium_lightning/tower_hit", "medium_lightning/tower_crack"];

// Rebuild the sustained overlay on seek. Only a new impact creates the other two layers.
export function placeTowerDisable(
  scene: EffectScene, frame: Frame, tower: Unit, team: number, start: number, phase: "impact" | "restore",
) {
  function place(name: string) {
    const overlay = scene.place(
      "disabled/" + tower.id + "/" + name, name, start,
      tower.radius / sourceSize.skySplitter.value, tower, scene.facing(team), frame,
    );
    if (!overlay) return;
    overlay.owner = tower.id;
    if (name !== towerDisableSystem) overlay.hitReceiver = tower.id;
    overlay.stop = start + ticksAt(towerDisableSeconds) + 6;
  }
  place(towerDisableSystem);
  if (phase === "impact") towerHitSystems.forEach(place);
}
