//! Permanent growth is separate from expiring buffs. A form change reapplies
//! the size and maximum HP modifiers, never the initial health award.
use super::units::stat;
use crate::{targeting::Body, time::ceil_ticks, vitals::Change, Actor, Battle, Id, Point, Role};
use serde_json::Value;

impl Actor {
    pub(super) fn apply_permanent_growth(&mut self, spec: &Value) -> bool {
        if self.card_state.forms.permanent_growth.is_some() {
            return false;
        }
        let growth = crate::forms::BodyGrowth {
            bonus_hp: (f64::from(self.def.hp) * stat(spec, "health_bonus_ratio", 0.)).round()
                as i32,
            radius_scale: stat(spec, "body_scale_multiplier", 1.),
        };
        self.def.radius = self.nominal_radius();
        self.contact.requested = None;
        growth.apply(&mut self.def);
        self.hp += growth.bonus_hp;
        self.card_state.forms.permanent_growth = Some(growth);
        self.route_goal = None;
        true
    }
}
impl Battle {
    pub(super) fn grow_ally(
        &mut self,
        caster: Id,
        s: &'static Value,
        changes: &mut Vec<Change>,
    ) -> bool {
        let a = &self.actors[&caster];
        let team = a.team;
        let pos = a.pos;
        let id = self
            .actors
            .values()
            .filter(|b| {
                b.team == team
                    && b.def.role == Role::Troop
                    && b.def.key != "anivia_egg"
                    && b.card_state.forms.permanent_growth.is_none()
                    && Body::from(*b).allows(team, pos)
                    && (b.pos - pos).length() <= stat(s, "radius", 0.)
            })
            .min_by(|a, b| {
                let price = |a: &Actor| stat(&super::roster::rules()[a.def.key], "cost", 0.);
                price(b)
                    .total_cmp(&price(a))
                    .then_with(|| (a.pos - pos).length().total_cmp(&(b.pos - pos).length()))
                    .then(a.id.cmp(&b.id))
            })
            .map(|a| a.id);
        let Some(id) = id else {
            return false;
        };
        let a = self.actors.get_mut(&id).unwrap();
        let center = a.pos;
        a.apply_permanent_growth(s);
        let ids: Vec<_> = self
            .actors
            .values()
            .filter(|b| {
                b.team != team
                    && b.def.role == Role::Troop
                    && Body::from(*b).allows(team, center)
                    && (b.pos - center).length() <= stat(s, "knockback_radius", 0.) + b.def.radius
            })
            .map(|a| a.id)
            .collect();
        for b in ids {
            if !self.consume_effect_shield(b, changes) {
                let _ = self.resolve_motion(
                    b,
                    center,
                    Point::new(0., 1.),
                    crate::Motion::Knockback {
                        distance: stat(s, "knockback", 0.),
                        ticks: ceil_ticks(stat(s, "knockback_duration", 0.2)),
                        mass_cap: 1.4,
                    },
                    self.tick,
                    s,
                );
            }
        }
        true
    }
}
