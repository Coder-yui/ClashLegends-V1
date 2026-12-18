use super::{Card, MatchError};
use crate::Id;
use std::collections::BTreeSet;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Active {
    pub caster: Id,
    pub uses: u8,
}
/// Offered only to the owner. A free enhancement is still an explicit choice.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub struct SpellOption {
    pub slot: usize,
    pub skill: &'static str,
    pub cost: u8,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandView {
    pub hand: [&'static str; 4],
    pub costs: [u8; 4],
    pub spell_options: [Option<SpellOption>; 4],
    pub last: Option<&'static str>,
    pub active_keys: [Option<&'static str>; 2],
    pub next: &'static str,
    pub next_cost: u8,
    pub gold: u8,
    pub version: u64,
    pub acknowledged: u64,
    pub active: [Option<Active>; 2],
}
#[derive(Clone, Copy)]
struct Source {
    sequence: u64,
    index: usize,
    form: &'static str,
    cost: u8,
}

#[derive(Clone, Copy)]
pub(super) struct Rotation {
    slot: usize,
    pub index: usize,
    source: Source,
    mirror: bool,
}

#[derive(Clone, Copy)]
struct Cycle {
    hand: [usize; 4],
    queue: [usize; 4],
    source: Option<Source>,
}
impl Cycle {
    // Replay a reservation only if it still means exactly what the seat saw.
    fn apply(&mut self, draw: Rotation) -> bool {
        if self.hand[draw.slot] != draw.index
            || draw.mirror && self.source.map(|s| s.sequence) != Some(draw.source.sequence)
        {
            return false;
        }
        if !draw.mirror {
            self.source = Some(draw.source);
        }
        self.hand[draw.slot] = self.queue[0];
        self.queue.rotate_left(1);
        self.queue[3] = draw.index;
        true
    }
}
pub(super) struct Player {
    pub deck: [Card; 8],
    // Confirmed rotations and their projection through pending commands.
    // Gold, acknowledgements and ability slots never roll back with the deck.
    confirmed: Cycle,
    projected: Cycle,
    pub active_cards: [Option<Card>; 2],
    pub groups: [Vec<Id>; 2],
    pub gold: u8,
    // A whole coin takes 168 units. Preserve elapsed normal-speed time
    // across rate transitions, as the legacy timer changes its threshold.
    regen_time: u32,
    pub version: u64,
    pub ack: u64,
    pub active: [Option<Active>; 2],
}
impl Player {
    pub fn validate(deck: &[Card; 8]) -> Result<(), MatchError> {
        if deck.iter().map(|c| c.key).collect::<BTreeSet<_>>().len() != 8
            || deck.iter().any(|c| !c.valid())
        {
            return Err(MatchError::Loadout);
        }
        Ok(())
    }
    pub fn new(deck: [Card; 8], mut seed: u64) -> Result<Self, MatchError> {
        Self::validate(&deck)?;
        let mut order = [0, 1, 2, 3, 4, 5, 6, 7];
        // SplitMix64 Fisher-Yates uses only the frozen match seed.
        let mut pick = |upper: u64| {
            let threshold = upper.wrapping_neg() % upper;
            loop {
                seed = seed.wrapping_add(0x9e3779b97f4a7c15);
                let mut v = seed;
                v = (v ^ (v >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
                v = (v ^ (v >> 27)).wrapping_mul(0x94d049bb133111eb);
                v ^= v >> 31;
                if v >= threshold {
                    break (v % upper) as usize;
                }
            }
        };
        for i in (1..8).rev() {
            let j = pick(i as u64 + 1);
            order.swap(i, j)
        }
        if let Some(i) = order[..4].iter().position(|&idx| deck[idx].key == "mirror") {
            order.swap(i, 4 + pick(4));
        }
        let cycle = Cycle {
            hand: order[..4].try_into().unwrap(),
            queue: order[4..].try_into().unwrap(),
            source: None,
        };
        Ok(Self {
            deck,
            groups: Default::default(),
            confirmed: cycle,
            projected: cycle,
            active_cards: [None; 2],
            gold: 5,
            regen_time: 0,
            version: 0,
            ack: 0,
            active: [None; 2],
        })
    }
    pub(super) fn deploy_cost(&self, card: Card) -> u8 {
        if let Some(upgrade) = super::roster::rules()[card.key]["deployment_upgrade_id"].as_str() {
            let cost = super::roster::rules()[upgrade]["cost"].as_u64().unwrap() as u8;
            if self.gold >= cost {
                return cost;
            }
        }
        card.cost
    }
    pub(super) fn spell_option(&self, index: usize) -> Option<SpellOption> {
        if index >= self.active.len() {
            return None;
        }
        let card = match self.deck[index].play {
            super::Play::Mirror => self.last_card()?,
            _ => self.deck[index],
        };
        if !matches!(card.play, super::Play::CardSpell(..)) || card.skill_uses == 0 {
            return None;
        }
        Some(SpellOption {
            slot: index,
            skill: card.skill_key?,
            cost: card.skill_cost,
        })
    }
    pub fn view(&self) -> HandView {
        let cost = |i: usize| {
            let card = self.deck[i];
            if matches!(card.play, super::Play::Mirror) {
                self.last_card().map_or(99, |source| source.cost)
            } else {
                self.deploy_cost(card)
            }
        };
        HandView {
            hand: self.projected.hand.map(|i| self.deck[i].key),
            costs: self.projected.hand.map(cost),
            spell_options: self.projected.hand.map(|i| self.spell_option(i)),
            last: self.last_card().map(|card| card.key),
            active_keys: self.active_cards.map(|card| card.map(|c| c.key)),
            next: self.deck[self.projected.queue[0]].key,
            next_cost: cost(self.projected.queue[0]),
            gold: self.gold,
            version: self.version,
            acknowledged: self.ack,
            active: self.active,
        }
    }
    pub fn advance(&mut self, rate: u32) {
        if self.gold >= 10 {
            return;
        }
        self.regen_time += 3;
        let threshold = 168 / rate;
        while self.regen_time >= threshold && self.gold < 10 {
            self.regen_time -= threshold;
            self.gold += 1;
        }
    }
    pub fn lookup(&self, slot: u8, version: u64) -> Result<usize, MatchError> {
        if version != self.version {
            return Err(MatchError::StaleHand);
        }
        self.projected
            .hand
            .get(slot as usize)
            .copied()
            .ok_or(MatchError::Slot)
    }
    pub(super) fn last_card(&self) -> Option<Card> {
        self.projected.source.map(|s| Card {
            cost: s.cost,
            ..self.deck[s.index]
        })
    }
    pub(super) fn last_form(&self) -> Option<&'static str> {
        self.projected.source.map(|s| s.form)
    }
    pub(super) fn reserve_rotation(
        &mut self,
        slot: u8,
        index: usize,
        form: &'static str,
        copy_cost: u8,
        paid: u8,
    ) -> Rotation {
        let mirror = matches!(self.deck[index].play, super::Play::Mirror);
        let source = if mirror {
            self.projected.source.expect("mirror source validated")
        } else {
            Source {
                sequence: self.ack,
                index,
                form,
                cost: copy_cost,
            }
        };
        let rotation = Rotation {
            slot: usize::from(slot),
            index,
            source,
            mirror,
        };
        assert!(self.projected.apply(rotation));
        self.gold -= paid;
        self.version += 1;
        rotation
    }
    pub(super) fn confirm(&mut self, draw: Rotation) {
        assert!(self.confirmed.apply(draw), "deployment order diverged");
    }
    pub(super) fn reset_projection(&mut self) {
        self.projected = self.confirmed;
        self.version += 1;
    }
    pub(super) fn reapply(&mut self, draw: Rotation) -> bool {
        self.projected.apply(draw)
    }
    pub(super) fn refund(&mut self, amount: u8) {
        self.gold = (self.gold + amount).min(10);
    }

    #[cfg(test)]
    pub fn rotate(&mut self, slot: u8, cost: u8) {
        let i = slot as usize;
        std::mem::swap(&mut self.projected.hand[i], &mut self.projected.queue[0]);
        self.projected.queue.rotate_left(1);
        self.confirmed = self.projected;
        self.gold -= cost;
        self.version += 1;
    }
}
