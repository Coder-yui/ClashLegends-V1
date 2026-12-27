//! Active modifiers and their expiration. A channel releases control first,
//! then individual buffs expire before the next aura pass.
use super::units::stat;
use crate::{time::ceil_ticks, timeline::Origin, Actor, Battle, Role};

impl Actor {
    pub(crate) fn slow_field_radius(&self, tick: u64) -> Option<f64> {
        let rules = self.def.rules?;
        let base = rules.get("debuff_aura_radius")?.as_f64()?;
        Some(if self.card_state.status.aura_until > tick {
            stat(rules, "debuff_aura_active_radius", base)
        } else {
            base
        })
    }

    pub(crate) fn hyper_charge_until(&self, tick: u64) -> Option<u64> {
        self.card_state
            .attacks
            .burst
            .filter(|&(end, charges, _)| end > tick && charges > 0)
            .map(|(end, _, _)| end)
    }

    pub(crate) fn active_field(&self, tick: u64) -> Option<(u64, u64)> {
        self.card_state.status.field.filter(|&(_, end)| tick < end)
    }

    pub(crate) fn burning_aura_active(&self) -> bool {
        self.card_state.lifecycle.burning_aura && self.effects_enabled()
    }

    pub(crate) fn skill_buff_start(&self, tick: u64) -> Option<u64> {
        let state = &self.card_state;
        if let Some((start, _)) = self.active_field(tick) {
            return Some(start);
        }
        if state.status.buff_spec.is_some() && tick < state.status.aura_until {
            return Some(state.status.buff_start);
        }
        let (end, spec) = state
            .status
            .reduction
            .map(|(end, _, spec)| (end, spec))
            .or_else(|| state.status.counter.map(|(end, _, spec)| (end, spec)))?;
        (tick < end).then(|| end.saturating_sub(u64::from(ceil_ticks(stat(spec, "duration", 0.)))))
    }

    pub(crate) fn active_skill_buff(&self, tick: u64) -> bool {
        let s = &self.card_state;
        s.status.buff_spec.is_some()
            || s.mobility.prepared_charge.is_some()
            || s.status.counter.is_some()
            || s.status.undying > tick
            || self.empowerment.is_some_and(|buff| buff.until > tick)
            || self.effect_shield_until > tick
            || s.status.lifesteal.is_some_and(|b| b.0 > tick)
            || s.status.reduction.is_some_and(|b| b.0 > tick)
            || self.hyper_charge_until(tick).is_some()
    }
    pub(crate) fn reduction(&self, tick: u64) -> f64 {
        self.card_state
            .status
            .reduction
            .filter(|r| tick < r.0)
            .map_or(0., |r| r.1)
            .max(if self.shields.has_deployment() {
                self.def
                    .rules
                    .map_or(0., |s| stat(s, "deployment_shield_reduction", 0.))
            } else {
                0.
            })
    }
}
impl Battle {
    pub(crate) fn advance_card_states(&mut self) {
        self.expire_channels();
        let mut bursts = vec![];
        let mut counters = vec![];
        for a in self.actors.values_mut() {
            // The final pulse may still be due on the deadline itself.
            if a.card_state
                .status
                .field
                .is_some_and(|(_, end)| end < self.tick)
            {
                a.card_state.status.field = None;
            }
            if a.card_state
                .attacks
                .burst
                .is_some_and(|(until, charges, _)| until <= self.tick || charges == 0)
            {
                a.card_state.attacks.burst = None;
            }
            if let Some(delay) = a.def.rules.and_then(|s| s["stealth_delay"].as_f64()) {
                if a.disabled()
                    || !a.controls.types().is_empty()
                    || a.slows.rates() != (1000, 1000)
                    || a.pending_release().is_some()
                    || a.card_state.cast.end > self.tick
                {
                    a.card_state.status.last_stealth_break = self.tick;
                } else if self.tick.saturating_sub(
                    a.card_state
                        .status
                        .last_stealth_break
                        .max(a.last_combat_tick.unwrap_or(0)),
                ) >= u64::from(ceil_ticks(delay))
                {
                    a.hidden_until = u64::MAX;
                }
            }
            if a.card_state.status.undying <= self.tick {
                a.card_state.status.undying = 0;
            }
            if a.card_state.status.untargetable <= self.tick {
                a.card_state.status.untargetable = 0;
            }
            if let Some((until, dodges, s)) = a.card_state.status.counter {
                if until <= self.tick {
                    a.card_state.status.counter = None;
                    if a.can_trigger_expiry() {
                        counters.push((
                            Origin {
                                caster: a.id,
                                team: a.team,
                                origin: a.pos,
                                source_pos: a.pos,
                                direction: a.facing,
                            },
                            s,
                            dodges,
                        ));
                    }
                }
            }
            if a.card_state
                .status
                .lifesteal
                .is_some_and(|(until, _, _)| until <= self.tick)
            {
                a.card_state.status.lifesteal = None;
            }
            if a.card_state.status.aura_until <= self.tick {
                a.card_state.status.buff_spec = None;
            }
            if let Some((until, range, action, weapon)) = a.card_state.attacks.ranged_base {
                if until <= self.tick {
                    a.def.range = range;
                    a.def.action = action;
                    a.def.weapon = weapon;
                    a.card_state.attacks.ranged_base = None;
                }
            }
            if let Some((until, hp_bonus, scale)) = a.card_state.forms.growth {
                if until <= self.tick {
                    a.def.hp -= hp_bonus;
                    a.hp = a.hp.min(a.def.hp);
                    a.set_radius(a.nominal_radius() / scale);
                    a.card_state.forms.growth = None;
                }
            }
            if let Some((due, _, s)) = a.card_state.status.reduction {
                if due <= self.tick {
                    // The timer runs through stasis, but an expiry inside it
                    // produces neither damage nor a deferred burst on release.
                    a.card_state.status.reduction = None;
                    if a.can_trigger_expiry() {
                        bursts.push((a.id, s));
                    }
                }
            }
        }
        let mut changes = vec![];
        for (ctx, s, count) in counters {
            self.unit_phase(ctx.caster, "counter_strike:explode", None);
            self.nova_scaled(
                ctx,
                s,
                1. + f64::from(count) * stat(s, "damage_per_dodge", 0.),
                &mut changes,
            );
        }
        for (id, s) in bursts {
            self.unit_phase(id, "aftershock:explode", None);
            self.nova(self.context(id), s, &mut changes);
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
        self.update_building_auras();
    }
    fn update_building_auras(&mut self) {
        let mut fields = vec![];
        for a in self.actors.values_mut() {
            a.card_state.status.aura_attack = 1000;
            let Some(s) = a.def.rules else {
                continue;
            };
            if a.ready_tick > self.tick || !a.effects_enabled() {
                continue;
            }
            if s.get("haste_aura_radius").is_some() || s.get("debuff_aura_radius").is_some() {
                fields.push((a.id, a.team, a.pos, s, a.slow_field_radius(self.tick)));
            }
        }
        for (id, team, pos, s, slow_radius) in fields {
            let haste = s.get("haste_aura_radius").is_some();
            let radius = if haste {
                stat(s, "haste_aura_radius", 0.)
            } else {
                slow_radius.unwrap_or(0.)
            };
            let mut slowed = Vec::new();
            for b in self.actors.values_mut() {
                if b.id == id
                    || (b.team == team) != haste
                    || !matches!(b.def.role, Role::Troop | Role::Building)
                    || !crate::targeting::Body::from(&*b).allows(team, pos)
                    || (b.pos - pos).length() > radius + b.def.radius
                {
                    continue;
                }
                if haste {
                    b.card_state.status.aura_attack = b
                        .card_state
                        .status
                        .aura_attack
                        .max((1000. * stat(s, "haste_aura_multiplier", 1.)).round() as u16);
                } else {
                    slowed.push(b.id);
                }
            }
            for target in slowed {
                self.apply_slow(
                    target,
                    id,
                    (1000. * stat(s, "debuff_aura_move_multiplier", 1.)).round() as u16,
                    (1000. * stat(s, "debuff_aura_attack_multiplier", 1.)).round() as u16,
                    self.tick + 1,
                );
            }
        }
    }
}
