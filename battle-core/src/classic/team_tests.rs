use super::*;
use crate::vitals::Change;

fn doubles(first: &'static str) -> ClassicMatch {
    let mut deck = representative_deck();
    if let Some(slot) = deck.iter().position(|c| c.key == first) {
        deck.swap(0, slot);
    }
    deck[0] = *battle_cards().iter().find(|c| c.key == first).unwrap();
    ClassicMatch::with_seats(
        901,
        &[deck; 4],
        MatchMap::rift(),
        modes().iter().find(|m| m.id == "2v2").unwrap(),
    )
    .unwrap()
}

fn deploy(game: &mut ClassicMatch, seat: usize, key: &str, point: Point) {
    let p = &mut game.players[seat];
    for _ in 0..5 {
        if p.view(&game.battle, seat).hand.contains(&key) {
            break;
        }
        p.rotate(0, 0);
    }
    let view = p.view(&game.battle, seat);
    let command = Input {
        team: seat_team(seat),
        sequence: view.acknowledged + 1,
        intent: Intent::Play {
            enhanced: false,
            slot: view.hand.iter().position(|&card| card == key).unwrap() as u8,
            version: view.version,
            point,
        },
    };
    let tick = game.tick();
    assert_eq!(
        game.step_seats([(seat, tick, command)]),
        [Ok(tick + COMMAND_DELAY)]
    );
    while game.tick() < tick + COMMAND_DELAY {
        game.step(&[]);
    }
    assert_eq!(
        game.take_seat_completions(),
        [(seat, command.sequence, Ok(()))]
    );
}

fn gold(game: &ClassicMatch) -> Vec<u8> {
    game.players.iter().map(|p| p.gold).collect()
}

#[test]
fn a_second_seats_kayn_unlock_follows_the_owner_into_the_queue() {
    for seat in [2, 3] {
        let mut game = doubles("kayn");
        let team = seat_team(seat);
        let (home, far) = if seat == 2 {
            (860., 440.)
        } else {
            (440., 860.)
        };
        deploy(&mut game, seat, "kayn", Point::new(220., home));
        let caster = game.players[seat].active[0].unwrap().caster;
        let target = game
            .battle
            .spawn(team.enemy(), Point::new(220., far), units::unit("sion"))
            .unwrap();
        let hit = Attack {
            rules: Some(&roster::rules()["kayn"]),
            ..Default::default()
        };
        for _ in 0..6 {
            game.battle
                .commit(vec![Change::attack(caster, target, 80, hit)]);
        }
        let unlocked = KaynGrowth {
            melee: 6,
            ranged: 0,
            unlocked: Some(("kayn_slayer", game.tick())),
        };
        assert_eq!(game.view_for(seat).own.kayn_growth, Some(unlocked));
        assert_eq!(game.battle.actors[&caster].def.key, "kayn");
        for other in (0..4).filter(|&i| i != seat) {
            assert_eq!(
                game.view_for(other).own.kayn_growth,
                Some(KaynGrowth::default())
            );
            assert_eq!(
                game.battle.deployment_terms("kayn", other, 10, 4),
                ("kayn", 4)
            );
        }
        game.battle.actors.get_mut(&caster).unwrap().hp = 0;
        game.battle.remove_dead();
        for _ in 0..3 {
            game.players[seat].rotate(0, 0);
        }
        let next = game.view_for(seat).own;
        assert_eq!(next.kayn_growth, Some(unlocked));
        assert_eq!(
            (next.next, next.next_form, next.next_cost),
            ("kayn", Some("kayn_slayer"), 4)
        );
        game.players[seat].rotate(0, 0);
        let hand = game.view_for(seat).own;
        assert_eq!(
            (hand.hand[0], hand.forms[0], hand.costs[0]),
            ("kayn", Some("kayn_slayer"), 4)
        );
    }
}

#[test]
fn teammates_have_independent_commands_skills_and_ward_income() {
    let mut game = doubles("gold_ward");
    game.players[2].gold = 10;
    let ally_hand = game.hand_view(0);
    deploy(&mut game, 2, "gold_ward", Point::new(220., 860.));
    assert_eq!(game.hand_view(0), ally_hand);
    let ward = game.players[2].active[0].unwrap().caster;
    let ready = game.battle.actors[&ward].ready_tick;
    game.battle.tick = ready + 100;
    game.players.iter_mut().for_each(|p| p.gold = 0);
    game.collect_income();
    assert_eq!(gold(&game), [0, 0, 1, 0]);
    let invalid = Input {
        team: Team::Blue,
        sequence: 1,
        intent: Intent::Activate {
            slot: 0,
            aim: Aim::Instant,
        },
    };
    assert_eq!(
        game.schedule_for(0, game.tick(), invalid),
        Err(MatchError::NoAbility)
    );
    assert_eq!(
        game.schedule_for(3, game.tick(), invalid),
        Err(MatchError::Slot)
    );
    game.battle.actors.get_mut(&ward).unwrap().hp = 0;
    game.battle.remove_dead();
    game.spell_deaths();
    assert_eq!(gold(&game), [0, 0, 3, 0]);
}

#[test]
fn crab_bounty_tracks_spells_delayed_summons_and_shared_defenses() {
    let mut game = doubles("zap");
    let point = Point::new(420., 460.);
    let crab = |g: &mut ClassicMatch| {
        let id = g
            .battle
            .spawn_near(Team::Red, point, units::unit("void_scuttle_crab"))
            .unwrap();
        g.battle.actors.get_mut(&id).unwrap().hp = 1;
        id
    };
    let id = crab(&mut game);
    deploy(&mut game, 2, "zap", point);
    for _ in 0..10 {
        game.step(&[]);
    }
    assert!(!game.battle.actors.contains_key(&id));
    let cost = battle_cards().iter().find(|c| c.key == "zap").unwrap().cost;
    assert_eq!(gold(&game), [5, 5, 5 - cost + 2, 5]);
    let stats = serde_json::json!(game.stats());
    assert_eq!(stats["seats"][2]["cards"][0]["damage"], 1);
    assert_eq!(stats["seats"][2]["cards"][0]["gold"], cost);
    assert_eq!(stats["seats"][0]["cards"], serde_json::json!([]));
    assert_eq!(stats["teams"][0]["damage"], 1);

    let parent = game
        .battle
        .spawn_near(Team::Blue, Point::new(220., 800.), units::unit("lulu"))
        .unwrap();
    game.battle.owners.insert(parent, 2);
    game.battle.actors.remove(&parent);
    let child = game
        .battle
        .spawn_near(
            Team::Blue,
            Point::new(220., 800.),
            units::unit("pix_single"),
        )
        .unwrap();
    game.battle.summoned(parent, child);
    for (source, expected) in [(child, [0, 0, 2, 0]), (game.towers[0][0], [1, 0, 1, 0])] {
        let id = crab(&mut game);
        game.players.iter_mut().for_each(|p| p.gold = 0);
        game.battle
            .commit(vec![Change::delivered(source, id, -100)]);
        game.spell_deaths();
        assert_eq!(gold(&game), expected);
    }
}

#[test]
fn ward_notices_use_the_owners_actual_gain_after_the_wallet_cap() {
    let mut game = doubles("gold_ward");
    game.players[2].gold = 10;
    deploy(&mut game, 2, "gold_ward", Point::new(220., 860.));
    let id = game.players[2].active[0].unwrap().caster;
    let ready = game.battle.actors[&id].ready_tick;
    let payouts = |game: &mut ClassicMatch| {
        game.drain_events()
            .filter_map(|event| match event.fact {
                crate::Fact::GoldReward { source, amount, .. } if source.owner == id => {
                    Some(amount)
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    game.players[2].gold = 10;
    game.battle.tick = ready + 100;
    game.collect_income();
    assert!(payouts(&mut game).is_empty());
    game.players[2].gold = 8;
    game.battle.tick += 100;
    game.collect_income();
    assert_eq!(game.players[2].gold, 9);
    assert_eq!(payouts(&mut game), [1]);
    game.battle.actors.get_mut(&id).unwrap().hp = 0;
    game.battle.remove_dead();
    game.spell_deaths();
    assert_eq!(game.players[2].gold, 10);
    assert_eq!(payouts(&mut game), [1]);
}
