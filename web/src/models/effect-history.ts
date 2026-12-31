import { axeHeads, axeRotation } from "../effects/bindings/olaf";
// Short-lived samples for the first paint after a seek. Roots came from
// the public frame. Each socket is read after the actor's mixer and roll.
import { Quaternion, Vector3, type Object3D } from "three";
import { ticksPerSecond } from "../battle/time";
import type { Unit } from "../battle/frame";
import type { Instance } from "../effects/scene";
import type { TrailPose } from "../effects/frame";
import { systems } from "../effects/particles/format";
import { clipEmissions, finishingSockets, type ClipEmission, type ClipPose, type WindupHistory } from "../effects/bindings/animation-effects";
import { cleaveHeightBone, skinIdleEffects, strutBones, unitEffectSockets } from "../effects/bindings/units";
import { jinxMinigun, jinxPassive, jinxRocket } from "../effects/bindings/jinx-effects";
import type { ActorModel } from "./actor";

const up = new Vector3(0, 1, 0);
const extraBones: Record<string, string[]> = {
  aurelionsol: ["Star1", "Star2"],
  blitzcrank: [unitEffectSockets["blitzcrank/qcas"]],
  yorick: ["Weapon"],
  jinx: [jinxMinigun.socket, jinxRocket.socket, jinxPassive.socket],
  sun_disc: [unitEffectSockets["sun_disc/cast"]],
  ziggs: ["Bomb"],
  malphite: [""],
  graves: [""],
  gwen: [""],
  tryndamere: [""],
  olaf: ["", "R_weapon", "L_weapon", "R_BUFFBONE_GLB_HAND_LOC", "L_BUFFBONE_GLB_HAND_LOC"],
  olaf_single: ["", "R_weapon", "L_weapon", "R_BUFFBONE_GLB_HAND_LOC", "L_BUFFBONE_GLB_HAND_LOC"],
  ekko: [unitEffectSockets["ekko/r-TimeDevice_Active"], ""],
  voidmite: ["HEAD"],
  hecarim: [""],
  missfortune: ["", ...Object.values(strutBones)],
  samira: [""],
  lulu: [""],
  xin: [""],
  scarecrow: [unitEffectSockets["fiddlesticks/channel"]],
  fiddlesticks: [unitEffectSockets["fiddlesticks/channel"]],
  kayn: [""],
  kayn_assassin: [""],
  kayn_slayer: [""],
};

function sample(node: Object3D, age: number): TrailPose {
  return { age, position: node.getWorldPosition(new Vector3()), orientation: node.getWorldQuaternion(new Quaternion()) };
}

function append(path: TrailPose[], point: TrailPose) {
  if (path.at(-1)?.age === point.age) path.pop();
  path.push(point);
}

const tails = new Map<string, number>();
export function socketTailSeconds(rig: string, deathClip: string) {
  let seconds = tails.get(rig);
  if (seconds === undefined) {
    seconds = Math.max(0, ...finishingSockets(rig, deathClip).map(m => systems[m.system].duration));
    tails.set(rig, seconds);
  }
  return seconds;
}

export class EffectHistory {
  headHits?: Map<number, number>;
  readonly trails = new Map<number, Map<string, TrailPose[]>>();
  readonly clips = new Map<number, Map<string, ClipEmission>>();
  readonly windups: WindupHistory = new Map();

  clear() {
    this.headHits = undefined;
    this.trails.clear();
    this.clips.clear();
  }

  finish(id: number, actor: ActorModel, active?: Iterable<Instance>) {
    if (actor.death === undefined) return;
    const prior = this.clips.get(id);
    const tails = [];
    if (active) for (const item of active) {
      if (item.owner !== id || !item.animation?.finish || !item.animation.bone) continue;
      const node = actor.socket(item.animation.bone);
      if (node) tails.push({ item, node });
    }
    if (!prior && !tails.length) return;
    // Fade from the final authoritative pose, not whichever fraction a
    // particular display happened to paint before removing the rig.
    const last = actor.death + actor.profile.death.ticks - 1;
    actor.sampleDeath(actor.death, last);
    for (const { item, node } of tails) {
      node.getWorldPosition(item.position);
      node.getWorldQuaternion(item.rotation);
    }
    for (const emission of prior?.values() ?? []) {
      const { mark } = emission;
      const node = mark.finish && mark.bone && actor.socket(mark.bone);
      if (node) emission.lastSocket = sample(node, (last - emission.born) / ticksPerSecond);
    }
  }

  capture(actor: ActorModel, u: Unit, at: number, until: number) {
    let trails = this.trails.get(u.id);
    if (!trails) this.trails.set(u.id, trails = new Map());
    const pose = actor.playing();
    const save = (name: string, point: TrailPose) => {
      let path = trails.get(name);
      if (!path) trails.set(name, path = []);
      append(path, point);
    };
    for (let t = at; t < until; t++) {
      const age = (t - (u.deployStart ?? 0)) / ticksPerSecond;
      const bone = (name: string) => {
        const node = name ? actor.socket(name) : actor.root;
        if (!node) return;
        const point = sample(node, age);
        if ((u.kind === "olaf" || u.kind === "olaf_single") && axeHeads[name]) axeRotation(point.orientation);
        // Unbound casts take unit facing. Only the rewind history
        // captures the actual tilted model root.
        if ((!name && u.kind !== "ekko") || (u.kind === "jinx" && name === jinxPassive.socket))
          point.orientation.setFromAxisAngle(up, actor.root.rotation.y - (actor.profile.yaw ?? 0));
        save(name, point);
      };
      for (const { bone: name } of skinIdleEffects(u.kind) ?? []) {
        if (name) bone(name);
        else {
          // Match an unbound idle's world pose, excluding hit roll.
          save("", { age, position: actor.root.position.clone(),
            orientation: new Quaternion().setFromAxisAngle(up, actor.root.rotation.y) });
        }
      }
      for (const name of extraBones[u.kind] ?? []) bone(name);
      if (u.controls.includes("Root")) bone("");
      const head = this.headHits?.get(u.id);
      if (head !== undefined && t >= head && t <= head + 1)
        save("@head", { age, position: actor.bodyPoint("head", new Vector3()), orientation: new Quaternion() });
      if (pose.clip === "Hecarim_Spell1_anm" && pose.time !== undefined && u.attack) {
        const sweep = sample(actor.root, pose.time);
        sweep.position.y = actor.socket(cleaveHeightBone)?.getWorldPosition(new Vector3()).y ?? 42;
        sweep.orientation.setFromAxisAngle(up, actor.root.rotation.y - (actor.profile.yaw ?? 0));
        save("cleave/" + u.attack.start, sweep);
      }
      this.observe(u, pose, t, actor);
    }
  }

  observe(input: Unit, pose: ClipPose, at: number, actor?: ActorModel, loopsOnly = false) {
    for (const emission of clipEmissions(input, pose, at, this.windups) ?? []) {
      const { mark, generation } = emission;
      // A loop needs the real accumulated stride, never clipTime alone.
      if ((loopsOnly && !mark.loop) || (mark.loop && pose.cycle === undefined)) continue;
      let history = this.clips.get(input.id);
      if (!history) this.clips.set(input.id, history = new Map());
      const prior = history.get(generation);
      emission.born = prior?.born ?? emission.born;
      // A clock-only observation between socket samples must not erase
      // the path already accumulated for this generation.
      emission.trail = prior?.trail;
      const node = actor && (mark.bone ? actor.socket(mark.bone) : actor.root);
      if (node && actor) {
        const age = mark.scaleTime ? emission.elapsed : (at - emission.born) / ticksPerSecond;
        emission.trail ??= [];
        const point = sample(node, age);
        // Unsocketed effects take the unit facing, without hit roll or
        // the model's axis correction. Match EffectScene.place.
        if (!mark.bone) point.orientation.setFromAxisAngle(up, actor.root.rotation.y - (actor.profile.yaw ?? 0));
        append(emission.trail, point);
      }
      history.set(generation, emission);
    }
  }
}
