import maps from "../../content/maps.json";
import data from "../../content/battle_rules.json";
import scales from "./model-effect-scales.json";
import {
  alternateProfile,
  profileFor,
  type ModelProfile,
} from "./battle-motion";

export const board = maps.find((m) => m.id === "training-crossing")!;
export const cols = board.width / board.tile,
  rows = board.height / board.tile;
const storageKey = "workbench.model-comparison.v2";

interface Rule {
  type: string;
  name: string;
  radius?: number;
  footprint_tiles?: number[];
  transformed_stats?: Partial<Rule>;
}
// Lane structures are defined by UnitDef::tower and UnitDef::nexus in the battle core.
const rules: Record<string, Rule> = {
  ...data,
  princess_tower: { type: "building", name: "防御塔", radius: 50, footprint_tiles: [3, 3] },
  nexus: { type: "building", name: "基地水晶", radius: 60, footprint_tiles: [4, 4] },
};
const shortNames: Record<string, string> = {
  jayce: "杰斯",
  jinx: "金克斯",
  gnar: "小纳尔",
};
export interface Spec {
  id: string;
  name: string;
  kind: string;
  team: number;
  alternateForm: boolean;
  profile: ModelProfile;
  building: boolean;
  width: number;
  depth: number;
  radius: number;
  native?: number;
}
export const specs = new Map<string, Spec>();
for (const [kind, rule] of Object.entries(rules)) {
  const base = profileFor({ kind, team: 0 });
  if (!base || rule.radius === undefined) continue;
  const red = profileFor({ kind, team: 1 });
  const alternate = alternateProfile(kind);
  const variants = [
    base,
    ...(red && red !== base ? [red] : []),
    ...(alternate ? [alternate] : []),
  ];
  for (const profile of variants) {
    const alt = profile === alternate,
      team = Number(profile === red && red !== base);
    const stats = alt ? { ...rule, ...rule.transformed_stats } : rule;
    const [width, depth] = stats.footprint_tiles ?? [1, 1];
    const prefix = red !== base ? (team ? "红" : "蓝") : "";
    const name = prefix + (alt ? stats.name : (shortNames[kind] ?? rule.name));
    const id = [kind, team, Number(alt)].join("/");
    specs.set(id, {
      id,
      name,
      kind,
      team,
      alternateForm: alt,
      profile,
      building: stats.type === "building",
      width,
      depth,
      radius: stats.radius ?? rule.radius,
      native: (scales as Record<string, number>)[profile.asset],
    });
  }
}
export interface Piece {
  id: string;
  spec: string;
  col: number;
  row: number;
  scale: number;
  radius: number;
}
function defaultScale(spec: Spec) {
  return spec.native ? (spec.profile.scale * spec.native) / 40 : 1;
}
export function piece(
  spec: Spec,
  col: number,
  row: number,
  scale = defaultScale(spec),
): Piece {
  return {
    id: Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) =>
      n.toString(36),
    ).join("-"),
    spec: spec.id,
    col,
    row,
    scale,
    radius: spec.radius,
  };
}
export function sceneScale(p: Piece, s: Spec) {
  return s.native ? (p.scale * 40) / s.native : s.profile.scale * p.scale;
}
function startingLayout() {
  const result: Piece[] = [];
  function add(
    kind: string,
    col: number,
    row: number,
    scale?: number,
    team = 0,
    alt = 0,
  ) {
    result.push(
      piece(specs.get([kind, team, alt].join("/"))!, col, row, scale),
    );
  }
  for (const team of [0, 1]) {
    add("nexus", 1, team ? 1 : 27, undefined, team);
    add("inhibitor", 1, team ? 6 : 23, undefined, team);
    add("princess_tower", 1, team ? 11 : 18, undefined, team);
    ["melee", "ranged", "siege", "super"].forEach((kind, i) =>
      add(kind + "_minion", team ? 18 : 13, [27, 20, 11, 4][i], undefined, team),
    );
  }
  add("aatrox", 8, 26);
  add("jayce", 8, 22);
  add("jinx", 8, 18, 0.01);
  add("gnar", 8, 11, 0.01);
  add("gnar", 8, 5, 0.01, 0, 1);
  return result;
}
// Persist explicit size edits. Pieces at the profile default follow later art configuration edits.
export function saveLayout(pieces: Piece[]) {
  const saved = pieces.map(p => {
    const scale = defaultScale(specs.get(p.spec)!);
    return Math.abs(p.scale - scale) < 1e-12 ? { ...p, scale: null } : p;
  });
  localStorage.setItem(storageKey, JSON.stringify(saved));
}

export function loadLayout(): Piece[] {
  try {
    const saved = localStorage.getItem(storageKey);
    const values: Piece[] = JSON.parse(saved ?? localStorage.getItem("workbench.model-comparison.v1") ?? "null");
    if (
      Array.isArray(values) &&
      new Set(values.map((p) => p.id)).size === values.length &&
      values.every((p) => {
        const s = specs.get(p.spec);
        if (s && p.scale === null) p.scale = defaultScale(s);
        return (
          s &&
          typeof p.id === "string" &&
          Number.isFinite(p.scale) &&
          p.scale > 0 &&
          Number.isFinite(p.radius) &&
          p.radius >= 0 &&
          Number.isInteger(p.col) &&
          Number.isInteger(p.row) &&
          p.col >= 0 &&
          p.row >= 0 &&
          p.col + s.width <= cols &&
          p.row + s.depth <= rows
        );
      })
    ) {
      if (saved === null) {
        // Upgrade the previous defaults while retaining placement and custom edits.
        for (const p of values) {
          const s = specs.get(p.spec)!;
          const oldRadius = ({ princess_tower: 54, nexus: 72, aatrox: 21,
            gnar: s.alternateForm ? 27 : 15 } as Record<string, number>)[s.kind];
          if (p.radius === oldRadius) p.radius = s.radius;
          const oldSceneScale = ({ princess_tower: 0.4, nexus: 0.2136, inhibitor: 30.4,
            "gnar-alt": 40 } as Record<string, number>)[s.alternateForm ? s.profile.asset : s.kind];
          if (s.native && oldSceneScale && (Math.abs(p.scale - oldSceneScale * s.native / 40) < 1e-12 ||
            (s.profile.asset === "gnar-alt" && p.scale === 0.009))) {
            p.scale = s.profile.scale * s.native / 40;
          }
        }
      }
      return values;
    }
  } catch {
    /* Start with the comparison lineup when storage is unavailable. */
  }
  return startingLayout();
}
export function freeCell(s: Spec, pieces: Piece[]) {
  for (let col = 0; col <= cols - s.width; col++) {
    for (let row = 0; row <= rows - s.depth; row++) {
      if (
        !pieces.some((p) => {
          const other = specs.get(p.spec)!;
          return (
            col < p.col + other.width &&
            p.col < col + s.width &&
            row < p.row + other.depth &&
            p.row < row + s.depth
          );
        })
      )
        return { col, row };
    }
  }
}
