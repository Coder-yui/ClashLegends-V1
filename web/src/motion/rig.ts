import type { Unit } from "../battle/frame.ts";
import roster from "../roster-models.json" with { type: "json" };

// The roster owns actual assets and clip names. These policies describe how
// multiple profiles are assembled and whether an existing mixer can survive.
interface RigPolicy {
  mode: "replace" | "shared" | "merge-stances" | "weapon-swap" | "winged";
  skill?: string;
  requiresSkill?: boolean;
  reveals?: (unit: Unit) => boolean;
  independentScale?: boolean;
  release?: "hands" | "hand";
  volley?: { skill: string; socket: string };
  correction?: "staff" | "sword";
}

const families: Record<string, RigPolicy> = {
  aatrox: {
    mode: "winged", skill: "aatrox.world-ender", requiresSkill: true, correction: "sword",
    reveals: u => !!u.alternateForm || u.visual?.formStart !== undefined || u.visual?.swordLanding !== undefined,
  },
  jinx: {
    mode: "weapon-swap", skill: "jinx.switcheroo", requiresSkill: true,
    reveals: u => !!u.alternateForm || u.visual?.weaponSwapStart !== undefined || u.visual?.formStart !== undefined,
  },
  apex_turret: {
    mode: "replace", skill: "apex_turret.hextech-piercing-laser",
    reveals: u => !!u.visual?.empowered || !!u.attack?.empowered,
  },
  jayce: { mode: "merge-stances" },
  gnar: {
    mode: "replace", independentScale: true, skill: "gnar.rage-burst",
    reveals: u => !!u.alternateForm && !!u.visual?.activeForm,
  },
  sion: { mode: "shared" },
};

const overrides: Record<string, Partial<RigPolicy>> = {
  anivia: { release: "hands" },
  ashe: { release: "hand", volley: { skill: "ashe.volley", socket: "Bow_01" } },
  graves: { release: "hands" },
  ivern: { release: "hands" },
  jinx: { release: "hands" },
  missfortune: { release: "hands" },
  samira: { release: "hands" },
  sivir: { release: "hands" },
  teemo: { release: "hands" },
  tristana: { release: "hands" },
  twisted_fate: { release: "hands", volley: { skill: "twisted_fate.wild-cards", socket: "R_Hand" } },
  twitch: { release: "hands" },
  corki: { release: "hands", volley: { skill: "corki.missile-barrage", socket: "C_BUFFBONE_GLB_CENTER_LOC" } },
  kayle_ranged: { release: "hands" },
  lulu: { release: "hands" },
  malzahar: { release: "hands" },
  pix: { release: "hands" },
  sona: { release: "hands", volley: { skill: "sona.crescendo", socket: "WEAPON" } },
  apex_turret: { release: "hand" },
  evolution_turret: { release: "hand" },
  jack_in_the_box: { release: "hand" },
  thorn_spitter: { release: "hand" },
  gnar: { release: "hands" },
  "ranged-order": { release: "hand" },
  "ranged-chaos": { release: "hand", correction: "staff" },
  "siege-order": { release: "hand" },
  "siege-chaos": { release: "hand" },
};

interface Rig extends RigPolicy {
  family: string;
  body: string;
  alternate: boolean;
  art: string;
}
const rigs = new Map<string, Rig>();
function register(asset: string, family: string, base: string, alternate: boolean, body?: string) {
  const policy = families[family] ?? { mode: "replace" };
  const shared = policy.mode === "winged" || policy.mode === "weapon-swap";
  rigs.set(asset, {
    ...policy, ...overrides[asset], family, alternate,
    body: body ?? (shared ? base : asset),
    art: policy.independentScale ? asset : body ?? base,
  });
}
for (const [kind, forms] of Object.entries(roster)) {
  if (forms.length > 1 && (!families[kind] || forms.length !== 2))
    throw new Error("缺少模型切换策略 " + kind);
  forms.forEach((form, index) =>
    register(form.asset, kind, forms[0].asset, index === 1, "body" in form ? form.body : undefined));
}

export function rigFor(asset: string): Rig {
  if (!rigs.has(asset)) register(asset, asset, asset, false);
  return rigs.get(asset)!;
}

export function sharedBody(asset: string) {
  return rigFor(asset).body;
}

export function reusesRig(from: string, to: string) {
  const rig = rigFor(to);
  return rig.mode !== "replace" && rig.family === rigFor(from).family;
}

export function revealedSkill(unit: Unit) {
  const policy = families[unit.kind];
  if (policy?.reveals?.(unit)) return policy.skill;
}
