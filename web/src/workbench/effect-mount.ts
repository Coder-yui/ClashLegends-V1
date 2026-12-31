import { systems } from "../effects/particles/format";
import type { HookPreview } from "./hook-preview";
import { axeHeads } from "../effects/bindings/olaf";
import { tombstoneBirth } from "../bindings/tombstone";
import { walkerPreviews } from "./walker-previews";
import { nativeDeployment } from "../motion/deployment";
import { hookReleaseMarker } from "../motion/cast";
import { attackReleasePoses } from "../motion/profiles";
import { clawBones, frenzyClaws, nestGlowMount, nestTeamGlow } from "../bindings/reksai";
import { standardAuraSystem, standardTeamGlow } from "../bindings/demacian-standard";
import { voidBirth, voidEmpowerment, voidImpact } from "../bindings/void-spawn";
import { voidlingBirth } from "../effects/bindings/voidling";
import { wardDeath } from "../effects/special/gold-ward";
import { tapRange } from "../effects/bindings/pantheon";
import { tentacleAreas, tentacleEnemy } from "../effects/bindings/tentacle";
import { secondsAt, ticksAt, ticksPerSecond } from "../battle/time";
import { bladeTurnTicks } from "../effects/special/returning-blade";
import { scatterSeconds } from "../effects/special/weapon-flights";
import { jinxMinigun, jinxMinigunSystems, jinxPassive, jinxRocket } from "../effects/bindings/jinx-effects";
import { sourceSize } from "../effects/size/spell-references";
import rules from "../../../content/battle_rules.json" with { type: "json" };
import attackTiming from "../../../content/attack_timing.json" with { type: "json" };
import { animationClipEffects, animationMount } from "../effects/bindings/animation-effects";
import { aatroxSwingEvents } from "../effects/bindings/unit-presentation";
import { attackClipMarker, profileFor, type Motion, type ModelProfile } from "../motion/index";
import { rigFor } from "../motion/rig";
import {
  type TargetAttachment, ambientEffects, baronMount, effectSkill, missile, receiverHitSystems, bearFireBones, buffEffects, cardAttachments, castBindings, siegeCharge, skinIdleEffects, skinIdleHost,
  channelSockets, channelSystems, cleaveHeightBone, contactAnchor, jayceEffectSockets, stagedSystems, strutBones, unitEffectSockets, wallopSwing,
} from "../effects/bindings/units";
import {
  fixedEffectScale,
  phaseScales,
  emissionTail, ruleEffectScale,
  haymakerNearEdge,
  haymakerScale,
} from "../effects/size/calibration";
import { effectBody, worldPerParticleUnit } from "../effects/size/dimensions";
import { sizePolicy } from "../effects/size/policy";
import { workbenchEffectRange } from "./effect-range";
import { stageScale } from "./effect-size";

type Socket = Partial<TargetAttachment> & {
  ground?: boolean; x?: number; z?: number; bone?: string; targetBone?: string; yaw?: number; scaleTime?: boolean;
  beamDistance?: number; localOffset?: [number, number, number]; useModelRotation?: boolean; heightOnly?: boolean;
  ray?: { x: number; z: number; angle: number };
};
type PreviewMount = {
  kind: string; team: number; profile: ModelProfile; radius: number; growth: number;
  review?: boolean; clipSocket?: boolean; hook?: HookPreview;
  flight?: {
    distance: number; seconds: number; spawnOffset?: number;
    bomb?: { start: number; step: number };
    scatter?: boolean;
    blade?: "out" | "back";
  };
  motion?: Motion; label?: string; alternateForm?: boolean; duration?: number;
  continuation?: { clip: string; at: number; duration?: number };
  onlyLayers?: ReadonlySet<string>; scale: number; sockets: Socket[]; clip?: string; skill?: string; start?: number;
};
const unitRules: Record<string, { type?: string; deploy_time?: number; radius?: number; transformed_stats?: { radius?: number }; range?: number; projectile_speed?: number; name?: string; active_skills?: {id?: string; kind?: string; body_scale_multiplier?: number}[] }> = rules;
export const mountLabel = (m: PreviewMount) => (m.team ? "红方" : "蓝方") + " · " + (m.label ?? unitRules[m.kind]?.name ?? m.kind);

const socketStages: Record<string, string[]> = {
  "aatrox/passive_sheathe": ["C_Buffbone_GLB_Layout_Loc"],
  "azir/cast1": ["Weapon"], "azir/cast2": ["Weapon"], "azir/shield": ["Root"],
  "kassadin/idle_blade": ["BUFFBONE_GLB_WEAPON_1"],
  "olaf/r_buff_weap": ["R_BUFFBONE_GLB_HAND_LOC", "L_BUFFBONE_GLB_HAND_LOC"],
  "olaf/cas": ["R_BUFFBONE_GLB_HAND_LOC", "L_BUFFBONE_GLB_HAND_LOC"],
  "olaf/buf_glow": Object.keys(axeHeads),
  ...bearFireBones,
  "demacian_standard/flag": ["root"],
  "pix/siphon": ["spine"], "ziggs/passive": ["Bomb"],
  ...jayceEffectSockets,
};
for (const [side, bone] of Object.entries(strutBones)) {
  socketStages["missfortune_w/" + side] = socketStages["missfortune_w/end_" + side] = [bone];
}

const freeMotion = new Set([...stagedSystems.pantheon, "fiddlesticks/tether",
  "reksai/travel", "aurelionsol_r/wave", "aurelionsol_r/wave_enemy",
  "gwen_tristana/missile", "kayle/native/wave", "kayle/native/sword", "aurelionsol_r/missile", "aurelionsol_r/strong_missile"]);

// Summons and transformations may be listed under their parent card.
export function stageHost(kind: string, name: string) {
  if (name === "garen/silence") return "super_minion";
  if (name === "anivia/egg_timer") return "anivia_egg";
  if (name === "anivia/rebirth") return "anivia";
  if (name.startsWith("tombstone/")) return "tombstone";
  const walkerHost = walkerPreviews[name]?.host;
  if (walkerHost) return walkerHost;
  if (name.startsWith("queen_nest/")) return "queen_nest";
  if (kind === "queen_nest" && name.startsWith("reksai/"))
    return name.includes("/anim_") ? "nest_reksai" : "enraged_reksai";
  if (kind === "void_gate" && name.startsWith("void_spawn/")) return "void_spawn_single";
  if (name === "fiddlesticks/hand_sparks") return "fiddlesticks";
  if (kind === "ivern" && (name.startsWith("daisy/") || name === "ivern/spawn")) return "daisy";
  if (kind === "azir" && (name.startsWith("sand_soldier/") || name === "azir/spawn")) return "sand_soldier";
  if (kind === "lulu" && name === "lulu/pix") return "pix";
  if (kind === "kayle" && (name === "kayle/native/sword" || name.startsWith("kayle/swipe_passive"))) return "kayle_ranged";
  if (kind === "kayn" && name.startsWith("kayn/assassin_")) return "kayn_assassin";
  if (kind === "malzahar" && (name === voidlingBirth.flash || name === voidlingBirth.surface)) return "voidling";
  if (kind === "rift_herald" && name.startsWith("voidmite/")) return "voidmite";
  if (kind === "inhibitor" && name.endsWith("/bolt")) return name.includes("siege") ? "siege_minion" : "ranged_minion";
  return skinIdleHost(name);
}

function groundSocket(name: string): Socket {
  if (name === "gnar/wallop_cracks") return { ground: true, yaw: Math.PI };
  if (["sett/warning", "sett/min", "sett/max"].includes(name))
    return { ground: true, z: rules.sett.radius - haymakerNearEdge * haymakerScale };
  return { ground: true };
}

export function receiverSocket(kind: string, name: string): Socket {
  if (/^medium_lightning\/tower_(hit|crack)$/.test(name)) return { ground: true };
  const slot = contactAnchor(name);
  return cardAttachments[kind]?.[name] ?? (slot === "world" || slot === "ground" ? { ground: true } : { anchor: slot });
}

export function stageSizing(kind: string, name: string) {
  if (name === "apex_turret/shell") return { scale: 1, range: undefined };
  const range = workbenchEffectRange(kind, name, false) ?? workbenchEffectRange(kind, name, true);
  const scale = range?.scale ?? ruleEffectScale[name] ?? fixedEffectScale[name] ?? phaseScales[name] ?? stageScale(name, kind);
  return {range, scale};
}

export function effectMounts(kind: string, members: string[], name: string) {
  const choices: PreviewMount[] = [];
  const spell = unitRules[kind]?.type === "spell";
  // Spell areas have no model. Use the same receiving host as in battle for
  // target overlays, or the actual summon for fire sockets and attack clips.
  const tower = spell && /^medium_lightning\/(tower_hit|tower_crack|disabled)$/.test(name);
  const wearer = (spell || kind === "sun_disc") && cardAttachments[kind]?.[name];
  if (tower || wearer) {
    const host = tower ? "princess_tower" : "super_minion";
    for (const team of [0, 1]) {
      const radius = tower ? 50 : rules.super_minion.radius; // UnitDef::tower on the practice field.
      choices.push({ kind: host, team, profile: profileFor({kind: host, team})!, radius, growth: 1,
        scale: tower ? radius / sourceSize.skySplitter.value : stageScale(name, kind),
        sockets: [wearer || { ground: true }] });
    }
    return choices;
  }
  if (spell && !receiverHitSystems.has(name) && !skinIdleHost(name) &&
      !(kind === "airdrop_bear" && (socketStages[name] || name.startsWith("airdrop_bear/swipe")))) return choices;
  const {range, scale} = stageSizing(kind, name);
  if (receiverHitSystems.has(name) && name !== "void_spawn/burst" && !cardAttachments[kind]?.[name]) {
    const socket = receiverSocket(kind, name);
    for (const team of [0, 1]) {
      const profile = profileFor({ kind: "super_minion", team })!;
      // Stand in for a caster on the opposite side of the receiver. The drain
      // returns along +Z, while the tentacle's sparks continue along -Z.
      const faceCaster = name === "fiddlesticks/drain_target" || name === "soul_tentacle/hit";
      const mount = faceCaster ? { ...socket, yaw: team ? 0 : Math.PI } : socket;
      choices.push({ kind: "super_minion", team, profile, radius: rules.super_minion.radius,
        growth: 1, scale, sockets: [mount] });
    }
    return choices;
  }
  if (name === wallopSwing.system || name.startsWith("gnar/wallop_")) {
    const skill = rules.gnar.active_skills[0];
    for (const team of [0, 1]) {
      const profile = profileFor({ kind: "gnar", team, alternateForm: true })!;
      for (const transform of [false, true]) {
        const action = transform ? "transform_active" : "active";
        const clip = profile.actions![action].clips[0];
        const marker = profile.casts![skill.id].marker;
        const end = ticksAt(skill.cast_duration);
        const release = ticksAt(skill.impact_delay);
        choices.push({
          kind: "gnar", team, profile, clip, skill: skill.id, alternateForm: true,
          label: transform ? "纳尔 · 变身重击" : "大纳尔 · 重击",
          radius: rules.gnar.transformed_stats.radius, growth: 1, scale,
          // The crack track starts at impact and outlives the spell animation.
          ...(name === "gnar/wallop_cracks" ? { start: marker } :
            { motion: { clip, key: action, start: 0, end, release, marker } }),
          sockets: [name === wallopSwing.system ? { anchor: "modelBase", yaw: wallopSwing.yaw } : groundSocket(name)],
        });
      }
    }
    return choices;
  }
  const swing = Object.entries(aatroxSwingEvents).find(([, e]) => e.system === name);
  const minigunCast = name !== jinxMinigun.flight && jinxMinigunSystems.includes(name);
  const attachment = cardAttachments[kind]?.[name];
  const family = name.split("/")[0];
  const sourceHost = stageHost(kind, name);
  const candidates = sourceHost ? [sourceHost] : kind === "inhibitor" && name.startsWith("minion/") ?
    ["melee_minion", "ranged_minion", "siege_minion", "super_minion"] : kind === "kayle" && name === "kayle/dissolve" ?
    ["kayle", "kayle_ranged"] : members.length ? [...members] : [kind];
  if (!candidates.some(host => profileFor({ kind: host, team: 0 }))) candidates.push(family);
  const hosts = [...new Set(candidates.filter((k): k is string => !!k && !!profileFor({kind: k, team: 0})))];
  for (const host of hosts) for (const team of [0, 1]) {
    if (name === (team ? "anivia/storm" : "anivia/storm_red")) continue;
    if (name === tentacleEnemy && team === 0) continue;
    if (standardTeamGlow.includes(name) && name !== standardTeamGlow[team]) continue;
    const alternateForm = jinxMinigunSystems.includes(name) || name.startsWith("jayce/swipe_") ||
      name === "jayce/stance_m" || name === "jayce/ready_m" || name === "jayce/swap_m" ||
      name === "gnar/grow" || name === "gnar/transform" ||
      name === "queen_nest/anger" || name.startsWith("aatrox/r_");
    const profile = profileFor({ kind: host, team, alternateForm })!;
    const aura = baronMount(host, team);
    const rule = unitRules[host];
    const radius = (alternateForm ? rule?.transformed_stats?.radius : undefined) ?? rule?.radius ?? 18;
    const growth = name.startsWith("baron/")
      ? rule?.active_skills?.find(s => s.id?.endsWith(".hand-of-baron"))?.body_scale_multiplier ?? 1 : 1;
    const base = { kind: host, profile, team, alternateForm, radius, growth, scale };
    if (name.startsWith("tombstone/")) {
      const sockets = [{ ground: true }];
      if (tombstoneBirth.includes(name)) {
        if (name === tombstoneBirth[team] && profile.deploy)
          choices.push({ ...base, sockets, clip: profile.deploy,
            motion: { key: "deploy", clip: profile.deploy, start: 0, end: ticksAt(rule?.deploy_time ?? 1) } });
      } else if (name === "tombstone/death") {
        const { clip, ticks } = profile.death;
        choices.push({ ...base, sockets, clip, motion: { key: "death", clip, start: 0, end: ticks } });
      } else choices.push({ ...base, sockets });
      continue;
    }
    if (name === "imp/ghoul_activate") {
      // Spawn is a 50/50 selector in Skin0. Neither clip belongs to the combat body.
      for (const clip of ["Spawn1", "Spawn2"])
        choices.push({ ...base, clip, review: true, label: "雾行者 · " + clip, sockets: [{ ground: true }] });
      continue;
    }
    if (nestTeamGlow.includes(name)) {
      if (name === nestTeamGlow[team]) choices.push({...base, sockets: [nestGlowMount]});
      continue;
    }
    if ((host === "aurelionsol" || host === "malzahar") && channelSystems[host] === name) {
      const skill = host === "malzahar" ? rules.malzahar.active_skills.find(s => s.kind === "channeled_attack") : undefined;
      choices.push({ ...base, skill: skill?.id, clip: profile.channel ?? profile.actions?.channel.clips[0],
        sockets: [{ ...channelSockets[name], beamDistance: rules[host].range }] });
      continue;
    }
    if (name === "thorn_spitter/buff" && (host === "thorn_spitter" || host === "vine_lasher")) {
      const skill = rules[host].active_skills[0];
      // Match the enlarged host and the upright star used by both plants in battle.
      choices.push({ ...base, growth: skill.body_scale_multiplier, skill: skill.id, duration: skill.duration,
        sockets: [{ bone: unitEffectSockets[name], yaw: 0 }] });
      continue;
    }
    const area = tentacleAreas[name];
    if (host === "soul_tentacle" && area) {
      const clip = profile.attacks[0].clip;
      const marker = attackClipMarker(profile, clip)!;
      const interval = ticksAt(rules.soul_tentacle.interval);
      // The first step already advances the windup. Both tracks meet at Attack1's contact pose.
      const windup = Math.ceil(interval * attackTiming.soul_tentacle.base.attack[0] / 1e6) - 1;
      const slam = name === "soul_tentacle/slam";
      const start = slam ? -windup : 0;
      choices.push({ ...base, clip,
        motion: { key: "attack", clip, start, marker, release: start + windup, end: slam ? start + interval : windup },
        sockets: [{ ground: true, yaw: team ? 0 : Math.PI, z: team ? area.offsetZ : -area.offsetZ }],
      });
      continue;
    }
    if (host === "void_gate" && name.startsWith("void_gate/")) {
      const clip = name.endsWith("/death") ? profile.death.clip : name.endsWith("/spit") ?
        profile.additive : name.endsWith("/spawn") ? profile.deploy : profile.idle;
      const motion = clip && name === "void_gate/spawn"
        ? nativeDeployment(clip, 0, ticksAt(rules.void_gate.deploy_time)) : undefined;
      choices.push({ ...base, clip, motion, sockets: [{ bone: "Buffbone_Ground" }] });
      continue;
    }
    if (profile.asset === "void_spawn" && name.startsWith("void_spawn/")) {
      if (name === voidEmpowerment.system) {
        const growth = rule.active_skills?.find(s => s.kind === "sacrifice_empower")?.body_scale_multiplier;
        if (growth) for (const clip of [profile.idle, profile.run]) {
          choices.push({ ...base, growth, clip, label: rule.name + (clip === profile.idle ? " · 待机" : " · 跑动"),
            sockets: [{ bone: voidEmpowerment.socket }] });
        }
      } else if (name === "void_spawn/spawn" || name === "void_spawn/trail") {
        const splat = name === "void_spawn/spawn";
        choices.push({ ...base, clip: voidBirth.clip, start: splat ? voidBirth.seconds : 0,
          sockets: [{ bone: splat ? voidBirth.socket : "Thorax" }] });
      } else if (name === "void_spawn/death") {
        choices.push({ ...base, clip: profile.death.clip, sockets: [{ bone: voidImpact.socket, yaw: 0 }] });
      } else {
        const burst = name === "void_spawn/burst";
        const bone = burst ? voidImpact.socket : name === "void_spawn/energy" ? voidBirth.socket : "Buffbone_Glb_Weapon_1";
        choices.push({ ...base, clip: profile.attacks[0].clip, start: burst ? voidImpact.seconds : 0,
          sockets: [{ bone, yaw: burst ? undefined : 0 }] });
      }
      continue;
    }
    if (name === "fiddlesticks/channel") {
      choices.push({ ...base, clip: profile.channel, sockets: [{ bone: unitEffectSockets[name] }] });
      continue;
    }
    if (name === "fiddlesticks/awaken" || name === "fiddlesticks/eye_flash") {
      choices.push({ ...base, clip: profile.idle, sockets: [
        { bone: unitEffectSockets[name], yaw: name === "fiddlesticks/awaken" ? 0 : undefined },
      ] });
      continue;
    }
    if (name === "reksai/buff") {
      choices.push({ ...base, label: rule.name + " · 双爪", sockets: clawBones.map(bone => ({ bone })), onlyLayers: frenzyClaws });
      continue;
    }
    if (name === "reksai/swipe" || name === "reksai/swipe_second") {
      const clip = name === "reksai/swipe" ? "Spell1" : "Spell1B";
      choices.push({ ...base, clip, sockets: [{ ground: true }] });
      continue;
    }
    if (profile.deploy && (name === "reksai/emerge_cast" || name === "reksai/knockup")) {
      const seconds = rules.reksai.deploy_time;
      choices.push({ ...base, clip: profile.deploy, sockets: [{ ground: true }],
        motion: nativeDeployment(profile.deploy, 0, ticksAt(seconds)) });
      continue;
    }
    if (name === standardAuraSystem || name === "queen_nest/sleep" || name === "queen_nest/anger") {
      choices.push({ ...base, sockets: [{ ground: true }] });
      continue;
    }
    if (host === "evolution_turret" && name === "evolution_turret/spawn") {
      choices.push({ ...base, sockets: [{ ground: true }], skill: "evolution_turret.hextech-repair" });
      continue;
    }
    // Both attack clips use Rocket, with a flash before the release marker.
    if (host === "evolution_turret" && (name === "evolution_turret/cast" || name === "evolution_turret/missile")) {
      const { range, projectile_speed } = rules.evolution_turret;
      for (const [i, { clip }] of profile.attacks.entries()) {
        const label = rule.name + " · 普攻 " + (i + 1);
        if (name === "evolution_turret/missile") {
          choices.push({ ...base, clip, label, start: attackClipMarker(profile, clip),
            flight: { distance: range, seconds: range / projectile_speed }, sockets: [{ bone: profile.hand }] });
        } else {
          const action = animationClipEffects(profile.asset, clip);
          const event = action?.events.find(e => e.system === name);
          if (action && event) choices.push({ ...base, clip, label,
            start: (event.frame ?? 0) / action.fps, sockets: [{ bone: event.bone }] });
        }
      }
      continue;
    }
    if (host === "apex_turret") {
      const turret = rules.apex_turret;
      const laser = name === "heimerdinger/charged";
      if (laser || name === "apex_turret/shell") {
        const skill = turret.active_skills[0];
        const attack = laser ? profile.empoweredAttack! : profile.attacks[0];
        const distance = laser ? skill.length : turret.range;
        const seconds = distance / (laser ? skill.projectile_speed : turret.projectile_speed);
        choices.push({ ...base, clip: attack.clip, skill: laser ? skill.id : undefined,
          start: laser ? profile.empoweredAttack!.marker : attackClipMarker(profile, attack.clip),
          flight: { distance, seconds }, scale: laser ? scale : 1, sockets: [{ bone: profile.hand }] });
        continue;
      }
      if (name === "apex_turret/blast") {
        choices.push({ ...base, scale: 1, sockets: [{ ground: true, z: turret.range }] });
        continue;
      }
      if (name === "apex_turret/death") {
        const { clip, ticks } = profile.death;
        choices.push({ ...base, clip, sockets: [{ bone: "Root" }], scale: effectBody(profile.asset, 0, profile.scale).nativeScale!,
          motion: { key: "death", clip, start: 0, end: ticks } });
        continue;
      }
    }
    if (swing) {
      choices.push({...base, skill: alternateForm ? "aatrox.world-ender" : undefined, clip: swing[0], start: swing[1].time, sockets: [{bone: "C_Buffbone_GLB_Layout_Loc"}]});
      continue;
    }
    if (host === "azir" && name === "azir/beam") {
      const interval = ticksAt(rules.azir.interval);
      const windup = Math.ceil(interval * attackTiming.azir.base.attack[0] / 1e6) - 1;
      for (const [i, { clip, start }] of attackReleasePoses(profile).entries()) {
        choices.push({ ...base, clip, label: rules.azir.name + " · 普攻 " + (i + 1),
          sockets: [{ bone: profile.hands![0], beamDistance: rules.azir.range }],
          duration: systems[name].duration,
          motion: { key: "attack:hit", clip, clipStart: start, clipEnd: profile.timing?.attack_hit_clip_ranges?.[i]?.[1],
            start: 0, end: interval - windup } });
      }
      continue;
    }
    if (host === "blitzcrank" && (name === "blitzcrank/qmis" || name === "blitzcrank/qreturn")) {
      const { auto_pull_range: distance, auto_pull_flight: out, auto_pull_duration: back } = rules.blitzcrank;
      const clip = profile.actions!.auto_pull.clips[0];
      const returning = name === "blitzcrank/qreturn";
      const release = returning ? -ticksAt(out) : 0;
      const seconds = returning ? back : out;
      choices.push({ ...base, clip, duration: seconds, hook: { distance, seconds, returning },
        sockets: [{ bone: unitEffectSockets["blitzcrank/qcas"] }],
        motion: { key: "auto_pull", clip, start: release, release, marker: hookReleaseMarker,
          end: release + ticksAt(out + back) } });
      continue;
    }
    if (host === "sivir" && (name === "sivir/blade" || name === "sivir/return")) {
      const back = name === "sivir/return";
      const seconds = secondsAt(bladeTurnTicks + Number(back));
      const pose = attackReleasePoses(profile)[0];
      const start = (pose.start ?? 0) + (back ? secondsAt(bladeTurnTicks) : 0);
      const catchCue = back && profile.actions?.["attack:return"];
      choices.push({ ...base, ...pose, start,
        continuation: catchCue ? { clip: catchCue.clips[0], at: start + seconds, duration: catchCue.durations?.[0] } : undefined,
        sockets: [{ bone: profile.hands![0] }], scale: missile({ sourceKind: host })!.scale,
        flight: { distance: rules.sivir.returning_attack_distance, seconds, blade: back ? "back" : "out" },
        duration: seconds + emissionTail(name) });
      continue;
    }
    if (host === "graves" && name === "graves/missile") {
      const { attack_pellets: count, attack_pellet_arc: arc, attack_pellet_distance: distance } = rules.graves;
      const sockets = Array.from({ length: count }, (_, i) => ({
        bone: profile.hands![0], ray: { x: 0, z: 0, angle: (.5 - i / (count - 1)) * arc * Math.PI / 180 },
      }));
      choices.push({ ...base, ...attackReleasePoses(profile)[0], sockets,
        scale: missile({ sourceKind: host })!.scale,
        flight: { distance, seconds: scatterSeconds, scatter: true },
        duration: scatterSeconds + emissionTail(name) });
      continue;
    }
    if (host === "ziggs" && (name === "ziggs/basic" || name.startsWith("ziggs/missile"))) {
      // Use a stationary target at attack range. Subsequent emitters start
      // at their own contact, never at the caster or the moving Bomb joint.
      const { range, projectile_speed, active_skills: [skill] } = rules.ziggs;
      const empowered = name !== "ziggs/basic";
      const bounce = name.endsWith("3") ? 2 : name.endsWith("2") ? 1 : 0;
      const step = projectile_speed / ticksPerSecond;
      const first = Math.ceil(range / step) - 1;
      const hop = Math.ceil(skill.bounce_distance / step);
      const start = bounce ? range + (bounce - 1) * skill.bounce_distance : 0;
      const delay = bounce ? first + (bounce - 1) * hop : 0;
      const seconds = secondsAt(bounce ? hop : first);
      const poses = attackReleasePoses(profile, empowered ? "empowered_attack" : "attack");
      for (const [i, pose] of poses.entries()) {
        choices.push({ ...base, clip: pose.clip, start: pose.start! + secondsAt(delay),
          skill: empowered ? skill.id : undefined, sockets: [{ ground: true }],
          label: empowered ? undefined : rules.ziggs.name + " · 普攻 " + (i + 1),
          scale: missile({ sourceKind: host, empowered, bounce })!.scale,
          flight: { distance: range + bounce * skill.bounce_distance, seconds, bomb: { start, step } },
          duration: seconds + emissionTail(name) });
      }
      continue;
    }
    const volley = rigFor(profile.asset).volley;
    if (volley && range?.flight && range.scale) {
      const cast = profile.casts?.[volley.skill];
      if (cast) {
        const { distance, seconds } = range.flight;
        const scale = range.scale;
        const sockets = (range.rays ?? [range.flight]).map(({x, z, angle}) =>
          ({ bone: volley.socket, ray: {x: x * scale, z: z * scale, angle} }));
        choices.push({ ...base, skill: volley.skill, clip: cast.clip, start: cast.marker, sockets, scale,
          flight: { distance: distance * scale, seconds } });
        continue;
      }
    }
    const blind = host === "teemo" && name === "teemo/blind";
    const pierce = host === "twitch" && name === "twitch/pierce";
    if (blind || pierce) {
      const role = blind ? "empowered_attack" : "active_buff_attack";
      const pose = attackReleasePoses(profile, role)[0];
      const skill = (blind ? rules.teemo : rules.twitch).active_skills[0].id;
      const spray = rules.twitch.active_skills[0];
      const distance = blind ? rules.teemo.range : spray.piercing_distance;
      const speed = blind ? rules.teemo.projectile_speed : rules.twitch.projectile_speed * spray.projectile_speed_multiplier;
      const spawnOffset = pierce ? rules.twitch.radius + rules.twitch.projectile_spawn_offset : undefined;
      const shot = missile({sourceKind: host, empowered: blind, direction: pierce ? {x: 0, y: 1} : undefined});
      if (shot?.system === name && pose?.start !== undefined)
        choices.push({ ...base, ...pose, skill, sockets: [{bone: profile.hands![0]}], scale: shot.scale,
          flight: { distance, seconds: distance / speed, spawnOffset } });
      continue;
    }
    // Ordinary projectiles leave the sampled launch bone once. A projectile
    // with no release marker stays in the standalone motion viewer.
    const shot = missile({sourceKind: host, team, form: alternateForm, baron: name.startsWith("baron/")});
    if (shot?.system === name) {
      const stats = host === "jinx" && alternateForm ? rules.jinx.transformed_stats : unitRules[host];
      const hands = profile.hands ?? (profile.hand ? [profile.hand] : []);
      if (stats?.range && stats.projectile_speed) {
        const flight = { distance: stats.range, seconds: stats.range / stats.projectile_speed };
        const releases = attackReleasePoses(profile);
        for (const [i, bone] of hands.entries()) {
          if (hands.indexOf(bone) !== i) continue;
          const pose = releases[i];
          if (pose?.start === undefined) continue;
          const { clip, start } = pose;
          const label = new Set(hands).size > 1 ? (unitRules[host]?.name ?? host) + " · 普攻 " + (i + 1) : undefined;
          const launch = {...base, clip, start, flight, label, scale: shot.scale, sockets: [{bone}],
            skill: host === "jinx" && alternateForm ? "jinx.switcheroo" : undefined};
          choices.push(launch);
          if (host === "thorn_spitter") {
            const skill = rules.thorn_spitter.active_skills[0];
            choices.push({ ...launch, growth: skill.body_scale_multiplier, skill: skill.id,
              label: rules.thorn_spitter.name + " · " + skill.name });
          }
        }
      }
      continue;
    }
    if (name.startsWith("baron/")) {
      if (aura && (aura.system === name || (host === "siege_minion" && name === siegeCharge.cast))) choices.push({...base,
        clip: name === siegeCharge.cast ? profile.attacks[0].clip : undefined, scale: aura.scale, sockets: [{bone: aura.bone}],
        onlyLayers: name === aura.system ? aura.onlyLayers : undefined});
      continue;
    }
    const cast = unitRules[host]?.active_skills?.flatMap(s => castBindings(s.id ?? "", host)).find(b => b.system === name);
    const idle = skinIdleEffects(host)?.filter(b => b.system === name);
    const action = animationMount(profile.asset, name);
    const structure = host === "princess_tower" ? (team ? "turret/red_idle" : "turret/blue_idle") :
      host === "inhibitor" ? (team ? "inhibitor/idle" : "inhibitor/blue_idle") :
      host === "nexus" ? (team ? "nexus/red_idle" : "nexus/idle") : undefined;
    if (tapRange[name]) {
      const skill = rules.pantheon.active_skills[0];
      const { clip, marker } = profile.casts![skill.id];
      choices.push({...base, skill: skill.id, clip, sockets: [{ground: true}],
        motion: { clip, key: name === "pantheon/tap" ? skill.cast_action.base : skill.cast_action.full,
          start: 0, end: ticksAt(skill.cast_duration), release: ticksAt(skill.impact_delay), marker }});
    } else if (name === "jack_in_the_box/aoe") {
      choices.push({...base, sockets: [{ground: true}], skill: "jack_in_the_box.fright"});
    } else if (name === "jayce/swap_m" || name === "jayce/swap_r") {
      choices.push({...base, clip: profile.idle, sockets: [{ground: true}]});
    } else if (name === "gnar/grow" || name === "gnar/transform" || name === "gnar/revert") {
      const action = name === "gnar/revert" ? "revert" : "transform";
      choices.push({...base, clip: profile.actions?.[action]?.clips[0], sockets: [{ground: true}]});
    } else if (name === "sun_disc/cast") {
      choices.push({...base, clip: profile.attacks[0].clip, clipSocket: true, sockets: [{bone: unitEffectSockets[name]}]});
    } else if (profile.deploy && name === "sun_disc/spawn") {
      choices.push({...base, clip: profile.deploy, sockets: [{ground: true}],
        motion: {key: "deploy", clip: profile.deploy, start: 0, end: ticksAt(rules.sun_disc.deploy_time)}});
    } else if (name === wardDeath.system) {
      const { clip, ticks } = profile.death;
      choices.push({...base, clip, sockets: [{bone: wardDeath.socket}],
        scale: effectBody(profile.asset, 0, profile.scale).nativeScale!,
        motion: {key: "death", clip, start: 0, end: ticks}});
    } else if (name === "sun_disc/death" || name === "powder_keg/explosion") {
      const { clip, ticks, clipEnd } = profile.death;
      choices.push({...base, clip, sockets: [{ground: true}],
        motion: {key: "death", clip, start: 0, end: ticks, clipEnd}});
    } else if (name === "blitzcrank/qcas") {
      const clip = profile.actions!.auto_pull.clips[0];
      const end = ticksAt(rules.blitzcrank.auto_pull_flight + rules.blitzcrank.auto_pull_duration);
      choices.push({ ...base, clip, sockets: [{ bone: unitEffectSockets[name], yaw: 0 }],
        motion: { key: "auto_pull", clip, start: 0, release: 0, marker: hookReleaseMarker, end } });
    } else if (name === "hecarim/qcas" || name === "hecarim/qbuf") {
      choices.push({ ...base, clip: profile.attacks[0].clip, clipSocket: true,
        sockets: [{ bone: cleaveHeightBone, heightOnly: true }] });
    } else if (minigunCast || name === jinxRocket.cast) {
      const clip = profile.attacks[0].clip;
      // Use a level shot along model forward in the isolated viewer.
      const bone = minigunCast ? jinxMinigun.socket : jinxRocket.socket;
      choices.push({...base, clip, clipSocket: true, skill: minigunCast ? "jinx.switcheroo" : undefined,
        start: attackClipMarker(profile, clip), sockets: [{bone, yaw: minigunCast ? Math.PI : 0}]});
    } else if (name === jinxPassive.streaks) {
      choices.push({...base, sockets: [{anchor: "modelBase"}]});
    } else if (name === jinxPassive.burst) {
      choices.push({...base, clipSocket: true, sockets: [{bone: jinxPassive.socket, yaw: 0}]});
    } else if (name === structure) {
      choices.push({...base, scale: effectBody(profile.asset, 0, profile.scale).nativeScale ?? base.scale, sockets:
        [{bone: host === "princess_tower" ? "joint2" : host === "inhibitor" ? "Root" : undefined}]});
    } else if (name === "voidfish_ranged/regeneration") {
      choices.push({...base, duration: rules.voidfish_ranged_single.active_skills[0].duration,
        sockets: [{bone: unitEffectSockets[name], yaw: 0}]});
    } else if (idle?.length) choices.push({...base, clipSocket: true, scale: worldPerParticleUnit,
      sockets: idle.map(slot => slot.bone ? slot : { ...slot, useModelRotation: true })});
    else if (action) {
      if (action.clip === profile.death.clip) {
        const { clip, ticks, clipEnd } = profile.death;
        choices.push({ ...base, clip, sockets: action.sockets, scale: worldPerParticleUnit,
          motion: { key: "death", clip, start: 0, end: ticks, clipEnd } });
        continue;
      }
      const skill = Object.keys(profile.packs ?? profile.casts ?? {}).find(id => effectSkill(host, id) === action.skill);
      const onSpawn = action.sockets[0].scaleTime && action.clip === (profile.roles?.deploy?.[0] ?? profile.deploy);
      choices.push({...base, clipSocket: true, scale: worldPerParticleUnit, sockets: action.sockets, clip: action.clip,
        motion: onSpawn ? { key: "deploy", clip: action.clip, start: 0, end: ticksAt(rule?.deploy_time ?? 1) } : undefined,
        skill: skill ?? action.skill, start: action.start, continuation: action.continuation});
    // Personal shields without a bone start at the wearer’s model origin.
    } else if (["sion_w/Shield", "nocturne/shield", "olaf/shield", "malphite/shield", "demacian_standard/shield"].includes(name)) {
      choices.push({...base, sockets: [{}]});
    } else if (attachment) choices.push({...base, sockets: [attachment]});
    else if (range?.flight || freeMotion.has(name)) continue;
    else if (socketStages[name] || unitEffectSockets[name] || buffEffects[host] === name || ambientEffects[host]?.includes(name) || cast ||
        ["body", "surface"].includes(sizePolicy(name))) {
      const bones = socketStages[name] ?? [unitEffectSockets[name]];
      choices.push({...base, clipSocket: bones.some(Boolean),
        sockets: bones.map(bone => bone ? {bone, targetBone: name === "olaf/buf_glow" ? axeHeads[bone] : undefined} : groundSocket(name))});
    } else if (name.startsWith("minion/") ? name === (team ? "minion/red_birth" : "minion/blue_birth") :
        !/^(turret|inhibitor|nexus|sru_.*minion.*)\//.test(name)) {
      // World-space stages use the unit as a scale reference at their origin.
      choices.push({...base, sockets: [groundSocket(name)]});
    }
  }
  return choices;
}
