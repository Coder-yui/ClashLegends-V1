//! Time-based passives run after form changes and before commands. Update
//! actor-local state in one pass, then apply all healing pulses together.
use super::units::stat;
use crate::{targeting::Body, time::ceil_ticks, vitals::Change, Actor, Battle, Point, Role};
use serde_json::Value;

#[derive(Default, Debug, Clone)]
pub(super) struct PositionHistory {
    pub(super) rewind_ticks: u32,
    samples: std::collections::VecDeque<(u64, Point)>,
    pub captured: Option<Point>,
}
impl PositionHistory {
    pub fn oldest(&self) -> Option<Point> {
        self.samples.front().map(|(_, p)| *p)
    }
    fn record(&mut self, now: u64, pos: Point) {
        self.samples.push_back((now, pos));
        let earliest = now.saturating_sub(u64::from(self.rewind_ticks));
        while self.samples.front().is_some_and(|(t, _)| *t < earliest) {
            self.samples.pop_front();
        }
    }
}

impl Actor {
    /// The last pulse is inclusive, but no presentation time remains after it.
    pub(crate) fn healing_aura_start(&self, now: u64) -> Option<u64> {
        let start = self.card_state.status.heal_cycle?;
        let duration = ceil_ticks(stat(self.def.rules?, "heal_aura_duration", 3.));
        (start..start + u64::from(duration))
            .contains(&now)
            .then_some(start)
    }

    fn healing_pulse_due(&mut self, now: u64, s: &Value) -> bool {
        if now < self.ready_tick || s.get("heal_aura_amount").is_none() {
            return false;
        }
        let active = self.action_blockers();
        let state = &mut self.card_state.status;
        // Starting a new cycle is deferred once. Pulses of an established
        // cycle keep their original times even while the owner is isolated.
        state.heal_trigger.request(
            self.ready_tick + u64::from(ceil_ticks(stat(s, "heal_aura_initial_delay", 0.))),
        );
        if state.heal_trigger.ready(now, active) {
            state.heal_cycle = Some(now);
            state.heal_trigger.complete(Some(
                now + u64::from(ceil_ticks(stat(s, "heal_aura_trigger_interval", 5.))),
            ));
        }
        let Some(start) = state.heal_cycle else {
            return false;
        };
        let age = now - start;
        age > 0
            && age <= u64::from(ceil_ticks(stat(s, "heal_aura_duration", 3.)))
            && age.is_multiple_of(u64::from(ceil_ticks(stat(
                s,
                "heal_aura_pulse_interval",
                0.5,
            ))))
            && self.effects_enabled()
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
                history.record(self.tick, a.pos);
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
