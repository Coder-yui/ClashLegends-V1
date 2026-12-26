//! Time-based passives run after form changes and before commands. Update
//! actor-local state in one pass, then apply all healing pulses together.
use super::units::stat;
use crate::{
    targeting::Body, time::ceil_ticks, vitals::Change, Actor, Battle, Control, Point, Role,
};
use serde_json::Value;

#[derive(Default, Debug, Clone)]
pub(super) struct PositionHistory {
    samples: std::collections::VecDeque<(u64, Point)>,
    pub captured: Option<Point>,
}
impl PositionHistory {
    pub fn oldest(&self) -> Option<Point> {
        self.samples.front().map(|(_, p)| *p)
    }
    fn record(&mut self, now: u64, pos: Point, duration: u32) {
        self.samples.push_back((now, pos));
        let earliest = now.saturating_sub(u64::from(duration));
        while self.samples.front().is_some_and(|(t, _)| *t < earliest) {
            self.samples.pop_front();
        }
    }
}

impl Actor {
    fn healing_pulse_due(&mut self, now: u64, s: &Value) -> bool {
        if now < self.ready_tick || s.get("heal_aura_amount").is_none() {
            return false;
        }
        let start = *self.card_state.status.heal_cycle.get_or_insert(
            self.ready_tick + u64::from(ceil_ticks(stat(s, "heal_aura_initial_delay", 0.))),
        );
        let Some(age) = now.checked_sub(start) else {
            return false;
        };
        if age == 0 && self.disabled() {
            self.card_state.status.heal_cycle = Some(start + 1);
            return false;
        }
        if age == u64::from(ceil_ticks(stat(s, "heal_aura_trigger_interval", 5.))) {
            self.card_state.status.heal_cycle = Some(now);
            return false;
        }
        age > 0
            && age <= u64::from(ceil_ticks(stat(s, "heal_aura_duration", 3.)))
            && age.is_multiple_of(u64::from(ceil_ticks(stat(
                s,
                "heal_aura_pulse_interval",
                0.5,
            ))))
            && !self.has(Control::Stasis)
    }
}

impl Battle {
    pub(crate) fn advance_passives(&mut self) {
        let mut pulses = vec![];
        for a in self.actors.values_mut() {
            let Some(s) = a.def.rules else {
                continue;
            };
            if let Some(history) = &mut a.card_state.special.history {
                history.record(
                    self.tick,
                    a.pos,
                    ceil_ticks(stat(s, "position_history_duration", 0.)),
                );
            }
            a.decay_resource(self.tick, s);
            if a.healing_pulse_due(self.tick, s) {
                pulses.push((a.id, a.team, a.pos, s));
            }
        }
        let mut changes = vec![];
        for (source, team, pos, s) in pulses {
            for a in self.actors.values().filter(|b| {
                b.team == team
                    && b.def.role == Role::Troop
                    && Body::from(*b).allows(team, pos)
                    && (b.pos - pos).length() <= stat(s, "heal_aura_radius", 0.) + b.def.radius
            }) {
                changes.push(Change::new(
                    source,
                    a.id,
                    stat(s, "heal_aura_amount", 0.) as i32,
                ));
            }
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
    }
}
