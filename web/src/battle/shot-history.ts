import type { Frame, Unit } from "./frame";
import type { BattleEvent, EventWindow, FlightContact, Point } from "./presentation";

type Shot = Frame["shots"][number];
type Paths = NonNullable<EventWindow["shotPaths"]>;
type History = Pick<EventWindow, "shotPaths" | "shotTails" | "motion"> & {
  units?: readonly Unit[];
  shots?: readonly Shot[];
};

// Mirror Visuals::record_flights for deltas received between a seek and
// the first paint. Zero keeps just the flight. No entry means no trail.
function tailTicks(s: Shot) {
  switch (s.sourceKind) {
    case "ziggs": return 20;
    case "jinx": return 41;
    case "twisted_fate": return s.volley ? 41 : 0;
    case "sona": return s.volley ? 30 : 0;
    case "jack_in_the_box": case "anivia": case "ivern": case "samira": case "tristana": return 0;
    case "ashe": case "missfortune": case "sivir": case "sun_disc": case "teemo": case "twitch":
    case "corki": case "kayle_ranged": case "lulu": case "malzahar": case "pix": case "pix_single": return 9;
  }
}

function point({ x, y }: Point) { return { x, y }; }

function releaseHit(owner: number, tick: number, last: number | undefined, events: BattleEvent[]) {
  if (last !== undefined && tick - last < 4) return tick - last < 3 ? last : undefined;
  for (const { fact, tick: at } of events) {
    if (at !== tick) continue;
    if (fact.kind === "fired" && (fact.data as number[])[0] === owner) break;
    if (fact.kind === "damage") {
      const hit = fact.data as { target: number; killed: boolean };
      if (hit.target === owner && !hit.killed) return at;
    }
  }
}

export function advanceShotHistory(seed: History, shots: readonly Shot[], units: readonly Unit[],
  tick: number, incoming: BattleEvent[]) {
  const previous = new Map(seed.shots?.map(s => [s.id, s]));
  const paths: Paths = {};
  const tails = (seed.shotTails ?? []).filter(t => tick < t.stop + (tailTicks(t.shot) ?? 0));
  for (const s of shots) {
    if (tailTicks(s) === undefined) continue;
    const target = units.find(u => u.id === s.target);
    if (s.target && !s.direction && !target) continue;
    const last = previous.get(s.id);
    previous.delete(s.id);
    // The projectile id survives a Ziggs bounce, its path does not.
    const path = last && last.bounce === s.bounce ? seed.shotPaths?.[s.id] : undefined;
    const samples = paths[s.id] = (path ?? []).filter(([at]) => at < tick && at + 20 >= tick);
    const sample: Paths[number][number] = [tick, s.position, target ? point(target) : s.origin];
    const owner = tick === s.born && units.find(u => u.id === s.owner);
    if (owner) {
      const hit = releaseHit(s.owner, tick, seed.motion?.[s.owner]?.hit, incoming);
      if (hit !== undefined || owner.x !== s.origin.x || owner.y !== s.origin.y)
        sample.push([point(owner), hit ?? null]);
    }
    samples.push(sample);
  }
  for (const shot of previous.values()) {
    if (!tailTicks(shot) || !seed.shotPaths?.[shot.id]) continue;
    const target = seed.units?.find(u => u.id === shot.target);
    const aim = target && { ...point(target), radius: target.radius, air: !!target.air };
    const defense = incoming.find(e => e.tick === tick && e.fact.kind === "projectileDefended" &&
      (e.fact.data as FlightContact).projectile === shot.id)?.fact.data as FlightContact | undefined;
    const end = defense?.path === "homing" || defense?.path === "first" ? defense.position : undefined;
    tails.push({ stop: tick, shot, aim, ...(end && { defended: end }) });
  }
  for (const { shot } of tails) {
    const path = seed.shotPaths?.[shot.id];
    if (path && !paths[shot.id]) paths[shot.id] = path;
  }
  seed.shotPaths = Object.keys(paths).length ? paths : undefined;
  seed.shotTails = tails.length ? tails : undefined;
}
