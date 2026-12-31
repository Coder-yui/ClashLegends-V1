//! Cast starts capture facing. Releases, pulse ticks and incoming projectiles
//! each have their own lifetime on the battle clock.
use super::cast_queue::Pending;
use super::units::stat;
use crate::control_rules::{ActionStage, Blockers, Cause, SkillPhase};
use crate::time::ceil_ticks;
use crate::{timeline::Origin, vitals::Change, Battle, Control, Fact, Id};
#[cfg(test)]
use serde_json::Value;

/// Only activation changes the attack clock. A cast's movement, pose and
/// interrupt locks are independent. Later impacts and pulses never reset it.
#[derive(Debug, PartialEq, Eq)]
enum AttackTransition {
    Parallel,
    Reset,
    /// Restart the windup with one chance to keep the original target.
    Replace,
}

impl super::CardAbility {
    fn attack_transition(self, duration: u32) -> AttackTransition {
        use super::SkillKind::*;
        match self.kind {
            MovementStrike | BleedingExecute | ChanneledAttack | EmpoweredAttack => {
                AttackTransition::Replace
            }
            AttackBurst => AttackTransition::Replace,
            Buff if self.spec["piercing_attacks"] == true => AttackTransition::Replace,
            ToggleForm => AttackTransition::Reset,
            _ if self.cast.lock_attack && duration > 0 => AttackTransition::Reset,
            _ => AttackTransition::Parallel,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Preparation {
    pub end: u64,
    pub lock_until: u64,
    pub retry_rush: bool,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Channel {
    pub until: u64,
    pub target: Id,
    pub interrupts: Blockers,
}

impl super::state::CardState {
    pub(super) fn begin_preparation(
        &mut self,
        action: &'static str,
        start: u64,
        end: u64,
        lock_until: u64,
        retry_rush: bool,
    ) {
        self.cast.preparation = Some(Preparation {
            end,
            lock_until,
            retry_rush,
        });
        // For Rocket Grab the windup ends on release, but the same
        // animation owns the detached fist until it returns.
        self.presentation.visual_action = Some((action, start, lock_until));
    }
}

impl crate::Actor {
    pub(super) fn can_channel(&self, channel: Channel) -> bool {
        self.hp > 0
            && !channel.interrupts.intersects(self.action_blockers())
            && self
                .flight
                .is_none_or(|f| f.kind == crate::motion::MotionKind::Knockback)
            && !self.has(Control::Silence)
            && !self.has(Control::Taunt)
    }

    pub(crate) fn reinforcement_flash(&self, end: u64) -> crate::model::EffectPath {
        crate::model::EffectPath {
            source_kind: None,
            owner: self.id,
            team: self.team,
            kind: "inhibitor_reinforcements",
            target: None,
            path: vec![self.pos],
            start: self.card_state.cast.start,
            impact: self.card_state.cast.impact_tick,
            end,
            pose: None,
        }
    }

    pub(crate) fn current_action_stage(&self, tick: u64) -> ActionStage {
        let state = &self.card_state;
        if let Some(sweep) = &state.mobility.sweep {
            return ActionStage::Skill(sweep.interrupts);
        }
        if let Some(channel) = state.cast.channel {
            return ActionStage::Channel(channel.interrupts);
        }
        if state.cast.preparation.is_some_and(|p| p.end >= tick) {
            return ActionStage::Preparation;
        }
        let interrupts = if let Some(dash) = self.flight.filter(|f| f.autonomous()) {
            dash.policy.interrupts
        } else if state.cast.end > tick {
            state.cast.interrupts
        } else {
            Blockers::POSE
        };
        ActionStage::Skill(interrupts)
    }
}
impl Battle {
    #[cfg(test)]
    pub(crate) fn card_ability(
        &mut self,
        ctx: Origin,
        s: &'static Value,
        changes: &mut Vec<Change>,
    ) {
        self.start_card_ability(ctx, super::CardAbility::from_rule(s).unwrap(), changes);
    }
    pub(crate) fn start_card_ability(
        &mut self,
        ctx: Origin,
        ability: super::CardAbility,
        changes: &mut Vec<Change>,
    ) {
        let s = ability.spec;
        // Resolve the selected form before changing it. The queued impact must
        // retain both the chosen mechanism and its original release window.
        let alternate = self.actors[&ctx.caster].card_state.forms.changed;
        let mut ability = ability;
        if alternate {
            ability.kind = ability.alternate_kind.unwrap_or(ability.kind);
        }
        let transforming = ability.kind == super::SkillKind::DualForm && !alternate;
        if transforming
            && !self.change_card_form(ctx.caster, true, Some(ability.cast.windows[0].duration))
        {
            return;
        }
        let a = self.actors.get_mut(&ctx.caster).unwrap();
        let max = a
            .def
            .rules
            .map_or(0., |r| stat(r, "skill_resource_max", 0.));
        a.card_state.cast.resource = if max > 0. {
            a.card_state.meter.value / max
        } else {
            0.
        };
        let full = a.card_state.cast.resource >= 0.999;
        let stacks = a.card_state.meter.value as usize;
        if s["uses_skill_resource"] == true {
            if s["resource_consume_only_full"] != true || full {
                a.card_state.meter.value = 0.;
            } else {
                a.gain_resource(stat(s, "resource_nonfull_cast_gain", 0.), self.tick);
            }
        }
        if s["shield_on_cast_start"] == true {
            let amount =
                (a.card_state.cast.resource * stat(s, "resource_shield_max", 0.)).round() as i32;
            let end = self.tick + u64::from(ceil_ticks(stat(s, "shield_duration", 0.)));
            if s["shield_decay"] == true {
                a.shields.decaying(amount, self.tick, end);
            } else {
                a.shields.add(amount, end);
            }
        }
        let cast = ability.cast;
        let window = cast.windows[usize::from(full)];
        let end = self.tick + u64::from(window.duration);
        if cast.move_forward {
            a.card_state.cast.heading = Some((end, ctx.direction));
        }
        a.card_state.cast.anchor = cast.anchor;
        a.card_state.cast.start = self.tick;
        a.card_state.cast.interrupts =
            Blockers::cast_interrupts(s, SkillPhase::Cast).expect("validated cast policy");
        a.card_state.cast.end = end;
        a.card_state.cast.slash = None;
        a.card_state.cast.lock_attack = cast.lock_attack;
        a.card_state.cast.lock_move = cast.lock_move;
        match ability.attack_transition(window.duration) {
            AttackTransition::Replace => a.replace_attack(),
            AttackTransition::Reset => a.reset_attack(),
            AttackTransition::Parallel => {}
        }
        a.card_state.status.last_stealth_break = self.tick;
        a.card_state.cast.uses = a.card_state.cast.uses.saturating_add(1);
        a.card_state.cast.action = a.select_cast_action(s, full, stacks);
        let delay = window.impact;
        a.card_state.cast.impact_tick = self.tick + u64::from(delay);
        if ability.kind == super::SkillKind::RewindNova {
            if let Some(history) = &mut a.card_state.special.history {
                history.captured = Some(history.oldest().unwrap_or(a.pos));
            }
            a.card_state.status.untargetable = self.tick + u64::from(delay);
            changes.push(Change::new(a.id, a.id, a.def.hp));
            self.recheck_projectiles_targeting(ctx.caster);
        }
        self.schedule_ability(ctx, ability, full, stacks, changes);
    }
    pub(crate) fn interrupt_actions(&mut self, id: Id, cause: Cause, stage: ActionStage) {
        let a = self.actors.get_mut(&id).unwrap();
        if ActionStage::BasicAttack.interrupts(cause) {
            // Interrupt folding and discard any quiet time before this control.
            a.card_state.lifecycle.alert_lost_at = None;
            // Losing the current action never refunds a committed strike.
            a.cancel_attack();
            if cause != Cause::Knockback {
                a.activity = crate::Activity::Idle;
            }
        }
        let keep_job = |job: &Pending| job.ctx.caster != id || !job.interrupted_by(cause);
        self.classic.casts.retain(keep_job);
        if Blockers::POSE.contains(cause) {
            self.cancel_owned_areas(id);
        }
        if stage.interrupts(cause) {
            self.end_current_cast(id);
        }
    }

    /// Root is specific to autonomous movement. Ordinary casts, pending
    /// post-landing hits and external displacements remain independent.
    pub(crate) fn interrupt_rooted_dash(&mut self, id: Id, dashing: bool) {
        use super::cast_queue::Stage;
        let mut preparing = false;
        self.classic.casts.retain(|job| {
            let stop = job.ctx.caster == id && matches!(job.stage, Stage::Charge(..));
            preparing |= stop;
            !stop
        });
        if preparing || dashing {
            self.end_current_cast(id);
            let a = self.actors.get_mut(&id).unwrap();
            if a.flight.is_none()
                && matches!(
                    a.activity,
                    crate::Activity::Channeling | crate::Activity::Displaced
                )
            {
                a.activity = crate::Activity::Idle;
            }
        }
    }

    pub(crate) fn end_current_cast(&mut self, id: Id) {
        let a = self.actors.get_mut(&id).unwrap();
        let state = &mut a.card_state;
        let cast_end = state.cast.end;
        let interrupted = match state.presentation.visual_action {
            Some((name, start, _))
                if state.cast.channel.is_some()
                    || state.cast.preparation.is_some_and(|p| p.end >= self.tick)
                    || state.mobility.sweep.is_some()
                        && matches!(name, "rush_dash" | "charge_strike") =>
            {
                Some((start, name))
            }
            _ if cast_end > self.tick || state.mobility.sweep.is_some() => {
                Some((state.cast.start, state.cast.action))
            }
            _ => None,
        };
        state.cast.heading = None;
        state.cast.slash = None;
        state.cast.growth_payment = None;
        if cast_end > self.tick {
            state.cast.end = self.tick;
        }
        // A hook already in flight has committed. Its recovery outlives preparation.
        if state.cast.preparation.is_some_and(|p| p.end >= self.tick) {
            let preparation = state.cast.preparation.take().unwrap();
            if preparation.retry_rush {
                state.mobility.rush_used = false;
            }
        }
        state.mobility.sweep = None;
        state.presentation.visual_action = None;
        if let Some(channel) = state.cast.channel.take() {
            let _ = self.remove_control(channel.target, Control::Stun, id);
        }
        if let Some((start, action)) = interrupted {
            self.emit(Fact::CastInterrupted { id, start, action });
        }
    }
    pub(super) fn expire_channels(&mut self) {
        let channels: Vec<_> = self
            .actors
            .values()
            .filter_map(|a| {
                a.card_state
                    .cast
                    .channel
                    .filter(|channel| {
                        channel.until <= self.tick
                            || !a.can_channel(*channel)
                            || !self.actors.contains_key(&channel.target)
                    })
                    .map(|channel| (a.id, channel.target))
            })
            .collect();
        for (source, target) in channels {
            let a = self.actors.get_mut(&source).unwrap();
            a.card_state.cast.channel = None;
            let _ = self.remove_control(target, Control::Stun, source);
        }
    }
}
