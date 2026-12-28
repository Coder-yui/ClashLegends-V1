use crate::skills::RANGE_EPS;
use crate::{Activity, Actor, Control, Id, Layer, Point, Role, Team};
use std::collections::{BTreeMap, HashMap};

/// Distances are measured between collision edges. Only a bound target
/// can use the second limit. Neither limit describes an impact shape.
#[derive(Clone, Copy)]
pub(crate) struct TargetRange {
    start: f64,
    break_range: Option<f64>,
}

impl TargetRange {
    const DEFAULT_TOLERANCE: f64 = 20.;

    pub(crate) fn new(start: f64) -> Self {
        Self {
            start,
            break_range: None,
        }
    }

    /// Some existing mechanisms publish an absolute break distance.
    pub(crate) fn with_break_range(mut self, limit: Option<f64>) -> Self {
        self.break_range = limit;
        self
    }

    pub(crate) fn can_start(self, distance: f64) -> bool {
        distance <= self.start + RANGE_EPS
    }

    pub(crate) fn can_release(self, source: &Actor, target: Body) -> bool {
        let limit = self.break_range.unwrap_or_else(|| {
            let tolerance = source
                .def
                .rules
                .and_then(|s| s["release_tolerance"].as_f64())
                .unwrap_or(Self::DEFAULT_TOLERANCE);
            self.start + tolerance
        });
        target.eligible(source) && gap(source, target) <= limit + RANGE_EPS
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Body {
    pub id: Id,
    pub pos: Point,
    pub radius: f64,
    pub layer: Layer,
    pub role: Role,
    pub team: Team,
    pub isolated: bool,
    pub hidden: bool,
    pub sanctuary: Option<crate::status::Sanctuary>,
}
impl Actor {
    // Turret sleep ends on an activity transition, independently of timed effects.
    // Stasis is tracked separately because it has its own interaction and HUD rules.
    pub(crate) fn untargetable_until(&self) -> u64 {
        if self.activity.sleep_protected() {
            u64::MAX
        } else {
            self.card_state.status.untargetable
        }
    }
}

impl From<&Actor> for Body {
    fn from(a: &Actor) -> Self {
        Self {
            id: a.id,
            pos: a.pos,
            radius: a.def.radius,
            layer: a.def.layer,
            role: a.def.role,
            team: a.team,
            // The tick's status pass has already cleared expired deadlines.
            isolated: !a.effects_enabled() || a.untargetable_until() > 0,
            hidden: a.hidden_until > 0,
            sanctuary: a.sanctuary,
        }
    }
}
/// Recipient eligibility after release. The origin for protection is the
/// owner while present, otherwise the launch point. Acquiring a new target
/// separately checks sight, stealth and reach.
#[derive(Clone, Copy, Debug)]
pub(crate) struct AttackFilter {
    pub team: Team,
    pub source: Point,
    pub hits_air: bool,
    pub buildings_only: bool,
}
impl From<&Actor> for AttackFilter {
    fn from(a: &Actor) -> Self {
        Self {
            team: a.team,
            source: a.pos,
            hits_air: a.def.hits_air,
            buildings_only: a.def.buildings_only,
        }
    }
}
impl AttackFilter {
    pub fn accepts(self, body: Body) -> bool {
        body.team != self.team
            && body.allows(self.team, self.source)
            && (self.hits_air || body.layer != Layer::Air)
            && (!self.buildings_only || body.role.structure())
    }
}

impl Body {
    pub fn allows(self, team: Team, source: Point) -> bool {
        !self.isolated
            && (self.team == team
                || self
                    .sanctuary
                    .is_none_or(|s| !s.contains(self.pos) || s.contains(source)))
    }
    pub(crate) fn in_attack_range(self, a: &Actor) -> bool {
        TargetRange::new(a.attack_range()).can_start(gap(a, self))
    }
    pub(crate) fn alerts(self, a: &Actor, troop_range: f64) -> bool {
        // Only troops can approach the turret from beyond its firing range.
        if self.role.structure() {
            self.attackable_by(a)
        } else {
            self.eligible(a) && gap(a, self) <= troop_range + RANGE_EPS
        }
    }
    pub(crate) fn attackable_by(self, a: &Actor) -> bool {
        self.eligible(a) && self.in_attack_range(a)
    }
    pub fn eligible(self, a: &Actor) -> bool {
        !self.hidden && self.can_be_hit_by(a)
    }
    // A committed area attack checks contact, without acquiring another target.
    pub(crate) fn can_be_hit_by(self, a: &Actor) -> bool {
        AttackFilter::from(a).accepts(self)
    }
}
/// Distance and permission are independent. An immobilised attacker can
/// still strike a nearby enemy, but cannot pursue a distant one.
pub(crate) struct TargetPlan {
    pub body: Body,
    pub in_range: bool,
    pub approach: Option<Activity>,
}

impl Actor {
    /// Before the release step a moving target can still come back. Once
    /// due, check the current reach. No other target inherits that margin.
    pub(crate) fn holds_windup_on(&self, target: Body) -> bool {
        let original = self
            .attack
            .filter(|t| !t.released && t.planned_target == target.id);
        if original.is_some_and(|t| self.attack_clock < t.due) {
            return target.eligible(self);
        }
        (original.is_some() || self.replacement_target == Some(target.id))
            && TargetRange::new(self.attack_range()).can_release(self, target)
    }

    pub(crate) fn can_pursue(&self, tick: u64, movement_rate: u16) -> bool {
        !self.disabled()
            && !self.has(Control::Root)
            && !self.card_state.cast.move_locked(tick)
            && self
                .card_state
                .cast
                .heading
                .is_none_or(|(end, _)| tick >= end)
            && self.def.speed > 0.
            && movement_rate > 0
    }
}

const CELL: f64 = 100.;
fn key(p: Point) -> (i32, i32) {
    ((p.x / CELL).floor() as i32, (p.y / CELL).floor() as i32)
}
pub(crate) struct Perception {
    pub bodies: BTreeMap<Id, Body>,
    cells: HashMap<(i32, i32), Vec<Id>>,
    pub towers: Vec<Body>,
    max_radius: f64,
}
impl Perception {
    pub fn new(actors: &BTreeMap<Id, Actor>) -> Self {
        let mut view = Self {
            bodies: BTreeMap::new(),
            cells: HashMap::new(),
            towers: Vec::new(),
            max_radius: 0.,
        };
        for a in actors.values() {
            let b = Body::from(a);
            view.cells.entry(key(b.pos)).or_default().push(b.id);
            if matches!(b.role, Role::LaneTower | Role::Nexus) {
                view.towers.push(b)
            }
            view.max_radius = view.max_radius.max(b.radius);
            view.bodies.insert(b.id, b);
        }
        view
    }
    pub fn nearby(&self, p: Point, r: f64, mut visit: impl FnMut(Body)) {
        let d = r + self.max_radius + RANGE_EPS;
        let (x0, y0) = key(p - Point::new(d, d));
        let (x1, y1) = key(p + Point::new(d, d));
        // Very large ability ranges should cost at most one pass over the world.
        if (x1 as i64 - x0 as i64 + 1).saturating_mul(y1 as i64 - y0 as i64 + 1)
            > self.cells.len() as i64 * 4 + 16
        {
            self.bodies.values().copied().for_each(visit);
            return;
        }
        for x in x0..=x1 {
            for y in y0..=y1 {
                if let Some(ids) = self.cells.get(&(x, y)) {
                    for id in ids {
                        visit(self.bodies[id])
                    }
                }
            }
        }
    }
    /// One decision for ordinary attacks, mobile casts and form transitions.
    /// Contact resolution and external displacement never request a walk.
    pub(crate) fn track(
        &self,
        a: &mut Actor,
        mid: f64,
        tick: u64,
        movement_rate: u16,
    ) -> Option<TargetPlan> {
        let selected = self.choose(a, mid);
        let id = selected.map(|(b, _)| b.id);
        if a.target != id || id.is_none() {
            a.route_goal = None;
        }
        a.target = id;
        let (body, march) = selected?;
        if march {
            a.march_x.get_or_insert(a.pos.x);
        } else {
            a.march_x = None;
        }
        let in_range = body.in_attack_range(a);
        let approach = if !in_range && a.can_pursue(tick, movement_rate) {
            Some(if march {
                Activity::March
            } else {
                Activity::Chase
            })
        } else {
            a.route_goal = None;
            None
        };
        Some(TargetPlan {
            body,
            in_range,
            approach,
        })
    }

    pub(crate) fn approach_while_locked(
        &self,
        a: &mut Actor,
        mid: f64,
        tick: u64,
    ) -> Option<Activity> {
        if a.disabled() || a.card_state.cast.move_locked(tick) {
            return None;
        }
        self.track(a, mid, tick, a.rates().0)?.approach
    }

    pub fn choose(&self, a: &Actor, mid: f64) -> Option<(Body, bool)> {
        let eligible = |b: Body| b.eligible(a);
        if let Some(b) = a
            .controls
            .source(Control::Taunt)
            .and_then(|id| self.bodies.get(&id))
            .filter(|b| eligible(**b))
        {
            return Some((*b, false));
        }
        let old = a
            .target
            .and_then(|id| self.bodies.get(&id))
            .copied()
            .filter(|b| eligible(*b));
        let attacking = matches!(
            a.activity,
            Activity::Windup | Activity::Recover | Activity::WaitingToAttack | Activity::Channeling
        );
        if attacking {
            if let Some(b) = old {
                if b.in_attack_range(a) || a.holds_windup_on(b) {
                    return Some((b, false));
                }
            }
        }
        let nearest = |radius: f64| {
            let mut best: Option<(f64, Body)> = None;
            self.nearby(a.pos, a.def.radius + radius, |b| {
                let g = gap(a, b);
                if eligible(b)
                    && g <= radius + RANGE_EPS
                    && best.is_none_or(|(dist, prior)| g < dist || (g == dist && b.id < prior.id))
                {
                    best = Some((g, b))
                }
            });
            best.map(|(_, b)| b)
        };
        if attacking {
            if let Some(b) = nearest(a.attack_range()) {
                return Some((b, false));
            }
            // On a missed release only an actually reachable replacement
            // may inherit the swing. Otherwise combat cancels it as usual.
            if a.pending_release().is_some() {
                if let Some(b) = old {
                    return Some((b, false));
                }
            }
        }
        if let Some(b) = nearest(a.def.sight) {
            let b = old
                .filter(|prev| {
                    // The tie-breaker may retain a target only on the same
                    // side of the attack boundary as the nearer candidate.
                    (!b.in_attack_range(a) || prev.in_attack_range(a))
                        && gap(a, *prev) <= a.def.sight + RANGE_EPS
                        && gap(a, *prev) <= gap(a, b) + 0.01
                })
                .unwrap_or(b);
            return Some((b, false));
        }
        if let Some(lane) = &a.lane {
            return [lane.tower, lane.nexus]
                .into_iter()
                .find_map(|id| self.bodies.get(&id).copied().filter(|b| eligible(*b)))
                .map(|b| (b, true));
        }
        // Exactly between the two lanes, match the bridge tie break.
        let x = a.march_x.unwrap_or(a.pos.x);
        let left = x < mid || (x == mid && a.team == Team::Blue);
        self.towers
            .iter()
            .copied()
            .filter(|b| eligible(*b))
            .min_by(|l, r| {
                let priority = |b: Body| {
                    if b.role == Role::LaneTower && (b.pos.x < mid) == left {
                        0
                    } else if b.role == Role::Nexus {
                        1
                    } else {
                        2
                    }
                };
                priority(*l)
                    .cmp(&priority(*r))
                    .then_with(|| gap(a, *l).total_cmp(&gap(a, *r)))
                    .then(l.id.cmp(&r.id))
            })
            .map(|b| (b, true))
    }
}
pub(crate) fn gap(a: &Actor, b: Body) -> f64 {
    ((a.pos - b.pos).length() - a.def.radius - b.radius).max(0.)
}
