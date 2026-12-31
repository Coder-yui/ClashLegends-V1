//! Permanent growth is separate from expiring buffs. A form change reapplies
//! the size and maximum HP modifiers, never the initial health award.
use super::units::stat;
use crate::{targeting::Body, vitals::Change, Actor, Battle, Id, Point, Role};
use serde_json::Value;

// Keep the original purchase even if another deployment takes the slot
// before the delayed target query. Laboratory casts have no payment.
#[derive(Clone, Debug)]
pub(super) struct GrowthPayment {
    pub caster: Id,
    pub seat: usize,
    pub slot: usize,
    pub cost: u8,
    pub previous_ready: u64,
}

impl super::ClassicMatch {
    pub(super) fn refund_empty_growth(&mut self) {
        for payment in self.battle.classic.growth_refunds.drain(..) {
            let player = &mut self.players[payment.seat];
            player.refund(payment.cost);
            if let Some(active) = player.active[payment.slot].as_mut() {
                if active.caster == payment.caster {
                    active.uses += 1;
                }
            }
            self.battle
                .classic
                .stats
                .refund_skill(payment.seat, payment.slot, payment.cost);
        }
    }
}

impl crate::forms::BodyGrowth {
    pub(super) fn from_rule(def: &crate::UnitDef, spec: &Value) -> Self {
        Self {
            bonus_hp: (f64::from(def.hp) * stat(spec, "health_bonus_ratio", 0.)).round() as i32,
            radius_scale: stat(spec, "body_scale_multiplier", 1.),
        }
    }
}

impl Actor {
    pub(super) fn apply_permanent_growth(&mut self, spec: &Value) -> bool {
        if self.card_state.forms.permanent_growth.is_some() {
            return false;
        }
        self.card_state.forms.permanent_growth = Some(self.grant_growth(spec));
        true
    }

    pub(super) fn grant_growth(&mut self, spec: &Value) -> crate::forms::BodyGrowth {
        let growth = crate::forms::BodyGrowth::from_rule(&self.def, spec);
        self.def.radius = self.nominal_radius();
        self.contact.requested = None;
        growth.apply(&mut self.def);
        self.hp += growth.bonus_hp;
        self.route_goal = None;
        growth
    }

    // The body has already grown, either at placement or from a live cast.
    pub(super) fn record_void_empowerment(
        &mut self,
        tick: u64,
        spec: &Value,
        growth: crate::forms::BodyGrowth,
    ) {
        self.card_state.forms.void_empowerment = Some((tick, growth));
        self.empowerment = Some(crate::status::Empowerment {
            until: u64::MAX,
            damage: (1000. * stat(spec, "damage_multiplier", 1.)).round() as u16,
            movement: (1000. * stat(spec, "speed_multiplier", 1.)).round() as u16,
            attack: 1000,
        });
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
                    && !b.def.is_revival_form()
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
                    crate::Motion::knockback_from(s),
                    self.tick,
                    s,
                );
            }
        }
        true
    }
}
