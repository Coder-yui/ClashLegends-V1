import { AnimationAction, AnimationClip } from "three";

// Keep the weighted poses that were on screen at interruption. The incoming
// action may use the same clip at a different time (run → idle → run).
export class MotionBlend {
  readonly outgoing = new Map<AnimationAction, number>();
  private copies = new Set<AnimationAction>();

  private stop(action: AnimationAction) {
    action.stop();
    if (this.copies.delete(action)) action.getMixer().uncacheClip(action.getClip());
  }

  begin(previous: AnimationAction | undefined, base: AnimationAction | undefined,
        next: AnimationAction, nextBase?: AnimationAction) {
    const sources = new Set(this.outgoing.keys());
    if (previous) sources.add(previous);
    if (base) sources.add(base);
    this.outgoing.clear();
    for (let source of sources) {
      if (!source.isScheduled()) continue;
      const weight = source.getEffectiveWeight();
      if (weight < 1e-6) {
        this.stop(source);
        continue;
      }
      if (source === next || source === nextBase) {
        // Share immutable tracks, but give the held sample its own mixer time.
        const { name, duration, tracks } = source.getClip();
        const held = source.getMixer().clipAction(new AnimationClip(name, duration, tracks));
        held.time = source.time;
        held.paused = true;
        held.setEffectiveWeight(weight).play();
        this.copies.add(held);
        source = held;
      }
      this.outgoing.set(source, weight);
    }
  }

  sample(elapsed: number, duration: number) {
    // Subtracting the start tick can leave an authored 3.2-step blend
    // infinitesimally short of its endpoint. Retire the outgoing pose here.
    const weight = duration > 0 && elapsed < duration - 1e-9 ? Math.max(0, elapsed / duration) : 1;
    let remaining = 0;
    for (const [old, from] of this.outgoing) {
      // A masked pair has one weight shared across disjoint channels.
      if (!/:(legs|body)$/.test(old.getClip().name)) remaining += from;
      old.setEffectiveWeight(from * (1 - weight));
      if (weight === 1) this.stop(old);
    }
    if (weight === 1) this.outgoing.clear();
    return Math.max(0, 1 - (1 - weight) * remaining);
  }
}
