import attackNodes from "../../../content/attack_nodes.json" with { type: "json" };
import { rigFor } from "./rig.ts";
export { sharedBody } from "./rig.ts";
import type { Unit } from "../battle/frame.ts";
import { viewTeam } from "../battle/projection.ts";
import { aatroxExit, modelProfiles, models, modelScaleAtA, roster, type ModelProfile } from "./registry.ts";
export { aatroxExit, modelProfiles, type ActionClip, type ActionSequence, type ModelProfile } from "./registry.ts";

interface AttackNode {
  clip: string;
  markerUs: number;
}
export const nativeAttacks: Record<string, Record<string, AttackNode[]>> = attackNodes.profiles;

export function attackClipMarker(profile: ModelProfile, clip: string) {
  const roles = nativeAttacks[profile.asset];
  if (!roles) return undefined;
  for (const nodes of Object.values(roles)) {
    const node = nodes.find((entry) => entry.clip === clip);
    if (node) return node.markerUs / 1e6;
  }
  return undefined;
}

// Split attacks change clips on release. Sample the first hit pose,
// including its authored in-point, for both live shots and mounted previews.
export function attackReleasePoses(profile: ModelProfile, role = "attack") {
  const starts = profile.roles?.[role] ?? profile.attacks.map(a => a.clip);
  const hits = profile.roles?.[role + "_hit"];
  return starts.map((clip, i) => hits?.[i]
    ? { clip: hits[i], start: profile.timing?.attack_hit_clip_ranges?.[i]?.[0] ?? 0 }
    : { clip, start: attackClipMarker(profile, clip) });
}

export function skillPacks(profile: ModelProfile) {
  return Object.keys(profile.packs ?? profile.casts ?? {});
}
export function castPack(profile: ModelProfile, skill?: string | null) {
  if (skill && (profile.packs ?? profile.casts)?.[skill])
    return (
      profile.packFiles?.[skill] ?? profile.asset + "-" + skill.split(".").pop()
    );
}
export function profileFor(
  unit: Pick<Unit, "kind" | "team" | "alternateForm" | "visual">,
  tick?: number,
  viewer = 0,
): ModelProfile | undefined {
  const forms = roster[unit.kind];
  const transition = unit.visual;
  if (unit.kind === "gnar" && transition?.formContact) return forms[1];
  if (unit.kind === "aatrox" && !unit.alternateForm && transition?.formStart !== undefined &&
      (tick === undefined || tick < transition.formStart + (transition.formTicks ?? 0)))
    return aatroxExit;
  if (forms && unit.visual?.action?.[0] === "death_form") return forms[0];
  if (forms) return (unit.alternateForm && forms[1]) || forms[0];
  const entry = models[unit.kind];
  return Array.isArray(entry) ? entry[viewTeam(unit.team, viewer)] : entry;
}
export function alternateProfile(kind: string) {
  return roster[kind]?.[1];
}
const deathBodies = new Map<string, ModelProfile>();
export function followupProfile(
  profile: ModelProfile,
): ModelProfile | undefined {
  const follow = profile.followup;
  if (!follow) return;
  const known =
    modelProfiles.find((p) => p.asset === follow.asset) ??
    deathBodies.get(follow.asset);
  if (known) return known;
  const body = {
    asset: follow.asset,
    scale: modelScaleAtA(follow.asset),
    idle: follow.clip,
    run: follow.clip,
    attacks: [],
    death: { clip: follow.clip, ticks: follow.ticks ?? 20, blend: 0 },
  };
  deathBodies.set(follow.asset, body);
  return body;
}

// Same binding for the asset index, loading, actor swaps and the workbench.
export function modelBinding(profile: ModelProfile, skill?: string | null) {
  const rig = rigFor(profile.asset);
  const forms = roster[rig.family];
  const partner = forms?.[rig.alternate ? 0 : 1];
  return {
    rig,
    body: rig.body === profile.asset ? profile : roster[rig.body][0],
    partner,
    followup: followupProfile(profile),
    pack: castPack(profile, skill),
    winged: rig.mode === "winged" && skill === rig.skill,
  };
}

export function reachableProfiles(kind: string, team: Unit["team"], skill?: string | null) {
  const profile = profileFor({ kind, team });
  if (!profile) return [];
  const { rig, partner } = modelBinding(profile);
  return partner && (!rig.requiresSkill || skill === rig.skill) ? [profile, partner] : [profile];
}
