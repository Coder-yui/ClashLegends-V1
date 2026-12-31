// End of a constant-rate interval, before a speed change or a hold.
export type PhaseBoundary = { tick: number; phase: number; rate: number };

// The anchor moves only on a simulation boundary. Repeated fractional
// samples never advance it. Units are simulation ticks at playback rate 1.
export class PhaseClock {
  private at = 0;
  private phase = 0;
  private rate = 1;
  private boundaries?: PhaseBoundary[];

  constructor(options?: { trackMarkers: boolean }) {
    if (options?.trackMarkers) this.boundaries = [];
  }

  // Earlier loops can no longer supply a marker for this stride.
  changesSince(phase: number) {
    const changes = this.boundaries;
    if (!changes?.length) return;
    while (changes.length && changes[0].phase + 1e-5 < phase) changes.shift();
    return changes.length ? changes : undefined;
  }

  private remember(tick: number) {
    this.boundaries?.push({ tick, phase: this.read(tick), rate: this.rate });
  }

  reset(start: number, rate: number, phase = 0) {
    if (this.boundaries) this.boundaries.length = 0;
    this.at = start;
    this.phase = phase;
    this.rate = rate;
  }

  shift(ticks: number, heldAt?: number) {
    if (ticks > 0 && heldAt !== undefined) this.remember(heldAt);
    this.at += ticks;
  }

  read(tick: number) {
    return this.phase + Math.max(0, tick - this.at) * this.rate;
  }

  sample(tick: number, rate: number, changedAt = Math.floor(tick)) {
    if (rate !== this.rate) {
      const boundary = Math.max(this.at, Math.min(tick, changedAt));
      this.remember(boundary);
      this.phase = this.read(boundary);
      this.at = boundary;
      this.rate = rate;
    }
    return this.read(tick);
  }
}
