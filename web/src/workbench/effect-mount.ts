import { burrowEmergence, clawBones, frenzyClaws } from "../bindings/reksai";
import { standardAuraSystem } from "../bindings/demacian-standard";
import { voidBirth, voidImpact } from "../bindings/void-spawn";
import { wardDeath } from "../effects/special/gold-ward";
import { tapRange } from "../effects/bindings/pantheon";
import { ticksAt } from "../battle/time";
import { jinxMinigun, jinxMinigunSystems, jinxPassive, jinxRocket } from "../effects/bindings/jinx-effects";
import { sourceSize } from "../effects/size/spell-references";
import rules from "../../../content/battle_rules.json" with { type: "json" };
import { animationClipEffects, animationMount } from "../effects/bindings/animation-effects";
import { aatroxSwingEvents } from "../effects/bindings/unit-presentation";
import { attackClipMarker, profileFor, type Motion, type ModelProfile } from "../motion/index";
import {
  type TargetAttachment, ambientEffects, baronMount, effectSkill, missile, receiverHitSystems, bearFireBones, buffEffects, cardAttachments, castBindings, siegeCharge, skinIdleEffects, skinIdleHost,
  contactAnchor, jayceEffectSockets, stagedSystems, strutBones, unitEffectSockets, wallopSwing,
} from "../effects/bindings/units";
import {
  fixedEffectScale,
  phaseScales,
  ruleEffectScale,
  haymakerNearEdge,
  haymakerScale,
} from "../effects/size/calibration";
import { effectBody, worldPerParticleUnit } from "../effects/size/dimensions";
import { sizePolicy } from "../effects/size/policy";
import { workbenchEffectRange } from "./effect-range";
import { stageScale } from "./effect-size";

type Socket = Partial<TargetAttachment> & { ground?: boolean; x?: number; z?: number; bone?: string; targetBone?: string; yaw?: number };
type PreviewMount = {
  kind: string; team: number; profile: ModelProfile; radius: number; growth: number;
  flight?: { distance: number; seconds: number };
  motion?: Motion; label?: string; alternateForm?: boolean;
  onlyLayers?: ReadonlySet<string>; scale: number; sockets: Socket[]; clip?: string; skill?: string; start?: number;
};
const unitRules: Record<string, { type?: string; radius?: number; transformed_stats?: { radius?: number }; range?: number; projectile_speed?: number; name?: string; active_skills?: {id?: string; kind?: string; body_scale_multiplier?: number}[] }> = rules;
export const mountLabel = (m: PreviewMount) => (m.team ? "红方" : "蓝方") + " · " + (m.label ?? unitRules[m.kind]?.name ?? m.kind);

const socketStages: Record<string, string[]> = {
  "aatrox/passive_sheathe": ["C_Buffbone_GLB_Layout_Loc"],
  "azir/cast1": ["Weapon"], "azir/cast2": ["Weapon"], "azir/shield": ["Root"],
  "kassadin/idle_blade": ["BUFFBONE_GLB_WEAPON_1"],
  "olaf/r_buff_weap": ["R_BUFFBONE_GLB_HAND_LOC", "L_BUFFBONE_GLB_HAND_LOC"],
  "olaf/cas": ["R_BUFFBONE_GLB_HAND_LOC", "L_BUFFBONE_GLB_HAND_LOC"],
  "olaf/buf_glow": ["R_weapon", "L_weapon"],
  ...bearFireBones,
  "demacian_standard/flag": ["root"],
  "pix/siphon": ["spine"], "ziggs/passive": ["Bomb"],
  ...jayceEffectSockets,
};
for (const [side, bone] of Object.entries(strutBones)) {
  socketStages["missfortune_w/" + side] = socketStages["missfortune_w/end_" + side] = [bone];
}

const freeMotion = new Set([...stagedSystems.pantheon, "azir/beam", "aurelionsol_q", "malzahar/grasp", "fiddlesticks/tether",
  "blitzcrank/qmis", "blitzcrank/qreturn", "reksai/travel", "sona/wave", "soul_tentacle/slam",
  "soul_tentacle/indicator_blue", "soul_tentacle/indicator_red", "aurelionsol_r/wave",
  "twistedfate/fan", "twistedfate/blue", "twistedfate/red", "teemo/blind", "twitch/pierce",
  "gwen_tristana/missile", "kayle/native/wave", "kayle/native/sword", "ziggs/basic",
  "ziggs/missile", "ziggs/missile2", "ziggs/missile3", "aurelionsol_r/missile", "aurelionsol_r/strong_missile"]);

// Summons and transformations may be listed under their parent card.
function stageHost(kind: string, name: string) {
  if (name.startsWith("queen_nest/")) return "queen_nest";
  if (kind === "queen_nest" && name.startsWith("reksai/"))
    return name.includes("/anim_") ? "nest_reksai" : "enraged_reksai";
  if (kind === "void_gate" && name.startsWith("void_spawn/")) return "void_spawn_single";
  if (kind === "void_spawn" && (name === "void_spawn/trail" || name === "void_spawn/spawn")) return "void_spawn_single";
  if (name === "fiddlesticks/hand_sparks") return "fiddlesticks";
  if (kind === "ivern" && (name.startsWith("daisy/") || name === "ivern/spawn")) return "daisy";
  if (kind === "azir" && (name.startsWith("sand_soldier/") || name === "azir/spawn")) return "sand_soldier";
  if (kind === "lulu" && name === "lulu/pix") return "pix";
  if (kind === "kayle" && name === "kayle/native/sword") return "kayle_ranged";
  if (kind === "kayn" && name.startsWith("kayn/assassin_")) return "kayn_assassin";
  if (kind === "malzahar" && name === "malzahar/spawn") return "voidling";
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
      choices.push({ kind: "super_minion", team, profile, radius: rules.super_minion.radius,
        growth: 1, scale, sockets: [socket] });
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
    ["melee_minion", "ranged_minion", "siege_minion", "super_minion"] : members.length ? [...members] : [kind];
  if (!candidates.some(host => profileFor({ kind: host, team: 0 }))) candidates.push(family);
  const hosts = [...new Set(candidates.filter((k): k is string => !!k && !!profileFor({kind: k, team: 0})))];
  for (const host of hosts) for (const team of [0, 1]) {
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
    if (host === "void_gate" && name.startsWith("void_gate/")) {
      const clip = name.endsWith("/death") ? profile.death.clip : name.endsWith("/spit") ?
        profile.additive : name.endsWith("/spawn") ? profile.deploy : profile.idle;
      choices.push({ ...base, clip, sockets: [{ bone: "Buffbone_Ground" }] });
      continue;
    }
    if (profile.asset === "void_spawn" && name.startsWith("void_spawn/")) {
      if (name === "void_spawn/spawn" || name === "void_spawn/trail") {
        const splat = name === "void_spawn/spawn";
        choices.push({ ...base, clip: voidBirth.clip, start: splat ? voidBirth.seconds : 0,
          sockets: [splat ? { bone: voidBirth.socket, yaw: 0 } : { bone: "Thorax" }] });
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
        motion: burrowEmergence(profile.deploy, 0, ticksAt(seconds)) });
      continue;
    }
    if (name === standardAuraSystem || name.startsWith("queen_nest/")) {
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
    // Ordinary projectiles leave the sampled launch bone once. A projectile
    // with no release marker stays in the standalone motion viewer.
    const shot = missile({sourceKind: host, team, form: alternateForm, baron: name.startsWith("baron/")});
    if (shot?.system === name) {
      const stats = host === "jinx" && alternateForm ? rules.jinx.transformed_stats : unitRules[host];
      const hands = profile.hands ?? (profile.hand ? [profile.hand] : []);
      if (stats?.range && stats.projectile_speed) {
        const flight = { distance: stats.range, seconds: stats.range / stats.projectile_speed };
        for (const [i, bone] of hands.entries()) {
          if (hands.indexOf(bone) !== i) continue;
          const clip = profile.attacks[i]?.clip;
          const start = clip && attackClipMarker(profile, clip);
          if (typeof start !== "number") continue;
          const label = new Set(hands).size > 1 ? (unitRules[host]?.name ?? host) + " · 普攻 " + (i + 1) : undefined;
          choices.push({...base, clip, start, flight, label, scale: shot.scale, sockets: [{bone}],
            skill: host === "jinx" && alternateForm ? "jinx.switcheroo" : undefined});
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
      choices.push({...base, clip: profile.attacks[0].clip, sockets: [{bone: unitEffectSockets[name]}]});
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
    } else if (minigunCast || name === jinxRocket.cast) {
      const clip = profile.attacks[0].clip;
      // Use a level shot along model forward in the isolated viewer.
      const bone = minigunCast ? jinxMinigun.socket : jinxRocket.socket;
      choices.push({...base, clip, skill: minigunCast ? "jinx.switcheroo" : undefined,
        start: attackClipMarker(profile, clip), sockets: [{bone, yaw: minigunCast ? Math.PI : 0}]});
    } else if (name === jinxPassive.streaks) {
      choices.push({...base, sockets: [{anchor: "modelBase"}]});
    } else if (name === jinxPassive.burst) {
      choices.push({...base, sockets: [{bone: jinxPassive.socket, yaw: 0}]});
    } else if (name === structure) {
      choices.push({...base, scale: effectBody(profile.asset, 0, profile.scale).nativeScale ?? base.scale, sockets:
        [{bone: host === "princess_tower" ? "joint2" : host === "inhibitor" ? "Root" : undefined}]});
    } else if (name === "voidfish_ranged/regeneration") {
      choices.push({...base, sockets: [{bone: unitEffectSockets[name], yaw: 0}]});
    } else if (idle?.length) choices.push({...base, scale: worldPerParticleUnit, sockets: idle});
    else if (action) {
      const skill = Object.keys(profile.packs ?? profile.casts ?? {}).find(id => effectSkill(host, id) === action.skill);
      choices.push({...base, scale: worldPerParticleUnit, sockets: action.sockets, clip: action.clip,
        skill: skill ?? action.skill, start: action.start});
    // Personal shields without a bone start at the wearer’s model origin.
    } else if (["sion_w/Shield", "nocturne/shield", "olaf/shield", "malphite/shield", "demacian_standard/shield"].includes(name)) {
      choices.push({...base, sockets: [{}]});
    } else if (attachment) choices.push({...base, sockets: [attachment]});
    else if (range?.flight || freeMotion.has(name)) continue;
    else if (socketStages[name] || unitEffectSockets[name] || buffEffects[host] === name || ambientEffects[host]?.includes(name) || cast ||
        ["body", "surface"].includes(sizePolicy(name))) {
      const bones = socketStages[name] ?? [unitEffectSockets[name]];
      choices.push({...base,
        sockets: bones.map(bone => bone ? {bone} : groundSocket(name))});
    } else if (name.startsWith("minion/") ? name === (team ? "minion/red_birth" : "minion/blue_birth") :
        !/^(turret|inhibitor|nexus|sru_.*minion.*)\//.test(name)) {
      // World-space stages use the unit as a scale reference at their origin.
      choices.push({...base, sockets: [groundSocket(name)]});
    }
  }
  return choices;
}
