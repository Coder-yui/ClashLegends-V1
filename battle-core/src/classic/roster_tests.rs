//! Shared fixtures for classic rules, roster coverage and individual mechanics.
use super::*;
use crate::Fact;

fn game(key: &'static str, choice: usize) -> ClassicMatch {
    let mut deck = representative_deck();
    let carried = *battle_cards()
        .iter()
        .filter(|c| c.key == key)
        .nth(choice)
        .unwrap();
    if let Some(i) = deck.iter().position(|c| c.key == key) {
        deck.swap(0, i);
    }
    deck[0] = carried;
    let choices = deck.map(|c| {
        let live = battle_cards()
            .iter()
            .find(|c2| c2.key == c.key && (c.skill_key.is_none() || c2.skill_key == c.skill_key))
            .unwrap();
        (c.key, live.skill_key)
    });
    let deck = resolve_deck(choices, battle_cards()).unwrap();
    let mut g = ClassicMatch::new(0, [deck, deck]).unwrap();
    g.players[0].gold = 10;
    g
}
fn play(g: &mut ClassicMatch, key: &str, point: Point) -> Result<(), MatchError> {
    play_mode(g, key, point, false)
}
fn play_mode(
    g: &mut ClassicMatch,
    key: &str,
    point: Point,
    enhanced: bool,
) -> Result<(), MatchError> {
    for _ in 0..5 {
        let view = g.hand_view(0);
        if let Some(slot) = view.hand.iter().position(|&c| c == key) {
            return g.step_immediate(&[Input {
                team: Team::Blue,
                sequence: view.acknowledged + 1,
                intent: Intent::Play {
                    enhanced,
                    slot: slot as u8,
                    version: view.version,
                    point,
                },
            }])[0];
        }
        g.players[0].rotate(0, 0);
    }
    panic!("absent card {key}")
}
fn cast(g: &mut ClassicMatch) -> Result<(), MatchError> {
    let sequence = g.players[0].ack + 1;
    g.step_immediate(&[Input {
        team: Team::Blue,
        sequence,
        intent: Intent::Activate {
            slot: 0,
            aim: Aim::Instant,
        },
    }])[0]
}

fn practice_field() -> Battle {
    Battle::new(crate::Arena {
        width: 1000.,
        height: 1000.,
        land_obstacles: Vec::new(),
        ground_obstacles: Vec::new(),
    })
    .unwrap()
}
fn target_dummy(hp: i32) -> UnitDef {
    let mut d = UnitDef::melee();
    d.hp = hp;
    d.action = crate::Action::Idle;
    d.speed = 0.;
    d
}

mod admission;
mod air;
mod attack_intervals;
mod attack_segments;
mod attack_targeting;
mod buildings;
mod configuration;
mod control_rules;
mod coverage;
mod crossings;
mod dash_clocks;
mod effect_lifetime;
mod gnar;
mod jack_in_the_box;
mod movement_intent;
mod powder_keg;
mod production;
mod projectile_targets;
mod queen_nest;
mod reksai;
mod shared_rules;
mod spell_outcomes;
mod spell_selection;
mod standard;
mod stats;
mod structures;
mod unit_skills;
mod world_ender;
