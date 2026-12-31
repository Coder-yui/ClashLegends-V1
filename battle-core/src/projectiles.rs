//! Weapon geometry, immediate scatter and the shared projectile clock.
mod contact;
mod flight;
use crate::skills::RANGE_EPS;
use crate::targeting::{AttackFilter, Body, Perception};
use crate::vitals::Change;
use crate::{Actor, Battle, Fact, Id, Point, Projectile};
pub(crate) use contact::{Contact, ContactSource};
pub use contact::{ContactPath, Defense, ProjectileTrigger};
use flight::Travel;

#[derive(Clone, Copy, Debug)]
pub enum Delivery {
    Homing,
    /// A release-time snapshot, with one first contact per ray.
    Scatter {
        count: u8,
        degrees: f64,
        distance: f64,
    },
    Line {
        count: u8,
        degrees: f64,
        distance: f64,
        pierce: bool,
        returns: bool,
    },
    Ground {
        radius: f64,
        bounces: u8,
        hop_distance: f64,
    },
}
#[derive(Clone, Copy, Debug)]
pub struct Weapon {
    pub delivery: Delivery,
    pub radius: f64,
    pub magazine: u8,
    pub reload: u32,
}
impl Default for Weapon {
    fn default() -> Self {
        Self {
            delivery: Delivery::Homing,
            radius: 4.,
            magazine: 0,
            reload: 0,
        }
    }
}
impl Weapon {
    pub fn valid(self) -> bool {
        self.radius.is_finite()
            && self.radius >= 0.
            && (self.magazine == 0 || self.reload > 0)
            && match self.delivery {
                Delivery::Homing => true,
                Delivery::Scatter {
                    count,
                    degrees,
                    distance,
                }
                | Delivery::Line {
                    count,
                    degrees,
                    distance,
                    ..
                } => {
                    count > 0
                        && degrees.is_finite()
                        && (0.0..=360.).contains(&degrees)
                        && distance.is_finite()
                        && distance > 0.
                }
                Delivery::Ground {
                    radius,
                    bounces,
                    hop_distance,
                } => {
                    bounces > 0
                        && radius.is_finite()
                        && radius >= 0.
                        && hop_distance.is_finite()
                        && hop_distance >= 0.
                }
            }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub enum Trajectory {
    Homing,
    Line {
        direction: Point,
        left: f64,
        pierce: bool,
        returns: bool,
        /// A transverse line segment instead of a circular nose.
        flat_front: bool,
        inbound: bool,
        hit: Vec<Id>,
    },
    Ground {
        destination: Point,
        total: u8,
        direction: Point,
        radius: f64,
        bounces: u8,
        hop_distance: f64,
    },
}
impl Trajectory {
    pub fn bounce_index(&self) -> u8 {
        match self {
            Self::Ground { total, bounces, .. } => total.saturating_sub(*bounces),
            _ => 0,
        }
    }
}

pub(crate) fn spread(d: Point, n: u8, count: u8, degrees: f64) -> Point {
    let t = if count == 1 {
        0.
    } else {
        f64::from(n) / f64::from(count - 1) - 0.5
    };
    let (sin, cos) = (degrees.to_radians() * t).sin_cos();
    Point::new(d.x * cos - d.y * sin, d.x * sin + d.y * cos)
}

pub(crate) fn scatter(
    a: &Actor,
    view: &Perception,
    damage: i32,
    attack: crate::classic::Attack,
    out: &mut crate::combat::Effects,
) {
    let Delivery::Scatter {
        count,
        degrees,
        distance,
    } = a.def.weapon.delivery
    else {
        unreachable!()
    };
    let group = out.next_id;
    let mut recipients = std::collections::BTreeSet::new();
    for n in 0..count {
        let projectile = out.next_id;
        out.next_id += 1;
        let dir = spread(a.facing, n, count, degrees);
        let mut first: Option<(f64, Id)> = None;
        view.nearby(
            a.pos + dir * (distance / 2.),
            distance / 2. + a.def.weapon.radius,
            |b| {
                if !b.can_be_hit_by(a) {
                    return;
                }
                if let Some(t) = first_hit(
                    a.pos,
                    dir,
                    distance,
                    b.pos,
                    b.radius + a.def.weapon.radius,
                    0.,
                ) {
                    if first.is_none_or(|best| (t, b.id) < best) {
                        first = Some((t, b.id));
                    }
                }
            },
        );
        let position = a.pos + dir * first.map_or(distance, |(t, _)| t);
        out.facts.push(Fact::Fired(a.id, 0, projectile));
        out.traces.push(crate::model::EffectPath {
            owner: projectile,
            team: a.team,
            kind: "scatter",
            source_kind: Some(a.base_kind()),
            target: None,
            path: vec![a.pos, position],
            start: out.tick,
            impact: out.tick,
            end: out.tick + 6,
            pose: None,
        });
        let Some((_, target)) = first else { continue };
        // Keep per-pellet damage, mitigation and dodge. Only the first
        // contact per body runs on-hit triggers (including knockback).
        let change = if recipients.insert(target) {
            Change::attack(a.id, target, damage, attack)
        } else {
            Change::strike(a.id, target, damage, attack.strike_type())
        };
        out.impacts.projectile(
            change,
            Contact {
                path: ContactPath::First,
                attack: a.attack_context(out.tick),
                filter: a.into(),
                direction: Some(dir),
                position,
                target,
                projectile,
                source_kind: a.base_kind(),
                splash: None,
                volley: false,
                scatter: Some(group),
            },
        );
    }
}

// The swept front is a point for a round projectile or a transverse
// segment for a flat beam. Only the victim expands a rectangular front.
pub(crate) fn first_hit(
    start: Point,
    dir: Point,
    length: f64,
    center: Point,
    radius: f64,
    half_width: f64,
) -> Option<f64> {
    let offset = center - start;
    let along = offset.dot(dir);
    // Work in the ray's local frame. An inflated quadratic radius moves
    // tangent impacts upstream, so use the tolerance for acceptance only.
    let side = ((offset.x * dir.y - offset.y * dir.x).abs() - half_width).max(0.);
    if (along - along.clamp(0., length)).hypot(side) > radius + RANGE_EPS {
        return None;
    }
    let half_chord = ((radius - side) * (radius + side)).max(0.).sqrt();
    Some((along - half_chord).clamp(0., length))
}
/// Timing of a fixed landing and its optional rebounds. Presentation can
/// replay an earlier arc after the projectile has moved on to its next one.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroundArc {
    pub first: Point,
    pub step: f64,
    pub impact: u64,
    pub hop_distance: f64,
    pub hop_ticks: u64,
}

impl Projectile {
    pub fn ground_arc(&self) -> Option<GroundArc> {
        let Trajectory::Ground {
            destination,
            direction,
            hop_distance,
            ..
        } = self.trajectory
        else {
            return None;
        };
        let step = crate::time::per_tick(self.speed);
        let first =
            destination - direction * (f64::from(self.trajectory.bounce_index()) * hop_distance);
        let ticks = |length: f64| ((length - RANGE_EPS) / step).ceil().max(1.) as u64;
        Some(GroundArc {
            first,
            step,
            // The first advance is on the release step. A rebound starts
            // on the landing step, but advances on the following step.
            impact: self.born + ticks((first - self.origin).length()) - 1,
            hop_distance,
            hop_ticks: ticks(hop_distance),
        })
    }

    fn filter(&self, owner: Option<Point>) -> AttackFilter {
        AttackFilter {
            team: self.team,
            source: owner.unwrap_or(self.origin),
            hits_air: self.hits_air,
            buildings_only: self.buildings_only,
        }
    }

    pub(crate) fn tracked_target(&self) -> Option<Id> {
        matches!(self.trajectory, Trajectory::Homing).then_some(self.target)
    }
}

impl Battle {
    /// Revoke existing locks at the transition itself, even when eligibility
    /// returns before the next simulation step (including same-ID rebirth).
    pub(crate) fn recheck_projectiles_targeting(&mut self, target: Id) {
        let actors = &self.actors;
        let recipient = actors.get(&target).filter(|a| a.hp > 0).map(Body::from);
        let allowed = |team, origin| recipient.is_some_and(|b| b.allows(team, origin));
        let mut lost = Vec::new();
        self.shots.retain(|p| {
            if p.tracked_target() == Some(target)
                && !recipient
                    .is_some_and(|body| p.filter(actors.get(&p.owner).map(|a| a.pos)).accepts(body))
            {
                lost.push(p.id);
                return false;
            }
            true
        });
        self.recheck_targeted_deliveries(target, allowed);
        for id in lost {
            self.emit(Fact::ProjectileLost(id));
        }
    }

    pub(crate) fn projectile_step(&mut self) {
        if self.shots.is_empty() {
            return;
        }
        let view = Perception::new(&self.actors);
        let mut changes = crate::vitals::Impacts::default();
        let mut events = vec![];
        let mut caught = Vec::new();
        let mut audio = Vec::new();
        let mut touches = Vec::new();
        self.shots.retain_mut(|p| {
            let filter = p.filter(view.bodies.get(&p.owner).map(|body| body.pos));
            let start = p.position;
            let travel = p.advance(&view, filter, &mut touches);
            for touch in touches.drain(..) {
                if p.volley.is_some_and(|id| {
                    !self
                        .volley_hits
                        .entry(id)
                        .or_default()
                        .insert(touch.body.id)
                }) {
                    continue;
                }
                let direction =
                    p.impact_direction(start, touch.position, self.actors[&touch.body.id].facing);
                touch.submit(p, filter, direction, &view, &mut changes, &mut events);
            }
            match travel {
                Travel::Flying => true,
                Travel::Lost => {
                    events.push(Fact::ProjectileLost(p.id));
                    false
                }
                Travel::Ended => {
                    if let Some(path) = p.flight_tail(self.tick) {
                        self.effect_paths.push(path);
                    }
                    false
                }
                Travel::Turned => {
                    audio.push((p.sound_origin(), "attack_return:launch", p.position));
                    true
                }
                Travel::Caught => {
                    caught.push(p.owner);
                    false
                }
                Travel::Landed { index, total } => {
                    p.bounce_cues(index, total, &mut audio);
                    index + 1 < total
                }
            }
        });
        for (origin, cue, pos) in audio {
            self.action_phase(origin, cue, pos, None);
        }
        for owner in caught {
            if let Some(a) = self.actors.get_mut(&owner) {
                // The old throw cannot resume after the catch, even under
                // attack slow. Keep next_attack as the new swing's deadline.
                if a.attack.is_some_and(|t| t.released) {
                    a.attack = None;
                }
                a.card_state.presentation.visual_action =
                    Some(("attack:return", self.tick, self.tick + 4));
            }
        }
        self.volley_hits
            .retain(|id, _| self.shots.iter().any(|p| p.volley == Some(*id)));
        for f in events {
            self.emit(f)
        }
        self.commit_impacts(changes)
    }
}

// A shot can cancel a partial reload and start another on the same step.
// A quickdraw can fill the magazine without finishing either reload.
fn reload_phase(a: &Actor, phase: &'static str) -> Fact {
    Fact::ActionPhase {
        source: a.action_origin(),
        phase,
        position: a.pos,
        target: None,
    }
}
pub(crate) fn start_reload(a: &mut Actor, facts: &mut Vec<Fact>) {
    if a.def.weapon.magazine > 0 && a.rounds < a.def.weapon.magazine && a.reload_left == 0 {
        a.reload_left = a.def.weapon.reload;
        facts.push(reload_phase(a, "reload:start"));
    }
}
pub(crate) fn reload_tick(a: &mut Actor, facts: &mut Vec<Fact>) {
    if a.reload_left == 0 || a.disabled() {
        return;
    }
    a.reload_left -= 1;
    if a.reload_left == 0 {
        a.rounds = a.def.weapon.magazine;
        facts.push(reload_phase(a, "reload:end"));
    }
}
pub(crate) fn spent(a: &mut Actor, facts: &mut Vec<Fact>) {
    if a.def.weapon.magazine > 0 {
        a.rounds = a.rounds.saturating_sub(1);
        a.reload_left = 0;
        if a.rounds == 0 {
            start_reload(a, facts);
        }
    }
}

#[test]
fn finite_ray_includes_rotated_tangencies_and_reports_the_first_contact() {
    let p = Point::new(300., 300.);
    let dir = Point::new(0.6, 0.8);
    let side = Point::new(-0.8, 0.6);
    let hit = |x, y| first_hit(p, dir, 25., p + dir * x + side * y, 20., 0.);
    for (x, y, t) in [
        (2., 20., 2.),
        (25., -20., 25.),
        (45., 0., 25.),
        (-20., 0., 0.),
        (3., 4., 0.),
        (30., 16., 18.),
    ] {
        assert!((hit(x, y).unwrap() - t).abs() < 1e-6, "{x},{y}");
    }
    for (x, y) in [(2., 20.00001), (45.00001, 0.), (-20.00001, 0.), (26., 20.)] {
        assert_eq!(hit(x, y), None);
    }
}

#[test]
fn flat_front_sweeps_a_rotated_rectangle_without_end_caps() {
    let p = Point::new(120., 400.);
    let dir = Point::new(0.6, -0.8);
    let side = Point::new(0.8, 0.6);
    let hit = |x, y| first_hit(p, dir, 400., p + dir * x + side * y, 10., 40.);
    for (x, y, t) in [
        (-10., 40., 0.),
        (410., -40., 400.),
        (408., 46., 400.),
        (250., 50., 250.),
        (55., -37., 45.),
    ] {
        assert!((hit(x, y).unwrap() - t).abs() < 1e-6, "{x},{y}");
    }
    for (x, y) in [
        (-10.001, 0.),
        (410.001, 0.),
        (408., 46.001),
        (200., -50.001),
    ] {
        assert_eq!(hit(x, y), None, "{x},{y}");
    }
}
