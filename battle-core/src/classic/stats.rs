//! Post-match counters. Actor and spell ids keep their original deck slot
//! through transformations, delayed hits and summons after death.
use super::{seat_team, ClassicMatch};
use crate::{Actor, Id, Role, Team, UnitDef};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct MatchStats {
    teams: [TeamStats; 2],
    seats: Vec<SeatStats>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct TeamStats {
    damage: u64,
    siege: u64,
    towers: usize,
    nexus_hp: i32,
    nexus_max_hp: i32,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct SeatStats {
    cards: Vec<CardStats>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
struct CardStats {
    key: &'static str,
    plays: u64,
    skills: u64,
    enhanced: u64,
    gold: u64,
    damage: u64,
    siege: u64,
    taken: u64,
    healing: u64,
}

#[derive(Clone, Copy)]
enum Source {
    Map(Team),
    Card { seat: usize, slot: usize },
}

#[derive(Default)]
pub(crate) struct Counters {
    sources: BTreeMap<Id, Source>,
    teams: [TeamStats; 2],
    cards: Vec<[CardStats; 8]>,
}

impl Counters {
    pub(super) fn new(seats: usize) -> Self {
        Self {
            cards: vec![Default::default(); seats],
            ..Default::default()
        }
    }

    pub(crate) fn spawn(&mut self, id: Id, team: Team) {
        // Standalone battles and the workbench do not collect match data.
        if !self.cards.is_empty() {
            self.sources.insert(id, Source::Map(team));
        }
    }

    pub(crate) fn inherit(&mut self, source: Id, child: Id) {
        if let Some(&owner) = self.sources.get(&source) {
            self.sources.insert(child, owner);
        }
    }

    pub(super) fn play(
        &mut self,
        seat: usize,
        slot: usize,
        paid: u8,
        enhanced: bool,
        sources: impl Iterator<Item = Id>,
    ) {
        let card = &mut self.cards[seat][slot];
        card.plays += 1;
        card.gold += u64::from(paid);
        card.enhanced += u64::from(enhanced);
        for id in sources {
            self.sources.insert(id, Source::Card { seat, slot });
        }
    }

    pub(super) fn skill(&mut self, seat: usize, slot: usize, paid: u8) {
        let card = &mut self.cards[seat][slot];
        card.skills += 1;
        card.gold += u64::from(paid);
    }

    pub(super) fn refund_skill(&mut self, seat: usize, slot: usize, paid: u8) {
        let card = &mut self.cards[seat][slot];
        card.skills -= 1;
        card.gold -= u64::from(paid);
    }

    pub(crate) fn damage(&mut self, source: Id, target: &Actor, lost: i32) {
        let Some(&origin) = self.sources.get(&source) else {
            return;
        };
        let team = match origin {
            Source::Map(team) => team,
            Source::Card { seat, .. } => seat_team(seat),
        };
        if team == target.team {
            return;
        }
        let damage = lost as u64;
        let siege = match target.def.role {
            Role::LaneTower | Role::Nexus => damage,
            _ => 0,
        };
        let total = &mut self.teams[team.index()];
        total.damage += damage;
        total.siege += siege;
        if let Source::Card { seat, slot } = origin {
            let card = &mut self.cards[seat][slot];
            card.damage += damage;
            card.siege += siege;
        }
        if let Some(&Source::Card { seat, slot }) = self.sources.get(&target.id) {
            self.cards[seat][slot].taken += damage;
        }
    }

    pub(crate) fn heal(&mut self, target: Id, gain: i32) {
        if let Some(&Source::Card { seat, slot }) = self.sources.get(&target) {
            self.cards[seat][slot].healing += gain as u64;
        }
    }
}

impl ClassicMatch {
    /// Project the scoreboard separately from private, per-tick match views.
    /// Only played cards are exposed. The caller publishes it at game end.
    pub fn stats(&self) -> MatchStats {
        let stats = &self.battle.classic.stats;
        let mut teams = stats.teams;
        for team in [Team::Blue, Team::Red] {
            let side = &mut teams[team.index()];
            side.towers = self.towers[team.enemy().index()]
                .iter()
                .filter(|id| !self.battle.actors.contains_key(id))
                .count();
            let nexus = self.battle.actors.get(&self.nexus[team.index()]);
            side.nexus_hp = nexus.map_or(0, |a| a.hp);
            side.nexus_max_hp = nexus.map_or_else(|| UnitDef::nexus().hp, |a| a.def.hp);
        }
        let seats = stats
            .cards
            .iter()
            .zip(&self.players)
            .map(|(cards, player)| SeatStats {
                cards: cards
                    .iter()
                    .zip(&player.deck)
                    .filter(|(row, _)| row.plays > 0)
                    .map(|(&row, card)| CardStats {
                        key: card.key,
                        ..row
                    })
                    .collect(),
            })
            .collect();
        MatchStats { teams, seats }
    }
}
