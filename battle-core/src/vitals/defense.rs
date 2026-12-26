//! An incoming skill can include control and damage. Gate that whole effect
//! before applying either, then submit its damage as already delivered.
use super::{Batch, Change, Contact, Strike, StrikeType};
use crate::{Activity, Battle, Defense, Fact, Id};

impl Battle {
    /// Consume the shield and announce the block now. Its heal participates
    /// in the caller's batch, so it cannot revive this or reap another unit.
    pub(crate) fn consume_effect_shield(&mut self, id: Id, changes: &mut Vec<Change>) -> bool {
        let a = self.actors.get_mut(&id).unwrap();
        if a.effect_shield_until <= self.tick {
            return false;
        }
        a.effect_shield_until = 0;
        let mut heal = 0;
        if let Some(s) = a.card_state.status.on_block.take() {
            heal = s["block_heal"].as_f64().unwrap_or(0.) as i32;
            if let Some(duration) = s["block_haste_duration"].as_f64() {
                a.empowerment = Some(crate::status::Empowerment {
                    movement: 1000,
                    attack: (s["block_attack_speed_multiplier"].as_f64().unwrap_or(1.) * 1000.)
                        .round() as u16,
                    damage: 1000,
                    until: self.tick + u64::from(crate::time::ceil_ticks(duration)),
                });
            }
        }
        self.emit(Fact::EffectBlocked(id));
        if heal > 0 {
            changes.push(Change::new(id, id, heal));
        }
        true
    }
    /// Blind belongs to release. Dodge and effect shields belong to the
    /// individual contact, before any ordinary shield or HP changes.
    pub(super) fn defend(
        &mut self,
        source: Id,
        target: Id,
        strike: Option<Strike>,
        check_damage: bool,
        projectile: Option<&Contact>,
        batch: &mut Batch,
    ) -> Option<Defense> {
        if strike.map(Strike::kind) == Some(StrikeType::Basic) && self.dodge_attack(target) {
            return Some(Defense::Dodge);
        }
        let spread = projectile
            .and_then(|c| c.scatter)
            .map(|group| (group, target));
        if spread.is_some_and(|key| batch.blocked_spreads.contains(&key)) {
            return Some(Defense::Shield);
        }
        // A connection can start with a fractional (zero integer) sample.
        let connecting = matches!(strike, Some(Strike::Connection(Some(_))));
        let blocked = (check_damage || connecting)
            && self.actors.get(&target).is_some_and(|a| a.hp > 0)
            && self.consume_effect_shield(target, &mut batch.heals);
        if let Some(Strike::Connection(Some(remainder))) = strike {
            if let Some(a) = self.actors.get_mut(&source) {
                if blocked {
                    a.drain.targets.retain(|&id| id != target);
                    if a.drain.targets.is_empty() {
                        a.activity = Activity::Recover;
                    } else if a.target == Some(target) {
                        a.target = a.drain.targets.first().copied();
                    }
                } else {
                    a.beam_remainders.insert(target, remainder);
                }
            }
        }
        if blocked {
            if let Some(key) = spread {
                batch.blocked_spreads.insert(key);
            }
            return Some(Defense::Shield);
        }
        None
    }
}
