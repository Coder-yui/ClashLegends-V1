import { PhaseClock } from "../motion/phase-clock";
import { ticksPerSecond } from "../battle/time.ts";
import { MotionBlend } from "./blend";
import { stationaryLayers } from "./cue-layers";
import { AnimationAction, AnimationClip, AnimationMixer, Object3D, Vector3 } from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { JinxWeaponPose } from "./jinx-weapon";
import { JaxOrientation } from "./jax-orientation";
import { type Unit } from "../battle/frame";
import { attackClipMarker, clipTime, MotionSequence, blendDecision, walking, type ModelProfile, type Motion } from "../motion/index";

const discBodies = new WeakMap<AnimationClip, AnimationClip>();
export function discBodyClip(idle: AnimationClip, attack: AnimationClip) {
  let body = discBodies.get(idle);
  if (!body) {
    const mask = new Set(attack.tracks.map(track => track.name));
    body = new AnimationClip(idle.name + ":body", idle.duration,
      idle.tracks.filter(track => !mask.has(track.name)));
    discBodies.set(idle, body);
  }
  return body;
}

// Only needed when entering a flight without its launch cue. The attack
// animates the tip, while the idle at release supplies its parent Root.
export function discReleaseSocket(profile: ModelProfile, asset: GLTF, segment: number, elapsed: number) {
  const clips = new Map(asset.animations.map(clip => [clip.name, clip]));
  const sequence = new MotionSequence(profile, name => clips.get(name)!.duration);
  const part = sequence.cycleAt(profile.idleCycle!, elapsed)!;
  const attack = clips.get(profile.attacks[segment % profile.attacks.length].clip)!;
  const body = discBodyClip(clips.get(part.clip)!, attack);
  const mixer = new AnimationMixer(asset.scene);
  mixer.clipAction(attack).play().time = attackClipMarker(profile, attack.name)!;
  mixer.clipAction(body).play().time = part.phase / ticksPerSecond;
  mixer.update(0);
  const bone = asset.scene.getObjectByName(profile.hand!)!;
  const point = asset.scene.worldToLocal(bone.getWorldPosition(new Vector3()));
  mixer.stopAllAction();
  mixer.uncacheRoot(asset.scene);
  return point;
}

interface PoseContext {
  readonly profile: ModelProfile;
  readonly sequence: MotionSequence;
  readonly lastUnit?: Unit;
  readonly death?: number;
  applyClipVisibility(clip: string, seconds: number): void;
}

// A single rig owns one mixer, including outgoing, additive and masked tracks.
export class AnimationPlayer {
  readonly mixer: AnimationMixer;
  readonly actions = new Map<string, AnimationAction>();
  private blendTicks = 2;
  private blendSource = "default";
  private changedJayceWeapon = false;
  private blend = new MotionBlend();
  private poseHeld = false;
  private active?: AnimationAction;
  private key = "";
  private additive?: AnimationAction;
  private underlay?: AnimationAction;
  private discBody?: AnimationAction;
  private weaponPose?: JinxWeaponPose;
  private orientation?: JaxOrientation;
  private transition = 0;
  private loopTime = 0;
  private loopCycle = 0;
  private readonly loop = new PhaseClock({ trackMarkers: true });
  private previousMotion?: Motion;
  private previousTick?: number;

  constructor(private readonly root: Object3D) {
    this.mixer = new AnimationMixer(root);
  }

  get current() { return this.active; }
  get sampledTick() { return this.previousTick; }
  weaponChanged() { this.changedJayceWeapon = true; }

  playing(trace = false) {
    const animation = this.additive ?? this.active;
    const duration = animation?.getClip().duration;
    return {
      motionKey: this.key,
      motionStart: this.previousMotion?.start,
      motion: this.previousMotion,
      clipDuration: duration,
      clip: animation?.getClip().name,
      time: animation?.time,
      cycle: this.loopCycle,
      phaseChanges: this.loop.changesSince(this.loopCycle * (duration ?? 0) * ticksPerSecond),
      ...(trace && { blendSource: this.blendSource, blendTicks: this.blendTicks, weight: this.active?.getEffectiveWeight() }),
      ...(trace && this.underlay && (this.previousMotion?.gait
        ? { gait: this.underlay.getClip().name, gaitTime: this.underlay.time }
        : { body: this.underlay.getClip().name, bodyTime: this.underlay.time })),
      ...(trace && this.weaponPose?.time !== undefined && {
        weapon: this.weaponPose.clip.name, weaponTime: this.weaponPose.time,
      }),
      ...(trace && { outgoing: [...this.blend.outgoing.keys()].map(a => ({
        clip: a.getClip().name, weight: a.getEffectiveWeight(),
      })) }),
    };
  }

  private maskedAction(clip: string, legs: boolean) {
    const name = clip + (legs ? ":legs" : ":upper");
    let action = this.actions.get(name);
    if (!action) {
      const full = this.actions.get(clip)!.getClip();
      const lower = /^(Root|Pelvis|[LR]_(Hip|KneeUpper|KneeLower|Foot|Toe|Buffbone_Glb_Foot_Loc))\./i;
      const tracks = full.tracks.filter(track => lower.test(track.name) === legs);
      action = this.mixer.clipAction(new AnimationClip(name, full.duration, tracks));
      this.actions.set(name, action);
    }
    return action;
  }

  private weight(motion: Motion, tick: number) {
    const duration = Math.min(this.blendTicks, Math.max(0, (motion.release ?? Infinity) - this.transition));
    return this.blend.sample(tick - this.transition, duration);
  }

  // The outgoing sample belongs to the instant of interruption, even if the
  // previous render was several ticks earlier or mid-way through another fade.
  private holdAt(boundary: number) {
    const action = this.active, previous = this.previousMotion;
    if (!action || !previous) return;
    const duration = action.getClip().duration;
    const phase = this.loop.read(boundary) / ticksPerSecond;
    action.time = previous.end !== undefined || previous.playback
      ? clipTime(previous, boundary, duration)
      : duration ? phase % duration : 0;
    const weight = this.weight(previous, boundary);
    action.setEffectiveWeight(weight);
    if (this.underlay) {
      this.underlay.time = phase % this.underlay.getClip().duration;
      this.underlay.setEffectiveWeight(weight);
    }
  }

  sample(motion: Motion, tick: number, freeze: boolean, pose: PoseContext, facing = pose.lastUnit?.facing) {
    this.orientation?.restore();
    // A short idle can fall entirely between two renders (or replay keys).
    // Start its blend at the clip boundary before sampling the ready action.
    const previous = this.previousMotion;
    if (!freeze && !this.poseHeld && previous?.key === "deploy" && previous.playback &&
        previous.end !== undefined && previous.end < (motion.entered ?? motion.start) &&
        (this.previousTick ?? tick) < previous.end && previous.end <= tick) {
      this.samplePose({ clip: pose.profile.idle, key: "idle", start: previous.end }, previous.end, false, pose);
    }
    // A second hit can arrive less than one tick after the hit clip
    // ended. Retain the fractional return to idle even on a silent seek.
    const hit = pose.profile.events?.hit;
    if (!freeze && !this.poseHeld && hit && previous?.clip === hit.clip &&
        previous.key.startsWith("event:") && motion.key.startsWith("event:") &&
        previous.end !== undefined && previous.end < motion.start &&
        (this.previousTick ?? tick) < previous.end) {
      this.samplePose({ clip: pose.profile.idle, key: "idle",
        start: pose.lastUnit?.since ?? previous.end, entered: previous.end,
        transitionBlend: hit.outBlend }, previous.end, false, pose);
    }
    this.samplePose(motion, tick, freeze, pose);
    if (pose.profile.asset === "jax" && facing) {
      this.orientation ??= new JaxOrientation(this.root.getObjectByName("Root")!);
      this.orientation.apply(motion, tick, facing);
    }
  }

  private samplePose(motion: Motion, tick: number, freeze: boolean, pose: PoseContext) {
    const resumed = this.poseHeld && !freeze;
    this.poseHeld = freeze;
    if (freeze && this.active && this.previousTick === tick) return;
    if (motion.clip === pose.profile.additive) {
      const layer = this.actions.get(motion.clip)!;
      if (layer !== this.additive) {
        this.additive = layer.reset().play();
        layer.paused = true;
      }
      layer.time = clipTime(motion, tick, layer.getClip().duration);
      motion = {
        clip: pose.profile.idle,
        key: "idle",
        start: pose.lastUnit?.since ?? tick,
      };
    } else if (this.additive) {
      this.additive.stop();
      this.additive = undefined;
    }
    if (!this.actions.has(motion.clip)) {
      const moving = pose.lastUnit && walking(pose.lastUnit);
      motion = {
        clip: moving ? pose.profile.run : pose.profile.idle,
        key: moving ? "run" : "idle",
        start: pose.lastUnit?.since ?? tick,
      };
    }
    const gait = motion.gait && this.actions.has(motion.gait)
      ? this.maskedAction(motion.gait, true) : undefined;
    const full = this.actions.get(motion.clip)!;
    const layers = stationaryLayers(pose.profile.asset, full.getClip(), this.actions.get(pose.profile.idle)?.getClip());
    if (layers && layers.cue !== full.getClip()) {
      this.actions.set(motion.clip, this.mixer.clipAction(layers.cue));
      this.actions.set(layers.body.name, this.mixer.clipAction(layers.body));
    }
    const action = gait ? this.maskedAction(motion.clip, false) : this.actions.get(motion.clip)!;
    const underlay = layers ? this.actions.get(layers.body.name) : gait;
    const duration = action.getClip().duration;
    // Release events sample the motion before the sequence derives the end
    // from clip length. A swing with an explicit clock is already a one-shot.
    const looping = motion.end === undefined && !motion.playback;
    const sameTick = this.previousTick === tick;
    // A held loop resumes from its captured pose. One-shots still sample the
    // host's current phase, including protected casts that continued under CC.
    const last = this.previousTick;
    if (resumed) {
      const held = Math.max(0, Math.floor(tick) - (last ?? tick) - 1);
      this.transition += held;
      this.loop.shift(held, last);
    }
    this.previousTick = tick;

    const swap = pose.lastUnit?.visual?.weaponSwapStart;
    const weaponTime = swap !== undefined && pose.death === undefined &&
      tick >= swap && tick < swap + ticksPerSecond ? (tick - swap) / ticksPerSecond : undefined;
    const weaponClip = weaponTime === undefined ? undefined :
      this.actions.get(pose.profile.roles?.weapon_swap?.[0] ?? "")?.getClip();
    // A release event can arrive after interpolation has passed its tick.
    // Resample that exact pose before reading the muzzle's world transform.
    if (
      sameTick &&
      this.active === action &&
      motion.key === this.key &&
      this.weaponPose?.time === weaponTime &&
      (!weaponClip || weaponClip === this.weaponPose?.clip) &&
      (looping || action.time === clipTime(motion, tick, duration))
    )
      return;
    this.weaponPose?.restore();
    const changed = motion.key !== this.key || this.active !== action;
    if (changed) {
      const landing = pose.lastUnit?.visual?.swordLanding;
      const firstGroundPose = pose.profile.asset === "aatrox" && landing &&
        (!this.active || this.active.getClip().name.startsWith("ULT_out")) &&
        tick >= landing && tick < landing + 2;
      const start = motion.entered ?? motion.start;
      const boundary = firstGroundPose ? landing : Math.min(tick,
        last !== undefined && start < last && last < tick ? Math.max(last, Math.floor(tick)) : start);
      if (!firstGroundPose && (last === undefined || boundary >= last)) this.holdAt(boundary);
      if (firstGroundPose) {
        // Finish the exit exactly at the boundary, even on a sparse frame or seek.
        const exit = this.actions.get("ULT_out");
        if (exit) {
          exit.reset().setEffectiveWeight(1).play();
          exit.paused = true;
          exit.time = exit.getClip().duration - 1e-6;
          this.active = exit;
        }
      }
      this.blend.begin(this.active, this.underlay, action, underlay);
      const decision = this.changedJayceWeapon ? { ticks: 0, source: "weapon" }
        : blendDecision(pose.profile, this.active?.getClip().name, motion);
      this.blendTicks = decision.ticks;
      this.blendSource = decision.source;
      this.transition = boundary;
      // Carry the normalized stride into the other weapon's run cycle and
      // back out of the masked swap without replaying either run entrance.
      const oldRun = this.previousMotion?.gait ? this.underlay : this.key === "run" ? this.active : undefined;
      const nextRun = gait ?? (motion.key === "run" ? action : undefined);
      const rate = motion.rate ?? 1;
      if (oldRun && nextRun && (gait || this.previousMotion?.gait || this.changedJayceWeapon)) {
        const stride = oldRun.time / oldRun.getClip().duration;
        this.loop.reset(boundary, rate, stride * nextRun.getClip().duration * ticksPerSecond);
      } else {
        this.loop.reset(underlay ? pose.lastUnit?.since ?? motion.start : motion.start, rate);
      }
      this.changedJayceWeapon = false;
      this.underlay = underlay;
      if (underlay) {
        underlay.reset().play();
        underlay.paused = true;
      }
      this.key = motion.key;
      this.active = action;
      action.reset().play();
      action.paused = true;
    }
    if (motion.cyclePhase !== undefined)
      this.loop.reset(tick, motion.rate ?? 1, motion.cyclePhase);
    this.loopTime = this.loop.sample(tick, motion.rate ?? 1, motion.rateSince) / ticksPerSecond;
    this.previousMotion = motion;
    // Float32 GLB durations can put a whole loop a fraction of a
    // microsecond late. Use one boundary for the pose and its events.
    this.loopCycle = looping && duration > 0 ? Math.floor((this.loopTime + 1e-6) / duration) : 0;
    action.time = looping
      ? duration > 0 ? Math.max(0, this.loopTime - this.loopCycle * duration) : 0
      : clipTime(motion, tick, duration);
    // A new attack must have full weight by the contact frame, even at high attack speed.
    action.setEffectiveWeight(this.weight(motion, tick));
    if (underlay) {
      underlay.time = this.loopTime % underlay.getClip().duration;
      underlay.setEffectiveWeight(action.getEffectiveWeight());
    }
    if (pose.profile.asset === "sun_disc") {
      const part = pose.profile.attacks.some(a => a.clip === motion.clip)
        ? pose.sequence.cycleAt(pose.profile.idleCycle!, tick - (pose.lastUnit?.readyTick ?? 0))
        : undefined;
      const body = part && this.mixer.clipAction(discBodyClip(
        this.actions.get(part.clip)!.getClip(), action.getClip()));
      if (body !== this.discBody) {
        this.discBody?.stop();
        this.discBody = body?.play();
      }
      if (body && part) {
        body.paused = true;
        body.time = part.phase / ticksPerSecond;
      }
    }
    this.mixer.update(0);
    if (weaponClip && weaponTime !== undefined) {
      if (this.weaponPose?.clip !== weaponClip)
        this.weaponPose = new JinxWeaponPose(weaponClip, this.root);
      this.weaponPose.sample(weaponTime);
    }
    pose.applyClipVisibility(motion.clip, action.time);
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.actions.clear();
  }
}
