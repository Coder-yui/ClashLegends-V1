import rules from "../../content/battle_rules.json";
import { animationMount } from "./animation-effects";
import { attackHitSystems, impactAnchor } from "./attack-impact";
import type { BodyAnchor } from "./battle-anchors";
import { profileFor, type ModelProfile } from "./battle-motion";
import {
  ambientEffects, baronMount, bearFireBones, buffEffects, cardAttachments, castBindings, siegeCharge, skinIdleEffects, skinIdleHost,
  strutBones, unitEffectSockets,
} from "./effect-bindings";
import { ruleEffectScale } from "./effect-calibration";
import { effectBody, worldPerParticleUnit } from "./effect-size";
import { sizePolicy } from "./effect-size-policy";
import { stageScale } from "./workbench-effect-size";

type Socket = { bone?: string; targetBone?: string; anchor?: BodyAnchor; nativeY?: number };
export type PreviewMount = {
  kind: string; team: number; profile: ModelProfile; radius: number; growth: number;
  onlyLayers?: ReadonlySet<string>; scale: number; sockets: Socket[]; clip?: string; skill?: string; start?: number;
};
const unitRules: Record<string, { radius?: number; name?: string; active_skills?: {id?: string; kind?: string; body_scale_multiplier?: number}[] }> = rules;
export const mountLabel = (m: PreviewMount) => (m.team ? "红方" : "蓝方") + " · " + (unitRules[m.kind]?.name ?? m.kind);

const socketStages: Record<string, string[]> = {
  "aatrox/passive_sheathe": ["C_Buffbone_GLB_Layout_Loc"],
  "azir/cast1": ["Weapon"], "azir/cast2": ["Weapon"], "azir/shield": ["Root"],
  "kassadin/idle_blade": ["BUFFBONE_GLB_WEAPON_1"],
  "olaf/r_buff_weap": ["R_BUFFBONE_GLB_HAND_LOC", "L_BUFFBONE_GLB_HAND_LOC"],
  "olaf/cas": ["R_BUFFBONE_GLB_HAND_LOC", "L_BUFFBONE_GLB_HAND_LOC"],
  "olaf/buf_glow": ["R_weapon", "L_weapon"],
  "airdrop_bear/aura": ["Buffbone_Glb_Ground_Loc"],
  "demacian_standard/flag": ["root"],
  "jinx/passive_buff": ["C_Buffbone_Glb_Center_Loc"],
  "pix/siphon": ["spine"], "ziggs/passive": ["Bomb"],
  "void_spawn/trail": ["Thorax"], "voidfish_ranged/regeneration": ["Root"], "voidfish_ranged/regeneration_glow": ["Head"],
  "reksai/buff": ["L_Buffbone_Glb_Hand_Loc", "R_Buffbone_Glb_Hand_Loc"],
  "jayce/w_ready2": ["BUFFBONE_CSTM_WEAPON_GAP_1", "BUFFBONE_CSTM_WEAPON_GAP_2"],
  "jayce/ready_m": ["BUFFBONE_GLB_WEAPON_1"], "jayce/ready_r": ["BUFFBONE_CSTM_WEAPON_1", "BUFFBONE_CSTM_WEAPON_GAP_1", "BUFFBONE_CSTM_WEAPON_GAP_2"],
  "jayce/stance_m": ["BUFFBONE_GLB_WEAPON_1"], "jayce/stance_hammer": ["BUFFBONE_CSTM_WEAPON_1"], "jayce/stance_r": ["BUFFBONE_CSTM_WEAPON_1"],
};
const attachedScales: Record<string, number> = {
  "azir/cast1": .44, "azir/cast2": .44, "void_spawn/trail": .6,
  "reksai/buff": .32, "olaf/r_buff_weap": .34, "olaf/cas": .204,
  "olaf/buf_glow": .17, "airdrop_bear/aura": ruleEffectScale["airdrop_bear/aura"],
};
for (const [part, bones] of Object.entries(bearFireBones)) socketStages["airdrop_bear/" + part] = bones;
for (const [side, bone] of Object.entries(strutBones)) {
  socketStages["missfortune_w/" + side] = socketStages["missfortune_w/end_" + side] = [bone];
}

export function effectMounts(kind: string, members: string[], name: string, surface: boolean) {
  const choices: PreviewMount[] = [];
  const attachment = cardAttachments[kind]?.[name];
  const receiver = attackHitSystems.includes(name) && impactAnchor(name) !== "world" && sizePolicy(name) !== "range";
  const family = name.split("/")[0];
  const sourceHost = skinIdleHost(name) ?? (family === "airdrop_bear" ? "tibbers" : undefined);
  const candidates = sourceHost ? [sourceHost] : members.length ? [...members] : [kind];
  if (!candidates.some(host => profileFor({ kind: host, team: 0 }))) candidates.push(family);
  const hosts = [...new Set(candidates.filter((k): k is string => !!k && !!profileFor({kind: k, team: 0})))];
  if (!hosts.length && (receiver || attachment || surface)) hosts.push("melee_minion");
  for (const host of hosts) for (const team of [0, 1]) {
    const profile = profileFor({kind: host, team, alternateForm: name === "jayce/stance_m" || name === "jayce/ready_m" || name === "gnar/grow" || name === "gnar/transform"})!;
    const aura = baronMount(host, team);
    const base = { kind: host, profile, team, radius: unitRules[host]?.radius ?? 18, growth: 1,
      scale: stageScale(name, host) };
    if (name.startsWith("baron/") && !receiver) {
      if (aura && (aura.system === name || (host === "siege_minion" && name === siegeCharge.cast))) choices.push({...base,
        clip: name === siegeCharge.cast ? profile.attacks[0].clip : undefined, scale: aura.scale, sockets: [{bone: aura.bone}],
        onlyLayers: name === aura.system ? aura.onlyLayers : undefined,
        growth: unitRules[host]?.active_skills?.find(s => s.id?.endsWith(".hand-of-baron"))?.body_scale_multiplier ?? 1});
      continue;
    }
    const cast = unitRules[host]?.active_skills?.flatMap(s => castBindings(s.id ?? "", host)).find(b => b.system === name);
    const idle = skinIdleEffects(host)?.filter(b => b.system === name);
    const action = animationMount(profile.asset, name);
    const structure = host === "princess_tower" ? (team ? "turret/red_idle" : "turret/blue_idle") :
      host === "inhibitor" ? (team ? "inhibitor/idle" : "inhibitor/blue_idle") :
      host === "nexus" ? (team ? "nexus/red_idle" : "nexus/idle") : undefined;
    if (name === structure) {
      choices.push({...base, scale: effectBody(profile.asset, 0, profile.scale).nativeScale ?? base.scale, sockets:
        [{bone: host === "princess_tower" ? "joint2" : host === "inhibitor" ? "Root" : undefined}]});
    } else if (idle?.length) choices.push({...base, scale: worldPerParticleUnit, sockets: idle});
    else if (action) choices.push({...base, scale: worldPerParticleUnit, sockets: action.sockets, clip: action.clip, skill: action.skill, start: action.start});
    else if (attachment) choices.push({...base, sockets: [attachment]});
    else if (receiver) choices.push({...base, scale: worldPerParticleUnit, sockets: [{anchor: impactAnchor(name) === "head" ? "head" : "center"}]});
    else if (socketStages[name] || unitEffectSockets[name] || buffEffects[host] === name || ambientEffects[host]?.includes(name) || cast || surface ||
        ["body", "fitted", "surface"].includes(sizePolicy(name))) {
      const bones = socketStages[name] ?? [unitEffectSockets[name]];
      choices.push({...base, scale: attachedScales[name] ?? cast?.scale ?? base.scale, sockets: bones.map(bone => ({bone}))});
    }
  }
  return choices;
}
