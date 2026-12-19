import type { AnimationClip } from "three";
import type { ModelProfile } from "../motion/index";

// Skin0 Hammer weights are 1 on these joints and 0 on the other 65.
// Ranged_Passive uses Blank, so the cannon keeps its body's own transforms.
const hammerJoints = new Set([
  "Weapon_DL_1",
  "Weapon_DL_2",
  "Weapon_DL_3",
  "Weapon_DR_1",
  "Weapon_DR_2",
  "Weapon_DR_3",
  "Weapon_UL_1",
  "Weapon_UL_2",
  "Weapon_UL_3",
  "Weapon_UR_1",
  "Weapon_UR_2",
  "Weapon_UR_3",
  "Weapon_Spike_1",
  "BUFFBONE_GLB_WEAPON_1",
  "BUFFBONE_CSTM_WEAPON_1",
  "BUFFBONE_CSTM_WEAPON_GAP_1",
  "BUFFBONE_CSTM_WEAPON_GAP_2",
  "BUFFBONE_CSTM_WEAPON_GAP_3",
  "BUFFBONE_CSTM_WEAPON_GAP_4",
  "BUFFBONE_CSTM_WEAPON_GAP_5",
  "BUFFBONE_CSTM_WEAPON_GAP_6",
  "BUFFBONE_CSTM_WEAPON_GAP_7",
  "BUFFBONE_CSTM_WEAPON_GAP_8",
  "BUFFBONE_CSTM_WEAPON_GAP_9",
  "BUFFBONE_CSTM_WEAPON_GAP_10",
  "BUFFBONE_CSTM_EXHAUST_1",
  "BUFFBONE_CSTM_EXHAUST_2",
  "BUFFBONE_CSTM_EXHAUST_3",
  "BUFFBONE_CSTM_EXHAUST_4",
  "BUFFBONE_CSTM_EXHAUST_5",
  "BUFFBONE_CSTM_EXHAUST_6",
  "BUFFBONE_CSTM_SHOULDER",
]);

// Both passive clips are single poses. Composing the static weapon channels
// into the default track preserves its duration and leaves the limbs animated.
export function applyHammerPose(clips: AnimationClip[], profile: ModelProfile) {
  const hammer = clips.find((clip) => clip.name === profile.roles?.hammer_pose?.[0]);
  if (!hammer) throw Error("缺少杰斯原皮战锤姿势 Melee_Passive");
  const pose = new Map(
    hammer.tracks
      .filter((track) => hammerJoints.has(track.name.split(".")[0]))
      .map((track) => [track.name, track]),
  );
  const body = new Set([
    profile.idle,
    profile.run,
    ...profile.attacks.map((a) => a.clip),
    ...(profile.roles?.first_strike_attack ?? []),
  ]);
  for (const clip of clips) {
    if (body.has(clip.name))
      clip.tracks = clip.tracks.map((track) => pose.get(track.name) ?? track);
  }
}
