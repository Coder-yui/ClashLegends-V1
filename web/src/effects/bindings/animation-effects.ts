import clips from "../../../../content/animation_effects.json" with { type: "json" };

type ParticleEvent = {
  system: string;
  frame?: number;
  endFrame?: number;
  bone?: string;
  scaleTime?: boolean;
  finish?: boolean;
  loop?: boolean;
  detach?: { clipDuration: number; position: number[]; rotation: number[] };
};
type Clip = { fps: number; skill?: string; events: ParticleEvent[] };
const byRig: Record<string, Record<string, Clip>> = clips;

export function animationClipEffects(rig: string, clip: string) {
  return byRig[sharedRigs[rig] ?? rig]?.[clip];
}

const sharedRigs: Record<string, string> = {
  fiddlesticks: "scarecrow",
  "jayce-alt": "jayce",
  nest_reksai: "reksai",
  olaf_single: "olaf",
  shurima_guard: "sand_soldier",
};
export function animationEffectSystems(
  kind: string,
  skills: readonly string[],
) {
  return Object.entries(byRig[sharedRigs[kind] ?? kind] ?? {})
    .filter(([name, clip]) => {
      if (kind === "scarecrow" && name === "fiddlesticks_run") return skills.includes("scarecrow.dread-effigy");
      return !clip.skill || skills.includes(clip.skill);
    })
    .flatMap(([, clip]) => clip.events.map((event) => event.system));
}

// Inspect one authored clip at a time. Simultaneous sockets in that clip share a pose.
export function animationMount(rig: string, system: string) {
  for (const [clip, rule] of Object.entries(byRig[sharedRigs[rig] ?? rig] ?? {})) {
    const events = rule.events.filter(e => e.system === system && !e.detach);
    if (events.length) {
      const frame = events[0].frame ?? 0;
      return { clip, skill: rule.skill, start: frame / rule.fps, sockets: events.filter(e => (e.frame ?? 0) === frame) };
    }
  }
}
