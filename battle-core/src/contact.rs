//! One occupancy transition for births, relocation, layer changes and resizing.
//! Only the contact distances interpolate. No gameplay clock advances here.
use crate::{movement, space::Query, Actor, Arena, Control, Id, Layer, Point, Team};
use std::collections::BTreeMap;

#[derive(Clone, Copy, PartialEq, Debug)]
struct Shape {
    radius: f64,
    layer: Layer,
    terrain: crate::space::TerrainPassage,
    structure: bool,
    stasis: bool,
    participates: bool,
}

impl Shape {
    fn hard(self) -> bool {
        self.structure || self.stasis
    }
}

#[derive(Clone, Default, Debug)]
pub(crate) struct State {
    previous: Option<Shape>,
    // A reserved deployment mark neither pushes troops nor moves out of
    // newly created obstacles until the owner requests actual placement.
    pub deferred: bool,
    pub rejoin: bool,
    pub requested: Option<f64>,
    // Several event batches can end at the same position within one tick.
    tried_at: Option<(u64, Point)>,
    pub walked: f64,
    pub sweep_end: Option<Point>,
}

pub(crate) fn solid(a: &Actor) -> bool {
    !a.def.role.structure()
        && !a.contact.deferred
        && !a.has(Control::Stasis)
        && !a
            .def
            .rules
            .is_some_and(|s| s["permanent_unit_phasing"] == true)
        && a.flight
            .is_none_or(|f| f.kind == crate::motion::MotionKind::Knockback)
}

fn shape(a: &Actor) -> Shape {
    Shape {
        radius: a.def.radius,
        layer: a.def.layer,
        terrain: a.def.terrain_passage(),
        structure: a.def.role.structure(),
        // Even an existing structure gains a new constraint for terrain
        // traversal when it enters stasis.
        stasis: a.has(Control::Stasis),
        participates: solid(a),
    }
}

impl Actor {
    pub(crate) fn nominal_radius(&self) -> f64 {
        self.contact.requested.unwrap_or(self.def.radius)
    }
    pub(crate) fn set_radius(&mut self, r: f64) {
        self.contact.requested = None;
        self.def.radius = r;
        self.route_goal = None;
    }
    pub(crate) fn placed(&mut self) {
        self.contact.deferred = false;
        self.contact.previous = Some(shape(self));
        self.contact.rejoin = true;
    }
}

// Preserve the last legal size in a passage narrower than the requested
// diameter. Retrying from that size cannot re-grant health or restart a cast.
pub(crate) fn fit(
    q: &Query,
    pos: Point,
    old: f64,
    team: Team,
    fixed: bool,
) -> Option<(Point, f64)> {
    let forward = movement::forward(team);
    if let Some(p) = q.fit_growth(pos, old, forward, fixed) {
        return Some((p, q.radius));
    }
    let mut probe = Query { radius: old, ..*q };
    if old >= q.radius || !probe.legal(pos) {
        return None;
    }
    let (mut lo, mut hi, mut at) = (old, q.radius, pos);
    for _ in 0..16 {
        probe.radius = (lo + hi) * 0.5;
        if let Some(p) = probe.fit_growth(pos, old, forward, fixed) {
            lo = probe.radius;
            at = p;
        } else {
            hi = probe.radius
        }
    }
    Some((at, lo))
}

struct Disk<'a> {
    id: Id,
    team: Team,
    query: Query<'a>,
    mass: f64,
    fixed: bool,
    heading: Point,
    origin: Point,
    pos: Point,
    from: f64,
    active: bool,
}

// Broad phase uses an X sweep. Sort the resulting pairs back into stable
// entity order, independent of positions and of the container's hash seed.
fn candidates(disks: &[Disk], pairs: &mut Vec<(usize, usize)>, order: &mut [usize]) {
    const MARGIN: f64 = 4.;
    pairs.clear();
    order.sort_unstable_by(|&i, &j| {
        let left = |i: usize| disks[i].pos.x - disks[i].query.radius;
        left(i).total_cmp(&left(j)).then(i.cmp(&j))
    });
    for (k, &i) in order.iter().enumerate() {
        let a = &disks[i];
        for &j in &order[k + 1..] {
            let b = &disks[j];
            let r = a.query.radius + b.query.radius + MARGIN;
            if b.pos.x - a.pos.x > r {
                break;
            }
            if a.query.layer == b.query.layer && (b.pos.y - a.pos.y).abs() <= r {
                pairs.push((i.min(j), i.max(j)));
            }
        }
    }
    pairs.sort_unstable();
}

fn separate(a: &mut Disk, b: &mut Disk, t: f64, initial: bool) -> f64 {
    if (!a.active && !b.active) || (a.fixed && b.fixed) {
        return 0.;
    }
    let mut required = a.query.radius + b.query.radius;
    if t < 1. {
        let mut from = a.from + b.from;
        if a.from == 0. || b.from == 0. {
            from = from.min((a.origin - b.origin).length());
        }
        required = from + (required - from) * t;
    }
    // The first split of a coincident group uses the same initial centers
    // for every pair. Otherwise the first pair would select all later axes.
    let delta = if initial && a.origin == b.origin && a.heading != b.heading {
        Point::default()
    } else {
        b.pos - a.pos
    };
    let d2 = delta.dot(delta);
    if d2 >= required * required {
        return 0.;
    }
    let distance = d2.sqrt();
    let n = if distance > 1e-9 {
        delta * (1. / distance)
    } else if let Some(dir) = (b.heading - a.heading).unit() {
        dir
    } else {
        // No normal exists for coincident centers. Use a mirrored pair axis.
        let phase = (a.id.wrapping_mul(31) ^ b.id.wrapping_mul(17)) % 16;
        let angle = std::f64::consts::TAU * (phase as f64) / 16.;
        Point::new(angle.cos(), angle.sin()) * movement::forward(a.team)
    };
    let gap = required - distance;
    let share = if a.fixed {
        0.
    } else if b.fixed {
        1.
    } else {
        b.mass / (a.mass + b.mass)
    };
    a.pos = a.pos - n * (gap * share);
    b.pos = b.pos + n * (gap * (1. - share));
    a.active = true;
    b.active = true;
    gap
}

fn solve(disks: &mut [Disk], stages: usize) {
    if disks.len() < 2 {
        return;
    }
    let mut pairs = Vec::new();
    let mut order: Vec<_> = (0..disks.len()).collect();
    let mut starts = Vec::with_capacity(disks.len());
    for stage in 1..=stages {
        let t = stage as f64 / stages as f64;
        let mut rebuild = true;
        for round in 0..16 {
            if rebuild {
                candidates(disks, &mut pairs, &mut order);
                if pairs.is_empty() {
                    return;
                }
            }
            starts.clear();
            starts.extend(disks.iter().map(|d| d.pos));
            let mut peak = 0f64;
            for idx in 0..pairs.len() {
                let (i, j) = pairs[if round % 2 == 0 {
                    idx
                } else {
                    pairs.len() - 1 - idx
                }];
                let (left, right) = disks.split_at_mut(j);
                peak = peak.max(separate(
                    &mut left[i],
                    &mut right[0],
                    t,
                    stage == 1 && round == 0,
                ));
            }
            rebuild = round % 4 == 3;
            for (a, &start) in disks.iter_mut().zip(&starts) {
                if a.pos != start {
                    let delta = a.pos - start;
                    rebuild |= delta.dot(delta) > 0.25;
                    a.pos = a.query.slide(start, delta);
                }
            }
            if peak < 1e-5 {
                break;
            }
        }
    }
}

// Expanding a fixed obstacle may press an existing body against a wall.
// Check against the OLD surfaces before accepting the new radius: the
// nearest geometrically legal point could be on the far side of a wall.
fn grow_blockers(
    map: &Arena,
    actors: &mut BTreeMap<Id, Actor>,
    blocks: &mut [crate::space::Block],
) {
    for block in blocks.iter_mut() {
        let a = &actors[&block.id];
        if let Some(prev) = a
            .contact
            .previous
            .filter(|p| p.hard() && p.layer == a.def.layer)
        {
            block.radius -= (a.def.radius - prev.radius).max(0.);
        }
    }
    for i in 0..blocks.len() {
        let a = &actors[&blocks[i].id];
        let old = a.contact.previous.map_or(a.def.radius, |p| p.radius);
        let requested = a.nominal_radius();
        if requested <= old {
            continue;
        }
        let padding = if a.def.role.structure() { 1.5 } else { 0. };
        let mut q = movement::query(map, blocks, a);
        q.radius = requested;
        let Some((_, mut radius)) = fit(&q, a.pos, old, a.team, true) else {
            continue;
        };
        let mut trial = blocks.to_vec();
        let mut fits = |r: f64| {
            trial[i].radius = r + padding;
            actors.values().all(|b| {
                if b.id == a.id
                    || b.def.layer != a.def.layer
                    || b.flight.is_some_and(|f| f.policy.cross_obstacles)
                    || (a.pos - b.pos).length() >= trial[i].radius + b.def.radius
                {
                    return true;
                }
                let mut before = movement::query(map, blocks, b);
                before.radius = b
                    .contact
                    .previous
                    .map_or(b.def.radius, |p| p.radius.min(b.def.radius));
                if !before.legal(b.pos) {
                    return true;
                }
                let after = Query {
                    radius: before.radius,
                    ..movement::query(map, &trial, b)
                };
                after
                    .nearest_if(b.pos, movement::forward(b.team), |p| before.clear(b.pos, p))
                    .is_some()
            })
        };
        if !fits(radius) {
            let mut hi = radius;
            radius = old;
            for _ in 0..16 {
                let mid = (radius + hi) * 0.5;
                if fits(mid) {
                    radius = mid;
                } else {
                    hi = mid;
                }
            }
        }
        blocks[i].radius = radius + padding;
        let a = actors.get_mut(&blocks[i].id).unwrap();
        a.contact.requested = (radius < requested).then_some(requested);
        a.def.radius = radius;
    }
}

/// At batch boundaries settle only changed bodies and their contact islands.
/// The movement pass also solves ordinary contacts for each integration step.
pub(crate) fn resolve(map: &Arena, actors: &mut BTreeMap<Id, Actor>, tick: u64, moving: bool) {
    let changed = |a: &Actor| a.contact.rejoin || a.contact.previous != Some(shape(a));
    let retry =
        |a: &Actor| a.contact.requested.is_some() && a.contact.tried_at != Some((tick, a.pos));
    if !moving && !actors.values().any(|a| changed(a) || retry(a)) {
        return;
    }
    let mut blocks = movement::blockers(actors);
    let hard_change = actors.values().any(|a| {
        (a.contact.previous.is_some_and(Shape::hard) || shape(a).hard()) && (changed(a) || retry(a))
    });
    let mut stages = 1;
    let mut resized = Vec::new();
    if hard_change {
        grow_blockers(map, actors, &mut blocks);
    }
    let mut disks = Vec::with_capacity(actors.len());
    for a in actors.values_mut() {
        let prev = a.contact.previous;
        let old = prev.map_or(a.def.radius, |p| p.radius);
        let same_layer = prev.is_some_and(|p| p.layer == a.def.layer);
        let mut active = changed(a);
        if active {
            a.route_goal = None;
        }
        let now = shape(a);
        let in_transit = a.contact.deferred || a.flight.is_some_and(|f| f.policy.cross_obstacles);
        if !now.hard() && !in_transit && (active || hard_change || retry(a)) {
            let mut q = movement::query(map, &blocks, a);
            q.radius = a.nominal_radius();
            let original = a.pos;
            let continuous = same_layer
                && prev.is_some_and(|p| p.terrain == now.terrain)
                && (!a.contact.rejoin || q.radius > old);
            let landing = if continuous {
                let prior = Query {
                    radius: old.min(q.radius),
                    ..q
                };
                let start = if prior.legal(original) {
                    Some(original)
                } else {
                    // A newly fixed obstacle can already contain our center.
                    let path = Query {
                        blocks: &[],
                        ..prior
                    };
                    prior.nearest_if(original, movement::forward(a.team), |p| {
                        path.clear(original, p)
                    })
                };
                start.and_then(|p| fit(&q, p, prior.radius, a.team, false))
            } else {
                q.nearest(original, movement::forward(a.team))
                    .map(|p| (p, q.radius))
            };
            if let Some((p, r)) = landing {
                active |= a.pos != p || a.def.radius != r;
                if a.pos != p {
                    a.route_goal = None
                }
                a.pos = p;
                a.def.radius = r;
                a.contact.requested = (r < q.radius).then_some(q.radius);
            }
        }
        if old != a.def.radius || !same_layer {
            resized.push(a.id);
            a.route_goal = None;
        }
        if now.participates {
            let from = if a.contact.rejoin || !same_layer || !prev.is_some_and(|p| p.participates) {
                0.
            } else {
                old.min(a.def.radius)
            };
            stages = stages.max(((a.def.radius - from) / 2.).ceil().min(18.) as usize);
            disks.push(Disk {
                id: a.id,
                team: a.team,
                query: movement::query(map, &blocks, a),
                mass: a.def.mass,
                fixed: a.card_state.cast.anchor && a.card_state.cast.end > tick,
                from,
                origin: a.pos,
                pos: a.pos,
                active: moving || active,
                heading: a
                    .lane
                    .as_ref()
                    .and_then(|l| l.points.get(a.lane_step))
                    .and_then(|p| (*p - a.pos).unit())
                    .unwrap_or_default(),
            });
        }
        a.contact.tried_at = a.contact.requested.map(|_| (tick, a.pos));
        a.contact.previous = Some(shape(a));
        a.contact.rejoin = false;
    }
    if hard_change || !resized.is_empty() {
        for a in actors.values_mut() {
            if hard_change
                || a.target
                    .is_some_and(|id| resized.binary_search(&id).is_ok())
            {
                a.route_goal = None;
            }
        }
    }
    solve(&mut disks, stages);
    for disk in disks {
        if disk.pos != disk.origin {
            actors.get_mut(&disk.id).unwrap().pos = disk.pos
        }
    }
}

#[cfg(test)]
mod tests;
