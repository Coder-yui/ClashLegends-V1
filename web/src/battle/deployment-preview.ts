import { ticksAt } from "./time.ts";
import data from "../../../content/battle_rules.json" with { type: "json" };
import type { Frame, Unit } from "./frame";
import type { Point } from "./presentation";

interface Rule {
  type: string;
  deploy_zone?: string;
  radius?: number;
  inner_radius?: number;
  range?: number;
  wave_width?: number;
  footprint_tiles?: number[];
  tower_ruin_foundation?: boolean;
  is_air?: boolean;
  river_traversal?: boolean;
  terrain_traversal?: boolean;
  deployment_count?: number;
  deployment_formation?: string;
  deployment_spacing?: number;
  deploy_formation_requires_in_bounds?: boolean;
  spawn_plan?: { members: string[]; formation: string; spacing: number };
  active_skills?: {
    kind: string;
    id?: string;
    radius?: number;
  }[];
  deployment_upgrade_id?: string;
  cost?: number;
}
export const rules: Readonly<Record<string, Rule>> = data;
// The same blue and red as the bear landing circle.
export const warningColors = ["71,173,255", "255,87,61"] as const;
export const freezeTicks = ticksAt(data.freeze.duration);

export const lightningStrikes = (enhanced: boolean) =>
  enhanced ? (data.lightning.active_skills[0].strike_count ?? data.lightning.strike_count) : data.lightning.strike_count;

// Reconstruct the intervals from the host clock, including empty strikes.
export function lightningPhase(spell: Frame["spells"][number], tick: number) {
  const intervals = lightningStrikes(!!spell.enhanced) - 1;
  return (tick - spell.impact) * intervals / Math.max(1, spell.end - spell.impact);
}

// Negative during windup, then 0 at the start of the fall and 1 at impact.
export function bearFallProgress(spell: Pick<Frame["spells"][number], "impact">, tick: number) {
  return 1 - (spell.impact - tick) / (ticksAt(data.airdrop_bear.duration));
}

// Canvas fallback. Local coordinates run from -1 to 1 across the landing disk.
export function drawBearClaws(ctx: CanvasRenderingContext2D, ally: boolean, fall: number, enhanced: boolean) {
  const sweep = 1 - fall;
  const ink = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  const lit = Math.max(0, Math.min(1, (fall - .78) / .2));
  const pigment = ally ? "31,145,255" : "255,6,14";
  const core = ally ? "#79ffff" : "#ffb134";
  ink.addColorStop(0, `rgba(${pigment},.86)`);
  ink.addColorStop(Math.min(1, sweep), `rgba(${pigment},.86)`);
  ink.addColorStop(Math.min(1, sweep + .1), lit > .5 ? "#fff4da" : ally ? "#72c5ff" : "#ff544e");
  ctx.save();
  ctx.rotate(Math.atan2(.6, .8));
  for (let i = -1; i <= 1; i++) {
    const h = .81 - .16 * Math.abs(i), time = fall * 5.5 + i * 2;
    ctx.save();
    ctx.translate(i * .33, i * .055);
    ctx.beginPath();
    for (const side of [-1, 1]) {
      for (let j = 0; j <= 40; j++) {
        const v = side * (1 - j / 20), y = v * h;
        const fire = enhanced && side < 0 ? .042 * (1 + Math.sin(v * 13 + time * 2)) : 0;
        const width = (1 - v*v) * (.076 * (1 - .36*v) + fire);
        ctx.lineTo(.24*y*y - .055 + side * width, y);
      }
    }
    ctx.closePath();
    ctx.strokeStyle = enhanced ? `rgba(${pigment},.5)` : "rgba(25,9,12,.45)";
    ctx.lineWidth = .05;
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.fill();
    if (enhanced) {
      ctx.beginPath();
      ctx.moveTo(.24*h*h - .055, -h);
      ctx.quadraticCurveTo(-.055 - .24*h*h + .04*Math.sin(time), 0, .24*h*h - .055, h);
      ctx.lineWidth = .034;
      ctx.strokeStyle = core;
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
  if (fall >= 0) {
    ctx.strokeStyle = `rgb(${warningColors[Number(!ally)]})`;
    ctx.lineWidth = .032;
    ctx.beginPath();
    ctx.arc(0, 0, sweep, 0, 2 * Math.PI);
    ctx.stroke();
  }
}

export function groundWarningOpacity(spell: Frame["spells"][number], tick: number) {
  if (!spell.radius || tick < spell.born) return 0;
  if (spell.key === "airdrop_bear") return Number(tick < spell.impact);
  if (spell.key !== "lightning") return 0;
  const remaining = spell.end + ticksAt(data.lightning.stun_duration) - tick;
  return Math.min(1, Math.max(0, remaining / (ticksAt(0.12))));
}

// The host moves finished casts out of spells on their final strike.
export function spellsWithGroundWarnings(frame: Frame, tick: number) {
  const tails = frame.spellTails?.filter(spell => spell.key === "lightning" && groundWarningOpacity(spell, tick) > 0);
  return tails?.length ? frame.spells.concat(tails) : frame.spells;
}

// Geometry in a cast is authoritative. Archived frames only carry the base radius.
export function spellRadii(s: Pick<Frame["spells"][number], "key" | "radius" | "enhanced" | "skillRadius" | "innerRadius">) {
  const rule = rules[s.key];
  const base = s.radius ?? rule?.radius ?? 0;
  const skill = s.enhanced ? (s.skillRadius ?? rule?.active_skills?.[0]?.radius ?? 0) : 0;
  const outer = s.key === "freeze" || s.key === "convergent_pulse" ? Math.max(base, skill) : base;
  let inner = s.innerRadius ?? rule?.inner_radius ?? 0;
  if (s.key === "freeze" && outer > base) inner = base;
  if (s.key === "stellar_convergence" && !s.enhanced) inner = 0;
  return { outer, inner };
}

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

export const states = {
  legal: { color: "#70f4b1", label: "可以部署", dash: [] },
  invalid: { color: "#ff746b", label: "非法区域", dash: [10, 5] },
  poor: { color: "#ffca61", label: "金币不足", dash: [3, 4] },
};

// Frame geometry is authoritative. Legacy packets only identify the map.
function surveyed(map: Frame["map"]) {
  return map.surveyed ?? map.id === "lowtide-dock";
}

// A mirror uses the copied card's rules but the form locked by the host.
// Only older recordings lack handForms and need to infer a paid upgrade.
export function deploymentCard(frame: Frame, slot: number) {
  const hand = frame.hand[slot];
  const key = hand === "mirror" ? frame.lastCard : hand;
  if (!key || !rules[key]) return;
  const rule = rules[key];
  const upgrade = rule.deployment_upgrade_id;
  const form = frame.handForms?.[slot] ??
    (upgrade && rules[upgrade].cost === frame.costs[slot] ? upgrade : key);
  return { key, rule, form };
}

function footprint(kind: string) {
  return (
    rules[kind]?.footprint_tiles?.[0] ??
    (kind === "nexus" ? 4 : kind === "princess_tower" ? 3 : 1)
  );
}

function overlapsStructure(map: Frame["map"], u: Unit, x: number, y: number, half: number) {
  if (surveyed(map) && (u.kind === "nexus" || u.kind === "princess_tower")) {
    const dx = Math.max(0, Math.abs(x - u.x) - half);
    const dy = Math.max(0, Math.abs(y - u.y) - half);
    return dx * dx + dy * dy < u.radius * u.radius;
  }
  const reach = half + ((u.footprint ?? footprint(u.kind)) * map.tile) / 2;
  return Math.abs(x - u.x) < reach && Math.abs(y - u.y) < reach;
}

// Both banks and the bridge openings are legal for global troops.
// An invalid selected tile must not use the formation's fallback site.
function checksTerrain(map: Frame["map"], rule?: Rule) {
  return surveyed(map) || (rule?.type === "unit" && rule.deploy_zone === "global");
}

function overlapsTerrain(map: Frame["map"], x: number, y: number, half: number) {
  const overlaps = ([l, t, r, b]: number[]) =>
    x + half > l && x - half < r && y + half > t && y - half < b;
  return map.obstacles.some(overlaps) || !!map.landObstacles?.some(overlaps);
}

function overlapsRuin(ruins: Point[], x: number, y: number, reach: number) {
  return ruins.some(p => Math.abs(x - p.x) < reach && Math.abs(y - p.y) < reach);
}

// Cache the base cells visible under a held card. Its movable footprint and
// formation still use placementAt for the exact pointer location every tick.
export function deploymentMask() {
  let lastZone: Frame["deployment"][number] | undefined;
  let lastGeometry = "";
  let mask: Path2D;
  return (frame: Frame, slot: number, me: number) => {
    const zone = frame.deployment[slot];
    const rule = deploymentCard(frame, slot)?.rule;
    const onGround = rule && rule.type !== "spell";
    const ruins = rule?.tower_ruin_foundation ? frame.ruinedTowers ?? [] : [];
    const terrain = checksTerrain(frame.map, rule);
    if (!terrain && !ruins.length) return zone;
    const structures = onGround ? frame.units.filter(u => u.structure) : [];
    const blockers = ruins.length
      ? frame.units.filter(u => u.structure || u.controls.includes("Stasis"))
      : structures;
    const geometry = JSON.stringify([me, !!onGround, blockers.map(u => [u.kind, u.x, u.y, u.radius, u.footprint, u.air]), ruins]);
    if (lastZone === zone && geometry === lastGeometry) return mask;
    lastZone = zone;
    lastGeometry = geometry;
    mask = new Path2D();
    const { width, height, tile } = frame.map;
    const towerHalf = footprint("princess_tower") * tile / 2;
    const reach = towerHalf + (rule?.footprint_tiles?.[0] ?? 1) * tile / 2;
    const [ox, oy] = frame.map.tileOrigin ?? [0, 0];
    function openCell(x: number, y: number) {
      if (overlapsRuin(ruins, x, y, reach)) return false;
      if (!terrain) return true;
      return !overlapsTerrain(frame.map, x, y, tile / 2) &&
        !structures.some(u => overlapsStructure(frame.map, u, x, y, tile / 2));
    }
    function rect(x: number, y: number, w: number, h: number) {
      mask.rect(me ? width - x - w : x, me ? height - y - h : y, w, h);
    }
    for (const region of zone) {
      if (!onGround) {
        rect(ox + region.x * tile, oy + region.y * tile, region.width * tile, region.height * tile);
        continue;
      }
      for (let row = region.y; row < region.y + region.height; row++) {
        const end = region.x + region.width;
        const y = oy + (row + 0.5) * tile;
        let start = region.x;
        for (let col = region.x; col <= end; col++) {
          const x = ox + (col + 0.5) * tile;
          if (col < end && openCell(x, y)) continue;
          if (start < col) rect(ox + start * tile, oy + row * tile, (col - start) * tile, tile);
          start = col + 1;
        }
      }
    }
    // Enemy foundations may be outside the usual deployment regions.
    for (const ruin of ruins) {
      const site = placementAt(frame, slot, ruin, me);
      if (site && site.state !== "invalid")
        rect(ruin.x - towerHalf, ruin.y - towerHalf, 2 * towerHalf, 2 * towerHalf);
    }
    return mask;
  };
}

function formation(rule: Rule, form: string, me: number) {
  const plan = rule.spawn_plan;
  const kinds =
    plan?.members ?? Array<string>(rule.deployment_count ?? 1).fill(form);
  const layout = plan?.formation ?? rule.deployment_formation;
  const step = (plan?.spacing ?? rule.deployment_spacing ?? 0) * (me ? -1 : 1);
  const offsets = kinds.map((kind, i) => {
    const along = (i - (kinds.length - 1) / 2) * step;
    const angle =
      (layout === "square" ? -Math.PI / 4 : -Math.PI / 2) +
      (2 * Math.PI * i) / kinds.length;
    if (layout === "line") return { kind, x: along, y: 0 };
    if (layout === "depth_line") return { kind, x: 0, y: along };
    return { kind, x: step * Math.cos(angle), y: step * Math.sin(angle) };
  });
  const xs = offsets.map((p) => p.x),
    ys = offsets.map((p) => p.y);
  const midX = (Math.max(...xs) + Math.min(...xs)) / 2;
  const midY = (Math.max(...ys) + Math.min(...ys)) / 2;
  return offsets.map((p) => ({ kind: p.kind, x: p.x - midX, y: p.y - midY }));
}

// Same physical river openings and fixed desired lane as bridges.rs and space::Landing.
function laneCenter(map: Frame["map"], desired: Point, forward: number) {
  const mid = map.height / 2;
  const water = map.obstacles.filter(([, t, , b]) => t <= mid && b >= mid).sort((a, b) => a[0] - b[0]);
  let line: number | undefined;
  let edge = 0;
  if (water[0]?.[0] === 0) {
    for (const [left, , right] of water) {
      if (left > edge) {
        const x = (left + edge) / 2;
        const d = Math.abs(x - desired.x);
        if (line === undefined || d < Math.abs(line - desired.x) ||
          (d === Math.abs(line - desired.x) && (x - line) * forward > 0)) line = x;
      }
      edge = Math.max(edge, right);
    }
    if (edge < map.width) line = undefined;
  }
  return line;
}

function landing(map: Frame["map"], desired: Point, me: number) {
  const forward = me ? 1 : -1;
  const line = laneCenter(map, desired, forward);
  let best: Point | undefined;
  let distance = Infinity;
  const lateral = (x: number) => line === undefined ? 0 : Math.abs(x - line);
  function consider(x: number, y: number, legal: (x: number, y: number) => boolean) {
    const d = Math.hypot(x - desired.x, y - desired.y);
    if (best) {
      if (d > distance + 1e-8) return;
      if (Math.abs(d - distance) <= 1e-8) {
        const tie = lateral(x) - lateral(best.x) || forward * (best.y - y) || forward * (best.x - x);
        if (tie >= 0) return;
      }
    }
    if (legal(x, y)) {
      best = { x, y };
      distance = d;
    }
  }
  return { line, consider, point: () => best, distance: () => distance };
}

// Only visible structures and stasis bodies participate in the preview.
function bodyQuery(frame: Frame, kind: string) {
  const rule = rules[kind];
  const radius = rule?.radius ?? 14;
  const { width, height } = frame.map;
  const land = frame.map.landObstacles ?? [];
  const obstacles = rule?.is_air || rule?.terrain_traversal ? [] :
    rule?.river_traversal ? land :
    land.length ? [...frame.map.obstacles, ...land] : frame.map.obstacles;
  const blocks = frame.units.filter(
    (u) =>
      (u.structure || u.controls.includes("Stasis")) &&
      !!(u.air ?? rules[u.kind]?.is_air) === !!rule?.is_air,
  );
  const blocked = (x: number, y: number) =>
    blocks.some((u) => Math.hypot(x - u.x, y - u.y) < u.radius + radius + (u.structure ? 1.5 : 0));
  const legal = (x: number, y: number) =>
    x >= radius &&
    x <= width - radius &&
    y >= radius &&
    y <= height - radius &&
    !obstacles.some(
      ([l, t, r, b]) =>
        x >= l - radius &&
        x <= r + radius &&
        y >= t - radius &&
        y <= b + radius,
    ) &&
    !blocked(x, y);
  return { radius, blocks, obstacles, legal, blocked };
}

function bodyCenter(frame: Frame, kind: string, desired: Point, me: number) {
  const { radius, blocks, obstacles, legal } = bodyQuery(frame, kind);
  if (legal(desired.x, desired.y)) return desired;
  // Buildings use whole grid sites. Only formation members adjust continuously.
  if (rules[kind]?.type === "building") return;
  const { width, height } = frame.map;
  const gap = 0.00001;
  const xs = [radius, width - radius],
    ys = [radius, height - radius];
  for (const [l, t, r, b] of obstacles) {
    xs.push(l - radius - gap, r + radius + gap);
    ys.push(t - radius - gap, b + radius + gap);
  }
  const rank = landing(frame.map, desired, me);
  const consider = (x: number, y: number) => rank.consider(x, y, legal);
  const columns = [...new Set(xs)], rows = [...new Set(ys)];
  for (const x of columns) consider(x, desired.y);
  for (const y of rows) consider(desired.x, y);
  for (const x of columns) {
    if (Math.abs(x - desired.x) > rank.distance() + 1e-8) continue;
    for (const y of rows) consider(x, y);
  }
  const circles = blocks.map((u) => ({
    x: u.x,
    y: u.y,
    r: u.radius + radius + (u.structure ? 1.5 : 0) + gap,
  }));
  for (const [index, c] of circles.entries()) {
    const dx = desired.x - c.x,
      dy = desired.y - c.y,
      length = Math.hypot(dx, dy);
    if (length > 1e-9) {
      consider(c.x + dx / length * c.r, c.y + dy / length * c.r);
    } else {
      const offset = clamp((rank.line ?? c.x) - c.x, -c.r, c.r);
      const h = Math.sqrt(Math.max(0, c.r ** 2 - offset ** 2));
      consider(c.x + offset, c.y + h);
      consider(c.x + offset, c.y - h);
    }
    for (const x of columns) {
      const h = Math.sqrt(c.r ** 2 - (x - c.x) ** 2);
      if (Number.isFinite(h)) {
        consider(x, c.y + h);
        consider(x, c.y - h);
      }
    }
    for (const y of rows) {
      const h = Math.sqrt(c.r ** 2 - (y - c.y) ** 2);
      if (Number.isFinite(h)) {
        consider(c.x + h, y);
        consider(c.x - h, y);
      }
    }
    for (const other of circles.slice(index + 1)) {
      const dx = other.x - c.x,
        dy = other.y - c.y,
        d = Math.hypot(dx, dy);
      if (d < 1e-9 || d > c.r + other.r || d < Math.abs(c.r - other.r))
        continue;
      const along = (c.r ** 2 - other.r ** 2 + d ** 2) / (2 * d);
      const side = Math.sqrt(Math.max(0, c.r ** 2 - along ** 2));
      for (const sign of [-1, 1])
        consider(
          c.x + (dx * along - sign * dy * side) / d,
          c.y + (dy * along + sign * dx * side) / d,
        );
    }
  }
  return rank.point();
}

export function playCost(frame: Frame, slot: number, skill?: string) {
  const option = frame.spellOptions?.[slot];
  return frame.costs[slot] + (option && option.skill === skill ? option.cost : 0);
}

export function placementAt(
  frame: Frame,
  slot: number,
  pointer: Point,
  me: number,
  skill?: string,
  phase: "admission" | "release" = "admission",
) {
  const { width, height, tile } = frame.map;
  if (
    pointer.x < 0 ||
    pointer.y < 0 ||
    pointer.x >= width ||
    pointer.y >= height
  )
    return;
  const card = deploymentCard(frame, slot);
  if (!card) return;
  const { key, rule, form } = card;
  const spell = rule.type === "spell";
  const size = footprint(form);
  const span = size * tile,
    half = span / 2;
  const [ox, oy] = frame.map.tileOrigin ?? [0, 0];
  const snap = (v: number, max: number, origin: number) => {
    const cell = (v - origin) / tile;
    const index = size % 2 ? Math.floor(cell) + 0.5 : Math.round(cell);
    return clamp(origin + index * tile, origin + half, max - origin - half);
  };
  const gridX = snap(pointer.x, width, ox), gridY = snap(pointer.y, height, oy);
  const terrain = checksTerrain(frame.map, rule);
  const ruins = rule.tower_ruin_foundation ? frame.ruinedTowers ?? [] : [];
  const towerHalf = footprint("princess_tower") * tile / 2;
  const ruined = ruins.find(p =>
    pointer.x >= p.x - towerHalf && pointer.x < p.x + towerHalf &&
    pointer.y >= p.y - towerHalf && pointer.y < p.y + towerHalf);
  let x = ruined ? ruined.x : gridX;
  let y = ruined ? ruined.y : gridY;
  const regions = frame.deployment[slot];
  function inZone(cx: number, cy: number) {
    const left = Math.round((cx - ox - half) / tile);
    const top = Math.round((cy - oy - half) / tile);
    for (let col = left; col < left + size; col++)
      for (let row = top; row < top + size; row++)
        if (!regions.some(r => col >= r.x && col < r.x + r.width && row >= r.y && row < r.y + r.height))
          return false;
    return true;
  }

  const inArea = (cx: number, cy: number) => inZone(cx, cy) &&
    !overlapsRuin(ruins, cx, cy, towerHalf + half) && (!terrain || spell || !overlapsTerrain(frame.map, cx, cy, half));
  let valid = !!ruined || inArea(x, y);
  let members: { kind: string; x: number; y: number }[] = [];
  if (!spell) {
    const occupied = (cx: number, cy: number) =>
      frame.units.some(u => u.structure && overlapsStructure(frame.map, u, cx, cy, half));
    // A held card cannot move off an illegal tile. A previously accepted
    // building can move if its site became occupied during the delay.
    if (phase === "admission") {
      if (occupied(x, y)) valid = false;
    } else if (valid && rule.type === "building") {
      const query = bodyQuery(frame, form);
      if (occupied(x, y) || query.blocked(x, y)) {
        const rank = landing(frame.map, { x, y }, me);
        const legal = (cx: number, cy: number) => inArea(cx, cy) && !occupied(cx, cy) && query.legal(cx, cy);
        for (let cy = oy + half; cy <= height - oy - half; cy += tile)
          for (let cx = ox + half; cx <= width - ox - half; cx += tile)
            rank.consider(cx, cy, legal);
        const site = rank.point();
        if (site) ({ x, y } = site);
        else valid = false;
      }
    }
    members = formation(rule, form, me).map((p) => {
      const r = rules[p.kind]?.radius ?? 14;
      const px = x + p.x,
        py = y + p.y;
      const mx = clamp(px, r, width - r),
        my = clamp(py, r, height - r);
      if (rule.deploy_formation_requires_in_bounds && (mx !== px || my !== py))
        valid = false;
      const pos =
        !valid
          ? { x: mx, y: my }
          : bodyCenter(frame, p.kind, { x: px, y: py }, me);
      if (!pos) valid = false;
      return { kind: p.kind, ...(pos ?? { x: mx, y: my }) };
    });
  }
  const active = skill
    ? rule.active_skills?.find((s) => s.id === skill)
    : undefined;
  const cost = playCost(frame, slot, skill);
  const state: keyof typeof states = !valid
    ? "invalid"
    : frame.gold < cost
      ? "poor"
      : "legal";
  const radii = spellRadii({ key, radius: rule.radius, enhanced: !!active, skillRadius: active?.radius });
  return {
    x,
    y,
    span,
    state,
    members,
    cost,
    spell,
    ruin: !!ruined && x === ruined.x && y === ruined.y,
    radius: spell ? radii.outer : 0,
    inner: spell ? radii.inner : 0,
    executePreview: key === "stellar_convergence" && !!active,
    range: spell ? (rule.range ?? 0) : 0,
    waveWidth: rule.wave_width ?? 0,
  };
}
export type Placement = NonNullable<ReturnType<typeof placementAt>>;

export function drawPlacement(
  ctx: CanvasRenderingContext2D,
  p: Placement,
  frame: Frame,
  me: number,
) {
  const { width, height, tile } = frame.map;
  const x = me ? width - p.x : p.x,
    y = me ? height - p.y : p.y;
  const style = states[p.state];
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = style.color;
  ctx.lineWidth = 3;
  ctx.setLineDash(style.dash);
  function paint(alpha: number) {
    ctx.globalAlpha = alpha;
    ctx.fill();
    ctx.globalAlpha = 1;
    if (frame.map.id === "lowtide-dock") {
      ctx.save();
      ctx.strokeStyle = "#233d3e";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.restore();
    }
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.translate(x, y);
  ctx.beginPath();
  if (p.range && p.waveWidth) {
    ctx.rect(-p.waveWidth / 2, -p.range, p.waveWidth, p.range);
  } else if (p.spell) {
    ctx.arc(0, 0, p.radius, 0, 2 * Math.PI);
  } else {
    ctx.rect(-p.span / 2, -p.span / 2, p.span, p.span);
  }
  paint(0.16);
  if (p.inner) {
    ctx.save();
    if (p.executePreview && p.state === "legal") ctx.strokeStyle = ctx.fillStyle = "#ffd77b";
    ctx.beginPath();
    ctx.arc(0, 0, p.inner, 0, 2 * Math.PI);
    paint(0.15);
    ctx.restore();
  }
  ctx.setLineDash([]);
  ctx.beginPath();
  for (let i = tile; i < p.span; i += tile) {
    const v = i - p.span / 2;
    ctx.moveTo(v, -p.span / 2);
    ctx.lineTo(v, p.span / 2);
    ctx.moveTo(-p.span / 2, v);
    ctx.lineTo(p.span / 2, v);
  }
  ctx.moveTo(-7, 0);
  ctx.lineTo(7, 0);
  ctx.moveTo(0, 7);
  ctx.lineTo(0, p.range ? -p.range : -7);
  ctx.stroke();
  ctx.restore();
}
