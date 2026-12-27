//! Selection is read-only. A new windup spends its cost, release uses
//! its locked multiplier and a landed primary hit grants its own reward.
use super::{units::stat, Attack};
use crate::{time::ceil_ticks, Actor, Battle, Id};
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum AttackResource {
    #[default]
    Standard,
    BuildingRage,
    FullRage,
}

impl AttackResource {
    pub(super) fn plan(a: &Actor, rules: &Value) -> Self {
        // A compatible transfer continues the same paid swing.
        if let Some(swing) = a.attack.filter(|swing| !swing.released) {
            return swing.resource;
        }
        if rules.get("rage_crit_multiplier").is_none() {
            Self::Standard
        } else if rules["skill_resource_max"]
            .as_f64()
            .is_some_and(|max| a.card_state.meter.value >= max)
        {
            Self::FullRage
        } else {
            Self::BuildingRage
        }
    }

    pub(crate) fn pay_start_cost(self, a: &mut Actor, tick: u64) {
        if self == Self::FullRage && a.card_state.status.undying <= tick {
            a.card_state.meter.value = 0.;
        }
    }

    pub(super) fn multiplier(self, rules: &Value) -> f64 {
        if self == Self::FullRage {
            stat(rules, "rage_crit_multiplier", 1.)
        } else {
            1.
        }
    }

    fn hit_gain(self, rules: &Value, close: bool) -> f64 {
        if self == Self::FullRage {
            return 0.;
        }
        let normal = stat(rules, "skill_resource_hit_gain", 0.);
        if close {
            stat(rules, "close_attack_hit_gain", normal)
        } else {
            normal
        }
    }
}

impl Actor {
    pub(crate) fn gain_damage_resource(&mut self, lost: i32, tick: u64) {
        let rate = self
            .def
            .rules
            .and_then(|s| s["skill_resource_damage_gain_multiplier"].as_f64())
            .unwrap_or(0.);
        self.gain_resource(f64::from(lost) * rate, tick);
    }

    pub(crate) fn gain_resource(&mut self, amount: f64, tick: u64) {
        let Some(s) = self.def.rules else {
            return;
        };
        if amount <= 0.
            || !self.effects_enabled()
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

    pub(super) fn decay_resource(&mut self, now: u64, s: &Value) {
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
        let Some(a) = self.actors.get_mut(&source).filter(|a| a.effects_enabled()) else {
            return;
        };
        a.gain_resource(attack.resource.hit_gain(s, attack.close), self.tick);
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
}
