import { AnimationClip, Object3D, Quaternion, Vector3 } from "three";

// Skin0 animation graph's Minigun MaskData, aligned to the 88 entries of
// jinx.skl in file order. These thirteen joints have weight 1, all others 0.
const minigunMask = new Set([
  "Minigun_Space", "Minigun_Barrel1", "Minigun_Tank",
  "Minigun_Handle_Front", "Minigun_Handle_Back", "Minigun_Ammo_Drum",
  "Minigun_Strap_Back", "Minigun_Strap_Front", "Cstm_Buffbone_Minigun",
  "Buffbone_Glb_Weapon_1", "Minigun_Barrel2", "Minigun_Barrel3",
  "Buffbone_Glb_Channel_Loc",
]);

// Native tracks are absolute local transforms. Sample them after the body
// mixer so an attack can aim the arm while the barrels finish extending.
export class JinxWeaponPose {
  private channels: { restore(): void; sample(time: number, weight: number): void }[] = [];
  time?: number;

  constructor(readonly clip: AnimationClip, root: Object3D) {
    for (const track of clip.tracks) {
      const [name, property] = track.name.split(".");
      if (!minigunMask.has(name)) continue;
      const bone = root.getObjectByName(name);
      if (!bone) continue;
      const curve = track.InterpolantFactoryMethodLinear();
      if (property === "quaternion") {
        const base = new Quaternion(), pose = new Quaternion();
        this.channels.push({
          restore: () => { bone.quaternion.copy(base); },
          sample: (time, weight) => {
            base.copy(bone.quaternion);
            bone.quaternion.slerp(pose.fromArray(curve.evaluate(time)), weight);
          },
        });
      } else if (property === "position" || property === "scale") {
        const target = bone[property], base = new Vector3(), pose = new Vector3();
        this.channels.push({
          restore: () => { target.copy(base); },
          sample: (time, weight) => {
            base.copy(target);
            target.lerp(pose.fromArray(curve.evaluate(time)), weight);
          },
        });
      }
    }
  }

  restore() {
    if (this.time === undefined) return;
    // Three skips writing unchanged properties. Restore the underlying body
    // pose even when the next mixer sample keeps exactly the same value.
    for (const channel of this.channels) channel.restore();
    this.time = undefined;
  }

  sample(time: number) {
    this.time = time;
    // The stowed gun has slightly different dimensions in run and attack.
    // Hand the joints back to whichever body action is playing over two ticks.
    const weight = Math.min(1, Math.max(0, (1 - time) * 10));
    for (const channel of this.channels) channel.sample(time, weight);
  }
}
