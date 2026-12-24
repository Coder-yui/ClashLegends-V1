//! Decode production rules at spawn or form change. A producer retains at most one overdue batch.
use super::{rules, stat, Birth};
use crate::control_rules::{Blockers, DeferredTrigger};
use crate::time::ceil_ticks;
use serde_json::Value;

#[derive(Clone, Copy, Debug)]
pub(super) enum Side {
    MapSide,
    Bilateral,
    Below,
    Center,
    Ring,
}
impl Side {
    pub(super) fn from_rule(side: &str) -> Self {
        match side {
            "map_side" => Self::MapSide,
            "bilateral" => Self::Bilateral,
            "below" => Self::Below,
            "center" => Self::Center,
            _ => Self::Ring,
        }
    }
}
#[derive(Debug, Clone)]
pub(super) struct Period {
    initial: u64,
    interval: u64,
    pub(super) trigger: DeferredTrigger,
}
impl Period {
    // The authoritative deadline moves on payment, including any delay from
    // control. Keep the bar full while overdue and on the payment frame.
    pub(super) fn progress(&self, now: u64, ready: u64) -> (f64, f64) {
        let due = self.trigger.due.unwrap_or(ready + self.initial);
        let elapsed = self.interval.saturating_sub(due.saturating_sub(now));
        let value = if now > ready && elapsed == 0 {
            self.interval
        } else {
            elapsed
        };
        (value as f64, self.interval as f64)
    }

    pub(super) fn take_due(&mut self, now: u64, ready: u64, active: Blockers) -> bool {
        self.trigger.request(ready + self.initial);
        if !self.trigger.ready(now, active) {
            return false;
        }
        self.trigger.complete(Some(now + self.interval));
        true
    }
}
#[derive(Clone, Debug)]
pub(super) struct Member {
    pub(super) key: &'static str,
    pub(super) radius: f64,
    pub(super) deploy: u32,
}
#[derive(Clone, Debug)]
pub(super) struct Summoner {
    pub(super) clock: Period,
    pub(super) waves: Vec<Vec<Member>>,
    pub(super) wave: usize,
    pub(super) side: Side,
    pub(super) distance: f64,
    pub(super) stagger: u64,
    pub(super) flight: u64,
    pub(super) waiting: Vec<Birth>,
}
#[derive(Clone, Debug)]
pub(crate) struct Production {
    pub(super) summons: Option<Summoner>,
    pub(super) income: Option<(Period, u8)>,
    pub(super) basic: Option<(Period, crate::SpawnBatch)>,
}
impl Production {
    pub fn from_def(def: &crate::UnitDef) -> Option<Box<Self>> {
        let basic = def.lifecycle.production.map(|(interval, batch)| {
            (
                Period {
                    initial: 0,
                    interval: u64::from(interval),
                    trigger: DeferredTrigger::new(
                        def.rules,
                        "basic_production",
                        Blockers::PRODUCTION,
                    ),
                },
                batch,
            )
        });
        if basic.is_none() && def.rules.is_none() {
            return None;
        }
        let s = def.rules.unwrap_or(&Value::Null);
        let duration = |key| u64::from(ceil_ticks(stat(s, key, 0.)));
        let income = s["elixir_interval"].as_f64().map(|seconds| {
            let interval = u64::from(ceil_ticks(seconds));
            (
                Period {
                    initial: interval,
                    interval,
                    trigger: DeferredTrigger::new(def.rules, "income", Blockers::PRODUCTION),
                },
                stat(s, "elixir_amount", 0.) as u8,
            )
        });
        let summons = s["spawn_interval"].as_f64().map(|seconds| {
            let members = |v: &'static Value| {
                let key = v["spawn_id"].as_str().expect("validated spawn member");
                let child = &rules()[key];
                std::iter::repeat_n(
                    Member {
                        key,
                        radius: stat(child, "radius", 14.),
                        deploy: ceil_ticks(stat(
                            s,
                            "spawn_deploy_time",
                            stat(child, "deploy_time", 1.),
                        )),
                    },
                    stat(v, "spawn_count", 1.) as usize,
                )
            };
            let waves = match s["spawn_waves"].as_array() {
                Some(waves) => waves
                    .iter()
                    .map(|w| w.as_array().unwrap().iter().flat_map(members).collect())
                    .collect(),
                None => vec![members(s).collect()],
            };
            Summoner {
                clock: Period {
                    initial: duration("spawn_initial_delay"),
                    interval: u64::from(ceil_ticks(seconds)),
                    trigger: DeferredTrigger::new(def.rules, "summon", Blockers::PRODUCTION),
                },
                waves,
                wave: 0,
                side: Side::from_rule(s["spawn_side"].as_str().unwrap_or("center")),
                distance: stat(s, "spawn_distance", 0.),
                stagger: duration("spawn_sequence_interval"),
                flight: duration("spawn_flight_duration"),
                waiting: Vec::new(),
            }
        });
        (basic.is_some() || summons.is_some() || income.is_some()).then(|| {
            Box::new(Self {
                summons,
                income,
                basic,
            })
        })
    }
}
