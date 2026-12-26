//! Discrete strikes and shots share one clock. All deadlines are in attack
//! units. Only the published estimates and visual anchors use simulation ticks.
use crate::{
    combat::Effects, model::RecoveryAnchor, targeting::Body, Activity, Actor, AttackTiming, Fact,
};

impl Actor {
    /// Keep the windup only if the new target can use the same swing. For
    /// an unchanged target, crossing a distance threshold is not a retarget.
    /// Called before applying the range grace granted to an existing windup.
    pub(crate) fn reconcile_swing(&mut self, target: Body, tick: u64, classic_nodes: bool) {
        let Some(old) = self.attack.filter(|a| !a.released) else {
            return;
        };
        let structure = target.role.structure();
        if old.planned_target == target.id
            && old.structure_target == structure
            && old.cycle == self.next_swing(structure)
        {
            return;
        }
        // A transfer gets neither the previous target's margin nor its
        // remaining windup unless the new target is actually in range.
        if !target.in_attack_range(self) {
            self.cancel_attack();
            return;
        }
        let compatible = self
            .swing_plan(target, tick, classic_nodes)
            .is_some_and(|p| {
                old.structure_target == p.structure
                    && old.close == p.close
                    && old.first == p.first
                    && old.cycle == p.cycle
                    && old.role == p.role
                    && old.segment == p.segment
                    && old.empowered == p.empowered
                    && old.windup_units == p.windup
                    && old.interval_units == p.interval
            });
        if compatible {
            self.attack = Some(AttackTiming {
                planned_target: target.id,
                ..old
            });
        } else {
            self.cancel_attack();
        }
    }

    /// Called once after the rate for this step has been credited. A cancelled
    /// windup keeps its start cost but spends no round and cannot clear an
    /// earlier release's deadline.
    pub(crate) fn start_swing(
        &mut self,
        target: Body,
        classic_nodes: bool,
        rate: u64,
        out: &mut Effects,
    ) {
        if self.pending_release().is_some() {
            return;
        }
        let tick = out.tick;
        let Some(plan) = self.swing_plan(target, tick, classic_nodes) else {
            return;
        };
        let start = self.attack_clock - rate;
        let earliest = (start + plan.windup).max(self.attack_clock);
        let reachable = start + (earliest - start).div_ceil(rate.max(1)) * rate;
        if self.next_attack > reachable {
            if let Some(timing) = &mut self.attack {
                timing.recover(
                    tick,
                    tick + (self.next_attack - reachable).div_ceil(rate.max(1)),
                );
                self.activity = Activity::Recover;
            } else {
                self.activity = Activity::WaitingToAttack;
            }
            return;
        }
        let due = self.next_attack.max(earliest);
        plan.resource.pay_start_cost(self, tick);
        self.attack = Some(AttackTiming {
            role: plan.role,
            resource: plan.resource,
            hyper_charge: plan.hyper_charge,
            windup_units: plan.windup,
            interval_units: plan.interval,
            due,
            after_first_step: due.saturating_sub(self.attack_clock),
            phase_tick: tick,
            progress: 0,
            recovery: None,
            segment: plan.segment,
            planned_target: target.id,
            locked_direction: plan.lock_direction.then_some(self.facing),
            first: plan.first,
            start: tick,
            release: tick,
            end: tick,
            cycle: plan.cycle,
            released: false,
            empowered: plan.empowered,
            close: plan.close,
            structure_target: plan.structure,
        });
        out.facts.push(Fact::AttackStarted(self.id, target.id));
    }

    /// Both live targets and already aimed attacks advance the same clock.
    pub(crate) fn advance_swing(&mut self, rate: u64, out: &mut Effects) -> Option<AttackTiming> {
        let tick = out.tick;
        let timing = self.attack.as_mut().filter(|t| !t.released)?;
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
        let released = *timing;
        self.next_attack = self.attack_clock + self.repeat_cost(released);
        self.activity = Activity::Recover;
        Some(released)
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
