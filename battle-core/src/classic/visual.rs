//! Animation and bar inputs are snapshots of the simulation. A weapon may remain
//! visible after the target and its AttackTiming have already disappeared.
use super::units::stat;
use crate::{time::ceil_ticks, Actor, Role};

impl Actor {
    pub(crate) fn update_attack_pose(&mut self, tick: u64) {
        match self.def.key {
            "pantheon" => self.update_swing_playback(tick),
            // Inferno Trigger ends with the guns out, including when a
            // sword attack supplied the final stack.
            "samira" if self.card_state.cast.end > tick => {
                self.card_state.attacks.stance = Some((0, tick));
            }
            // Pause both the armed wait and a sheath already in progress.
            "samira" if self.pose_locked() || self.has(crate::Control::Stun) => {
                if let Some((_, origin)) = &mut self.card_state.attacks.stance {
                    *origin += 1;
                }
            }
            "samira" | "sett" => {
                if self.disabled() || self.flight.is_some() {
                    self.card_state.attacks.stance = None;
                } else if let Some(a) = self.attack.filter(|a| a.released && tick < a.end) {
                    self.card_state.attacks.stance = Some((a.segment, tick));
                }
            }
            _ => {}
        }
    }

    /// Preserve the animation clock for replay seeks without keeping a target
    /// or extending the combat recovery. Movement and new actions can interrupt.
    fn update_swing_playback(&mut self, tick: u64) {
        let stationary = matches!(
            self.activity,
            crate::Activity::Idle | crate::Activity::Recover
        );
        if !stationary || self.disabled() {
            self.card_state.attacks.swing_playback = None;
            return;
        }
        let Some(attack) = self.attack.filter(|attack| attack.released) else {
            return; // Stationary after target loss. Continue at the last rate.
        };
        let rate = self.rates().1;
        if attack.release == tick {
            self.card_state.attacks.swing_playback = Some(Box::new(crate::model::SwingPlayback {
                start: attack.start,
                release: tick,
                segment: attack.segment,
                windup: attack.windup_units,
                tick,
                elapsed: 0,
                rate,
            }));
        } else if let Some(clock) = self.card_state.attacks.swing_playback.as_mut() {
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
        let casting = state.cast.end > tick;
        let form = state.forms.transition.filter(|f| {
            self.last_pose_stop.is_none_or(|stop| f.start > stop)
                && tick < f.start + u64::from(if f.ticks == 0 { 6 } else { f.ticks })
        });
        let hyper_charge_until = self.hyper_charge_until(tick);
        let pool_shield_start = self.shields.pool_start();
        let regeneration = state.lifecycle.regeneration(tick);
        let (movement, attack) = self.effective_slows();
        crate::model::VisualState {
            tower_stage: self.tower_stage(self.hp),
            // During recovery the current attack already carries the segment.
            stance: state
                .attacks
                .stance
                .filter(|&(_, at)| at < tick && (self.def.key != "samira" || !self.disabled())),
            swing_playback: state.attacks.swing_playback.clone(),
            heal_pulse_start: state
                .status
                .heal_pulse_start
                .filter(|t| tick < t + crate::vitals::HEAL_PULSE_TICKS),
            skill_buff_start: self.skill_buff_start(tick),
            void_empower_start: state.forms.void_empowerment.map(|(tick, _)| tick),
            revival_until: self.revival_until(),
            void_birth_origin: state
                .lifecycle
                .void_birth_origin
                .filter(|_| tick < self.ready_tick + 34),
            void_gate_origin: state
                .lifecycle
                .void_gate_origin
                .filter(|_| tick < self.ready_tick + 34),
            pose_stop: self.last_pose_stop,
            control_starts: self.controls.starts(),
            stasis_exit: self.last_stasis_exit,
            blind: self.blind > 0,
            slow_field_radius: self.slow_field_radius(tick),
            first_ready: self.base_kind() == "jayce" && state.attacks.swing == 0,
            rewind_ready: state.equipped_skill == Some("ekko.chronobreak") && state.cast.uses == 0,
            rewind_position: if state.equipped_skill == Some("ekko.chronobreak")
                && (state.cast.uses == 0 || casting)
            {
                state
                    .special
                    .history
                    .as_ref()
                    .and_then(|h| h.captured.or_else(|| h.oldest()))
            } else {
                None
            },
            regeneration_start: regeneration.map(|s| s.start),
            regeneration_until: regeneration.map(|s| s.until),
            lifesteal_start: state.status.lifesteal_start,
            sand_ward_until: self.shields.restoration_until(),
            hyper_charge_until,
            field_until: self.active_field(tick).map(|(_, end)| end),
            sanctuary: self
                .sanctuary
                .filter(|s| s.until > tick)
                .map(|s| (s.center, s.radius, s.until)),
            tidal_haste: self
                .move_haste
                .filter(|h| tick < h.until)
                .and_then(|h| h.wave_start.map(|start| (start, h.until))),
            sunlight_until: self.sunlight.filter(|s| s.1 > tick).map(|s| s.1),
            burning_aura: self.burning_aura_active(),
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
            aura_start: self
                .healing_aura_start(tick)
                .filter(|_| self.effects_enabled()),
            move_slow: movement < 1000,
            walked: self
                .activity
                .walking()
                .then_some(self.contact.walked > 1e-8),
            attack_slow: attack < 1000,
            action: state
                .presentation
                .visual_action
                .filter(|v| tick < v.2 && (v.0 != "channel" || state.cast.channel.is_some())),
            empowered: state.attacks.empowered.is_some(),
            buff: match self.def.key {
                "jayce" => hyper_charge_until.is_some(),
                // The post-block attack speed bonus is not a second shield.
                "nocturne" | "sivir" => self.effect_shield_until > tick,
                _ => self.active_skill_buff(tick),
            },
            immune: self.control_immune(tick),
            charge: self.def.rules.is_some_and(|s| {
                s["charge_distance"]
                    .as_f64()
                    .is_some_and(|d| state.mobility.marched >= d)
            }) || state.mobility.prepared_charge.is_some()
                || state.mobility.sweep.is_some(),
            terrain: state.mobility.in_terrain,
            slash: if casting { state.cast.slash } else { None },
            reload: self.reload_left > 0,
            // A freeze has its own captured pose. While progress is paused
            // avoid publishing a different deadline on every stun step.
            reload_window: (self.reload_left > 0 && !self.disabled()).then(|| {
                let end = tick + u64::from(self.reload_left);
                (end.saturating_sub(u64::from(self.def.weapon.reload)), end)
            }),
            full: max > 0. && state.meter.value >= max,
            full_since: (self.def.key == "pantheon" && max > 0. && state.meter.value >= max)
                .then_some(state.meter.updated),
            strong: casting && state.cast.resource >= 0.999,
            parallel_cast: casting && !state.cast.lock_attack && !state.cast.lock_move,
            cast_action: (casting && !state.cast.action.is_empty()).then_some(state.cast.action),
            deathbringer_ready: self.def.key == "aatrox"
                && self.next_swing(true) != self.next_swing(false),
            sword_drawn_until: state
                .special
                .sword
                .as_ref()
                .map(|s| s.held_until)
                .filter(|&v| v > 0),
            sword_fold: state.special.sword.as_ref().and_then(|s| s.fold),
            sword_landing: state
                .forms
                .transition
                .filter(|f| {
                    self.def.key == "aatrox"
                        && !state.forms.changed
                        && tick >= f.end()
                        && (tick < f.end() + 2 || self.since <= f.end())
                })
                .map(|f| f.end()),
            sword_swing: state
                .special
                .sword
                .as_ref()
                .map(|s| s.swing)
                .filter(|&v| v > 0),
            world_ender: state
                .forms
                .transition
                .filter(|_| self.def.key == "aatrox" && state.forms.changed)
                .map(|f| (f.start, state.forms.timed_form.due.unwrap_or(0))),
            form_start: form.map(|f| f.start),
            form_contact: form.filter(|f| f.start == tick).and_then(|f| f.contact),
            weapon_swap_start: state
                .forms
                .transition
                .filter(|f| self.last_pose_stop.is_none_or(|stop| f.start > stop))
                .filter(|f| {
                    matches!(self.def.key, "jinx" | "jayce")
                        && tick < f.start + crate::TICKS_PER_SECOND
                })
                .map(|f| f.start),
            weapon_stance_start: (self.def.key == "jayce").then(|| {
                state
                    .forms
                    .transition
                    .map_or(self.deploy_start, |f| f.start)
            }),
            form_ticks: form.map(|f| u64::from(f.ticks)),
            form_haste: state.forms.haste.map(|h| (h.start, h.end)),
            kayle_enrage: state
                .attacks
                .kayle_enrage
                .filter(|&(_, end)| tick < end + crate::TICKS_PER_SECOND / 2),
            structure_haste: state.attacks.structure_haste.filter(|&(_, end)| {
                tick < end && self.empowerment.is_some_and(|buff| buff.until == end)
            }),
            active_form: form.is_some_and(|f| f.active_cast),
            sword_draw: state.special.sword.as_ref().and_then(|s| s.draw),
        }
    }
}

impl Actor {
    pub(crate) fn bar_indicators(&self, tick: u64) -> Option<crate::model::BarIndicators> {
        use crate::model::BarIndicators;
        let resource = if let Some(income) = self.income_bar(tick) {
            Some(income)
        } else if self.card_state.equipped_skill == Some("aatrox.world-ender")
            && self.card_state.forms.changed
            && self
                .card_state
                .forms
                .transition
                .is_some_and(|f| f.active_cast)
        {
            let max = u64::from(ceil_ticks(stat(
                &super::roster::rules()["aatrox"],
                "form_lifetime",
                0.,
            )));
            Some((
                self.card_state
                    .forms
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
                (max > 0. && (equipped || passive)).then_some((self.card_state.meter.value, max))
            })
        };
        let recovery_ticks =
            if self.def.key == "sion" && self.card_state.forms.changed && tick < self.ready_tick {
                u64::from(ceil_ticks(stat(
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
            untargetable: self.untargetable_until() > tick,
            wounds: self.grievous_wounds,
            bleed_stacks: self
                .card_state
                .status
                .bleed
                .values()
                .map(|mark| u32::from(mark.stacks))
                .sum(),
            forged: self.card_state.special.forged > 1.,
            // Azir can convert a fallen tower at the same point without the deployment passive.
            ruin_foundation: self.def.key == "sun_disc" && self.def.lifecycle.decay_ticks == 0,
            resource,
            rounds: (self.def.weapon.magazine > 0).then_some(self.rounds),
            recovery_ticks,
        };
        (bar != BarIndicators::default()).then_some(bar)
    }
}
