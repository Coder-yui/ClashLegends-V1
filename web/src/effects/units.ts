import { axeHeads, bindAxeGlow } from "./bindings/olaf";
import { clawBones, frenzyClaws, nestTeamGlow } from "../bindings/reksai";
import { tombstoneBirth, tombstoneGather, wallGlow, wallGroundAge } from "../bindings/tombstone";
import { pillarFieldRadius } from "../bindings/pillar-of-ice";
import { StandardAura } from "./special/standard-aura";
import { standardFlagScale, standardLanding, standardTeamGlow } from "../bindings/demacian-standard";
import { placeTap } from "./bindings/pantheon";
import { fitTentacleArea, tentacleAmbient, tentacleEnemy } from "./bindings/tentacle";
import { viewTeam } from "../battle/projection";
import { discShieldRate, discSpawnSeconds } from "../bindings/sun-disc";
import { estimatedBodyHeight, groundElevation } from "../geometry/model-height";
import artScales from "../model-art-scales.json" with { type: "json" };
import { aatroxSwingEvents } from "./bindings/unit-presentation";
import { tibbersHit } from "./bindings/attack-impact";
import { visibleSkill } from "../bindings/loadout";
import battleRules from "../../../content/battle_rules.json" with { type: "json" };
import { effectBody, particleDimensions, worldPerParticleUnit, type EffectBody } from "./size/dimensions";
import { profileFor, windupProgress } from "../motion/index";
import { voidBirth, voidBirthGrowth, voidSplatOffsets } from "../bindings/void-spawn";
import { effectPhase, fixedEffectScale, gnarMiniScale, gnarMegaScale, ruleEffectScale, nativeAreaRadius, voidfishBirth, haymakerNearEdge, haymakerScale } from "./size/calibration";
import { Quaternion, Vector3, type Object3D } from "three";
import { restorationDuration } from "./special/restoration-heal";
import { impactSeconds, VoidRegeneration } from "./special/void-regeneration";
import { RewindHistory } from "./special/rewind-history";
import { controlRow, rewindChargeTicks, rewindHidesBody } from "../battle/status-effects";
import type { Frame, Unit } from "../battle/frame";
import { clipEmissions, clipTrail, socketHistorySystems } from "./bindings/animation-effects";
import { drawDeaths } from "./special/death-clip";
import { jinxParticleScale, jinxPassive } from "./bindings/jinx-effects";
import {
  baronMount,
  siegeCharge,
  cleaveHeightBone, unitEffectSockets,
  ambientEffects,
  deploymentEffects,
  bearFireBones,
  jayceEffectSockets,
  strutBones,
  channelSystems,
  channelSockets,
  skillEffects,
  controlEffects,
  buffEffects,
  cardAttachments,
  castBindings,
  skinIdleEffects,
} from "./bindings/units";
import { systems } from "./particles/index";
import { ticksPerSecond } from "../battle/time";
import { socketPath, type EffectFrame } from "./frame";
import { EffectScene, type Instance, up, voidfishBirthStart } from "./scene";

const { jayce: jayceRules, jinx: jinxRules } = battleRules;

const jayceSkillTicks = jayceRules.active_skills[0].duration * ticksPerSecond;
function rewind(scene: EffectScene,
  u: Unit,
  frame: Frame,
  tick: number,
  root: Object3D,
  body: EffectBody | undefined,
  paths: EffectFrame["idleTrails"],
  socket?: (id: number, name: string) => Object3D | undefined,
) {
  const casting =
    u.skill === "ekko.chronobreak" &&
    tick >= u.castStart &&
    tick < u.impactTick;
  if (!casting && !u.visual?.rewindReady) return;
  let history = scene.histories.get(u.id);
  if (!history || history.model !== root) {
    history?.dispose();
    history = new RewindHistory(root);
    scene.histories.set(u.id, history);
  }
  history.capture(Math.floor(tick), body);
  const add = (name: string, start: number, scale = artScales.ekko * 40) =>
    scene.place(
      "rewind/" + u.id + "/" + name,
      "ekko/" + name,
      start,
      scale,
      u,
      u.facing,
      frame,
      0,
      true,
      true,
    );
  const source = (
    name: string,
    at: number,
    born: number,
    scale = artScales.ekko * 40,
    ghost = false,
  ) => {
    const p = ghost ? history.pose(at) : history.at(at);
    const item = add(name, born, scale);
    if (item && p) {
      item.position.copy(p.position);
      item.rotation.copy(p.rotation);
      item.liveSize = false;
      if (item.sizeBody !== p.body) {
        item.sizeBody = p.body;
        item.dimensions = undefined;
      }
      if (at < p.tick && ghost && u.visual?.rewindPosition) {
        const pos = u.visual.rewindPosition,
          sign = scene.seat ? -1 : 1;
        item.position.set(
          sign * (pos.x - frame.map.width / 2),
          p.position.y,
          sign * (pos.y - frame.map.height / 2),
        );
        history.anchor(item.position);
      }
      if (ghost) item.ghostSkin = history.skin;
      if (name.startsWith("r-RewindIndicator"))
        item.trailStart = paths?.get(u.id)?.get("");
    }
  };
  const deployed = u.deployStart ?? 0,
    enemy = u.team !== scene.seat;
  const device = add("r-TimeDevice_Active", deployed);
  if (device) {
    const bone = unitEffectSockets["ekko/r-TimeDevice_Active"];
    const back = socket?.(u.id, bone);
    back?.getWorldPosition(device.position);
    back?.getWorldQuaternion(device.rotation);
    device.trailStart = paths?.get(u.id)?.get(bone);
  }
  if (!casting) {
    source(
      enemy ? "r-TrailEnd_Red" : "r-TrailEnd",
      tick - 80,
      deployed,
      artScales.ekko * 40,
      true,
    );
    source(
      enemy ? "r-RewindIndicator_Red" : "r-RewindIndicator",
      tick,
      deployed,
    );
  } else if (rewindHidesBody(u, tick)) {
    const vanish = u.castStart + rewindChargeTicks;
    source("vanish", u.castStart, vanish);
    source("end", u.castStart - 80, vanish, 140 / 375, true);
    for (let i = 0; i < 6; i++) {
      const born = vanish + (10 * i) / 6;
      if (tick >= born)
        source(
          "r-RewindPose" + (i + 1),
          u.castStart - (80 * (i + 1)) / 6,
          born,
          0.538,
        );
    }
  }
}
function jinxStreaks(scene: EffectScene, input: EffectFrame, u: Unit, active?: [number, number]) {
  const { frame, tick } = input;
  const path = frame.presentation.motion?.[u.id]?.streaks;
  const last = path?.points.at(-1);
  if (!active && (!last || tick <= last[0])) return;
  const start = active?.[0] ?? path?.start;
  if (start === undefined || tick < start) return;
  const from = active ? Math.max(start, u.visual?.stasisExit ?? 0) : path!.from;
  const key = "unit/" + u.id + "/" + jinxPassive.streaks + "/" + from;
  // A live emitter already owns the correct cutoff and final pose.
  if (!active && scene.instances.has(key)) return;
  const item = scene.place(key, jinxPassive.streaks, start, jinxParticleScale,
    u, u.facing, frame, 0, true, true);
  if (!item) return;
  item.owner = u.id;
  item.emissionFrom = (from - start) / ticksPerSecond;
  input.pointAt(u, "modelBase", item.position);
  if (!item.actor && path?.from === from) {
    const sign = scene.seat ? -1 : 1;
    item.trailStart = path.points.map(([at, p, facing]) => ({
      age: (at - start) / ticksPerSecond,
      position: new Vector3(sign * (p.x - frame.map.width / 2), item.position.y, sign * (p.y - frame.map.height / 2)),
      orientation: new Quaternion().setFromAxisAngle(up, Math.atan2(sign * facing.x, sign * facing.y)),
    }));
    const end = item.trailStart.at(-1);
    if (!active && end && last) {
      item.position.copy(end.position);
      item.rotation.copy(end.orientation);
      item.cutoff = (last[0] + 1 - start) / ticksPerSecond;
      item.seen = false;
    }
  }
}

function jinxHasteFlashes(scene: EffectScene, u: Unit, frame: Frame, tick: number, excited: [number, number], center: Object3D, trails: EffectFrame["idleTrails"]) {
  const latest = Math.max(excited[0], excited[1] - Math.round(jinxRules.structure_haste_duration * ticksPerSecond));
  const lifetime = systems[jinxPassive.burst].duration * ticksPerSecond;
  const exit = u.visual?.stasisExit ?? -1;
  if (latest < exit || tick > latest + lifetime) return;

  const flash = (start: number, key: string) => {
    const effect = scene.place(key, jinxPassive.burst, start, jinxParticleScale, u, u.facing, frame, 0, true, true);
    if (effect) {
      center.getWorldPosition(effect.position);
      effect.trailStart = socketPath(trails?.get(u.id)?.get(jinxPassive.socket), u, start);
    }
  };
  let sawLatest = false;
  for (const cue of frame.cues ?? []) {
    if (cue.tick < exit || cue.tick < excited[0] || cue.tick > tick || tick - cue.tick > lifetime || (cue.fact.kind !== "actionPhase" && cue.fact.kind !== "sound")) continue;
    const grant = cue.fact.data as { phase: string; source: { owner: number } };
    if (grant.phase !== "structure_haste:start" || grant.source.owner !== u.id) continue;
    flash(cue.tick, "jinx-haste/" + u.id + "/" + cue.tick);
    if (cue.tick === latest) sawLatest = true;
  }
  // Reconstruct the latest flash if a baseline snapshot arrived without its grant event.
  if (!sawLatest && tick >= latest) flash(latest, "jinx-haste/" + u.id + "/" + latest);
}

const pillarMesh = new Set(["ice_pillar"]);

// W_Tar emits along local +Z from the receiver back to the caster's Chest.
// Already detached sparks need the endpoints at birth, not the live axis.
function aimDrainContact(
  scene: EffectScene, input: EffectFrame, caster: number, target: Unit, chest: Vector3, hit: Instance,
) {
  if (chest.distanceToSquared(hit.position) > 1e-10)
    hit.rotation.setFromRotationMatrix(scene.aim.lookAt(chest, hit.position, up));

  const { frame } = input;
  const chests = input.drainChests?.get(caster);
  if (!hit.actor) hit.trailStart = undefined;
  const history = !hit.actor && frame.presentation?.motion?.[target.id]?.drain;
  // Towers have no unit motion track, but can still drain along an
  // animated caster axis. Their public position never changes.
  const fixed = !hit.actor && (target.kind === "princess_tower" || target.kind === "nexus");
  const atStep = target.stepOrigin ?? (chests?.has(frame.tick) ? target : undefined);
  if (!history && !atStep && !fixed) return;

  const sign = scene.seat ? -1 : 1;
  const seed = (at: number, p: { x: number; y: number }) => {
    const position = new Vector3(
      sign * (p.x - frame.map.width / 2), hit.position.y, sign * (p.y - frame.map.height / 2),
    );
    const source = chests?.get(at) ?? chest;
    const orientation = hit.rotation.clone();
    if (source.distanceToSquared(position) > 1e-10)
      orientation.setFromRotationMatrix(scene.aim.lookAt(source, position, up));
    (hit.trailStart ??= []).push({ age: (at - hit.start) / ticksPerSecond, position, orientation });
  };
  if (history) for (const [at, p] of history) if (at >= hit.start && at < frame.tick) seed(at, p);
  if (fixed && chests && !history)
    for (const at of chests.keys()) if (at >= hit.start && at < frame.tick) seed(at, target);
  if (atStep) seed(frame.tick, atStep);
}

export function updateUnits(scene: EffectScene, input: EffectFrame) {
  const { frame, tick, units, unitBodies, anchor, socket, model, playing, pointAt, controlsOnly } = input;
  drawDeaths(scene, input);
  // P_Enemy has zero linger. The base's last particles fade over the
  // retracting pose while the avatar still follows the animated mesh.
  if (!controlsOnly && input.tentacles) for (const { unit, death, ticks } of input.tentacles) {
    const start = unit.deployStart ?? 0;
    for (const name of tentacleAmbient(viewTeam(unit.team, scene.seat))) {
      if (name === tentacleEnemy && death !== undefined && tick > death) continue;
      const entry = scene.place("unit/" + unit.id + "/" + name, name, start, 0.4,
        unit, unit.facing, frame, anchor(unit.id)?.y ?? 0, true);
      if (!entry) continue;
      entry.owner = unit.id;
      if (name === "soul_tentacle/base_active" && death !== undefined) {
        entry.cutoff = (death - start) / ticksPerSecond;
        entry.sampleAge = entry.cutoff + 3 * (tick - death) / ticks;
        entry.lingerAtRest = true;
      }
    }
  }
  // The pillar is itself a PlagueBlock emitter. Continue the deploy instance
  // through the sinking pose, including on a replay restored without a death cue.
  if (!controlsOnly && input.pillars) for (const { unit, death, useModel } of input.pillars) {
    const name = "pillar_of_ice/pillar";
    const body = scene.place("unit/" + unit.id + "/" + name, name, unit.deployStart ?? 0,
      fixedEffectScale[name], unit, unit.facing, frame, anchor(unit.id)?.y ?? 0, true, true);
    if (body) {
      body.owner = unit.id;
      body.fieldRadius = pillarFieldRadius(unit, death ?? tick);
      body.deathAge = death === undefined ? undefined : (tick - death) / ticksPerSecond;
      // The GLB carries the hit flash and control materials on those frames.
      body.mutedLayers = useModel ? pillarMesh : undefined;
    }
  }
  if (!controlsOnly && input.standards) for (const u of input.standards) {
    const root = socket?.(u.id, "root");
    if (!root) continue;
    const name = "demacian_standard/flag";
    const start = standardLanding(u);
    // CameraTrail is the cloth itself. Sample in pole space so a seek or a
    // loop wrap can rebuild the entire ribbon without a history of world poses.
    const flag = scene.place("unit/" + u.id + "/" + name + "/root", name, start,
      standardFlagScale, u, u.facing, frame, 0, true, false);
    if (flag) {
      flag.owner = u.id;
      root.getWorldPosition(flag.position);
      root.getWorldQuaternion(flag.rotation);
      const frozen = units.get(u.id)?.frozenPose?.tick;
      flag.sampleAge = frozen == null ? undefined :
        effectPhase(name, Math.max(0, frozen - start) / ticksPerSecond, systems[name].duration);
    }
  }
  for (const aura of scene.standardAuras.values()) aura.root.visible = false;
  for (const { lights } of scene.regeneration.values()) lights.root.visible = false;
  for (const [id, h] of scene.histories)
    if (!units.has(id)) {
      h.dispose();
      scene.histories.delete(id);
    }
  for (const u of frame.units) {
    const side = viewTeam(u.team, scene.seat);
    const healStart = u.visual?.healPulseStart;
    if (!controlsOnly && healStart !== undefined && tick >= healStart && tick < healStart + restorationDuration * ticksPerSecond)
      scene.startHealing(u.id, healStart);
    const existed = scene.lastUnits.get(u.id);
    const change = u.hidden ? u.visual?.stealthStart : u.visual?.stealthEnd;
    if (
      !controlsOnly && !u.controls.includes("Stasis") && u.kind === "twitch" &&
      (existed ? !!u.hidden !== !!existed.hidden :
        change !== undefined || (u.hidden && tick <= (u.deployStart ?? 0) + 1))
    ) {
      const name = u.hidden ? "twitch/stealth_enter" : "twitch/stealth_exit";
      const [origin, facing] = u.visual?.stealthPose ?? [u, u.facing];
      const transition = scene.place("stealth/" + u.id, name, change ?? Math.floor(tick), 0.4, origin, facing, frame);
      if (transition) transition.owner = transition.sizeOwner = u.id;
    }
    if (
      !existed ||
      existed.kind !== u.kind ||
      visibleSkill(existed) !== visibleSkill(u)
    ) {
      if (!controlsOnly) scene.warmUnit(u.kind, visibleSkill(u));
      else if (u.kind === "demacian_standard") scene.warm(standardTeamGlow[side]);
    }
    const paths = input.idleTrails?.get(u.id);
    const attach = (
      name: string,
      start: number,
      scale = 0.4,
      loop = true,
      height = 0,
      bone?: string,
      generation = "",
    ) => {
      bone ??= unitEffectSockets[name];
      const node = bone ? socket?.(u.id, bone) : undefined;
      if (bone && !node) return;
      const entry = scene.place(
        "unit/" + u.id + "/" + name + (bone ? "/" + bone : "") + generation,
        name,
        start,
        scale,
        u,
        u.facing,
        frame,
        height + (anchor(u.id)?.y ?? 0),
        loop,
        true,
      );
      if (entry) {
        entry.owner = u.id;
        if ((!entry.actor || socketHistorySystems.has(name)) && paths && !generation) {
          entry.trailStart = socketPath(paths.get(bone ?? ""), u, start);
        }
        entry.attachment = cardAttachments[u.kind]?.[name];
        if (!loop) entry.actionOwner = u.id;
        entry.liveSize = true;
        if (node) {
          node.getWorldPosition(entry.position);
          // World-aligned attachments take the socket position, never the pose's tilt.
          if (name === "thorn_spitter/buff" || name === "voidfish_ranged/regeneration" || name === "fiddlesticks/awaken")
            entry.rotation.setFromAxisAngle(up, scene.seat ? Math.PI : 0);
          else {
            node.getWorldQuaternion(entry.rotation);
            // Scaled joints can leave a non-unit quaternion. Match the
            // normalized entrance path and the mounted effect preview.
            if (name === "fiddlesticks/eye_flash" || name === "fiddlesticks/respawn_soul")
              entry.rotation.normalize();
          }
        }
      }
      return entry;
    };
    const granted = (card: string, name: string, start: number, scale = 0.4) => {
      const entry = attach(name, start, scale);
      if (entry) entry.attachment = cardAttachments[card]?.[name];
      return entry;
    };
    const since = (name: string, bone = unitEffectSockets[name]) =>
      scene.instances.get(
        "unit/" + u.id + "/" + name + (bone ? "/" + bone : ""),
      )?.start ?? Math.floor(tick);
    const stasis = u.controls.includes("Stasis");
    for (const control of stasis ? ["Stasis"] : u.controls) {
      const sys = controlEffects[control];
      if (!sys) continue;
      const start = u.visual?.controlStarts?.[control];
      if (control === "Silence" && rewindHidesBody(u, tick)) continue;
      const mark = attach(sys, start ?? since(sys), 0.25);
      if (control === "Silence" && mark) {
        // The bar's projected head already includes elevation and model growth.
        const p = frame.map.projection;
        const head = input.bars.get(u.id) ?? u.radius;
        const row = controlRow(u);
        mark.position.x += row.silenceX;
        mark.position.y = (head * p + row.lift) / Math.sqrt(1 - p * p);
      }
    }
    // The mist stays at its cast position for the lifetime of the area.
    if (!controlsOnly && u.visual?.sanctuary) {
      const [center, radius, until] = u.visual.sanctuary;
      scene.place("mist/" + u.id, "gwen_tristana/mist", until - 80,
        radius / nativeAreaRadius.gwenMist, center, scene.facing(u.team), frame, 0, true);
    }
    if (u.kind === "jinx" && !controlsOnly) {
      const haste = u.visual?.structureHaste;
      jinxStreaks(scene, input, u, !stasis && haste && tick < haste[1] ? haste : undefined);
    }
    if (stasis) continue;
    // Keep the unit's own team marker when decorative particles are off.
    const deployedAt = u.deployStart ?? 0;
    if (u.hp > 0 && tick >= deployedAt) {
      if (!controlsOnly && u.kind === "anivia_egg" && u.visual?.revivalUntil !== undefined) {
        const timer = scene.place("egg/" + u.id, "anivia/egg_timer", deployedAt,
          worldPerParticleUnit, u, u.facing, frame, 0, true);
        if (timer) timer.sampleAge = (tick - deployedAt) * systems[timer.name].duration /
          Math.max(1, u.visual.revivalUntil - deployedAt);
      } else if (u.kind === "demacian_standard") {
        const land = standardLanding(u);
        const name = standardTeamGlow[side];
        if (tick >= land) scene.place("unit/" + u.id + "/" + name, name, land, standardFlagScale, u, u.facing, frame, 0, true);
      } else if (u.kind === "tombstone") {
        const name = tombstoneBirth[side];
        const age = (tick - deployedAt) / ticksPerSecond;
        const glow = scene.place("wall-glow/" + u.id, name, deployedAt,
          worldPerParticleUnit, u, u.facing, frame, 0, true);
        if (glow) {
          glow.owner = u.id;
          glow.onlyLayers = wallGlow;
          glow.sampleAge = age;
        }
        if (!controlsOnly) {
          const ground = scene.place("wall/" + u.id, name, deployedAt,
            worldPerParticleUnit, u, u.facing, frame, 0, true);
          if (ground) {
            ground.owner = u.id;
            ground.mutedLayers = wallGlow;
            // Keep the settled crater until collapse, past the original W lifetime.
            const seconds = ((u.readyTick ?? deployedAt) - deployedAt) / ticksPerSecond;
            ground.sampleAge = wallGroundAge(age, seconds || 1);
          }
          // The wall's only active resolves instantly. castStart survives both
          // the cleared skill field and a replay seek into the material flash.
          if (u.castStart > 0 && tick >= u.castStart && tick < u.castStart + tombstoneGather.seconds * ticksPerSecond)
            attach(tombstoneGather.system, u.castStart);
        }
      } else if (u.kind === "queen_nest") {
        const glow = attach(nestTeamGlow[side], deployedAt);
        if (glow) model?.(u.id)?.getWorldQuaternion(glow.rotation);
      } else if (u.kind === "powder_keg") {
        const name = ambientEffects.powder_keg[side];
        scene.place("keg-warning/" + u.id, name, deployedAt, ruleEffectScale[name], u, u.facing, frame, 0, true);
      }
    }
    if (controlsOnly) continue;
    if ((u.kind === "void_gate" || u.kind === "jack_in_the_box") && u.deployStart !== undefined) {
      // A seek can skip the spawn event. Keep one burst on the original
      // deployment clock, independent of the box's later stealth exit.
      const birth = deploymentEffects[u.kind];
      if (tick >= u.deployStart && tick < u.deployStart + systems[birth].duration * ticksPerSecond)
        attach(birth, u.deployStart, worldPerParticleUnit, false);
    }
    if (u.kind === "sun_disc") {
      const born = u.deployStart ?? 0, ready = u.readyTick ?? born;
      const scale = artScales.sun_disc * 40;
      if (ready > born) {
        const age = (tick - born) * discSpawnSeconds / (ready - born);
        // Both emitters stop on their own. Keep the existing dust until it fades.
        if (age >= 0 && age < systems["sun_disc/spawn"].duration) {
          const dust = attach("sun_disc/spawn", born, scale);
          if (dust) dust.sampleAge = age;
        }
      }
      const attack = u.attack;
      if (attack && tick >= attack.start && tick - attack.start < systems["sun_disc/cast"].duration * ticksPerSecond)
        attach("sun_disc/cast", attack.start, scale);
    }
    const fishStart = voidfishBirthStart(u, tick);
    if (fishStart !== undefined) {
      const root = model?.(u.id);
      const nativeModel = root?.getObjectByName(voidfishBirth.modelNode);
      if (nativeModel && root) {
        const egg = attach(voidfishBirth.system, fishStart, 1);
        if (egg) {
          // Preserve authored node transforms, including nonuniform scale and local offsets.
          nativeModel.updateWorldMatrix(true, false);
          nativeModel.matrixWorld.decompose(egg.position, egg.rotation, egg.axes ??= new Vector3());
          const growth = unitBodies.get(u.id)?.growth ?? 1;
          if (growth !== 1) {
            egg.axes.divideScalar(growth);
            egg.position.sub(root.position).divideScalar(growth);
            egg.position.add(pointAt(u, "baseOrigin", scene.delta));
          }
          egg.moving = false;
        }
      }
    }
    if (u.visual?.skillBuffStart != null) {
      const aura = baronMount(u.kind, side);
      if (aura) {
        const buffStart = u.visual.skillBuffStart;
        const auraEffect = attach(aura.system, buffStart, aura.scale, true, 0, aura.bone);
        if (auraEffect) auraEffect.onlyLayers = aura.onlyLayers;
        if (u.kind === "siege_minion") {
          const attack = u.attack;
          if (u.activity === "Windup" && attack && !attack.released &&
              tick >= attack.start && tick >= buffStart && tick < attack.release) {
            const start = Math.max(attack.start, buffStart);
            const cast = attach(siegeCharge.cast, start, aura.scale, true, 0, aura.bone);
            if (cast) cast.sampleAge = siegeCharge.collapseSeconds * windupProgress(attack, attack.release, tick);
          }
        }
      }
    }
    if (u.kind === "inhibitor") {
      const profile = profileFor(u, tick, scene.seat)!;
      attach(side === 0 ? "inhibitor/blue_idle" : "inhibitor/idle", u.deployStart ?? 0,
        effectBody(profile.asset, 0, profile.scale).nativeScale!, true, 0, "Root");
    }
    if (u.kind === "princess_tower") {
      const profile = profileFor(u, tick, scene.seat)!;
      attach(side === 0 ? "turret/blue_idle" : "turret/red_idle", 0,
        effectBody(profile.asset, 0, profile.scale).nativeScale!, true, 0, "joint2");
    }
    if (u.kind === "nexus") {
      const profile = profileFor(u, tick, scene.seat)!;
      const born = profile.intro!.ticks;
      if (tick >= born) scene.place("nexus-idle/" + u.id, side === 0 ? "nexus/idle" : "nexus/red_idle", born,
        effectBody(profile.asset, 0, profile.scale).nativeScale!, u, scene.facing(u.team), frame, groundElevation(profile), true);
    }
    const idles = skinIdleEffects(u.kind);
    // The teeth are hidden with the fish until its egg opens.
    if (idles && (fishStart === undefined || tick - fishStart >= voidfishBirth.revealSeconds * ticksPerSecond)) {
      for (const [index, binding] of idles.entries()) {
        const target = binding.targetBone && socket?.(u.id, binding.targetBone);
        if (binding.targetBone && !target) continue;
        const bone = binding.bone ?? "";
        const item = attach(binding.system, u.deployStart ?? 0, worldPerParticleUnit, true, 0, bone, "/" + index);
        if (item && (!item.actor || socketHistorySystems.has(binding.system))) item.trailStart = paths?.get(bone);
        if (item && target) {
          const delta = target.getWorldPosition(scene.delta).sub(item.position);
          item.beamWorldLength = delta.length();
          if (delta.lengthSq()) item.rotation.setFromRotationMatrix(scene.aim.lookAt(delta, scene.zero, up));
        }
      }
    }
    const pose = playing?.(u.id);
    // Direct deployments and gate children share VoidSpawn_Spawn (34 frames at 30 fps).
    // Chest dust follows the jump. The splat samples the overhead socket once at frame 18.
    if ((u.kind === "void_spawn" || u.kind === "void_spawn_single") &&
        u.deployStart !== undefined && u.readyTick !== undefined && u.readyTick > u.deployStart) {
      const born = u.deployStart, ready = u.readyTick;
      const { duration } = voidBirth;
      const rate = duration * ticksPerSecond / (ready - born);
      const age = pose?.clip === voidBirth.clip && pose.time !== undefined
        ? pose.time : (tick - born) * rate / ticksPerSecond;
      if (age >= 0 && age < duration + 0.4 && (u.visual?.poseStop ?? -1) < born) {
        const trail = attach("void_spawn/trail", born, artScales.void_spawn * 40, true, 0, "Thorax");
        if (trail) {
          trail.flight ??= input.entrancePath?.(u, "Thorax");
          trail.cutoff = duration;
          trail.sampleRate = rate;
          trail.actionOwner = u.id;
          trail.stop = ready + .4 * ticksPerSecond / rate;
          trail.sampleAge = age;
        }
      }
      const splatTick = born + (ready - born) * voidBirth.seconds / duration;
      const splatKey = "spawn-splat/" + u.id;
      const birth = u.visual?.voidBirthOrigin ?? (tick < ready ? u : undefined);
      if (birth && age >= voidBirth.seconds && age < 2.8 && !scene.instances.has(splatKey)
          && (u.visual?.poseStop ?? -1) < born) {
        const overhead = input.entrancePath?.(u, voidBirth.socket);
        const ground = input.entrancePath?.(u, voidBirth.ground);
        const splat = overhead && ground && scene.place(splatKey, "void_spawn/spawn", splatTick,
          artScales.void_spawn * 40, birth, scene.facing(u.team), frame);
        if (splat) {
          // Freeze the whole socket transform before the unit can move or turn.
          overhead.pose(voidBirth.seconds, splat.position, splat.rotation);
          splat.layerOffsets = voidSplatOffsets(ground, splat.position, splat.rotation, splat.scale, voidBirthGrowth(u));
          splat.sizeOwner = u.id;
          splat.sampleRate = rate;
          splat.stop = ready + (2.8 - duration) * ticksPerSecond / rate;
          splat.actionOwner = u.id;
        }
      }
    }
    const prior = input.clipHistory?.get(u.id);
    for (const emission of clipEmissions(u, pose, tick, input.windups) ?? []) {
      const { mark, generation, elapsed } = emission;
      if (mark.selfOnly && u.team !== scene.seat) continue;
      const key = "unit/" + u.id + "/" + mark.system + (mark.bone ? "/" + mark.bone : "") + generation;
      const born = scene.instances.get(key)?.start ?? prior?.get(generation)?.born ?? emission.born;
      const entry = attach(mark.system, born, worldPerParticleUnit, true, 0, mark.bone, generation);
      if (!entry) continue;
      entry.seen = !emission.ended;
      entry.sampleRate = emission.sampleRate;
      entry.sampleAge = mark.scaleTime ? elapsed : (tick - born) / ticksPerSecond;
      if (!entry.actor || socketHistorySystems.has(mark.system)) entry.trailStart = clipTrail(prior?.get(generation), born);
      if (mark.atBirth) {
        entry.birthPose ??= entry.trailStart?.[0] ?? {
          position: entry.position.clone(), orientation: entry.rotation.clone(),
        };
        entry.position.copy(entry.birthPose.position);
        entry.rotation.copy(entry.birthPose.orientation);
      }
      if (!entry.actor && mark.system === "aurelionsol/stars" && mark.bone) {
        const start = (born - (u.deployStart ?? 0)) / ticksPerSecond;
        entry.trailStart = input.idleTrails?.get(u.id)?.get(mark.bone)
          ?.filter(p => p.age >= start).map(p => ({ ...p, age: p.age - start }));
      }
      if (mark.system === "fiddlesticks/hand_sparks")
        entry.trailStart = input.scrapeTrails?.get(u.id);
      if (mark.system === "fiddlesticks/respawn_soul" && mark.bone)
        entry.flight ??= input.entrancePath?.(u, mark.bone);
      // The last sword overlay particle stays skinned while its life curve finishes.
      if (mark.system === "aatrox/passive_sheathe") entry.lingerAtRest = true;
      entry.animation = { lastTick: tick, endAge: emission.endAge, endTick: emission.endTick, finish: mark.fullEmission ? "natural" : !!mark.finish, bone: mark.bone,
        swing: mark.frame && pose?.motionKey?.startsWith("swing:") ? (u.frozenPose ?? u).attack?.start : undefined };
    }
    // Dread Effigy consumes the skill. The successful cast stamp survives
    // the six-step transformation, including a seek into the falling motes.
    if (u.kind === "fiddlesticks" && u.alternateForm) {
      const start = u.visual?.formStart ?? u.castStart;
      for (const name of skillEffects["scarecrow.dread-effigy"]) {
        if (tick < start || tick > start + systems[name].duration * ticksPerSecond) continue;
        const effect = attach(name, start, worldPerParticleUnit, false);
        if (name === "fiddlesticks/awaken" && effect && !effect.actor) {
          const origin = input.awakenOrigins?.get(u.id) ?? effect.position;
          effect.trailStart ??= [{ age: 0, position: origin.clone(), orientation: effect.rotation.clone() }];
        }
      }
    }
    if (u.kind === "gnar" && u.visual?.formStart !== undefined) {
      const start = u.visual.formStart;
      if (u.alternateForm) {
        attach("gnar/grow", start, gnarMegaScale, false);
        attach("gnar/transform", start, gnarMegaScale, false);
      } else {
        attach("gnar/revert", start, gnarMiniScale, false);
      }
    }
    if (u.kind === "aatrox" && u.visual?.deathbringerReady)
      attach("aatrox/passive_ready", since("aatrox/passive_ready"));
    const excited = u.visual?.structureHaste;
    if (u.kind === "jinx" && excited && tick >= excited[0] && tick < excited[1]) {
      const center = socket?.(u.id, jinxPassive.socket);
      if (center) jinxHasteFlashes(scene, u, frame, tick, excited, center, input.idleTrails);
    }
    if (u.visual?.lifestealStart != null)
      attach("pix/siphon", u.visual.lifestealStart, 0.4, true, 0, "spine");
    const start = u.visual?.regenerationStart, until = u.visual?.regenerationUntil;
    if (start !== undefined && until !== undefined && u.hp > 0 && tick >= start && tick < until) {
      const age = (tick - start) / ticksPerSecond;
      const name = "voidfish_ranged/regeneration";
      if (age < impactSeconds) {
        attach(name, start, artScales.voidfish_ranged * 40);
      } else {
        const node = socket?.(u.id, unitEffectSockets[name]);
        if (node) {
          let item = scene.regeneration.get(u.id);
          if (!item) {
            item = { start, lights: new VoidRegeneration() };
            item.lights.root.rotation.y = scene.seat * Math.PI;
            scene.root.add(item.lights.root);
            scene.regeneration.set(u.id, item);
          }
          item.start = start;
          const { lights } = item;
          node.getWorldPosition(lights.root.position);
          const height = unitBodies.get(u.id)?.height ?? estimatedBodyHeight(u.radius);
          scene.metrics.particles += lights.sample(age, (until - start) / ticksPerSecond, height);
          if (lights.drawn) scene.metrics.instances++;
        }
      }
    }
    if (u.visual?.sandWardUntil && tick < u.visual.sandWardUntil)
      attach("azir/shield", Math.min(since("azir/shield", "Root"), u.visual.sandWardUntil - 40), 0.4, true, 0, "Root");
    const haste = u.visual?.formHaste;
    if (u.kind === "aatrox" && haste && tick >= haste[0] && tick < haste[1]) {
      attach("aatrox/empowered", haste[0]);
    }
    if (u.kind === "aatrox" && u.attack && tick >= u.attack.start && tick < u.attack.end) {
      const motion = playing?.(u.id);
      const event = motion?.clip && aatroxSwingEvents[motion.clip];
      if (event && motion.time !== undefined && motion.time >= event.time) {
        const trail = attach(event.system, u.attack.start, 0.4, true, 0, "C_Buffbone_GLB_Layout_Loc");
        if (trail) trail.sampleAge = motion.time - event.time;
      }
    }
    if (u.visual?.goldenAegisStart != null) {
      const start = u.visual.goldenAegisStart;
      if (u.kind === "demacian_standard") {
        // The caster uses the native unshifted W system, including its +80 Y.
        const own = attach("demacian_standard/shield", start);
        if (own) {
          own.attachment = undefined;
          own.sizePolicy = "rig";
        }
      } else if (!u.structure) {
        granted("demacian_standard", "demacian_standard/shield", start);
      }
    }
    if (u.visual?.solarAegis) {
      const [start] = u.visual.solarAegis;
      const age = (tick - start) / ticksPerSecond;
      const shell = granted("sun_disc", "sun_disc/shield", start);
      // 3190 ShieldDuration is 2.5 s. Stretch the single envelope, without retriggering it.
      if (shell) shell.sampleAge = age * discShieldRate;
    }
    if (u.visual?.lightningShieldStart != null)
      granted("medium_lightning", "medium_lightning/shield", u.visual.lightningShieldStart);
    if (u.visual?.poolShield)
      granted(
        "pool_of_reflection", "pool_of_reflection/shield",
        u.visual.poolShieldStart ?? since("pool_of_reflection/shield"),
        0.5,
      );
    else if (existed?.visual?.poolShield && !frame.impactTails?.some(e =>
      e.fact.kind === "poolShieldBreak" && e.fact.data === u.id && e.tick > (existed.visual?.poolShieldStart ?? 0)))
      scene.poolBreak(u, frame.tick, frame);
    const tide = u.visual?.tidalHaste;
    if (tide && tick >= tide[0] && tick < tide[1] && u.hp > 0)
      granted("tidal_wave", "tidal_wave/haste", tide[0]);
    if (u.visual?.sunlightUntil)
      granted("solar_flare", "solar_flare/mark", u.visual.sunlightUntil - 50);
    if (u.visual?.explosiveShield)
      attach("sion_w/Shield", u.castStart);
    if (
      u.kind === "malphite" &&
      u.visual?.deploymentShield &&
      tick - (u.deployStart ?? 0) <= 80
    )
      attach("malphite/shield", u.deployStart ?? 0);
    if (u.kind === "ekko") {
      const root = model?.(u.id);
      if (root) rewind(scene, u, frame, tick, root, unitBodies.get(u.id), input.idleTrails, socket);
    }
    if (u.kind === "jayce") {
      const hammer = !!u.alternateForm;
      if (u.visual?.firstReady) {
        const name = hammer ? "jayce/ready_m" : "jayce/ready_r";
        for (const bone of jayceEffectSockets[name])
          attach(name, since(name, bone), 0.4, true, 0, bone);
      }
      const swap = u.visual?.weaponSwapStart ?? u.visual?.formStart;
      const stance = hammer ? ["jayce/stance_m"] as const : ["jayce/stance_r", "jayce/stance_hammer"] as const;
      for (const name of stance) {
        const bone = jayceEffectSockets[name][0];
        const start = u.visual?.weaponStanceStart ?? swap ?? since(name, bone);
        attach(name, start, 0.4, true, 0, bone);
      }
      if (swap !== undefined && tick >= swap && tick < swap + 20) {
        const flash = attach(hammer ? "jayce/swap_m" : "jayce/swap_r", swap, 0.4, false);
        if (flash) {
          flash.rotation.identity();
          flash.sizeOwner = u.id;
          flash.stop = swap + 20;
        }
      }
    }
    if (
      (u.kind === "fiddlesticks" || u.kind === "scarecrow") &&
      u.visual?.drainTargets?.length
    )
      attach("fiddlesticks/channel", u.visual.action?.[1] ?? u.since, 0.4);
    if (u.kind === "pantheon") {
      if (u.visual?.fullSince !== undefined) {
        const glow = attach("pantheon/enraged", u.visual.fullSince, artScales.pantheon * 40);
        if (glow) pointAt(u, "baseOrigin", glow.position);
      }
      if (u.skill === "pantheon.comet-spear" && tick >= u.castStart && tick < u.impactTick &&
          u.castEnd > tick && (u.visual?.poseStop ?? -1) < u.castStart) {
        placeTap(scene, frame, u.id, u.impactTick, !!u.visual?.strong, u, u.facing, true);
      }
    }
    if (u.kind === "samira" && u.visual?.full)
      attach("samira/ready", u.visual.fullSince ?? since("samira/ready"));
    if ((u.kind === "blitzcrank" || u.kind === "yorick") &&
        (u.visual?.empowered || u.visual?.empoweredEnd !== undefined)) {
      const name = u.kind === "blitzcrank" ? "blitzcrank/ebuf" : "yorick/rites";
      const start = u.visual.empoweredStart ?? since(name);
      const glow = attach(name, start, artScales[u.kind] * 40);
      if (glow && u.visual.empoweredEnd !== undefined) {
        glow.cutoff = (u.visual.empoweredEnd - start) / ticksPerSecond;
        glow.lingerAtRest = true;
        glow.stop = u.visual.empoweredEnd + ticksPerSecond + 1;
      }
    }
    if (u.kind === "ziggs" && u.visual?.empowered) {
      const start = u.visual.empoweredStart ?? since("ziggs/passive", "Bomb");
      attach("ziggs/passive", start, artScales.ziggs * 40, true, 0, "Bomb");
    }
    if (u.kind === "sett") {
      if (u.visual?.full) attach("sett/full_body", u.visual.fullSince ?? since("sett/full_body"));
      if (
        u.skill === "sett.haymaker" &&
        tick >= u.castStart &&
        tick < u.impactTick
      ) {
        const warning = attach("sett/warning", u.castStart, haymakerScale);
        if (warning)
          warning.position.add(
            scene.delta
              .set(0, 0, u.radius - haymakerNearEdge * haymakerScale)
              .applyQuaternion(warning.rotation),
          );
        if (u.visual?.strong) attach("sett/cast_body", u.castStart);
      }
    }
    if (u.kind === "demacian_standard") {
      const start = u.deployStart ?? 0,
        land = standardLanding(u);
      if (tick < land)
        attach(
          side ? "demacian_standard/fall_red" : "demacian_standard/fall",
          start,
        );
      else if (tick < land + 23) {
        const impact = attach("demacian_standard/landing", land);
        if (impact) impact.liveSize = false;
      }
      // One visual lead-in from pole landing to readiness. Never restart it on a seek or thaw.
      const ready = u.readyTick ?? start + battleRules.demacian_standard.deploy_time * ticksPerSecond;
      if (tick >= land && u.hp > 0) {
        let aura = scene.standardAuras.get(u.id);
        if (!aura || aura.side !== side || aura.start !== land) {
          aura?.dispose();
          aura = new StandardAura(side, land);
          scene.standardAuras.set(u.id, aura);
          scene.root.add(aura.root);
        }
        pointAt(u, "ground", aura.root.position);
        aura.root.visible = true;
        scene.metrics.instances++;
        scene.metrics.particles += aura.sample(
          (tick - land) / ticksPerSecond, Math.max(0, ready - land) / ticksPerSecond, scene.quality === "low",
        );
      }
      // A baseline has no cast event. Reuse the live event key and original clock.
      if (u.castStart > 0 && tick >= u.castStart)
        for (const {system, scale} of castBindings("demacian_standard.golden-aegis", u.kind)) {
          if (tick - u.castStart >= systems[system].duration * ticksPerSecond) continue;
          scene.place("cast/" + u.id + "/" + u.castStart + "/" + system, system, u.castStart, scale, u, u.facing, frame);
        }
    }
    // These sweeps use the attack clip's clock. Its windup and recovery
    // stretch separately and the projected end can change on every step.
    if (
      u.kind === "hecarim" &&
      u.attack &&
      pose?.clip === "Hecarim_Spell1_anm" &&
      !u.visual?.action?.[0]?.startsWith("charge")
    ) {
      for (const n of ["hecarim/qcas", "hecarim/qbuf"]) {
        const q = attach(
          n,
          u.attack.start,
          ruleEffectScale[n],
          true,
          0,
        );
        if (q) {
          q.position.y =
            socket?.(u.id, cleaveHeightBone)?.getWorldPosition(scene.delta).y ?? 42;
          q.sampleAge = pose.time;
          q.trailStart = paths?.get("cleave/" + u.attack.start);
        }
      }
    }
    if ((u.kind === "olaf" || u.kind === "olaf_single") && u.visual?.buff) {
      const base = u.visual.immune ? "olaf/r_buf" : "olaf/buf_blood";
      const start = u.visual.skillBuffStart ?? since(base);
      attach(base, start, artScales.olaf * 40);
      if (u.visual.immune) attach("olaf/r_cas", start, artScales.olaf * 40);
      else if ((u.shield ?? 0) > 0) attach("olaf/shield", start, artScales.olaf * 40);
      for (const side of ["R", "L"]) {
        const hand = side + "_BUFFBONE_GLB_HAND_LOC";
        if (u.visual.immune)
          attach("olaf/r_buff_weap", start, artScales.olaf * 40, true, 0, hand);
        else {
          attach("olaf/cas", start, artScales.olaf * 40, true, 0, hand);
          const grip = side + "_weapon";
          const glow = attach("olaf/buf_glow", start, artScales.olaf * 40, true, 0, grip);
          const tip = socket?.(u.id, axeHeads[grip]);
          if (glow && tip) {
            const size = particleDimensions(glow.sizePolicy, glow.name, glow.scale, unitBodies.get(u.id));
            bindAxeGlow(glow, glow.position, glow.rotation, tip, size.scale);
          }
        }
      }
    }
    if (u.kind === "jayce" && u.visual?.fieldUntil)
      attach("jayce/field", u.visual.skillBuffStart ?? u.visual.fieldUntil - jayceSkillTicks, ruleEffectScale["jayce/field"]);
    const chargeEnd = u.visual?.hyperChargeUntil;
    if (u.kind === "jayce" && u.visual?.buff) {
      for (const bone of jayceEffectSockets["jayce/w_ready2"]) {
        const start = chargeEnd ? chargeEnd - jayceSkillTicks : since("jayce/w_ready2", bone);
        attach("jayce/w_ready2", start, 0.4, true, 0, bone);
      }
    }
    if (u.kind === "tibbers" && u.visual?.burningAura) {
      // A restored bear can outlive the spell that first loaded its effects.
      if (!existed?.visual?.burningAura) scene.warm(tibbersHit);
      for (const [name, bones] of Object.entries(bearFireBones))
        for (const bone of bones)
          attach(name, u.deployStart ?? 0, ruleEffectScale[name] ?? worldPerParticleUnit, true, 0, bone);
    }
    if (u.kind === "kassadin")
      attach(
        "kassadin/idle_blade",
        u.deployStart ?? 0,
        0.4,
        true,
        0,
        "BUFFBONE_GLB_WEAPON_1",
      );
    if (u.kind === "missfortune") {
      const start = u.visual?.skillBuffStart ?? since("missfortune_w/trail");
      if (u.visual?.buff)
        attach("missfortune_w/trail", start, artScales.missfortune * 40);
      for (const [side, bone] of Object.entries(strutBones)) {
        if (u.visual?.buff)
          attach(
            "missfortune_w/" + side,
            start,
            artScales.missfortune * 40,
            true,
            0,
            bone,
          );
        else if (existed?.visual?.buff || u.visual?.skillBuffEnd !== undefined)
          attach(
            "missfortune_w/end_" + side,
            u.visual?.skillBuffEnd ?? Math.floor(tick),
            artScales.missfortune * 40,
            false,
            0,
            bone,
          );
      }
    }
    if (
      u.kind === "soul_tentacle" &&
      u.attack &&
      !u.attack.released &&
      tick >= u.attack.start &&
      tick < u.attack.release
    ) {
      const system = u.team === scene.seat ? "indicator_blue" : "indicator_red";
      const warning = attach("soul_tentacle/" + system, u.attack.start);
      if (warning) fitTentacleArea(scene, warning);
    }
    if (u.kind === "reksai" || u.kind === "enraged_reksai") {
      const nestSpawn = u.kind === "enraged_reksai";
      if (nestSpawn || u.visual?.empowered) {
        const born = nestSpawn ? u.deployStart ?? 0 : u.castStart;
        for (const hand of clawBones) {
          const claws = attach("reksai/buff", born, artScales.reksai * 40, true, 0, hand);
          if (claws) claws.onlyLayers = frenzyClaws;
        }
      }
      if (u.attack && (nestSpawn || u.attack.empowered) &&
          (pose?.clip === "Spell1" || pose?.clip === "Spell1B")) {
        const second = pose.clip === "Spell1B";
        const swipe = attach(
          second ? "reksai/swipe_second" : "reksai/swipe",
          u.attack.start,
        );
        if (swipe) swipe.sampleAge = pose.time;
      }
    }
    // A stationary cast also publishes Channeling. Nether Grasp has its own
    // action clock, while the basic beam and drain stop during a locked cast.
    const channel = u.visual?.action?.[0] === "channel" ? u.visual.action : undefined;
    if (channel || (u.kind !== "malzahar" && u.activity === "Channeling" && !u.skill)) {
      const targets = channel
        ? (u.target == null ? [] : [u.target])
        : (u.visual?.drainTargets ?? []);
      const system = channelSystems[u.kind];
      const drain = system === "fiddlesticks/tether";
      const joint = channelSockets[system];
      const source = joint && socket?.(u.id, joint.bone)?.localToWorld(
        joint.localOffset ? new Vector3(...joint.localOffset) : new Vector3());
      for (const id of targets) {
        const target = units.get(id);
        if (!target || !system || target.controls.includes("Stasis")) continue;
        const key = "tether/" + u.id + "/" + id;
        const item = scene.place(
          key,
          system,
          channel?.[1] ?? u.since,
          worldPerParticleUnit,
          u,
          u.facing,
          frame,
          u.radius,
          true,
          true,
        );
        if (!item) continue;
        const start = source ?? anchor(u.id, true);
        if (start) item.position.copy(start);
        const end = pointAt(target, "center", new Vector3());
        // One contact for the lifetime of each actual link. Damage ticks
        // never start a second emitter on the same receiver.
        if (u.kind === "aurelionsol" || drain) {
          const hit = scene.placeHit(id,
            "channel-end/" + u.id + "/" + id,
            u.kind === "aurelionsol" ? "aurelionsol_q/end" : "fiddlesticks/drain_target",
            item.start,
            worldPerParticleUnit,
            target,
            u.facing,
            frame,
            0,
            true,
            true,
          );
          if (hit) {
            hit.position.copy(end);
            hit.sizeOwner = id;
            if (drain) aimDrainContact(scene, input, u.id, target, item.position, hit);
            else if (!hit.actor) {
              const sign = scene.seat ? -1 : 1;
              for (const [at, p] of frame.presentation?.motion?.[id]?.drain ?? []) {
                if (at < hit.start || at >= tick) continue;
                const position = end.clone();
                position.x += sign * (p.x - target.x);
                position.z += sign * (p.y - target.y);
                (hit.trailStart ??= []).push({ age: (at - hit.start) / ticksPerSecond, position,
                  orientation: hit.rotation.clone() });
              }
            }
          }
        }
        const direction = end.sub(item.position);
        item.beamWorldLength = direction.length();
        if (direction.lengthSq() > 0)
          item.rotation.setFromRotationMatrix(
            scene.aim.lookAt(direction, scene.zero, up),
          );
      }
    }
    const ambient = u.kind === "soul_tentacle"
      ? input.tentacles ? [] : tentacleAmbient(side)
      : u.kind === "powder_keg" ? [] : ambientEffects[u.kind] ?? [];
    for (const name of ambient) {
      if (name === "pillar_of_ice/pillar") continue; // Includes sinking models above.
      if (name === "void_gate/idle" && tick < (u.readyTick ?? deployedAt))
        continue;
      attach(name, name === "void_gate/idle" ? (u.readyTick ?? deployedAt) : deployedAt);
    }
    if (u.visual?.auraStart != null && u.kind === "sona")
      attach("sona/heal_self", u.visual.auraStart);
    if (u.visual?.buff && buffEffects[u.kind]) {
      const sys = buffEffects[u.kind];
      if (sys === "soul_tentacle/activation") {
        // fireLine is a single opening flash. The body keeps its own avatar.
        const start = u.visual.skillBuffStart;
        if (start != null && tick < start + systems[sys].duration * ticksPerSecond)
          attach(sys, start, 0.4, false);
      } else if (sys === "thorn_spitter/buff" || sys === "aftershock/native/Buff") {
        if (u.visual.skillBuffStart != null) attach(sys, u.visual.skillBuffStart);
      } else {
        const start = u.visual.skillBuffStart ?? u.castStart;
        attach(sys, start);
        // CIRCLE1 starts at 0.5 s, after the nine-tick cast unlocks. Keep
        // the opening system with the aura until its particles die out.
        if (sys === "hecarim/aoe") attach("hecarim/cas", start);
      }
    }
    // Repair is this turret's only cast. Its zero-length lock never exposes
    // u.skill in match snapshots, and equippedSkill is workbench-only.
    if (u.kind === "evolution_turret" && u.castStart > 0 &&
        tick >= u.castStart && tick < u.castStart + 40) {
      const repair = attach("evolution_turret/spawn", u.castStart, artScales.evolution_turret * 40, false, 0, undefined, "/repair");
      if (repair) {
        repair.stop = u.castStart + 40;
        repair.sampleAge = (tick - u.castStart) / ticksPerSecond;
      }
    }
    const castingSkill = u.skill ?? (u.kind === "gnar" ? visibleSkill(u) : undefined);
    if (castingSkill && tick >= u.castStart && tick < u.castEnd)
      for (const b of castBindings(castingSkill, u.kind))
        // A dash that ended before its first pose has no moving emitter.
        // Only the live cast owns these trails, including on a delayed paint.
        if ((!b.trigger || b.trigger === "casting") && !(b.system === buffEffects[u.kind] && u.visual?.buff))
          attach(b.system, u.castStart, b.scale, castingSkill !== "gnar.rage-burst");
  }
  // Finish existing particles through an interrupted clip or the
  // beginning of a death pose. This pass runs only on a restored mixer.
  if (!controlsOnly && input.clipHistory) for (const [id, prior] of input.clipHistory) {
    const u = units.get(id) ?? frame.presentation.motion?.[id]?.death?.[1];
    if (!u) continue;
    for (const { mark, generation, born, at, elapsed, sampleRate, endAge, endTick, trail, lastSocket } of prior.values()) {
      if (!mark.finish) continue;
      // Fitted effects can be held at the same ANM age for many steps.
      // Only the time after their last pose is guaranteed to have elapsed.
      // sampleInstances adds the exact endAge and applies the stop policy.
      const since = mark.scaleTime ? Math.floor(at) + 1 : born;
      if ((tick - since) * (sampleRate ?? 1) > systems[mark.system].duration * ticksPerSecond) continue;
      const key = "unit/" + id + "/" + mark.system + (mark.bone ? "/" + mark.bone : "") + generation;
      const current = scene.instances.get(key);
      if (current) {
        if (!current.seen && socketHistorySystems.has(mark.system)) current.trailStart = clipTrail(prior.get(generation), current.start);
        // The first display of a step can already be past the Stop frame.
        if (!current.seen && current.animation && at > current.animation.lastTick) {
          current.animation.lastTick = at;
          current.animation.endTick = endTick;
          current.animation.endAge = endAge;
        }
        continue;
      }
      const entry = scene.place(key, mark.system, born, worldPerParticleUnit, u, u.facing, frame, 0, true, true);
      if (!entry) continue;
      entry.owner = entry.sizeOwner = id;
      entry.trailStart = trail;
      // Root effects stay at the last sample of the emitting clip, even
      // when the very next pose walks or faces a different target.
      const last = mark.bone ? lastSocket : trail?.at(-1);
      if (last) {
        entry.position.copy(last.position);
        entry.rotation.copy(last.orientation);
      }
      entry.seen = false;
      entry.sampleRate = sampleRate;
      entry.sampleAge = mark.scaleTime ? elapsed : Math.max(0, (at - born) / ticksPerSecond);
      entry.animation = { lastTick: at, endAge, endTick, finish: mark.fullEmission ? "natural" : true, bone: mark.bone };
    }
  }
  for (const [id, aura] of scene.standardAuras) {
    if (aura.root.visible) continue;
    aura.dispose();
    scene.standardAuras.delete(id);
  }
}
