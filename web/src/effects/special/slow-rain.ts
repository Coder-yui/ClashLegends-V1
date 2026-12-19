// Radii are fractions of model height. Both bands share a 16-tick fall.
const lifetime = 16;
const coreRadius = 0.23;
const bands = [
  { count: 8, inner: 0, outer: coreRadius, offset: 0, salt: 0 },
  { count: 2, inner: coreRadius, outer: 0.30, offset: 1, salt: 0x5a17 },
];
export const slowRainCount = bands.reduce((sum, band) => sum + band.count, 0);
export const slowArrowHalfHeight = 0.0576;
export const slowArrowHalfWidth = 2 * slowArrowHalfHeight * Math.tan(Math.PI / 12);
export const slowArrowStroke = 0.016;
export const slowRainColor = "#c38f9f";

export function particleNoise(seed: number) {
  let bits = Math.imul(seed ^ (seed >>> 16), 0x21f0aaad);
  bits = Math.imul(bits ^ (bits >>> 15), 0x735a2d97);
  return ((bits ^ (bits >>> 15)) >>> 0) / 0x100000000;
}

export function sampleSlowRain(id: number, tick: number,
  drop: (index: number, x: number, y: number, z: number, opacity: number) => void) {
  const clock = tick + Math.abs(id) % lifetime;
  let slot = 0;
  for (const band of bands) {
    const interval = lifetime / band.count;
    const bandClock = clock + band.offset;
    const newest = Math.floor(bandClock / interval);
    for (let i = 0; i < band.count; i++) {
      const birth = newest - i;
      const seed = Math.imul(id, 65537) + band.salt + birth * 2;
      const angle = 2 * Math.PI * particleNoise(seed);
      // Sampling squared radius uniformly gives even coverage across the disk or annulus.
      const radius = Math.sqrt(band.inner ** 2 + (band.outer ** 2 - band.inner ** 2) * particleNoise(seed + 1));
      const phase = (bandClock - birth * interval) / lifetime;
      // The origin is mid-body. Both bands descend from 90% to 20% of body height.
      drop(slot++, radius * Math.cos(angle), 0.40 - phase * 0.70, radius * Math.sin(angle),
        Math.min(1, phase * 12, (1 - phase) * 1.45));
    }
  }
}
