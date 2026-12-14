//! Champion resources are earned on the attack or damage receipt that owns
//! them. A cast freezes its resource ratio before it schedules any impacts.
use super::{
    hits::Attack,
    units::{stat, ticks},
};
use crate::{targeting::Body, vitals::Change, Actor, Battle, Control, Id, Point, Role};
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
    pub(super) fn apply_permanent_growth(&mut self, spec: &Value) -> bool {
        if self.card_state.permanent_growth.is_some() {
            return false;
        }
        let growth = crate::forms::BodyGrowth {
            bonus_hp: (f64::from(self.def.hp) * stat(spec, "health_bonus_ratio", 0.)).round() as i32,
            radius_scale: stat(spec, "body_scale_multiplier", 1.),
        };
        self.def.radius = self.nominal_radius();
        self.contact.requested = None;
        growth.apply(&mut self.def);
        self.hp += growth.bonus_hp;
        self.card_state.permanent_growth = Some(growth);
        self.route_goal = None;
        true
    }

    pub(crate) fn gain_resource(&mut self, amount: f64, tick: u64) {
        let Some(s) = self.def.rules else {
            return;
        };
        if amount <= 0.
            || (s["skill_resource_block_during_cast"] == true && self.card_state.cast_end > tick)
        {
            return;
        }
        let max = stat(s, "skill_resource_max", 0.);
        self.card_state.resource = (self.card_state.resource + amount).min(max);
        self.card_state.resource_updated = tick;
    }
    pub(crate) fn record_position(&mut self, now: u64) {
        let Some(s) = self.def.rules else {
            return;
        };
        if let Some(history) = &mut self.card_state.history {
            history.record(
                now,
                self.pos,
                ticks(stat(s, "position_history_duration", 0.)),
            );
        }
        if self.card_state.resource > 0. {
            let age = now.saturating_sub(self.card_state.resource_updated);
            if s.get("skill_resource_duration").is_some()
                && age >= u64::from(ticks(stat(s, "skill_resource_duration", 0.)))
            {
                self.card_state.resource = 0.;
            }
            if s.get("skill_resource_decay_delay").is_some()
                && age > u64::from(ticks(stat(s, "skill_resource_decay_delay", 0.)))
            {
                self.card_state.resource = (self.card_state.resource
                    - stat(s, "skill_resource_decay_rate", 0.) / 20.)
                    .max(0.);
            }
        }
    }
}
impl Battle {
    pub(crate) fn landed_resource(&mut self, source: Id, target: Id, attack: Attack) {
        let s = attack.rules.unwrap_or(&Value::Null);
        let Some(a) = self.actors.get_mut(&source) else {
            return;
        };
        a.gain_resource(
            if attack.close {
                stat(
                    s,
                    "close_attack_hit_gain",
                    stat(s, "skill_resource_hit_gain", 0.),
                )
            } else {
                stat(s, "skill_resource_hit_gain", 0.)
            },
            self.tick,
        );
        if s.get("repeat_hit_count").is_some() {
            let count = a.card_state.repeat_hits.entry(target).or_default();
            *count = count.saturating_add(1);
            if *count == stat(s, "repeat_hit_count", 0.) as u8 {
                a.move_haste = Some(crate::model::MoveHaste {
                    until: self.tick + u64::from(ticks(stat(s, "repeat_hit_haste_duration", 0.))),
                    rate: (1000. * stat(s, "repeat_hit_speed_multiplier", 1.)) as u16,
                    wave_start: None,
                });
                self.unit_phase(source, "passive:proc", Some(target));
            }
        }
    }
    pub(crate) fn aura_heal_step(&mut self) {
        let mut pulses = vec![];
        for a in self.actors.values_mut() {
            a.record_position(self.tick);
            let Some(s) = a.def.rules.filter(|s| s.get("heal_aura_amount").is_some()) else {
                continue;
            };
            if self.tick < a.ready_tick {
                continue;
            }
            let start = *a.card_state.heal_cycle.get_or_insert(
                a.ready_tick + u64::from(ticks(stat(s, "heal_aura_initial_delay", 0.))),
            );
            if self.tick < start {
                continue;
            }
            let elapsed = self.tick - start;
            if elapsed == 0 && a.disabled() {
                a.card_state.heal_cycle = Some(start + 1);
                continue;
            }
            if elapsed == u64::from(ticks(stat(s, "heal_aura_trigger_interval", 5.))) {
                a.card_state.heal_cycle = Some(self.tick);
            }
            let age = self.tick - a.card_state.heal_cycle.unwrap();
            if age > 0
                && age <= u64::from(ticks(stat(s, "heal_aura_duration", 3.)))
                && age.is_multiple_of(u64::from(ticks(stat(s, "heal_aura_pulse_interval", 0.5))))
                && !a.has(Control::Stasis)
            {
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
    pub(super) fn grow_ally(&mut self, caster: Id, s: &'static Value) -> bool {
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
                    && b.card_state.permanent_growth.is_none()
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
            if !self.consume_effect_shield(b) {
                let _ = self.resolve_motion(
                    b,
                    center,
                    Point::new(0., 1.),
                    crate::Motion::Knockback {
                        distance: stat(s, "knockback", 0.),
                        ticks: ticks(stat(s, "knockback_duration", 0.2)),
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

impl Actor {
    /// Preserve the animation clock for replay seeks without keeping a target
    /// or extending the combat recovery. Movement and new actions can interrupt.
    pub(crate) fn update_swing_playback(&mut self, tick: u64) {
        let stationary = matches!(
            self.activity,
            crate::Activity::Idle | crate::Activity::Recover
        ) || (matches!(
            self.activity,
            crate::Activity::March | crate::Activity::Chase
        ) && self.has(crate::Control::Root));
        if !stationary || self.disabled() {
            self.card_state.swing_playback = None;
            return;
        }
        let Some(attack) = self.attack.filter(|attack| attack.released) else {
            return; // Stationary after target loss. Continue at the last rate.
        };
        let rate = self.rates().1;
        if attack.release == tick {
            self.card_state.swing_playback = Some(Box::new(crate::model::SwingPlayback {
                start: attack.start,
                release: tick,
                segment: attack.segment,
                windup: attack.windup_units,
                tick,
                elapsed: 0,
                rate,
            }));
        } else if let Some(clock) = self.card_state.swing_playback.as_mut() {
            if clock.rate != rate {
                clock.elapsed += (tick - clock.tick) * u64::from(clock.rate);
                clock.tick = tick;
                clock.rate = rate;
            }
        }
    }

    pub(crate) fn visual_state(&self, tick: u64) -> crate::model::VisualState {
        let state = &self.card_state;
        let max = self
            .def
            .rules
            .and_then(|s| s["skill_resource_max"].as_f64())
            .unwrap_or(0.);
        let casting = state.cast_end > tick;
        let form = state.form_transition.filter(|f| {
            self.last_pose_stop.is_none_or(|stop| f.start > stop)
                && tick < f.start + u64::from(if f.ticks == 0 { 6 } else { f.ticks })
        });
        let hyper_charge_until = self.hyper_charge_until(tick);
        let pool_shield_start = self.shields.pool_start();
        let regeneration = state.death_spawn.filter(|s| tick < s.until);
        crate::model::VisualState {
            swing_playback: state.swing_playback.clone(),
            heal_pulse_start: state
                .heal_pulse_start
                .filter(|t| tick < t + crate::vitals::HEAL_PULSE_TICKS),
            skill_buff_start: self.skill_buff_start(tick),
            void_empower_start: state.void_empower_start,
            void_birth_origin: state.void_birth_origin.filter(|_| tick < self.ready_tick + 34),
            pose_stop: self.last_pose_stop,
            control_starts: self.controls.starts(),
            stasis_exit: self.last_stasis_exit,
            blind: self.blind > 0,
            slow_field_radius: self.slow_field_radius(tick),
            first_ready: self.audio_kind() == "jayce" && state.swing == 0,
            rewind_ready: state.equipped_skill == Some("ekko.chronobreak") && state.use_number == 0,
            rewind_position: if state.equipped_skill == Some("ekko.chronobreak")
                && (state.use_number == 0 || casting)
            {
                state
                    .history
                    .as_ref()
                    .and_then(|h| h.captured.or_else(|| h.oldest()))
            } else {
                None
            },
            regeneration_start: regeneration.map(|s| s.start),
            regeneration_until: regeneration.map(|s| s.until),
            lifesteal_start: state.lifesteal_start,
            sand_ward_until: self.shields.restoration_until(),
            hyper_charge_until,
            field_until: (state.persistent_audio_until > tick)
                .then_some(state.persistent_audio_until),
            sanctuary: self
                .sanctuary
                .filter(|s| s.until > tick)
                .map(|s| (s.center, s.radius, s.until)),
            tidal_haste: self
                .move_haste
                .filter(|h| tick < h.until)
                .and_then(|h| h.wave_start.map(|start| (start, h.until))),
            sunlight_until: self.sunlight.filter(|s| s.1 > tick).map(|s| s.1),
            burning_aura: state.burning_aura && !self.has(Control::Stasis),
            pool_shield: pool_shield_start.is_some(),
            pool_shield_start,
            lightning_shield_start: self.shields.lightning_start(),
            solar_aegis: self.shields.solar_aegis(),
            golden_aegis_start: self.shields.golden_aegis_start(),
            explosive_shield: self.shields.explosive_active(),
            deployment_shield: self.shields.has_deployment(),
            drain_targets: if self.activity == crate::Activity::Channeling {
                self.drain.targets.clone()
            } else {
                Vec::new()
            },
            aura_start: state.heal_cycle.filter(|&start| {
                !self.has(Control::Stasis)
                    && tick >= start
                    && self.def.rules.is_some_and(|s| {
                        tick < start + u64::from(ticks(stat(s, "heal_aura_duration", 0.)))
                    })
            }),
            move_slow: self.effective_slows().0 < 1000,
            attack_slow: self.effective_slows().1 < 1000,
            action: state
                .visual_action
                .filter(|v| tick < v.2 && (v.0 != "channel" || state.channel.is_some())),
            empowered: state.empowered.is_some(),
            buff: if self.def.key == "jayce" {
                hyper_charge_until.is_some()
            } else {
                self.active_skill_buff(tick)
            },
            immune: state.immunity > tick,
            charge: self.def.rules.is_some_and(|s| {
                s["charge_distance"]
                    .as_f64()
                    .is_some_and(|d| state.marched >= d)
            }) || state.prepared_charge.is_some()
                || state.sweep.is_some(),
            terrain: state.in_terrain,
            reload: self.reload_left > 0,
            full: max > 0. && state.resource >= max,
            strong: casting && state.cast_resource >= 0.999,
            big: casting && state.use_number > 0 && state.use_number % 3 == 0,
            cast_resource: (casting && max > 0.)
                .then(|| (state.cast_resource * max).round() as u32),
            deathbringer_ready: self.def.key == "aatrox"
                && self.next_swing(true) != self.next_swing(false),
            sword_drawn_until: state
                .sword
                .as_ref()
                .map(|s| s.held_until)
                .filter(|&v| v > 0),
            sword_fold: state.sword.as_ref().and_then(|s| s.fold),
            sword_landing: state
                .form_transition
                .filter(|f| {
                    self.def.key == "aatrox"
                        && !state.changed_form
                        && tick >= f.end()
                        && (tick < f.end() + 2 || self.since <= f.end())
                })
                .map(|f| f.end()),
            sword_swing: state.sword.as_ref().map(|s| s.swing).filter(|&v| v > 0),
            world_ender: state
                .form_transition
                .filter(|_| self.def.key == "aatrox" && state.changed_form)
                .map(|f| (f.start, state.timed_form.due.unwrap_or(0))),
            form_start: form.map(|f| f.start),
            weapon_swap_start: state
                .form_transition
                .filter(|f| self.last_pose_stop.is_none_or(|stop| f.start > stop))
                .filter(|f| matches!(self.def.key, "jinx" | "jayce") && tick < f.start + crate::TICKS_PER_SECOND)
                .map(|f| f.start),
            weapon_stance_start: (self.def.key == "jayce")
                .then(|| state.form_transition.map_or(self.deploy_start, |f| f.start)),
            form_ticks: form.map(|f| u64::from(f.ticks)),
            form_haste: state.form_haste.map(|h| (h.start, h.end)),
            structure_haste: state.structure_haste.filter(|&(_, end)| {
                tick < end && self.empowerment.is_some_and(|buff| buff.until == end)
            }),
            active_form: form.is_some_and(|f| f.active_cast),
            sword_draw: state.sword.as_ref().and_then(|s| s.draw),
        }
    }
    pub(crate) fn bar_indicators(&self, tick: u64) -> Option<crate::model::BarIndicators> {
        use crate::model::BarIndicators;
        let resource = if self.card_state.equipped_skill == Some("aatrox.world-ender")
            && self.card_state.changed_form
            && self
                .card_state
                .form_transition
                .is_some_and(|f| f.active_cast)
        {
            let max = u64::from(ticks(stat(
                &super::roster::rules()["aatrox"],
                "form_lifetime",
                0.,
            )));
            Some((
                self.card_state
                    .timed_form
                    .due
                    .unwrap_or(0)
                    .saturating_sub(tick)
                    .min(max) as f64,
                max as f64,
            ))
        } else {
            self.def.rules.and_then(|s| {
                let max = s.get("skill_resource_max")?.as_f64()?;
                let equipped = self.card_state.equipped_skill.is_some()
                    && self.def.skill.as_ref().is_some_and(|skill| {
                        skill.effects.iter().any(|effect| match effect {
                            crate::Effect::CardAbility(ability) => {
                                ability.spec["uses_skill_resource"] == true
                            }
                            _ => false,
                        })
                    });
                let passive =
                    s["skill_resource_passive"] == true || stat(s, "rage_crit_multiplier", 1.) > 1.;
                (max > 0. && (equipped || passive)).then_some((self.card_state.resource, max))
            })
        };
        let recovery_ticks =
            if self.def.key == "sion" && self.card_state.changed_form && tick < self.ready_tick {
                u64::from(ticks(stat(
                    &super::roster::rules()["sion"],
                    "death_form_delay",
                    0.,
                )))
            } else {
                0
            };
        let bar = BarIndicators {
            shield_capacity: if matches!(self.def.role, Role::LaneTower | Role::Nexus) {
                self.shields.capacity()
            } else {
                0
            },
            untargetable: self.card_state.untargetable > tick || self.card_state.dormant,
            wounds: self.grievous_wounds,
            bleed_stacks: self
                .card_state
                .bleed
                .values()
                .map(|mark| u32::from(mark.stacks))
                .sum(),
            forged: self.card_state.forged > 1.,
            resource,
            rounds: (self.def.weapon.magazine > 0).then_some(self.rounds),
            recovery_ticks,
        };
        (bar != BarIndicators::default()).then_some(bar)
    }
}
