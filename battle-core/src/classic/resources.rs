//! Champion resources are earned on the attack or damage receipt that owns
//! them. A cast freezes its resource ratio before it schedules any impacts.
use super::{hits::Attack, units::stat};
use crate::time::ceil_ticks;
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
        if self.card_state.forms.permanent_growth.is_some() {
            return false;
        }
        let growth = crate::forms::BodyGrowth {
            bonus_hp: (f64::from(self.def.hp) * stat(spec, "health_bonus_ratio", 0.)).round()
                as i32,
            radius_scale: stat(spec, "body_scale_multiplier", 1.),
        };
        self.def.radius = self.nominal_radius();
        self.contact.requested = None;
        growth.apply(&mut self.def);
        self.hp += growth.bonus_hp;
        self.card_state.forms.permanent_growth = Some(growth);
        self.route_goal = None;
        true
    }

    pub(crate) fn gain_resource(&mut self, amount: f64, tick: u64) {
        let Some(s) = self.def.rules else {
            return;
        };
        if amount <= 0.
            || (s["skill_resource_block_during_cast"] == true && self.card_state.cast.end > tick)
        {
            return;
        }
        let max = stat(s, "skill_resource_max", 0.);
        // Only Comet Spear grants Mortal Will. A capped attack must preserve
        // the original activation tick for the attached weapon glow on seek.
        if self.def.key == "pantheon"
            && (self.card_state.equipped_skill != Some("pantheon.comet-spear")
                || self.card_state.meter.value >= max)
        {
            return;
        }
        self.card_state.meter.value = (self.card_state.meter.value + amount).min(max);
        self.card_state.meter.updated = tick;
    }
    pub(crate) fn record_position(&mut self, now: u64) {
        let Some(s) = self.def.rules else {
            return;
        };
        if let Some(history) = &mut self.card_state.special.history {
            history.record(
                now,
                self.pos,
                ceil_ticks(stat(s, "position_history_duration", 0.)),
            );
        }
        if self.card_state.meter.value > 0. {
            let age = now.saturating_sub(self.card_state.meter.updated);
            if s.get("skill_resource_duration").is_some()
                && age >= u64::from(ceil_ticks(stat(s, "skill_resource_duration", 0.)))
            {
                self.card_state.meter.value = 0.;
            }
            if s.get("skill_resource_decay_delay").is_some()
                && age > u64::from(ceil_ticks(stat(s, "skill_resource_decay_delay", 0.)))
            {
                self.card_state.meter.value = (self.card_state.meter.value
                    - crate::time::per_tick(stat(s, "skill_resource_decay_rate", 0.)))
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
            let count = a.card_state.attacks.repeat_hits.entry(target).or_default();
            *count = count.saturating_add(1);
            if *count == stat(s, "repeat_hit_count", 0.) as u8 {
                a.move_haste = Some(crate::model::MoveHaste {
                    until: self.tick
                        + u64::from(ceil_ticks(stat(s, "repeat_hit_haste_duration", 0.))),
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
            let start = *a.card_state.status.heal_cycle.get_or_insert(
                a.ready_tick + u64::from(ceil_ticks(stat(s, "heal_aura_initial_delay", 0.))),
            );
            if self.tick < start {
                continue;
            }
            let elapsed = self.tick - start;
            if elapsed == 0 && a.disabled() {
                a.card_state.status.heal_cycle = Some(start + 1);
                continue;
            }
            if elapsed == u64::from(ceil_ticks(stat(s, "heal_aura_trigger_interval", 5.))) {
                a.card_state.status.heal_cycle = Some(self.tick);
            }
            let age = self.tick - a.card_state.status.heal_cycle.unwrap();
            if age > 0
                && age <= u64::from(ceil_ticks(stat(s, "heal_aura_duration", 3.)))
                && age.is_multiple_of(u64::from(ceil_ticks(stat(
                    s,
                    "heal_aura_pulse_interval",
                    0.5,
                ))))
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
                    && b.card_state.forms.permanent_growth.is_none()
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
                        ticks: ceil_ticks(stat(s, "knockback_duration", 0.2)),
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
            untargetable: self.card_state.status.untargetable > tick
                || self.activity.sleep_protected(),
            wounds: self.grievous_wounds,
            bleed_stacks: self
                .card_state
                .status
                .bleed
                .values()
                .map(|mark| u32::from(mark.stacks))
                .sum(),
            forged: self.card_state.special.forged > 1.,
            resource,
            rounds: (self.def.weapon.magazine > 0).then_some(self.rounds),
            recovery_ticks,
        };
        (bar != BarIndicators::default()).then_some(bar)
    }
}
