// Presentation may sample fractional steps. Only the host rounds deadlines.
export const ticksPerSecond = 20;
export const tickMs = 1000 / ticksPerSecond;
export const secondsAt = (ticks: number) => ticks / ticksPerSecond;
export const ticksAt = (seconds: number) => seconds * ticksPerSecond;
