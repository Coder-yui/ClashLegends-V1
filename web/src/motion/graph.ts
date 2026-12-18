import gnarGraphs from "../gnar-animation-graph.json" with { type: "json" };
import swordGraph from "../aatrox-animation-graph.json" with { type: "json" };
import { ticksPerSecond } from "../battle-time.ts";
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

export function gnarBlendSeconds(asset: string, from: string | undefined, to: string) {
  if (asset !== "gnar" && asset !== "gnar-alt") return;
  const nodes: Record<string, string> = gnarGraphs[asset].clipNodes;
  const node = (clip: string) => nodes[clip.toLowerCase().replace(/(?:_anm|\.anm)$/, "")];
  return gnarBlends[asset].get(node(from ?? "") + ">" + node(to)) ?? defaultBlendTicks / ticksPerSecond;
}

export function motionBlendTicks(profile: ModelProfile, from: string | undefined, to: Pick<Motion, "clip" | "blend">) {
  const gnarSeconds = gnarBlendSeconds(profile.asset, from, to.clip);
  if (gnarSeconds !== undefined) return gnarSeconds * ticksPerSecond;
  const edge = from + ">" + to.clip;
  if (profile.asset === "aatrox" || profile.asset === "aatrox-alt") {
    // The airborne thrust uses the Passive_Attack tracks with a height offset.
    const original = (clip?: string) => clip === "Passive_Attack_Ult" ? "Passive_Attack" : clip;
    const seconds = swordBlendSeconds[original(from) + ">" + original(to.clip)];
    return seconds === undefined ? defaultBlendTicks : seconds * ticksPerSecond;
  }
  return profile.clipBlends?.[edge] ?? to.blend ?? defaultBlendTicks;
}
