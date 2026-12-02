import clips from "../../content/animation_effects.json";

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
  nest_reksai: "reksai",
  olaf_single: "olaf",
  shurima_guard: "sand_soldier",
};
export function animationEffectSystems(
  kind: string,
  skills: readonly string[],
) {
  return Object.values(byRig[sharedRigs[kind] ?? kind] ?? {})
    .filter((clip) => !clip.skill || skills.includes(clip.skill))
    .flatMap((clip) => clip.events.map((event) => event.system));
}
