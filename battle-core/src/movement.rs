use crate::space::{Block, Query};
use crate::targeting::{Body, Perception};
use crate::{Activity, Actor, Arena, Control, Fact, Id, Point, Team, TICKS_PER_SECOND};
use std::collections::BTreeMap;

pub(crate) fn blockers(actors: &BTreeMap<Id, Actor>) -> Vec<Block> {
    actors
        .values()
        .filter(|a| a.def.role.structure() || a.has(Control::Stasis))
        .map(|a| Block {
            id: a.id,
            center: a.pos,
            radius: a.def.radius + if a.def.role.structure() { 1.5 } else { 0. },
            layer: a.def.layer,
            stasis: a.has(Control::Stasis),
        })
        .collect()
}
pub(crate) fn query<'a>(map: &'a Arena, blocks: &'a [Block], a: &Actor) -> Query<'a> {
    body_query(map, blocks, a.id, &a.def)
}
pub(crate) fn body_query<'a>(
    map: &'a Arena,
    blocks: &'a [Block],
    id: Id,
    def: &crate::UnitDef,
) -> Query<'a> {
    let terrain = def.terrain_passage();
    Query {
        terrain,
        pass_structures: terrain == crate::space::TerrainPassage::All,
        map,
        blocks,
        id,
        layer: def.layer,
        radius: def.radius,
    }
}
#[derive(Clone, Copy)]
struct Intent {
    delta: Point,
    target: Option<Body>,
    step: f64,
    waypoint: bool,
}

/// Redirect only the part of a step that would press into a peer. Read
/// unmodified intents for both actors. No turn is carried across ticks.
fn steer(
    a: &Actor,
    intent: Intent,
    view: &Perception,
    intents: &BTreeMap<Id, Intent>,
    actors: &BTreeMap<Id, Actor>,
    max_step: f64,
) -> Point {
    let delta = intent.delta;
    if intent.target.is_none() || intent.waypoint || !crate::contact::solid(a) {
        return delta;
    }
    let speed = delta.length();
    if speed < 1e-8 {
        return delta;
    }
    let e = delta * (1. / speed);
    let right = Point::new(-e.y, e.x);
    let (mut sum, mut load) = (0., 0f64);
    view.nearby(a.pos, a.def.radius + speed + max_step, |b| {
        if a.id == b.id || a.def.layer != b.layer || !crate::contact::solid(&actors[&b.id]) {
            return;
        }
        let rel = b.pos - a.pos;
        let d = rel.length();
        if d < 1e-8 {
            return;
        }
        let n = rel * (1. / d);
        let front = e.dot(n);
        let other = intents.get(&b.id).map_or(Point::default(), |i| i.delta);
        let closing = (delta - other).dot(n);
        if front <= 0. || closing <= 0. || d > a.def.radius + b.radius + closing + 1e-6 {
            return;
        }
        let side = right.dot(n);
        let bias = if a.team == b.team && other.dot(e) > 1e-8 {
            (-side / 0.32).clamp(-1., 1.)
        } else if side > 1e-7 {
            -1.
        } else {
            1.
        };
        let weight = front * front * (closing / speed).min(1.);
        sum += weight * bias;
        load += weight;
    });
    let angle = (sum / load.max(1.)).clamp(-0.7, 0.7);
    if angle == 0. {
        return delta;
    }
    let (sin, cos) = angle.sin_cos();
    (e * cos + right * sin) * speed
}

fn intent(
    q: &Query,
    crossings: &crate::bridges::Crossings,
    a: &mut Actor,
    target: Body,
    tick: u64,
    step: f64,
) -> Option<Intent> {
    let bridge = if !q.needs_bridge() {
        None
    } else if a.activity == Activity::March {
        crossings.march(
            a.march_x.unwrap_or(a.pos.x),
            a.lane.as_ref().map(|l| l.index),
            forward(a.team),
        )
    } else {
        crossings.chase(a.pos, target.pos)
    };
    let nav = crate::navigation::Walk { q, bridge };
    let mut goal = target.pos;
    let mut reach = a.attack_range() + a.def.radius + target.radius;
    // The assigned tower remains the strategic target for every troop. A unit
    // that can cross water needs no bridge waypoints on its route to that tower.
    if let Some(lane) = a
        .lane
        .as_ref()
        .filter(|_| a.activity == Activity::March && q.needs_bridge())
    {
        let end = if target.id == lane.tower {
            lane.tower_step
        } else {
            lane.points.len() - 1
        };
        while a.lane_step < end {
            let point = lane.points[a.lane_step];
            let dir = point - lane.points[a.lane_step - 1];
            if (point - a.pos).length() <= 20. || (a.pos - point).dot(dir) >= 0. {
                a.lane_step += 1;
            } else {
                goal = point;
                reach = 12.;
                break;
            }
        }
    }

    // Reuse the corridor, not a stale point on the attack circle. The
    // nearest reachable edge changes as the crowd pushes the attacker.
    let direct = || {
        let diff = goal - a.pos;
        let len = diff.length();
        let dir = diff.unit()?;
        let endpoint = a.pos + dir * (len - reach).max(0.);
        nav.clear(a.pos, endpoint).then_some(endpoint)
    };
    if let Some(edge) = direct() {
        a.route.clear();
        a.route.push_back(edge);
        a.route_goal = Some(goal);
    } else if a.route_bridge != bridge
        || a.route_goal.is_none_or(|p| (p - goal).length() > 8.)
        || (a.route.is_empty() && tick >= a.replan)
        || a.route.front().is_some_and(|p| !nav.clear(a.pos, *p))
        || a.route
            .back()
            .is_some_and(|p| (*p - goal).length() > reach + 1e-6 && tick >= a.replan)
    {
        a.route = nav.path(a.pos, goal, reach, goal == target.pos);
        if a.route.is_empty() && goal != target.pos {
            a.lane_step += 1;
            a.route_goal = None;
            return None;
        }
        a.route_goal = Some(goal);
        a.replan = tick + 10;
    }
    a.route_bridge = bridge;
    while a.route.len() > 1 && nav.clear(a.pos, a.route[1]) {
        a.route.pop_front();
    }
    let Some(&next) = a.route.front() else {
        // A blocked walk keeps its target and animation but earns no distance.
        if let Some(dir) = (nav.approach(a.pos, goal) - a.pos).unit() {
            a.facing = dir;
        }
        return None;
    };
    let delta = next - a.pos;
    let len = delta.length();
    let waypoint = len <= step && a.route.len() > 1;
    if len <= step {
        a.route.pop_front();
        if a.route.is_empty() && (next - goal).length() <= reach + 1e-6 {
            a.route_goal = None
        }
    }
    if len < 1e-9 {
        return None;
    }
    Some(Intent {
        delta: delta * (step.min(len) / len),
        target: Some(target),
        step,
        waypoint,
    })
}
fn cancel_recovery_on_walk(a: &mut Actor, target: Body, tick: u64) {
    if a.next_attack <= a.attack_clock {
        return;
    }
    let Some(rules) = a.def.rules else { return };
    let Some(every) = rules["attack_recovery_cancel_every_hits"].as_u64() else {
        return;
    };
    let swing = u64::from(a.card_state.attacks.swing);
    if every == 0 || swing == 0 || swing % every != 0 {
        return;
    }
    if let Some(window) = rules["attack_recovery_cancel_window"]
        .as_f64()
        .filter(|w| *w > 0.)
    {
        let Some(plan) = a.swing_plan(target, tick, true) else {
            return;
        };
        let scale = u64::from(crate::status::NORMAL);
        let windup = plan.windup;
        let remaining = (a.next_attack - a.attack_clock).saturating_sub(windup);
        if remaining > (window * TICKS_PER_SECOND as f64 * scale as f64).round() as u64 {
            return;
        }
    }
    a.next_attack = 0;
}
fn fly(q: &Query, a: &mut Actor, tick: u64) -> Option<Fact> {
    let mut flight = a.flight?;
    let stride = a.slash_stride(q, &mut flight, tick).unwrap_or(flight.step);
    let delta = flight.end - a.pos;
    let len = delta.length();
    if let Some(dir) = delta.unit() {
        let next = a.pos + dir * stride.min(len);
        a.pos = if flight.policy.cross_obstacles {
            next
        } else {
            q.clip_travel(a.pos, next)
        };
        if (a.pos - next).length() > 1e-8 {
            flight.end = a.pos;
        }
    }
    if len <= stride + 1e-8 {
        let Some(pos) = q.nearest(flight.end, forward(a.team)) else {
            a.flight = Some(flight);
            return None;
        };
        a.pos = pos;
        flight.end = a.pos;
        if tick >= flight.lock_until {
            a.flight = None;
            a.activity = Activity::Idle;
            return Some(Fact::Landed(a.id, a.pos));
        }
    }
    a.flight = Some(flight);
    None
}
pub(crate) fn forward(team: Team) -> f64 {
    if team == Team::Blue {
        -1.
    } else {
        1.
    }
}
pub(crate) fn advance(
    map: &Arena,
    crossings: &crate::bridges::Crossings,
    actors: &mut BTreeMap<Id, Actor>,
    tick: u64,
    facts: &mut Vec<Fact>,
) {
    use crate::motion::MotionKind;
    crate::contact::resolve(map, actors, tick, false);
    let blocks = blockers(actors);
    let view = Perception::new(actors);
    let mut intents = BTreeMap::new();
    let mut max_step = 0f64;
    let mut has_knocks = false;
    for a in actors.values_mut() {
        a.contact.walked = 0.;
        a.contact.sweep_end = None;
        if let Some(f) = a.flight {
            has_knocks |= f.kind == MotionKind::Knockback;
            continue;
        }
        if !a.activity.walking() && a.card_state.cast.heading.is_none() {
            continue;
        }
        let movement_rate = a.rates().0;
        let step = a.def.speed * f64::from(movement_rate)
            / f64::from(crate::status::NORMAL)
            / TICKS_PER_SECOND as f64;
        if let Some((end, dir)) = a.card_state.cast.heading {
            if tick < end && !a.disabled() && !a.has(Control::Root) {
                intents.insert(
                    a.id,
                    Intent {
                        delta: dir * step,
                        target: None,
                        step,
                        waypoint: false,
                    },
                );
                max_step = max_step.max(step);
                continue;
            }
            a.card_state.cast.heading = None;
        }
        if a.activity.walking() && a.can_pursue(tick, movement_rate) {
            if let Some(target) = a.target.and_then(|id| view.bodies.get(&id)) {
                if let Some(i) = intent(&query(map, &blocks, a), crossings, a, *target, tick, step)
                {
                    intents.insert(a.id, i);
                    max_step = max_step.max(step);
                }
            }
        }
    }
    let mut moves: Vec<_> = intents
        .iter()
        .map(|(&id, &i)| {
            let a = &actors[&id];
            let d = steer(a, i, &view, &intents, actors, max_step);
            (id, i, d, a.pos, Point::default())
        })
        .collect();
    let starts = if has_knocks {
        actors
            .iter()
            .filter(|(_, a)| crate::contact::solid(a))
            .map(|(&id, a)| (id, a.pos))
            .collect()
    } else {
        BTreeMap::new()
    };
    for a in actors.values_mut() {
        if a.flight.is_some_and(|f| f.kind != MotionKind::Knockback) {
            if let Some(f) = fly(&query(map, &blocks, a), a, tick) {
                facts.push(f)
            }
            if a.card_state.mobility.sweep.is_some() {
                a.contact.sweep_end = Some(a.pos)
            }
        }
    }
    // Subdivide unusually fast continuous motion so two bodies cannot
    // exchange centers in one integration step. Skill traversals have their
    // own sweep policy and advance just once, independent of subdivision.
    let mut fields = BTreeMap::new();
    let mut radius = f64::INFINITY;
    let mut max_shift = 0f64;
    for a in actors.values_mut() {
        if crate::contact::solid(a) {
            radius = radius.min(a.def.radius);
        }
        let shift = std::mem::take(&mut a.field_shift);
        if shift != Point::default() && a.accepts_attraction() {
            max_shift = max_shift.max(shift.length());
            fields.insert(a.id, (shift, Point::default()));
        }
    }
    let parts = ((max_step + max_shift) / (0.8 * radius))
        .ceil()
        .clamp(1., 64.) as usize;
    let portion = 1. / parts as f64;
    for part in 0..parts {
        for &mut (id, _, d, _, ref mut walked) in &mut moves {
            let a = actors.get_mut(&id).unwrap();
            let next = query(map, &blocks, a).slide(a.pos, d * portion);
            *walked = *walked + (next - a.pos);
            a.pos = next;
        }
        for (&id, (shift, applied)) in &mut fields {
            let a = actors.get_mut(&id).unwrap();
            let q = query(map, &blocks, a);
            if a.flight.is_some() && !q.legal(a.pos) {
                continue; // A traversal may temporarily be inside terrain.
            }
            let next = q.slide(a.pos, *shift * portion);
            *applied = *applied + (next - a.pos);
            if next != a.pos {
                a.march_x = None;
            }
            a.pos = next;
            if a.contact.sweep_end.is_some() {
                a.contact.sweep_end = Some(next);
            }
        }
        if part + 1 < parts {
            crate::contact::resolve(map, actors, tick, true);
        }
    }
    if has_knocks {
        knockbacks(map, &blocks, actors, &starts, tick, facts)
    }
    // Landing and other transitions receive the same initial settlement as
    // births before the normal full-crowd pass.
    crate::contact::resolve(map, actors, tick, false);
    crate::contact::resolve(map, actors, tick, true);
    for (id, intent, _, start, walked) in moves {
        let (Some(target), Some(dir)) = (intent.target, walked.unit()) else {
            continue;
        };
        let len = walked.length();
        let a = actors.get_mut(&id).unwrap();
        // Do not credit pushes, external fields or the part cancelled by a
        // collision. The projected distance is capped at our own contribution.
        let net = a.pos - start - fields.get(&id).map_or(Point::default(), |v| v.1);
        let progress = net.dot(dir).clamp(0., len);
        a.contact.walked = progress;
        if progress > 1e-8 {
            cancel_recovery_on_walk(a, target, tick);
            if progress >= intent.step * 0.1 {
                a.facing = dir
            }
        }
    }
}
pub(crate) fn settle(map: &Arena, blocks: &[Block], a: &mut Actor) -> bool {
    let q = query(map, blocks, a);
    let Some(p) = q.nearest(a.pos, forward(a.team)) else {
        return false;
    };
    a.pos = p;
    a.flight = None;
    true
}

// A continuous sweep against terrain and every peer's proposed motion. Clip
// both knocked bodies at their first relative contact before resolving pushes.
fn knockbacks(
    map: &Arena,
    blocks: &[Block],
    actors: &mut BTreeMap<Id, Actor>,
    starts: &BTreeMap<Id, Point>,
    tick: u64,
    facts: &mut Vec<Fact>,
) {
    use crate::motion::MotionKind;
    let mut steps = BTreeMap::new();
    for a in actors.values() {
        let Some(f) = a.flight.filter(|f| f.kind == MotionKind::Knockback) else {
            continue;
        };
        let q = query(map, blocks, a);
        let delta = f.end - a.pos;
        let dx = delta.unit().unwrap_or_default() * delta.length().min(f.step);
        let fraction = if f.policy.cross_obstacles {
            1.
        } else {
            q.travel_fraction(a.pos, a.pos + dx)
        };
        steps.insert(a.id, (dx, fraction, fraction < 1.));
    }
    let mut clipped = BTreeMap::new();
    for (&id, &(dx, mut fraction, wall)) in &steps {
        let a = &actors[&id];
        for b in actors.values().filter(|b| {
            b.id != id
                && b.def.layer == a.def.layer
                && starts.contains_key(&b.id)
                && starts.contains_key(&id)
        }) {
            let other = steps
                .get(&b.id)
                .map_or(b.pos - starts[&b.id], |(v, t, _)| *v * *t);
            let rel = a.pos - starts[&b.id];
            let d = dx - other;
            let dd = d.dot(d);
            let approach = rel.dot(d);
            if dd == 0. || approach >= 0. {
                continue;
            }
            let radius = a.def.radius + b.def.radius;
            let c = rel.dot(rel) - radius * radius;
            let disc = approach * approach - dd * c;
            if disc >= 0. {
                let time = ((-approach - disc.sqrt()) / dd).max(0.);
                // Leave a small legal contact overlap for mass-based separation.
                fraction = fraction.min(time + 0.25 / dd.sqrt());
            }
        }
        clipped.insert(id, (dx * fraction, wall));
    }
    for (id, (dx, wall)) in clipped {
        let a = actors.get_mut(&id).unwrap();
        a.pos = a.pos + dx;
        let f = a.flight.as_mut().unwrap();
        if wall {
            f.end = a.pos;
            f.step = 0.
        }
        if f.lock_until <= tick {
            if f.policy.cross_obstacles {
                let q = query(map, blocks, a);
                if let Some(end) = q.nearest(a.pos, forward(a.team)) {
                    a.pos = end;
                }
            }
            a.flight = None;
            a.activity = Activity::Idle;
            facts.push(Fact::Landed(id, a.pos))
        }
    }
}
