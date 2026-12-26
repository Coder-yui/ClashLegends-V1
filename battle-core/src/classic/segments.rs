//! One release can launch several independent strikes. A strike may cover
//! many bodies, but each body gets just one contact in that strike.
use super::{
    attack::AttackArea,
    cast_queue::{Pending, Stage},
    Attack,
};
use crate::{
    combat::Effects,
    targeting::{Body, Perception},
    timeline::Origin,
    vitals::Change,
    Action, Actor, AttackTiming, Point, Shape,
};

impl Attack {
    /// One successful release chooses a delivery. Fixed strips can have lost
    /// their reference target, so handle them before reading a target body.
    pub(crate) fn deliver(
        self,
        a: &Actor,
        swing: AttackTiming,
        damage: i32,
        view: &Perception,
        out: &mut Effects,
    ) {
        let target = swing.planned_target;
        let s = self.rules.unwrap_or(&serde_json::Value::Null);
        if self.release_area(a, swing, damage, view, out) {
            return;
        }
        self.queue_followups(a, view.bodies[&target], damage, out);
        if s["attack_all_in_range"] == true {
            let mut targets = vec![];
            view.nearby(a.pos, a.def.radius + a.def.range, |body| {
                if body.attackable_by(a) {
                    targets.push(body)
                }
            });
            let damage = if targets.len() == 1 {
                (f64::from(damage) * s["isolated_attack_multiplier"].as_f64().unwrap_or(1.)).round()
                    as i32
            } else {
                damage
            };
            if let Action::Shot { speed, .. } = a.def.action {
                for body in targets {
                    super::shots::fire(a, body, damage, speed, self, out);
                }
            }
            return;
        }
        // A direct strike has a designated victim. A shot uses the same body
        // at release, but only homing trajectories retain a live target.
        match a.def.action {
            _ if s.get("sacrifice_damage").is_some() => out.sacrifices.push((a.id, target, damage)),
            Action::Shot { .. }
                if matches!(a.def.weapon.delivery, crate::Delivery::Scatter { .. }) =>
            {
                crate::projectiles::scatter(a, view, damage, self, out);
            }
            Action::Shot { speed, .. } if !self.close => {
                super::shots::fire(a, view.bodies[&target], damage, speed, self, out);
            }
            _ => out.impacts.push(
                Change::attack(a.id, target, damage, self).contact(a.attack_context(out.tick)),
            ),
        }
    }

    /// Schedule after paying the shot and checking blind, before target
    /// defenses. A delayed strike never reruns the release or its triggers.
    fn queue_followups(self, a: &Actor, target: Body, damage: i32, out: &mut Effects) {
        let Some(spec) = self.rules else { return };
        let Some(pattern) = spec["attack_extra_hit_damage_multipliers"]
            .as_array()
            .filter(|p| !p.is_empty())
        else {
            return;
        };
        let i = self.cycle.saturating_sub(1) as usize % pattern.len();
        let Some(parts) = pattern[i].as_array() else {
            return;
        };
        for (n, part) in parts.iter().enumerate() {
            let delay = spec["attack_extra_hit_delays"][i][n].as_f64().unwrap();
            out.delayed.push(Pending {
                ctx: Origin {
                    caster: a.id,
                    team: a.team,
                    source_pos: a.pos,
                    origin: target.pos,
                    direction: a.facing,
                },
                spec,
                due: out.tick + u64::from(crate::time::ceil_ticks(delay)),
                stage: Stage::ExtraHit(
                    target.id,
                    (f64::from(damage) * part.as_f64().unwrap()).round() as i32,
                    self.strike_type(),
                    crate::AttackContext {
                        hit_index: Some(n + 1),
                        ..a.attack_context(out.tick)
                    },
                ),
            });
        }
    }

    /// Areas formed on release are independent of primary-hit success.
    /// A dependent splash is expanded only after the primary applies.
    fn release_area(
        self,
        a: &Actor,
        swing: AttackTiming,
        damage: i32,
        view: &Perception,
        out: &mut Effects,
    ) -> bool {
        let target = swing.planned_target;
        let area = match self.area() {
            Some(AttackArea::Strip { length, half_width }) => Area {
                center: a.pos,
                shape: Shape::Strip { length, half_width },
                reach: length.hypot(half_width),
                damage,
                mode: Recipients::All,
            },
            Some(AttackArea::AtTarget(radius)) => {
                Area::circle(view.bodies[&target].pos, radius, damage, Recipients::Marked)
            }
            Some(AttackArea::Cleave { radius, bonus }) => Area::circle(
                a.pos,
                radius,
                bonus.unwrap_or(damage),
                Recipients::AddDirect,
            ),
            Some(AttackArea::Union(radius)) => {
                Area::circle(a.pos, radius, damage, Recipients::Union)
            }
            Some(AttackArea::AroundSelf(radius)) => {
                Area::circle(a.pos, radius, damage, Recipients::All)
            }
            None | Some(AttackArea::FirstContact(_) | AttackArea::AppliedSplash(_)) => {
                return false
            }
        };
        let start = out.impacts.len();
        let context = a.attack_context(out.tick);
        let mut emit = |id, amount| {
            let primary = area.mode == Recipients::All || id == target;
            out.impacts.push(
                Change::area_contact(a.id, id, amount, self, primary, start).contact(context),
            );
        };
        let inside = |body: Body| {
            area.shape
                .hits(body.pos - area.center, a.facing, body.radius)
        };
        let direct = matches!(area.mode, Recipients::AddDirect | Recipients::Union);
        if direct {
            // Merge overlapping contributions before checking defenses once.
            let bonus = if area.mode == Recipients::AddDirect && inside(view.bodies[&target]) {
                area.damage
            } else {
                0
            };
            emit(target, damage.saturating_add(bonus));
        }
        view.nearby(area.center, area.reach, |body| {
            if !(direct && body.id == target) && body.can_be_hit_by(a) && inside(body) {
                emit(body.id, area.damage);
            }
        });
        true
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Recipients {
    /// Everyone in the shape receives the full strike.
    All,
    /// Only a target actually in the area can carry primary hit effects.
    Marked,
    /// One locked hit, plus the area even if the locked hit is blocked.
    AddDirect,
    /// The locked recipient takes the same damage, even outside the circle.
    Union,
}
struct Area {
    center: Point,
    shape: Shape,
    reach: f64,
    damage: i32,
    mode: Recipients,
}
impl Area {
    fn circle(center: Point, radius: f64, damage: i32, mode: Recipients) -> Self {
        Self {
            center,
            shape: Shape::Circle { radius },
            reach: radius,
            damage,
            mode,
        }
    }
}
