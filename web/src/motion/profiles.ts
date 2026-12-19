import attackNodes from "../../../content/attack_nodes.json" with { type: "json" };
import artScales from "../model-art-scales.json" with { type: "json" };
import rigScales from "../model-effect-scales.json" with { type: "json" };
import rosterData from "../roster-models.json" with { type: "json" };
import { ticksPerSecond } from "../battle/time.ts";
import { discDeath } from "../bindings/sun-disc.ts";
import { rigFor } from "./rig.ts";
export { sharedBody } from "./rig.ts";
import type { Unit } from "../battle/frame.ts";

export interface ActionClip {
  clip: string;
  ticks?: number;
  blend?: number;
  outBlend?: number;
}
export interface ActionSequence {
  clips: string[];
  durations?: number[];
  clip_ranges?: [number, number][];
  blend_in?: number;
  blend_out?: number;
  sequence_blend?: number;
}
export interface ModelProfile {
  hands?: string[];
  roles?: Record<string, string[]>;
  actions?: Record<string, ActionSequence>;
  packs?: Record<string, string[]>;
  packFiles?: Record<string, string>;
  air?: boolean;
  timing?: {
    attack_hit_duration?: number | number[];
    attack_clip_ranges?: [number, number][];
    attack_hit_clip_ranges?: [number, number][];
    attack_stance_duration?: number;
    deploy_clip_ratio?: number;
    deploy_durations?: number[];
  };
  followup?: {
    asset: string;
    clip: string;
    ticks?: number;
    immediate: boolean;
  };
  asset: string;
  scale: number;
  barHeight?: number;
  yaw?: number;
  fixedFacing?: boolean;
  deploy?: string;
  deployTail?: boolean;
  channel?: string;
  channelEnter?: string;
  dormant?: string;
  intro?: { hold: string; clip: string; ticks: number };
  idleCycle?: string[];
  additive?: string;
  setupPose?: string;
  events?: Partial<Record<"hit" | "summon", ActionClip>>;
  transitions?: Record<string, ActionClip>;
  clipBlends?: Record<string, number>;
  blends?: { attack: number; idle: number };
  surfaceMode?: "tower" | "crystal" | "effigy";
  idle: string;
  run: string;
  attacks: { clip: string }[];
  death: {
    clip: string;
    ticks: number;
    blend: number;
    clipEnd?: number;
    holdEnd?: boolean;
  };
  hand?: string;
  casts?: Record<string, { clip: string; marker?: number; blend?: number; action?: string }>;
}

// Shared forms keep their own baked rig conversion but use the same art setting.
const sharedArt: Partial<Record<string, keyof typeof artScales>> = {
  anivia_egg: "anivia", kayle_ranged: "kayle",
  enraged_reksai: "reksai", nest_reksai: "reksai",
  "scuttle_crab-death": "scuttle_crab", "void_scuttle_crab-death": "void_scuttle_crab",
};

// The rig table accounts for Skin0 skinScale and units already baked into the GLB.
function modelScaleAtA(asset: string, owner = sharedArt[asset] ?? rigFor(asset).art) {
  const a = artScales[owner as keyof typeof artScales];
  const rig = rigScales[asset as keyof typeof rigScales];
  if (!a || !rig) throw new Error(`Missing model scale for ${asset} (${owner})`);
  return a * 40 / rig;
}

// GLB axes are Y-up / +Z forward. Scales are in battlefield units.
const ashe: ModelProfile = {
  asset: "ashe",
  deploy: "Idle1",
  deployTail: true,
  blends: { attack: 1.2, idle: 2 },
  scale: modelScaleAtA("ashe"),
  idle: "Idle1",
  run: "Run",
  attacks: attacks(["Attack1", "Attack2"]),
  death: { clip: "Death", ticks: 16, blend: 2 },
  hand: "R_hand",
  casts: { "ashe.volley": { clip: "Spell2", marker: 9 / 30, blend: 1 } },
};
function building(
  asset: keyof typeof rigScales,
  idle: string,
  death: string,
  options: Partial<ModelProfile> = {},
): ModelProfile {
  return {
    asset,
    scale: modelScaleAtA(asset, asset.replace(/-(blue|red)$/, "")),
    idle,
    run: idle,
    attacks: [],
    death: { clip: death, ticks: 16, blend: 0 },
    ...options,
  };
}
function attacks(names: string[]) {
  return names.map((clip) => ({ clip }));
}
function laneBuilding(
  kind: "princess_tower" | "nexus" | "inhibitor" | "target_dummy",
  idle: string, death: string, options: Partial<ModelProfile>,
): [ModelProfile, ModelProfile] {
  const profile = (team: "blue" | "red") => {
    const asset = `${kind}-${team}` as const;
    return building(asset, idle, death, options);
  };
  return [profile("blue"), profile("red")];
}

function minions(
  role: "melee" | "ranged" | "siege" | "super",
  clips: string[],
  death: string,
  hand?: string,
): [ModelProfile, ModelProfile] {
  const profile = (side: "order" | "chaos"): ModelProfile => {
    const asset = `${role}-${side}` as const;
    const scale = modelScaleAtA(asset, `${role}_minion`);
    return {
      asset, scale,
      deploy: "Idle1", idle: "Idle1", run: "Run",
      attacks: attacks(clips),
      death: { clip: death, ticks: 10, blend: 0 },
      hand,
    };
  };
  return [profile("order"), profile("chaos")];
}
const standardAttacks = ["Attack1", "Attack2"],
  cannonAttacks = ["Attack1_BASE", "Attack2_BASE"];
const dummy = laneBuilding("target_dummy", "Idle1_Base", "Death", {
  death: { clip: "Death", ticks: 20, blend: 0 },
  events: { hit: { clip: "Hit", blend: 0.8, outBlend: 1.6 } },
  deploy: "Spawn",
});
const effigy = building(
  "scarecrow",
  "fiddlesticks_idle1",
  "fiddlesticks_death_effigies",
  {
    run: "fiddlesticks_run",
    deploy: "fiddlesticks_respawn",
    channel: "fiddlesticks_spell2_channel",
    channelEnter: "fiddlesticks_spell2",
    transitions: {
      "fiddlesticks_spell2_channel>idle": {
        clip: "fiddlesticks_spell2_channel_toidle",
        blend: 0,
        outBlend: 0,
      },
      "fiddlesticks_spell2>idle": {
        clip: "fiddlesticks_spell2_channel_toidle",
        blend: 0,
        outBlend: 0,
      },
      "fiddlesticks_spell2_channel>run": {
        clip: "fiddlesticks_spell2_to_run",
        blend: 0,
        outBlend: 0,
      },
      "fiddlesticks_spell2>run": {
        clip: "fiddlesticks_spell2_to_run",
        blend: 0,
        outBlend: 0,
      },
      "fiddlesticks_spell2_channel_toidle>run": {
        clip: "fiddlesticks_spell2_to_run",
        blend: 2,
        outBlend: 0,
      },
    },
    clipBlends: {
      "fiddlesticks_spell2>fiddlesticks_spell2_channel": 0,
      "fiddlesticks_spell2_to_run>fiddlesticks_spell2": 1.6,
      "fiddlesticks_spell2_channel_toidle>fiddlesticks_spell2": 1.6,
    },
    death: { clip: "fiddlesticks_death_effigies", ticks: 38.8, blend: 1.6 },
    surfaceMode: "effigy",
  },
);
const models: Record<string, ModelProfile | [ModelProfile, ModelProfile]> = {
  ashe,
  melee_minion: minions("melee", standardAttacks, "Death"),
  ranged_minion: minions(
    "ranged",
    standardAttacks,
    "Death",
    "Buffbone_Glb_Weapon_1",
  ),
  siege_minion: minions(
    "siege",
    cannonAttacks,
    "Death",
    "Cannon",
  ),
  super_minion: minions(
    "super",
    standardAttacks,
    "Death_Base",
  ),
  princess_tower: laneBuilding("princess_tower", "Idle1", "Destroyed", {
    hand: "joint2",
    surfaceMode: "tower",
    fixedFacing: true,
  }),
  nexus: laneBuilding("nexus", "Idle1_Base", "Death", {
    intro: {
      hold: "Nexus_spawn_hold.anm",
      clip: "Nexus_spawn.anm",
      ticks: 5.1666667 * ticksPerSecond,
    },
    death: { clip: "Death", ticks: 160, blend: 0 },
    surfaceMode: "crystal",
    fixedFacing: true,
  }),
  inhibitor: laneBuilding("inhibitor", "Idle_Normal1", "Death_Base", {
    barHeight: 2.61 * 40,
    deploy: "SRUAP_ChaosInhibitor_spawn.anm",
    clipBlends: { "SRUAP_ChaosInhibitor_spawn.anm>Idle_Normal1": 0 },
    death: { clip: "Death_Base", ticks: 20, blend: 0, clipEnd: 5 },
    surfaceMode: "crystal",
    yaw: Math.PI,
    fixedFacing: true,
  }),
  target_dummy: dummy,
  training_dummy: dummy,
  training_unit_dummy: dummy,
  apex_turret: building("apex_turret", "Idle1", "Death", {
    hand: "Buffbone_Glb_Weapon_1",
    casts: {
      "apex_turret.hextech-piercing-laser": {
        clip: "Attack_Beam",
        marker: 0.45,
      },
    },
    deploy: "Spawn",
    attacks: attacks(["Attack1"]),
  }),
  evolution_turret: building("evolution_turret", "Idle1", "Death", {
    hand: "Rocket",
    dormant: "Deactivate_Idle",
    transitions: {
      "*>dormant": { clip: "Deactivate" },
      "Deactivate_Idle>*": { clip: "Activate", ticks: 4 },
      "Deactivate>*": { clip: "Activate", ticks: 4 },
    },
    deploy: "Spawn",
    attacks: attacks(standardAttacks),
  }),
  demacian_standard: building(
    "demacian_standard",
    "summonerbeacon_idle",
    "summonerbeacon_death",
    { fixedFacing: true },
  ),
  gold_ward: building(
    "gold_ward",
    "sightward_base_idle",
    "sightward_base_idle_death",
    { deploy: "sightward_base_idlein" },
  ),
  jack_in_the_box: building("jack_in_the_box", "Idle1", "Death", {
    hand: "head",
    attacks: attacks(["Attack1"]),
  }),
  pillar_of_ice: building("pillar_of_ice", "Idle", "Death", {
    barHeight: 3.06 * 40,
    deploy: "Rise",
    fixedFacing: true,
  }),
  powder_keg: building("powder_keg", "Idle1", "Death", {
    events: { hit: { clip: "Timer", blend: 0, outBlend: 1.6 } },
    deploy: "Spawn",
  }),
  queen_nest: building(
    "queen_nest",
    "reksaitunnel_idle1",
    "reksaitunnel_death_open",
    {
      deploy: "reksaitunnel_spawn",
      yaw: Math.PI,
    },
  ),
  scarecrow: effigy,
  fiddlesticks: effigy,
  soul_tentacle: building(
    "soul_tentacle",
    "illaoiminion_idleangry",
    "illaoiminion_death",
    {
      deploy: "illaoiminion_spawn",
      attacks: attacks(["illaoiminion_attack1"]),
      blends: { attack: 2.4, idle: 3.2 },
      death: { clip: "illaoiminion_death", ticks: 16, blend: 1.6 },
    },
  ),
  sun_disc: building("sun_disc", "Idle1_Base", "Death", {
    hand: "joint2",
    deploy: "Spawn",
    attacks: attacks(cannonAttacks),
    idleCycle: [
      "Idle1_Base",
      "Idle1_Base",
      "Idle1_Base",
      "Idle1_Base",
      "Idle2_Base",
      "Idle1_Base",
      "Idle1_Base",
      "Idle2_Base",
      "Idle1_Base",
    ],
    clipBlends: Object.fromEntries(
      [
        "Spawn>Idle1_Base",
        "Spawn>Attack1_BASE",
        "Spawn>Attack2_BASE",
        "Idle2_Base>Attack1_BASE",
        "Idle2_Base>Attack2_BASE",
        "Attack1_BASE>Idle2_Base",
        "Attack2_BASE>Idle2_Base",
        "Idle1_Base>Idle2_Base",
        "Idle2_Base>Idle1_Base",
        "Idle1_Base>Attack1_BASE",
        "Idle1_Base>Attack2_BASE",
        "Attack1_BASE>Idle1_Base",
        "Attack2_BASE>Idle1_Base",
        "Attack1_BASE>Attack2_BASE",
        "Attack2_BASE>Attack1_BASE",
      ].map((edge) => [edge, 0]),
    ),
    death: discDeath,
  }),
  thorn_spitter: building("thorn_spitter", "Idle1", "Death", {
    setupPose: "Buffbones",
    hand: "Buffbone_Glb_Weapon_1",
    deploy: "Up",
    attacks: attacks(["Attack1"]),
  }),
  vine_lasher: building("vine_lasher", "Idle1", "Death", {
    deploy: "Up",
    attacks: attacks(standardAttacks),
  }),
  tombstone: building("tombstone", "Idle1", "Death", {
    barHeight: 1.34 * 40,
    clipBlends: { "Spawn>Idle1": 0 },
    deploy: "Spawn",
  }),
  void_gate: building("void_gate", "Idle1", "Death", {
    deploy: "Spawn",
    additive: "Spit",
    events: { summon: { clip: "Spit", ticks: 0.9333333 * ticksPerSecond } },
    death: { clip: "Death", ticks: 44, blend: 0, holdEnd: true },
  }),
};
const roster: Record<string, ModelProfile[]> = Object.fromEntries(
  Object.entries(rosterData).map(([kind, forms]) => [
    kind,
    forms.map(profile => ({ ...profile, scale: modelScaleAtA(profile.asset) })) as ModelProfile[],
  ]),
);
// Exit keeps the winged rig and switches off the sword extension layer.
export const aatroxExit: ModelProfile = {
  ...roster.aatrox[1],
  actions: undefined,
};
export const modelProfiles = [
  ...new Set([
    ...Object.values(models).flat(),
    ...Object.values(roster).flat(),
  ]),
];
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
): ModelProfile | undefined {
  const forms = roster[unit.kind];
  const transition = unit.visual;
  if (unit.kind === "aatrox" && !unit.alternateForm && transition?.formStart !== undefined &&
      (tick === undefined || tick < transition.formStart + (transition.formTicks ?? 0)))
    return aatroxExit;
  if (forms && unit.visual?.action?.[0] === "death_form") return forms[0];
  if (forms) return (unit.alternateForm && forms[1]) || forms[0];
  const entry = models[unit.kind];
  return Array.isArray(entry) ? entry[unit.team] : entry;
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
    body: rig.body === profile.asset ? profile : forms[0],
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
