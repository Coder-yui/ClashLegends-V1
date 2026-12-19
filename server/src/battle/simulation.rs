//! Frozen loadout, ordered commands and private streams. Live hosting and
//! playback use the same tick, including empty ticks between logged batches.
use super::{explanation, presentation};
use crate::{
    decode, fail,
    model::{Catalog, Deck},
    Result,
};
use clash_battle_core::{
    classic::{
        replay::RULESET, resolve_deck, roster_bot_input, seat_team, Card, ClassicMatch, Input,
        Intent, MatchError, MatchView,
    },
    Aim, Point, Team,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Command {
    Play {
        #[serde(default)]
        enhanced: bool,
        sequence: u64,
        slot: u8,
        version: u64,
        x: f64,
        y: f64,
    },
    Activate {
        sequence: u64,
        slot: u8,
    },
}
impl Command {
    fn input(self, team: Team) -> Input {
        let (sequence, intent) = match self {
            Self::Play {
                enhanced,
                sequence,
                slot,
                version,
                x,
                y,
            } => (
                sequence,
                Intent::Play {
                    enhanced,
                    slot,
                    version,
                    point: Point::new(x, y),
                },
            ),
            Self::Activate { sequence, slot } => (
                sequence,
                Intent::Activate {
                    slot,
                    aim: Aim::Instant,
                },
            ),
        };
        Input {
            team,
            sequence,
            intent,
        }
    }
}
#[derive(Clone, Copy, Serialize, Deserialize)]
pub(super) struct Logged {
    pub(super) input_tick: u64,
    pub(super) seat: usize,
    pub(super) command: Command,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Batch {
    pub(super) tick: u64,
    pub(super) inputs: Vec<Logged>,
}

fn cards(deck: &Deck, catalog: &[Card]) -> Result<[Card; 8]> {
    let choices: Vec<_> = deck
        .cards
        .iter()
        .map(|key| (key.as_str(), deck.skills.get(key).map(String::as_str)))
        .collect();
    resolve_deck(
        choices.try_into().map_err(|_| fail("比赛卡位无效"))?,
        catalog,
    )
    .map_err(|_| fail("比赛包含尚未接入的卡牌或技能"))
}
pub fn compatible(cfg: &Value, catalog: &Catalog) -> bool {
    cfg["rulesVersion"] == RULESET && cfg["contentVersion"] == catalog.version
}
pub(super) struct Simulation {
    pub(super) game: ClassicMatch,
    pub(super) views: Vec<MatchView>,
    pub(super) ai: Vec<bool>,
    pub(super) streams: Vec<presentation::Stream>,
}
impl Simulation {
    pub(super) fn load(cfg: &Value, catalog: &Catalog) -> Result<Self> {
        if !compatible(cfg, catalog) {
            return Err(fail("比赛版本与对局内核不兼容"));
        }
        let uuid: Uuid = decode(cfg["seed"].clone())?;
        let seed = uuid.as_u64_pair().0;
        let seats = cfg["seats"]
            .as_array()
            .ok_or_else(|| fail("无效的对局席位"))?;
        let choices = clash_battle_core::classic::battle_cards();
        let decks = seats
            .iter()
            .map(|seat| cards(&decode(seat["deck"].clone())?, choices))
            .collect::<Result<Vec<_>>>()?;
        let mode = clash_battle_core::classic::modes()
            .iter()
            .find(|m| cfg["mode"] == m.id && m.map_ids.iter().any(|id| cfg["map"] == *id))
            .ok_or_else(|| fail("无效模式或地图"))?;
        let map = clash_battle_core::classic::MatchMap::named(cfg["map"].as_str().unwrap_or(""))
            .ok_or_else(|| fail("无效地图"))?;
        let game =
            ClassicMatch::with_seats(seed, &decks, map, mode).map_err(|_| fail("无法建立战场"))?;
        Ok(Self {
            views: (0..seats.len()).map(|seat| game.view_for(seat)).collect(),
            game,
            streams: (0..seats.len())
                .map(|seat| presentation::Stream::for_team(seat_team(seat).index()))
                .collect(),
            ai: seats.iter().map(|s| s["ai"] == true).collect(),
        })
    }
    pub(super) fn decisions(&self) -> Vec<Logged> {
        let mut inputs = Vec::new();
        for (seat, &ai) in self.ai.iter().enumerate() {
            let team = seat_team(seat);
            if !ai {
                continue;
            }
            if let Some(Input {
                sequence, intent, ..
            }) = roster_bot_input(team, &self.views[seat])
            {
                let command = match intent {
                    Intent::Play {
                        enhanced,
                        slot,
                        version,
                        point,
                    } => Command::Play {
                        enhanced,
                        sequence,
                        slot,
                        version,
                        x: point.x,
                        y: point.y,
                    },
                    Intent::Activate {
                        slot,
                        aim: Aim::Instant,
                    } => Command::Activate { sequence, slot },
                    _ => unreachable!("classic bots use instant activations"),
                };
                inputs.push(Logged {
                    seat,
                    input_tick: self.game.tick(),
                    command,
                });
            }
        }
        inputs
    }
    pub(super) fn step(&mut self, inputs: &[Logged]) -> Vec<std::result::Result<u64, MatchError>> {
        let receipts = self.game.step_seats(
            inputs
                .iter()
                .map(|l| (l.seat, l.input_tick, l.command.input(seat_team(l.seat)))),
        );
        for (seat, view) in self.views.iter_mut().enumerate() {
            *view = self.game.view_for(seat);
        }
        let facts: Vec<_> = self.game.drain_events().collect();
        let done = self.game.take_seat_completions();
        for (seat, &ai) in self.ai.iter().enumerate() {
            if ai {
                continue;
            }
            let completed: Vec<_> = done
                .iter()
                .filter(|(t, _, _)| *t == seat)
                .map(|(_, seq, r)| (*seq, r.err().map(explanation)))
                .collect();
            self.streams[seat].advance(&self.views[seat].field, &facts, &completed);
        }
        receipts
    }

    pub(super) fn restore(&mut self, until: i32, log: Vec<Batch>) -> Result<()> {
        let end = u64::try_from(until).map_err(|_| fail("无效的比赛检查点"))?;
        self.validate_log(end, &log)?;
        self.advance_to(end, &log);
        if self.game.tick() != end {
            return Err(fail("检查点超过终局"));
        }
        Ok(())
    }

    // Called once when opening a checkpoint, before binary search or seat lookup.
    pub(super) fn validate_log(&self, end: u64, log: &[Batch]) -> Result<()> {
        if end > self.game.rules().end {
            return Err(fail("无效的比赛检查点"));
        }
        let mut previous = 0;
        for batch in log {
            if batch.tick <= previous
                || batch.tick > end
                || batch.inputs.iter().any(|i| i.seat >= self.ai.len())
            {
                return Err(fail("无效的比赛检查点"));
            }
            previous = batch.tick;
        }
        Ok(())
    }

    // Use saved bot commands as-is. Only the live host calls decisions().
    pub(super) fn advance_to(&mut self, until: u64, log: &[Batch]) {
        let next = log.partition_point(|b| b.tick <= self.game.tick());
        let mut batches = log[next..].iter().peekable();
        while self.game.tick() < until && self.game.result().is_none() {
            let inputs = batches
                .next_if(|b| b.tick == self.game.tick() + 1)
                .map_or(&[][..], |b| b.inputs.as_slice());
            self.step(inputs);
        }
    }
}
