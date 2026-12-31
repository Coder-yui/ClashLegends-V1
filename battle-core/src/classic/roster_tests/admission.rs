use super::*;

#[test]
fn wild_growth_refunds_only_an_empty_impact_to_its_original_slot() {
    for (replace, freeze, new_target) in [
        (false, false, false),
        (true, false, false),
        (false, true, false),
        (false, false, true),
    ] {
        let mut g = game("lulu", 0);
        let pos = Point::new(360., 980.);
        play(&mut g, "lulu", pos).unwrap();
        let original = g.players[0].active[0].unwrap();
        let id = original.caster;
        let source = g.battle.actors.get_mut(&id).unwrap();
        source.ready_tick = 0;
        source.production = None;
        source.next_skill = 1;
        source.apply_permanent_growth(&roster::rules()["lulu"]["active_skills"][0]);
        let gold = g.players[0].gold;
        let stats = g.stats();
        cast(&mut g).unwrap();
        assert_eq!(g.players[0].gold, gold - 2);
        assert_eq!(g.players[0].active[0].unwrap().uses, original.uses - 1);
        let due = g.battle.actors[&id].card_state.cast.impact_tick;
        if freeze {
            g.battle.control(id, Control::Freeze, 12).unwrap();
        }
        if replace {
            // A later copy occupies this slot outside growth range.
            let next = g
                .battle
                .spawn(Team::Blue, Point::new(360., 740.), units::unit("lulu"))
                .unwrap();
            g.players[0].active[0] = Some(Active {
                caster: next,
                uses: 1,
            });
        }
        let after_cast = g.players[0].active[0];
        while g.tick() + 1 < due {
            g.step(&[]);
        }
        if new_target {
            g.battle
                .spawn(Team::Blue, pos + Point::new(80., 0.), target_dummy(200))
                .unwrap();
        }
        assert_eq!(g.players[0].gold, gold - 2);
        g.step(&[]);
        let source = &g.battle.actors[&id];
        if freeze || new_target {
            assert_eq!(g.players[0].gold, gold - 2);
            assert_eq!(g.players[0].active[0], after_cast);
            assert!(source.next_skill > due);
        } else {
            assert_eq!(g.players[0].gold, gold);
            assert_eq!(
                g.players[0].active[0],
                if replace { after_cast } else { Some(original) }
            );
            assert_eq!(source.next_skill, 1);
            assert_eq!(source.card_state.cast.uses, 0);
            assert_eq!(source.card_state.cast.end, due);
            assert_eq!(g.stats(), stats);
            g.step(&[]);
            assert_eq!(g.players[0].gold, gold);
            if !replace {
                cast(&mut g).unwrap();
            }
        }
    }
}

#[test]
fn pantheon_cost_and_both_deployment_hits_survive_replay() {
    for gold in [4, 5] {
        let mut g = game("pantheon", 0);
        g.players[0].gold = gold;
        // An 80-unit separation clears the tower (50 + 22) but the spear
        // catches its base (50 + 36). No laboratory-only targets in the log.
        let tower = g.towers[Team::Red.index()][0];
        let hp = g.battle.actors[&tower].hp;
        let hand = g.hand_view(0);
        let slot = hand.hand.iter().position(|k| *k == "pantheon").unwrap();
        assert_eq!(hand.costs[slot], 5);
        let input = Input {
            team: Team::Blue,
            sequence: 1,
            intent: Intent::Play {
                slot: slot as u8,
                version: hand.version,
                point: g.battle.actors[&tower].pos + Point::new(0., 80.),
                enhanced: false,
            },
        };
        if gold == 4 {
            assert_eq!(g.schedule(0, input), Err(MatchError::Gold));
            assert_eq!(g.players[0].gold, 4);
            assert_eq!(g.players[0].version, hand.version);
        } else {
            let deck = g.players[0].deck;
            let mut record = replay::Record::new(&g, replay::CONTENT_VERSION).unwrap();
            assert_eq!(record.step(&mut g, &[input]).unwrap(), [Ok(10)]);
            assert_eq!(g.players[0].gold, 0);
            for (tick, damage) in [(29, 0), (30, 120), (54, 220)] {
                while g.tick() < tick {
                    record.step(&mut g, &[]).unwrap();
                }
                assert_eq!(g.battle.actors[&tower].hp, hp - damage);
                let rebuilt = record
                    .replay([deck, deck], replay::CONTENT_VERSION)
                    .unwrap();
                for viewer in [Team::Blue, Team::Red] {
                    assert_eq!(rebuilt.view(viewer), g.view(viewer));
                }
            }
        }
    }
}

#[test]
fn mixed_formation_costs_once_and_only_transfers_to_its_survivors() {
    let mut g = game("heavy_minion_squad", 0);
    let point = Point::new(260., 820.);
    play(&mut g, "heavy_minion_squad", point).unwrap();
    let ids = g.players[0].groups[0].clone();
    assert_eq!(ids.len(), 2);
    assert_eq!(g.battle.actors[&ids[0]].def.key, "super_minion");
    assert_eq!(g.battle.actors[&ids[1]].def.key, "siege_minion");
    assert_eq!(
        g.battle.actors[&ids[1]].pos - g.battle.actors[&ids[0]].pos,
        Point::new(0., 100.)
    );
    assert_eq!(cast(&mut g), Err(MatchError::Rule(Error::Controlled)));
    for _ in 0..20 {
        g.step(&[]);
    }
    let gold = g.players[0].gold;
    let formation = *battle_cards()
        .iter()
        .find(|c| c.key == "heavy_minion_squad")
        .unwrap();
    assert_eq!(formation.caster_price(&g.battle.actors[&ids[1]]), 2);
    cast(&mut g).unwrap();
    assert_eq!(g.players[0].gold, gold - 2);
    assert_eq!(g.battle.actors[&ids[0]].rates(), (1350, 1000, 1350));
    assert_eq!(g.battle.actors[&ids[0]].shields.total(), 140);
    assert_eq!(g.battle.actors[&ids[1]].rates(), (1000, 1000, 1500));
    g.battle.actors.remove(&ids[0]);
    g.step(&[]);
    assert_eq!(
        g.players[0].active[0],
        Some(Active {
            caster: ids[1],
            uses: 0
        })
    );
    g.battle.actors.remove(&ids[1]);
    g.step(&[]);
    assert_eq!(g.players[0].active[0], None);
}

#[test]
fn scheduled_deploy_binds_price_and_form_before_the_tenth_tick() {
    let mut game = game("kayle", 0);
    while !game.hand_view(0).hand.contains(&"kayle") {
        game.players[0].rotate(0, 0)
    }
    let hand = game.hand_view(0);
    let slot = hand.hand.iter().position(|k| *k == "kayle").unwrap();
    assert_eq!(
        (hand.forms[slot], hand.costs[slot]),
        (Some("kayle_ranged"), 6)
    );
    game.players[0].gold = 5;
    let cheaper = game.hand_view(0);
    assert_eq!(
        (cheaper.forms[slot], cheaper.costs[slot]),
        (Some("kayle"), 3)
    );
    game.players[0].gold = 10;
    let input = Input {
        team: Team::Blue,
        sequence: 1,
        intent: Intent::Play {
            enhanced: false,
            slot: slot as u8,
            version: hand.version,
            point: Point::new(220., 820.),
        },
    };
    assert_eq!(game.schedule(3, input), Err(MatchError::Timing));
    assert_eq!(game.schedule(0, input), Ok(10));
    assert_eq!(game.schedule(0, input), Err(MatchError::Sequence));
    assert_eq!(game.players[0].gold, 10 - hand.costs[slot]);
    assert_eq!(game.players[0].version, hand.version + 1);
    for _ in 1..10 {
        game.step(&[]);
    }
    assert!(game
        .battle
        .actors
        .values()
        .all(|a| a.def.key != "kayle_ranged"));
    game.step(&[]);
    assert!(game
        .battle
        .actors
        .values()
        .any(|a| a.def.key == "kayle_ranged"));
    assert_eq!(game.take_completions(), vec![(Team::Blue, 1, Ok(()))]);
    assert_eq!(game.schedule(0, input), Err(MatchError::Timing));
}
#[test]
fn queued_skill_cancels_on_control_and_refunds_only_a_living_owner() {
    for killed in [false, true] {
        let mut g = game("scuttle_crab", 0);
        play(&mut g, "scuttle_crab", Point::new(260., 820.)).unwrap();
        for _ in 0..24 {
            g.step(&[]);
        }
        let before = g.hand_view(0);
        let active = before.active[0].unwrap();
        let input = Input {
            team: Team::Blue,
            sequence: before.acknowledged + 1,
            intent: Intent::Activate {
                slot: 0,
                aim: Aim::Instant,
            },
        };
        let due = g.schedule(g.tick(), input).unwrap();
        let charged = g.players[0].gold;
        assert!(charged < before.gold);
        if killed {
            g.battle.actors.remove(&active.caster);
        } else {
            g.battle
                .control(active.caster, Control::Freeze, 30)
                .unwrap();
        }
        while g.tick() < due {
            g.step(&[]);
        }
        let completion = g.take_completions();
        assert_eq!(completion.len(), 1);
        assert!(completion[0].2.is_err());
        assert_eq!(
            g.players[0].gold,
            if killed { charged } else { before.gold }
        );
    }
}

#[test]
fn twisted_fate_can_play_on_both_banks_and_bridges_but_not_in_the_water() {
    let key = "twisted_fate";
    for (x, y) in [(300., 420.), (300., 860.), (100., 620.), (580., 660.)] {
        let mut g = game(key, 0);
        play(&mut g, key, Point::new(x, y)).unwrap();
        let a = g.battle.actors.values().find(|a| a.def.key == key).unwrap();
        assert_eq!(
            (a.deploy_start - g.tick(), a.ready_tick - a.deploy_start),
            (26, 9)
        );
    }
    for x in [60., 300., 660.] {
        let mut g = game(key, 0);
        assert_eq!(
            play(&mut g, key, Point::new(x, 620.)),
            Err(MatchError::Placement),
            "x={x}"
        );
        assert_eq!(g.players[0].gold, 10);
    }
}
