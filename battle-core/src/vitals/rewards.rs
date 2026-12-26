//! Recovery can be once per segment, proportional to that segment's
//! damage, or a running fractional balance per attacker.
use super::{Attack, Batch, Change, Strike};
use crate::{Battle, Control, Fact, Id};

// Only applied strikes reach this accumulator. A fully absorbed
// contact counts for a flat heal, but adds no HP to ratio-based healing.
pub(super) struct SegmentHeal {
    source: Id,
    flat: i32,
    ratio: f64,
    drainable: i64,
}
impl SegmentHeal {
    fn for_hit(source: Id, hit: Attack) -> Option<Self> {
        let (flat, ratio) = hit.segment_healing()?;
        Some(Self {
            source,
            flat,
            ratio,
            drainable: 0,
        })
    }
    fn amount(&self) -> i32 {
        self.flat
            .saturating_add((self.drainable as f64 * self.ratio).round() as i32)
    }
    fn queue(&self, heals: &mut Vec<Change>) {
        let amount = self.amount();
        if amount > 0 {
            heals.push(Change::new(self.source, self.source, amount));
        }
    }
}

impl Battle {
    pub(super) fn settle_steal(&mut self, source: Id, scaled: u64) {
        let Some(caster) = self
            .actors
            .get_mut(&source)
            .filter(|a| a.hp > 0 && !a.has(Control::Stasis) && !a.grievous_wounds)
        else {
            return;
        };
        let scaled = scaled + u64::from(caster.steal_carry);
        caster.steal_carry = (scaled % 1000) as u16;
        let cap = (f64::from(caster.def.hp)
            * caster
                .card_state
                .status
                .lifesteal
                .map_or(1., |(_, _, cap)| cap))
        .round() as i32;
        let heal = (scaled / 1000).min((cap - caster.hp).max(0) as u64) as i32;
        caster.hp += heal;
        if heal > 0 {
            self.emit(Fact::Health {
                heal_cast: None,
                source,
                target: source,
                change: heal,
            });
        }
    }
}

impl Batch {
    pub(super) fn queue_segment_heals(&mut self) {
        for reward in self.rewards.values() {
            reward.queue(&mut self.heals);
        }
    }

    pub(super) fn collect_healing(&mut self, input: Change, structure: bool, change: i32) {
        let Change {
            source,
            strike,
            steal,
            ..
        } = input;
        // Buildings are valid contacts for on-hit effects, including flat heals.
        // Only lifesteal excludes their HP loss, before either aggregation path.
        let drainable = if !structure && change < 0 {
            change.unsigned_abs()
        } else {
            0
        };
        if let Some(Strike::Area { hit, .. } | Strike::Primary(hit)) = strike {
            if let Some(mut reward) = SegmentHeal::for_hit(source, hit) {
                if let Some(Strike::Area { start, .. }) = strike {
                    self.rewards.entry(start).or_insert(reward).drainable += i64::from(drainable);
                } else {
                    reward.drainable = i64::from(drainable);
                    reward.queue(&mut self.heals);
                }
            }
        }
        if drainable > 0 && steal > 0 {
            *self.steal.entry(source).or_default() += u64::from(drainable) * u64::from(steal);
        }
    }
}
