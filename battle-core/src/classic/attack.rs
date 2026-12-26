//! The projectile retains its released attack and selected ability after the
//! shooter changes forms, uses another charge, or dies.
use super::units::stat;
use crate::{combat::StrikeType, Actor, Battle, Fact, Id};
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Attack {
    pub(crate) rules: Option<&'static Value>,
    pub(crate) ability: Option<&'static Value>,
    pub(crate) cycle: u32,
    pub(crate) close: bool,
    pub(crate) kick: bool,
    pub(crate) resource: super::AttackResource,
    pub(crate) buff_splash_radius: f64,
    pub(crate) steal: u16,
}
impl Attack {
    pub(crate) fn strike_type(self) -> StrikeType {
        if self.kick {
            return StrikeType::Basic;
        }
        let spec = self.ability.or(self.rules).unwrap_or(&Value::Null);
        if spec["strike_type"] == "skill" || spec["kind"] == "frontal" {
            StrikeType::Skill
        } else {
            StrikeType::Basic
        }
    }

    /// Check once on release, before splitting a swing into recipients or projectiles.
    pub(crate) fn blind_miss(self, attacker: &mut Actor, target: Id) -> Option<Fact> {
        if attacker.blind == 0 || self.strike_type() != StrikeType::Basic {
            return None;
        }
        attacker.blind -= 1;
        Some(Fact::Missed {
            source: attacker.id,
            target,
        })
    }

    /// Interpret body and skill fields here. Only one trigger owns an area:
    /// releasing the attack, colliding with a body, or applying the primary hit.
    /// Ground projectiles carry their own independent landing shape.
    pub(crate) fn area(self) -> Option<AttackArea> {
        let rules = self.rules.unwrap_or(&Value::Null);
        let skill = self.ability.unwrap_or(&Value::Null);
        if let Some(length) = rules["fixed_attack_length"].as_f64() {
            return Some(AttackArea::Strip {
                length,
                half_width: rules["fixed_attack_width"].as_f64().unwrap() / 2.,
            });
        }
        if let Some(radius) = skill["target_area_radius"].as_f64() {
            return Some(AttackArea::AtTarget(radius));
        }
        if let Some(radius) = skill["cleave_radius"].as_f64() {
            return Some(AttackArea::Cleave {
                radius,
                bonus: skill["cleave_damage"].as_f64().map(|v| v.round() as i32),
            });
        }
        if rules["splash_on_release"] == true {
            let radius = skill["radius"]
                .as_f64()
                .or_else(|| rules["splash_radius"].as_f64())?;
            return Some(AttackArea::Union(radius));
        }
        if let Some(radius) = rules["attack_self_radius"].as_f64() {
            return Some(AttackArea::AroundSelf(radius));
        }
        if skill["projectile_stop_on_hit"] == true {
            return skill["projectile_explosion_radius"]
                .as_f64()
                .map(AttackArea::FirstContact);
        }
        if skill["projectile_piercing"] == true
            || skill["kind"] == "channeled_attack"
            || rules["ballistic_attack"] == true
        {
            return None;
        }
        let radius = if self.buff_splash_radius > 0. {
            self.buff_splash_radius
        } else {
            stat(rules, "splash_radius", 0.)
        };
        (radius > 0.).then_some(AttackArea::AppliedSplash(radius))
    }

    pub(crate) fn splash_after_primary(self) -> Option<f64> {
        match self.area() {
            Some(AttackArea::AppliedSplash(radius)) => Some(radius),
            _ => None,
        }
    }

    /// Fixed healing requires an applied segment. Ratio healing uses
    /// the sum of its recipients' drainable health loss.
    pub(crate) fn segment_healing(self) -> Option<(i32, f64)> {
        let skill = self.ability?;
        let flat = stat(skill, "hit_heal", 0.) as i32;
        let ratio = stat(skill, "heal_ratio", 0.);
        (flat > 0 || ratio > 0.).then_some((flat, ratio))
    }

    pub(crate) fn executes(self) -> bool {
        self.ability
            .is_some_and(|s| s["kind"] == "bleeding_execute")
    }

    /// Some skills price a strike at contact, from the victim's current marks.
    pub(crate) fn contact_damage(self, battle: &Battle, source: Id, target: Id, base: i32) -> i32 {
        let Some(sk) = self.ability.filter(|_| self.executes()) else {
            return base;
        };
        let stacks = battle
            .actors
            .get(&target)
            .and_then(|b| b.card_state.status.bleed.get(&source))
            .map_or(0, |m| m.stacks);
        let rage = if battle
            .actors
            .get(&source)
            .is_some_and(|a| a.card_state.status.rage_until > battle.tick)
        {
            2.
        } else {
            1.
        };
        (sk["damage"].as_f64().unwrap()
            * rage
            * (1. + f64::from(stacks) * sk["execute_damage_per_stack"].as_f64().unwrap()))
        .round() as i32
    }

    pub(crate) fn damage_against(self, target: &Actor, mut damage: i32) -> i32 {
        if target.def.role.structure() {
            if let Some(rate) = self
                .rules
                .and_then(|r| r["structure_attack_multiplier"].as_f64())
            {
                damage = (f64::from(damage) * rate).round() as i32;
            }
        }
        damage + self.bonus(target)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum AttackArea {
    Strip {
        length: f64,
        half_width: f64,
    },
    AroundSelf(f64),
    AtTarget(f64),
    Union(f64),
    Cleave {
        radius: f64,
        bonus: Option<i32>,
    },
    FirstContact(f64),
    /// Only after the primary strike passes effect shields.
    AppliedSplash(f64),
}

pub(crate) fn per_hit(s: &Value, key: &str, cycle: u32, fallback: f64) -> f64 {
    s[key]
        .as_array()
        .filter(|a| !a.is_empty())
        .and_then(|a| a[(cycle as usize).saturating_sub(1) % a.len()].as_f64())
        .unwrap_or(fallback)
}
impl Attack {
    /// Commit release costs and rewards once, even when blind.
    /// No target defenses, hit rewards or projectile creation happen here.
    pub(crate) fn release_swing(
        a: &mut Actor,
        swing: crate::AttackTiming,
        tick: u64,
        base: i32,
    ) -> (Self, i32) {
        let hit = Self {
            close: swing.close,
            resource: swing.resource,
            ..Self::release(a, swing.cycle)
        };
        if let Some(rules) = hit.rules {
            a.gain_resource(stat(rules, "skill_resource_attack_gain", 0.), tick);
        }
        let damage = hit.release_damage(a, swing.planned_target, base);
        (hit, damage)
    }

    pub(crate) fn skill_id(self) -> Option<&'static str> {
        self.ability.and_then(|s| s["id"].as_str())
    }

    pub(crate) fn release(a: &mut Actor, cycle: u32) -> Self {
        let ability = a.card_state.attacks.empowered.as_mut().map(|(s, count)| {
            *count -= 1;
            *s
        });
        if a.card_state.attacks.empowered.is_some_and(|(_, n)| n == 0) {
            a.card_state.attacks.empowered = None;
        }
        if let Some((_, n, _)) = &mut a.card_state.attacks.burst {
            *n = n.saturating_sub(1);
        }
        if cycle == a.card_state.attacks.swing + 1 {
            a.card_state.attacks.swing = cycle;
            a.card_state.attacks.held_passive_swings = 0;
        } else {
            a.card_state.attacks.held_passive_swings += 1;
        }
        let s = a.def.rules.unwrap_or(&Value::Null);
        let steal = a
            .card_state
            .status
            .lifesteal
            .map_or(0., |(_, rate, _)| rate)
            + per_hit(s, "attack_lifesteal_ratios", cycle, 0.)
            + stat(s, "innate_lifesteal_ratio", 0.);
        Self {
            rules: a.def.rules,
            ability,
            cycle,
            close: false,
            kick: false,
            resource: super::AttackResource::Standard,
            buff_splash_radius: 0.,
            steal: (steal * 1000.).round() as u16,
        }
    }
    fn release_damage(self, a: &mut Actor, target: Id, base: i32) -> i32 {
        let s = self.rules.unwrap_or(&Value::Null);
        let sk = self.ability.unwrap_or(&Value::Null);
        let base = if sk["projectile_piercing"] == true {
            stat(sk, "damage", f64::from(base)).round() as i32
        } else {
            base
        };
        let repeat = a
            .card_state
            .attacks
            .repeat_hits
            .get(&target)
            .copied()
            .unwrap_or(0);
        let repeat_rate = if f64::from(repeat) + 1. == stat(s, "repeat_hit_count", 0.) {
            stat(s, "repeat_hit_multiplier", 1.)
        } else {
            1.
        };
        let multiplier = self.resource.multiplier(s);
        let base = if self.close {
            (f64::from(base) * stat(s, "close_attack_damage_multiplier", 1.)).round() as i32
        } else {
            base
        };
        let base = (f64::from(base) * multiplier * repeat_rate).round() as i32;
        let first = if s.get("first_strike_damage_multiplier").is_some()
            && a.card_state.attacks.first_targets.insert(target)
        {
            stat(s, "first_strike_damage_multiplier", 1.)
        } else {
            1.
        };
        (f64::from(base)
            * a.card_state.special.forged.max(1.)
            * first
            * per_hit(s, "attack_damage_multipliers", self.cycle, 1.)
            * stat(sk, "empowered_damage_multiplier", 1.))
        .round() as i32
    }
    pub(crate) fn bonus(self, target: &Actor) -> i32 {
        let s = self.rules.unwrap_or(&Value::Null);
        let passive = per_hit(s, "attack_passive_multipliers", self.cycle, 1.);
        let amount = super::damage::on_hit(s, target);
        let first = if self.cycle == 1 {
            stat(s, "form_first_attack_damage", 0.)
                + super::damage::health_damage(
                    s,
                    target,
                    "form_first_attack_health_ratio",
                    "form_first_attack_structure_damage",
                )
        } else {
            0.
        };
        (amount * passive + first).round() as i32
    }
}
