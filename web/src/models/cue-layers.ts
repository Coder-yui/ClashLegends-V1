import { AnimationClip } from "three";

// Skin0 MaskData in SKL joint order. Only these three stationary clips
// still contain all channels. ReloadMove and Samira's sheath transitions
// already include their weighted base poses in the published animations.
const cues: Record<string, { clip: string; includeListed: boolean; joints: Set<string> }> = {
  graves: { // Upper
    clip: "graves_reload_anm", includeListed: false,
    joints: new Set([
      "root", "hip", "l_thigh", "l_knee", "l_foot", "l_toe", "l_tip", "r_thigh", "r_knee", "r_foot",
      "r_toe", "r_tip", "card", "C_BUFFBONE_GLB_CENTER_LOC", "C_BUFFBONE_GLB_OVERHEAD_LOC",
      "L_BUFFBONE_GLB_FOOT_LOC", "R_BUFFBONE_GLB_FOOT_LOC", "BUFFBONE_GLB_GROUND_LOC",
      "BUFFBONE_GLB_CHANNEL_LOC", "C_BUFFBONE_GLB_LAYOUT_LOC", "Snap_Weapon2World",
    ]),
  },
  sion: { // 0x445d2f1c
    clip: "Spell2_B", includeListed: false,
    joints: new Set([
      "Root", "Pelvis", "R_Hip", "R_KneeUpper", "R_KneeLower", "R_Foot", "R_Toe", "Cloth_Back",
      "L_Hip", "L_KneeUpper", "L_KneeLower", "L_Foot", "L_Buffbone_Glb_Foot_Loc",
      "Buffbone_Glb_Ground_Loc", "C_Buffbone_Glb_Overhead_Loc", "R_Buffbone_Glb_Foot_Loc",
      "C_Buffbone_Glb_Layout_Loc", "C_Buffbone_Glb_Center_Loc", "Buffbone_Glb_Channel_Loc",
      "Snap_Weapon2World", "Belt_Front", "Cloth_Front1", "Cloth_Front2", "Cloth_Back1", "L_Foot_Tip",
    ]),
  },
  sivir: { // 0x290e88cf
    clip: "Spell1_Catch", includeListed: true,
    joints: new Set([
      "C_Buffbone_Glb_Head_Loc", "L_Clavicle", "L_Shoulder", "L_ElbowUpper", "L_ElbowLower",
      "L_Hand", "L_Thumb1", "L_Thumb2", "L_Index1", "L_Index2", "L_Middle1", "L_Middle2", "L_Ring1",
      "L_Ring2", "L_Pinky1", "Cloth_Back1",
    ]),
  },
};

type Layers = { cue: AnimationClip; body: AnimationClip };
const layers = new WeakMap<AnimationClip, Layers>();

// The source name and duration still drive graph edges, events and
// inspection. Idle supplies only the missing joints, on its own clock.
export function stationaryLayers(asset: string, clip: AnimationClip, idle: AnimationClip | undefined) {
  const mask = cues[asset];
  if (!mask || mask.clip !== clip.name || !idle) return;
  let pair = layers.get(clip);
  if (!pair) {
    const selected = (name: string) => mask.joints.has(name.split(".")[0]) === mask.includeListed;
    const cue = new AnimationClip(clip.name, clip.duration, clip.tracks.filter(t => selected(t.name)));
    const body = new AnimationClip(idle.name + ":body", idle.duration, idle.tracks.filter(t => !selected(t.name)));
    pair = { cue, body };
    layers.set(clip, pair);
    layers.set(cue, pair);
  }
  return pair;
}
