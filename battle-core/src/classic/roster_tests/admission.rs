use super::*;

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
    while !game.players[0].view().hand.contains(&"kayle") {
        game.players[0].rotate(0, 0)
    }
    let hand = game.players[0].view();
    let slot = hand.hand.iter().position(|k| *k == "kayle").unwrap();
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
        let before = g.players[0].view();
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
