import { AnimationMixer, Quaternion, Vector3 } from "three";
import { voidBirth, voidImpact } from "../bindings/void-spawn.ts";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { attackClipMarker, type ModelProfile } from "../motion/profiles.ts";
import { rigFor } from "../motion/rig.ts";

// Apply to every source (body, skill pack and review library) before merging.
export function normalizeClips(profile: ModelProfile, asset: GLTF) {
  // Skin0 always plays BaseBuffPose with its BUFFBONE mask. Its sole bone
  // stays at the exported bind pose while BodyRoot carries it through each clip.
  if (rigFor(profile.asset).correction === "sword") {
    for (const clip of asset.animations) {
      // The exit holds its final 30 Hz sample for one more frame.
      if (clip.name === "ULT_out") clip.duration = 23 / 30;
      clip.tracks = clip.tracks.filter(
        (track) => !track.name.startsWith("C_Buffbone_Glb_Center_Loc."),
      );
    }
  }
}

export function correctRig(profile: ModelProfile, asset: GLTF) {
  if (rigFor(profile.asset).correction === "staff") {
    // The export kept SKL joint 36 on R_Staff, but its animation channels carry
    // joint 46's local poses. Neither socket has skin weights. Restore the
    // left parent and bind pose so the existing clips animate the named socket.
    const weapon = asset.scene.getObjectByName("Buffbone_Glb_Weapon_1")!;
    const staff = asset.scene.getObjectByName("L_Staff")!;
    staff.add(weapon);
    weapon.position.set(3.5101967, 0, 50.415989);
    weapon.quaternion.set(0, 0.70710677, -0.70710671, 0).normalize();
  }
}

function socketSampler(profile: ModelProfile, asset: GLTF, mixer: AnimationMixer) {
  return (clip: string, socket: string, marker?: number, rotation?: Quaternion) => {
    const bone = asset.scene.getObjectByName(socket);
    const source = asset.animations.find(a => a.name === clip);
    if (!bone || !source || marker === undefined)
      throw Error(`缺少出手挂点、片段或标记 ${profile.asset}/${socket}/${clip}`);
    const action = mixer.clipAction(source);
    action.play();
    action.time = marker;
    mixer.update(0);
    const point = asset.scene.worldToLocal(bone.getWorldPosition(new Vector3()));
    if (rotation) asset.scene.getWorldQuaternion(rotation).invert().multiply(bone.getWorldQuaternion(new Quaternion()));
    mixer.stopAllAction();
    return point;
  };
}

// Skill-only clips live in a separate pack. A projectile can outlive both
// the cast and its owner, including on the first visible frame after a seek.
export function measureVolleySocket(profile: ModelProfile, asset: GLTF, skill: string) {
  const volley = rigFor(profile.asset).volley;
  if (volley?.skill !== skill) return;
  const cast = profile.casts![skill];
  const mixer = new AnimationMixer(asset.scene);
  const point = socketSampler(profile, asset, mixer)(cast.clip, volley.socket, cast.marker);
  mixer.uncacheRoot(asset.scene);
  return point;
}

export function measureReleaseSockets(profile: ModelProfile, asset: GLTF, mixer: AnimationMixer) {
  // Cache the weapon position at each attack marker for snapshots that arrive
  // without the fired event. Sample on the shared source before cloning actors.
  const release = rigFor(profile.asset).release;
  const hands = release === "hands" ? profile.hands : release === "hand" && profile.hand ? [profile.hand] : undefined;
  const sample = socketSampler(profile, asset, mixer);
  if (profile.asset === "void_spawn") {
    const rotation = new Quaternion();
    const point = sample(profile.attacks[0].clip, voidImpact.socket, voidImpact.seconds, rotation);
    const birth = sample(voidBirth.clip, voidBirth.socket, voidBirth.seconds);
    const thorax = sample(voidBirth.clip, "Thorax", 0);
    return { birth, thorax, impact: { point, rotation } };
  }
  if (!hands?.length) return;
  const attacks = profile.attacks.map(({ clip }, i) =>
    sample(clip, hands[i % hands.length], attackClipMarker(profile, clip)));
  // Attack_Beam and Attack1 reference the same ANM but different cast frames.
  // The base rig is enough even when the caster and its skill pack are gone.
  const beam = profile.empoweredAttack;
  return { attacks, beam: beam && sample("Attack1", hands[0], beam.marker) };
}
