//! Target-local arithmetic after defense. A positive amount heals, a negative
//! one damages. Keep mitigation, absorption and the actual HP delta distinct.
use crate::{ActionOrigin, Actor};

pub(super) struct HealthDelta {
    pub before: i32,
    pub amount: i32,
    pub absorbed: i32,
    pub change: i32,
    pub heal_cast: Option<ActionOrigin>,
    pub sunlight: Option<ActionOrigin>,
    pub broke_explosive: bool,
    pub broke_deployment: bool,
}

impl Actor {
    pub(super) fn change_health(
        &mut self,
        mut amount: i32,
        tick: u64,
        overflow: Option<(ActionOrigin, f64, u64)>,
    ) -> HealthDelta {
        let before = self.hp;
        let explosive = self.shields.explosive_active();
        let deployment = self.shields.has_deployment();
        let mut sunlight = None;
        let mut absorbed = 0;
        if amount < 0 {
            if let Some((origin, _, bonus)) = self.sunlight.take().filter(|mark| tick < mark.1) {
                amount -= bonus;
                sunlight = Some(origin);
            }
            amount = (f64::from(amount) * (1. - self.reduction(tick))).round() as i32;
            let remaining = self.shields.absorb(-amount);
            absorbed = -amount - remaining;
            let floor = i32::from(self.card_state.status.undying > tick);
            self.hp = self.hp.saturating_sub(remaining).max(floor);
            if amount < 0 {
                self.last_combat_tick = Some(tick);
            }
        } else if amount > 0 {
            // Ordinary healing never reduces temporary life above the normal cap.
            self.hp = before.max(before.saturating_add(amount).min(self.def.hp));
        }
        let change = self.hp - before;
        let heal_cast = overflow.and_then(|(cast, ratio, expiry)| {
            let hp = (f64::from(amount - change) * ratio).round() as i32;
            if hp > 0 {
                self.shields.add(hp, expiry);
            }
            (hp > 0 || change > 0).then_some(cast)
        });
        HealthDelta {
            before,
            amount,
            absorbed,
            change,
            heal_cast,
            sunlight,
            broke_explosive: explosive && !self.shields.explosive_active(),
            broke_deployment: deployment && !self.shields.has_deployment(),
        }
    }
}
