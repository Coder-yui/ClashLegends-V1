// Both attack clips use an additive black quad to carry soundOnCreate.
// The event still starts Wwise audio. Its placeholder has no visible pixels.
export function soldierCastSound(name: string) {
  return name === "sand_soldier/anim_soldier_cast1_sound" || name === "sand_soldier/anim_soldier_cast2_sound";
}
