// Presentation may sample fractional steps. Only the host rounds deadlines.
export const ticksPerSecond = 20;
export const tickMs = 1000 / ticksPerSecond;
export const secondsAt = (ticks: number) => ticks / ticksPerSecond;
export const ticksAt = (seconds: number) => seconds * ticksPerSecond;

// Match announcements follow the last flying fragments of the Nexus.
export const nexusResultDelay = ticksAt(5);

// Live clocks show the next whole second. Elapsed replay and media positions
// show only completed seconds. Neither display policy affects simulation time.
export function formatTime(seconds: number) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

export function battleTime(ticks: number, display: "elapsed" | "live" = "elapsed") {
  const seconds = secondsAt(ticks);
  return formatTime(display === "live" ? Math.ceil(seconds) : seconds);
}
