// The anchor moves only on a simulation boundary. Repeated fractional
// samples never advance it. Units are simulation ticks at playback rate 1.
export class PhaseClock {
  private at = 0;
  private phase = 0;
  private rate = 1;

  reset(start: number, rate: number, phase = 0) {
    this.at = start;
    this.phase = phase;
    this.rate = rate;
  }

  shift(ticks: number) {
    this.at += ticks;
  }

  read(tick: number) {
    return this.phase + Math.max(0, tick - this.at) * this.rate;
  }

  sample(tick: number, rate: number, changedAt = Math.floor(tick)) {
    if (rate !== this.rate) {
      const boundary = Math.max(this.at, Math.min(tick, changedAt));
      this.reset(boundary, rate, this.read(boundary));
    }
    return this.read(tick);
  }
}
