//! Control application, interruption and frozen-pose capture.
use super::*;

impl Battle {
    pub fn control(&mut self, id: Id, kind: Control, ticks: u32) -> Result<(), Error> {
        self.control_from(id, kind, 0, ticks)
    }
    pub fn control_from(
        &mut self,
        id: Id,
        kind: Control,
        source: Id,
        ticks: u32,
    ) -> Result<(), Error> {
        self.apply_control(id, kind, source, ticks, self.tick + 1)
    }
    pub fn remove_control(&mut self, id: Id, kind: Control, source: Id) -> Result<(), Error> {
        let a = self.actors.get_mut(&id).ok_or(Error::NoTarget)?;
        a.controls.remove(kind, source);
        a.finish_control_presentation(self.tick);
        Ok(())
    }
    pub(super) fn apply_control(
        &mut self,
        id: Id,
        kind: Control,
        source: Id,
        ticks: u32,
        first_tick: u64,
    ) -> Result<(), Error> {
        if ticks == 0 {
            return Err(Error::InvalidDefinition);
        }
        if kind == Control::Taunt {
            let actor = self.actors.get(&id).ok_or(Error::NoTarget)?;
            let src = self.actors.get(&source).ok_or(Error::NoTarget)?;
            if src.def.layer != Layer::Ground
                || actor.def.role.structure()
                || !targeting::Body::from(src).eligible(actor)
            {
                return Err(Error::NoTarget);
            }
        }
        let a = self.actors.get_mut(&id).ok_or(Error::NoTarget)?;
        if a.card_state.status.immunity > self.tick
            || a.card_state.status.untargetable > self.tick
            || a.card_state.lifecycle.dormant
            || a.def.role == Role::Nexus
            || (a.has(Control::Stasis) && kind != Control::Stasis)
        {
            return Err(Error::Controlled);
        }
        let cause = control_rules::Cause::from_control(kind);
        let stage = a.current_action_stage(self.tick);
        let previous_flight = a.flight;
        if a.flight.is_some_and(|f| {
            kind == Control::Stasis
                || (f.kind == motion::MotionKind::Dash && kind == Control::Root)
                || cause.is_some_and(|c| f.policy.interrupts.contains(c))
        }) {
            let blocks = movement::blockers(&self.actors);
            let a = self.actors.get_mut(&id).unwrap();
            if !movement::settle(&self.map, &blocks, a) {
                return Err(Error::InvalidPoint);
            }
        }
        let a = self.actors.get_mut(&id).unwrap();
        let until = first_tick + u64::from(ticks);
        if matches!(kind, Control::Freeze | Control::Stasis)
            && !a.has(Control::Freeze)
            && !a.has(Control::Stasis)
        {
            let mut visual = a.visual_state(self.tick);
            // A body pose carries no target identities or private world positions.
            visual.drain_targets.clear();
            visual.rewind_position = None;
            visual.sanctuary = None;
            a.frozen_pose = Some(Box::new(model::FrozenPose {
                tick: self.tick,
                kind: a.def.key,
                alternate_form: a.card_state.forms.changed,
                activity: a.activity,
                since: a.since,
                facing: a.facing,
                attack: a.attack,
                skill: a
                    .card_state
                    .equipped_skill
                    .filter(|_| a.card_state.cast.end > self.tick),
                cast_start: a.card_state.cast.start,
                impact_tick: a.card_state.cast.impact_tick,
                cast_end: a.card_state.cast.end,
                visual,
                movement_rate: a.rates().0,
                controls: a.controls.types(),
                in_flight: previous_flight.is_some(),
                knocked_back: previous_flight
                    .is_some_and(|f| f.kind == motion::MotionKind::Knockback),
            }));
            a.last_pose_stop = Some(self.tick);
        }
        if kind == Control::Stasis && !a.has(kind) {
            a.stasis_start = Some(self.tick);
        }
        a.controls.apply(kind, source, self.tick, until);
        // A late root may arrive after decisions but before this step's frame.
        // Keep attacks and casts intact, only stop the autonomous walk.
        if kind == Control::Root && a.activity.walking() {
            a.activity = Activity::Idle;
            a.route_goal = None;
        }
        a.last_combat_tick = Some(self.tick);
        if kind == Control::Taunt && a.target != Some(source) {
            a.cancel_attack();
            a.route_goal = None;
        }
        if let Some(cause) = cause {
            self.interrupt_actions(id, cause, stage);
        }
        self.emit(Fact::Controlled(id, kind));
        if kind == Control::Stasis {
            self.recheck_projectiles_targeting(id);
        }
        Ok(())
    }
}
