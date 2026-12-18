//! Discrete strikes and shots share one clock. All deadlines are in attack
//! units. Only the published estimates and visual anchors use simulation ticks.
use crate::{
    combat::Effects,
    model::RecoveryAnchor,
    targeting::{gap, Body},
    Action, Activity, Actor, AttackTiming, Fact, TICKS_PER_SECOND,
};

const SCALE: u64 = crate::status::NORMAL as u64;

pub(crate) struct SwingPlan {
    cycle: u32,
    segment: u32,
    close: bool,
    role: Option<&'static str>,
    interval: u64,
    pub windup: u64,
}

fn attack_segment(a: &Actor, s: &serde_json::Value, cycle: u32, close: bool) -> u32 {
    if let Some((left, count)) = a.card_state.attacks.empowered.and_then(|(spec, left)| {
        spec["attack_count"]
            .as_u64()
            .map(|count| (left, count as u32))
    }) {
        count.saturating_sub(u32::from(left))
    } else if s.get("close_attack_range").is_some() {
        (cycle - 1) % 2 + if close { 2 } else { 0 }
    } else if s.get("rage_crit_multiplier").is_some() {
        if s["skill_resource_max"]
            .as_f64()
            .is_some_and(|max| a.card_state.meter.value >= max)
        {
            2
        } else {
            (cycle - 1) % 2
        }
    } else {
        cycle - 1
    }
}
impl Actor {
    /// Planning must be side-effect free. Movement queries the same next
    /// windup when testing a card's explicit recovery-cancellation window.
    pub(crate) fn swing_plan(
        &self,
        target: Body,
        tick: u64,
        classic_nodes: bool,
    ) -> Option<SwingPlan> {
        let (windup, interval) = match self.def.action {
            Action::Strike {
                windup, interval, ..
            }
            | Action::Shot {
                windup, interval, ..
            } => (windup, interval),
            _ => return None,
        };
        let s = self.def.rules.unwrap_or(&serde_json::Value::Null);
        let structure = target.role.structure();
        let cycle = self.next_swing(structure);
        let hz = TICKS_PER_SECOND as f64;
        let seconds =
            crate::classic::hits::per_hit(s, "attack_pattern", cycle, f64::from(interval) / hz);
        let interval = crate::time::ceil_ticks(seconds).max(1);
        let close = s["close_attack_range"]
            .as_f64()
            .is_some_and(|r| gap(self, target) <= r);
        let segment = attack_segment(self, s, cycle, close);
        let node = if classic_nodes || self.def.rules.is_some() {
            crate::attack_nodes::select(self, tick, segment, structure, cycle == 1)
        } else {
            None
        };
        let windup = node.map_or_else(
            || {
                let override_time = if self.card_state.attacks.empowered.is_some() {
                    s["empowered_first_hit"].as_f64()
                } else if crate::classic::hits::per_hit(s, "attack_passive_multipliers", cycle, 0.)
                    > 0.
                {
                    s["passive_first_hit"].as_f64()
                } else {
                    None
                };
                u64::from(override_time.map_or(windup, crate::time::ceil_ticks)) * SCALE
            },
            |(_, n)| n.windup(interval),
        );
        Some(SwingPlan {
            cycle,
            segment,
            close,
            role: node.map(|(role, _)| role),
            interval: u64::from(interval) * SCALE,
            windup,
        })
    }

    /// Called once after the rate for this step has been credited. A cancelled
    /// windup spends no round and cannot clear an earlier release's deadline.
    pub(crate) fn advance_swing(
        &mut self,
        target: Body,
        classic_nodes: bool,
        rate: u64,
        out: &mut Effects,
    ) -> Option<(u32, bool)> {
        let structure = target.role.structure();
        if self
            .attack
            .is_some_and(|t| !t.released && t.cycle != self.next_swing(structure))
        {
            self.cancel_attack();
        }
        let tick = out.tick;
        let s = self.def.rules.unwrap_or(&serde_json::Value::Null);
        if self.pending_release().is_none() {
            let plan = self.swing_plan(target, tick, classic_nodes)?;
            let start = self.attack_clock - rate;
            let earliest = (start + plan.windup).max(self.attack_clock);
            let reachable = start + (earliest - start).div_ceil(rate.max(1)) * rate;
            if self.next_attack > reachable {
                if let Some(timing) = &mut self.attack {
                    timing.recover(
                        tick,
                        tick + (self.next_attack - reachable).div_ceil(rate.max(1)),
                    );
                }
                self.activity = Activity::Recover;
                return None;
            }
            let due = self.next_attack.max(earliest);
            self.attack = Some(AttackTiming {
                role: plan.role,
                hyper_charge: (self.def.key == "jayce")
                    .then(|| self.hyper_charge_until(tick).is_some()),
                windup_units: plan.windup,
                interval_units: plan.interval,
                due,
                after_first_step: due.saturating_sub(self.attack_clock),
                phase_tick: tick,
                progress: 0,
                recovery: None,
                segment: plan.segment,
                first: (s.get("first_strike_damage_multiplier").is_some()
                    && !self.card_state.attacks.first_targets.contains(&target.id))
                    || (plan.cycle == 1
                        && (s.get("form_first_attack_damage").is_some()
                            || s.get("form_first_attack_health_ratio").is_some())),
                start: tick,
                release: tick,
                end: tick,
                cycle: plan.cycle,
                released: false,
                empowered: self.card_state.attacks.empowered.is_some(),
                close: plan.close,
                structure_target: structure,
            });
            out.facts.push(Fact::AttackStarted(self.id, target.id));
        }
        let timing = self.attack.as_mut()?;
        let remaining = timing.due.saturating_sub(self.attack_clock);
        let span = timing.after_first_step.max(1);
        timing.phase_tick = tick;
        timing.progress = ((span.saturating_sub(remaining) * 1000) / span) as u16;
        timing.release = tick + remaining.div_ceil(rate.max(1));
        timing.end = timing.release
            + 1
            + timing
                .interval_units
                .saturating_sub(timing.windup_units.max(rate))
                .div_ceil(rate.max(1));
        if remaining > 0 {
            self.activity = Activity::Windup;
            return None;
        }
        timing.released = true;
        out.facts.push(Fact::AttackReleased {
            source: self.id,
            target: target.id,
            start: timing.start,
        });
        let cost = if timing.close {
            (timing.interval_units as f64
                / s["close_attack_speed_multiplier"].as_f64().unwrap_or(1.))
            .round() as u64
        } else {
            timing.interval_units
        };
        self.next_attack = self.attack_clock + cost;
        self.activity = Activity::Recover;
        Some((timing.cycle, timing.close))
    }
}

impl AttackTiming {
    fn recover(&mut self, tick: u64, end: u64) {
        // Rescale only the unplayed suffix. Re-dividing all elapsed ticks by
        // the new duration makes a slowed recovery play backwards.
        if self.end != end && tick > self.release + 1 {
            let anchor = self.recovery.unwrap_or(RecoveryAnchor {
                tick: self.release,
                progress: 0.,
                span: self.end - self.release,
            });
            let previous = tick - 1;
            let fraction = (previous - anchor.tick) as f64 / (self.end - anchor.tick) as f64;
            self.recovery = Some(RecoveryAnchor {
                tick: previous,
                progress: anchor.progress + (1. - anchor.progress) * fraction.min(1.),
                span: anchor.span,
            });
        }
        self.end = end;
    }
}
