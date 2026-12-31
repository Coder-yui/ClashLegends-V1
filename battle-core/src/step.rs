//! A tick brackets mode-specific commands with the same two world phases.
use super::*;

impl Battle {
    /// Commands arrive in host-accepted order. Validation failure does not spend cooldown.
    pub fn step(&mut self, commands: &[(Team, Cast)]) {
        self.begin_step();
        let mut changes = vec![];
        for &(team, cmd) in commands {
            if let Err(reason) = self.cast(team, cmd, &mut changes) {
                self.emit(Fact::Rejected {
                    caster: cmd.caster,
                    reason,
                })
            }
        }
        self.commit(changes);
        self.finish_step();
    }
    pub(super) fn begin_step(&mut self) {
        // The nexus model holds its destroyed pose even after its particle tail ends.
        self.effect_paths
            .retain(|p| p.end > self.tick || p.kind == "nexus");
        self.tick += 1;
        self.finish_turret_transitions();
        if !self.scheduled_phases.is_empty() {
            for (due, source, phase, pos) in std::mem::take(&mut self.scheduled_phases) {
                if due <= self.tick {
                    self.action_phase(source, phase, pos, None);
                } else {
                    self.scheduled_phases.push((due, source, phase, pos));
                }
            }
        }
        self.classic.deaths.clear();
        self.expire_statuses();
        self.advance_forms();
        self.card_form_step();
        self.advance_passives();
        self.advance_card_states();
        self.advance_casts();
        self.advance_zones();
        self.advance_marks();
        self.advance_specialists();
        self.tick_areas();
    }

    fn expire_statuses(&mut self) {
        let mut bursts = vec![];
        let mut shield_heals = vec![];
        for a in self.actors.values_mut() {
            // Deadlines are exclusive. Clear every expired control source
            // before testing eligibility for this tick's expiry results.
            a.controls.expire(self.tick);
            a.finish_control_presentation(self.tick);
            let enabled = a.can_trigger_expiry();
            if let Some(s) = a.shields.expiry_burst(self.tick).filter(|_| enabled) {
                a.card_state.presentation.visual_action =
                    Some(("shield:explode", self.tick, self.tick + 12));
                bursts.push((
                    timeline::Origin {
                        caster: a.id,
                        team: a.team,
                        origin: a.pos,
                        source_pos: a.pos,
                        direction: a.facing,
                    },
                    s,
                ));
            }
            // Maintenance is unconditional, even when its result is lost.
            let restore = a.shields.expire(self.tick);
            if restore && enabled && !a.grievous_wounds {
                let gain = a.def.hp - a.hp;
                if gain > 0 {
                    shield_heals.push((a.id, gain));
                }
                a.hp = a.def.hp;
            }
            if a.move_haste.is_some_and(|haste| haste.until <= self.tick) {
                a.move_haste = None;
            }
            if a.card_state
                .forms
                .haste
                .is_some_and(|haste| haste.end <= self.tick)
            {
                a.card_state.forms.haste = None;
            }
            a.slows.expire(self.tick);
            if a.empowerment.is_some_and(|e| e.until <= self.tick) {
                a.empowerment = None;
            }
            if a.hidden_until <= self.tick {
                a.hidden_until = 0
            }
            if a.sanctuary
                .is_some_and(|s| s.until <= self.tick || !s.contains(a.pos))
            {
                a.sanctuary = None;
            }
        }
        let mut changes = vec![];
        for (id, gain) in shield_heals {
            self.emit(Fact::Health {
                source: id,
                target: id,
                change: gain,
                heal_cast: None,
            });
        }
        for (ctx, s) in bursts {
            self.unit_phase(ctx.caster, "shield:explode", None);
            self.nova(ctx, s, &mut changes);
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
    }

    pub(super) fn finish_step(&mut self) {
        // Include this step's deployments before decay, targeting and attacks.
        self.wake_turrets();
        self.lifecycle_step();
        self.advance_production();
        contact::resolve(&self.map, &mut self.actors, self.tick, false);
        self.reveal_traps();
        self.decide_actions();
        self.move_and_resolve_hits();
        self.finish_poses();
    }

    // All actors decide against one perception snapshot, then commit together.
    fn decide_actions(&mut self) {
        let view = targeting::Perception::new(&self.actors);
        for a in self.actors.values_mut() {
            if a.march_x.is_none() && a.lane.is_some() && a.flight.is_none() {
                a.assign_lane(&self.march_lanes[a.team.index()]);
            }
            if let Some(src) = a.controls.source(Control::Taunt) {
                if view
                    .bodies
                    .get(&src)
                    .is_none_or(|b| b.layer != Layer::Ground || !b.eligible(a))
                {
                    a.controls.remove(Control::Taunt, src);
                }
            }
        }
        let mut out = combat::Effects::new(self.next_id, self.tick);
        for a in self.actors.values_mut() {
            let start = out.facts.len();
            let prior_link = a.drain.targets.first().copied();
            if a.ready_tick > self.tick {
                a.activity = Activity::Deploying;
            } else if let Some(form) = a
                .card_state
                .forms
                .transition
                .filter(|f| self.tick < f.end())
            {
                a.activity = form.activity(a, &view, self.map.width / 2., self.tick);
            } else if a.card_state.cast.attack_locked(self.tick) {
                a.activity = view
                    .approach_while_locked(a, self.map.width / 2., self.tick)
                    .unwrap_or(Activity::Channeling);
            } else if a
                .card_state
                .mobility
                .prepared_charge
                .is_some_and(|p| p.inherited.is_some())
            {
                // The targeted dash is scheduled by the next specialist pass.
                // Do not re-start the ordinary swing that it just replaced.
                a.activity = Activity::WaitingToAttack;
            } else if matches!(
                a.def.weapon.delivery,
                crate::Delivery::Line { returns: true, .. }
            ) && self.shots.iter().any(|p| p.owner == a.id)
            {
                // Flight prevents another swing, but the interval is measured
                // from release. Waiting for the catch already pays recovery.
                a.attack_clock += u64::from(a.rates().1);
                a.activity = Activity::Recover;
            } else {
                combat::decide(
                    a,
                    &view,
                    self.map.width / 2.,
                    self.classic_attack_nodes,
                    &mut out,
                )
            }
            // A replacement either started its own windup or lost its claim.
            // Never carry the distance allowance through a lock or a pursuit.
            a.replacement_target = None;
            a.check_sleep_delay(&view, self.tick);
            a.update_attack_pose(self.tick);
            let cycle = out.facts[start..]
                .iter()
                .any(|f| matches!(f, Fact::AttackStarted(_, _)));
            a.update_action_pose(self.tick, cycle, &view);
            if cycle {
                a.card_state.status.last_stealth_break = self.tick;
                a.hidden_until = 0;
            }
            // A new beam receiver owns a fresh contact clock. The same
            // receiver's damage segments still share one continuous action.
            let switched = a.activity == Activity::Channeling
                && matches!(a.def.action, Action::Beam { .. })
                && prior_link != a.drain.targets.first().copied();
            a.publish_activity(self.tick, cycle || switched, &mut out.facts);
        }
        self.next_id = out.next_id;
        self.classic.attack_waves.extend(out.waves);
        for segment in out.delayed {
            self.classic.casts.push(segment);
        }
        self.shots.extend(out.shots);
        for f in out.facts {
            self.emit(f)
        }
        for (source, target, damage) in out.sacrifices {
            self.queue_sacrifice(source, target, damage);
        }
        self.effect_paths.extend(out.traces);
        self.commit_impacts(out.impacts);
    }

    fn move_and_resolve_hits(&mut self) {
        let mut facts = vec![];
        self.clip_rushes();
        movement::advance(
            &self.map,
            &self.crossings,
            &mut self.actors,
            self.tick,
            &mut facts,
        );
        for f in facts {
            self.emit(f)
        }
        for a in self.actors.values_mut() {
            if a.sanctuary.is_some_and(|s| !s.contains(a.pos)) {
                a.sanctuary = None
            }
        }
        for path in &mut self.effect_paths {
            if path.kind == "hook" && self.tick < path.impact {
                if let Some(target) = path.target.and_then(|id| self.actors.get(&id)) {
                    // Each outbound knot used the then-current aim. Replaying
                    // the whole wake against the latest target bends its tail.
                    if self.tick == path.start {
                        path.path[1] = target.pos;
                    } else {
                        path.path.push(target.pos);
                    }
                }
            }
        }
        self.advance_waves();
        self.advance_sweeps();
        self.projectile_step();
        contact::resolve(&self.map, &mut self.actors, self.tick, false);
    }

    fn finish_poses(&mut self) {
        let mut transitions = vec![];
        for a in self.actors.values_mut() {
            a.finish_pose(self.tick, &mut transitions);
        }
        for fact in transitions {
            self.emit(fact)
        }
    }
}

impl Actor {
    pub(super) fn finish_pose(&mut self, tick: u64, facts: &mut Vec<Fact>) {
        self.finish_action_pose(tick);
        self.publish_activity(tick, false, facts);
    }

    // A new swing may start without changing the activity enum.
    fn publish_activity(&mut self, tick: u64, new_cycle: bool, facts: &mut Vec<Fact>) {
        if self.activity == self.published_activity && !new_cycle {
            return;
        }
        self.action_serial += 1;
        self.since = tick;
        self.published_activity = self.activity;
        facts.push(Fact::ActionChanged {
            id: self.id,
            serial: self.action_serial,
            activity: self.activity,
        });
    }
}
