import rosterBlends from "../motion-blends.json" with { type: "json" };
import gnarGraphs from "../gnar-animation-graph.json" with { type: "json" };
import swordGraph from "../aatrox-animation-graph.json" with { type: "json" };
import { ticksPerSecond } from "../battle/time.ts";
import { type ModelProfile } from "./profiles.ts";
import { type Motion } from "./timing.ts";

export const swordBridge: Record<string, string> = swordGraph.bridges;
const swordBlendSeconds: Record<string, number> = swordGraph.seconds;
const defaultBlendTicks = 2;

type GnarGraph = (typeof gnarGraphs)[keyof typeof gnarGraphs];
export function gnarGraph(asset: string): GnarGraph | undefined {
  if (asset === "gnar" || asset === "gnar-alt") return gnarGraphs[asset];
}

function gnarBlendTable(graph: GnarGraph) {
  const seconds = new Map<string, number>();
  for (const edge of graph.blends)
    for (const from of edge.from)
      for (const to of edge.to) seconds.set(from + ">" + to, edge.seconds);
  return seconds;
}
const gnarBlends = {
  gnar: gnarBlendTable(gnarGraphs.gnar),
  "gnar-alt": gnarBlendTable(gnarGraphs["gnar-alt"]),
};

function gnarDecision(asset: string, from: string | undefined, to: string) {
  if (asset !== "gnar" && asset !== "gnar-alt") return;
  const nodes: Record<string, string> = gnarGraphs[asset].clipNodes;
  const node = (clip: string) => nodes[clip.toLowerCase().replace(/(?:_anm|\.anm)$/, "")];
  const seconds = gnarBlends[asset].get(node(from ?? "") + ">" + node(to));
  return seconds === undefined
    ? { ticks: defaultBlendTicks, source: "native-default" }
    : { ticks: seconds * ticksPerSecond, source: "native" };
}

export function gnarBlendSeconds(asset: string, from: string | undefined, to: string) {
  const decision = gnarDecision(asset, from, to);
  if (decision) return decision.ticks / ticksPerSecond;
}

// These are sparse, directed TimeBlendData entries. A missing pair leaves the
// project's bridge, exit and entry policies in force. An explicit zero cuts.
const nativeTicks = new Map<string, Map<string, number>>();
for (const [asset, groups] of Object.entries(rosterBlends.assets)) {
  const edges = new Map<string, number>();
  for (const [seconds, target, origins] of groups as [number, string, string[]][])
    for (const origin of origins) edges.set(origin + ">" + target, seconds * ticksPerSecond);
  nativeTicks.set(asset, edges);
}

type Destination = Pick<Motion, "clip" | "blend" | "transitionBlend" | "previousExit">;

export function blendDecision(profile: ModelProfile, from: string | undefined, to: Destination) {
  const gnar = gnarDecision(profile.asset, from, to.clip);
  // A complete native graph owns its missing-edge policy as well as its zeros.
  if (gnar) return gnar;
  if (profile.asset === "aatrox" || profile.asset === "aatrox-alt") {
    const original = (clip?: string) => clip === "Passive_Attack_Ult" ? "Passive_Attack" : clip;
    const seconds = swordBlendSeconds[original(from) + ">" + original(to.clip)];
    if (seconds !== undefined) return { ticks: seconds * ticksPerSecond, source: "native" };
    return { ticks: defaultBlendTicks, source: "native-default" };
  }
  const key = from + ">" + to.clip;
  const native = nativeTicks.get(profile.asset)?.get(key);
  if (native !== undefined) return { ticks: native, source: "native" };
  const edge = profile.clipBlends?.[key] ?? (from ? profile.clipBlends?.["*>" + to.clip] : undefined);
  if (edge !== undefined) return { ticks: edge, source: "edge" };
  if (to.transitionBlend !== undefined) return { ticks: to.transitionBlend, source: "transition" };
  if (to.previousExit !== undefined) return { ticks: to.previousExit, source: "exit" };
  if (to.blend !== undefined) return { ticks: to.blend, source: "entry" };
  return { ticks: defaultBlendTicks, source: "default" };
}

export function motionBlendTicks(profile: ModelProfile, from: string | undefined, to: Destination) {
  return blendDecision(profile, from, to).ticks;
}
