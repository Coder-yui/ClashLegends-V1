use super::*;

#[test]
fn redemption_selects_allies_at_impact_and_converts_only_actual_overflow() {
    let pos = Point::new(360., 740.);
    let mut g = game("heal", 0);
    let mut dummy = UnitDef::super_minion();
    dummy.speed = 0.;
    dummy.action = crate::Action::Idle;
    let away = Point::new(570., 740.);
    let mut spawn = |team, point, hp| {
        let id = g.battle.spawn(team, point, dummy.clone()).unwrap();
        g.battle.actors.get_mut(&id).unwrap().hp = hp;
        id
    };
    let leaving = spawn(Team::Blue, pos, 620);
    let entering = spawn(Team::Blue, away, 620);
    let full = spawn(Team::Blue, pos, 720);
    let injured = spawn(Team::Blue, pos, 120);
    let enemy = spawn(Team::Red, Point::new(360., 440.), 120);
    let blocked = spawn(Team::Blue, pos, 620);
    g.battle.actors.get_mut(&blocked).unwrap().grievous_wounds = true;
    play_mode(&mut g, "heal", pos, true).unwrap();
    assert_eq!(g.players[0].gold, 7);
    for _ in 0..49 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&injured].hp, 120);
    assert_eq!(g.battle.actors[&full].shields.total(), 0);
    g.battle.actors.get_mut(&leaving).unwrap().pos = away;
    g.battle.actors.get_mut(&entering).unwrap().pos = pos;
    g.battle.actors.get_mut(&enemy).unwrap().pos = pos;
    g.step(&[]);
    for (id, hp, shield) in [
        (leaving, 620, 0),
        (entering, 720, 200),
        (full, 720, 300),
        (injured, 420, 0),
        (enemy, 120, 0),
        (blocked, 620, 0),
    ] {
        let actor = &g.battle.actors[&id];
        assert_eq!((actor.hp, actor.shields.total()), (hp, shield));
        assert_eq!(
            actor.card_state.status.heal_pulse_start == Some(g.battle.tick),
            id == entering || id == injured
        );
    }
    let hit_targets: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ActionPhase {
                phase: "spell:hit",
                source,
                target,
                ..
            } if source.kind == "heal" => target,
            _ => None,
        })
        .collect();
    assert_eq!(hit_targets, [entering, full, injured]);
    for _ in 0..59 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&full].shields.total(), 300);
    g.step(&[]);
    assert_eq!(g.battle.actors[&full].shields.total(), 0);
}
#[test]
fn redemption_plays_the_ground_impact_on_an_empty_cast() {
    let mut g = game("heal", 0);
    let point = Point::new(380., 740.);
    play_mode(&mut g, "heal", point, true).unwrap();
    for _ in 0..50 {
        g.step(&[]);
    }
    let phases: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ActionPhase {
                phase,
                source,
                position,
                target,
            } if source.kind == "heal" => Some((phase, position, target)),
            _ => None,
        })
        .collect();
    assert_eq!(phases, [("spell:impact", point, None)]);
}
#[test]
fn lightning_strikes_distinct_targets_on_fixed_ticks() {
    let mut g = game("lightning", 0);
    let pos = Point::new(350., 900.);
    let mut ids = vec![];
    for dx in [-50., 0., 50.] {
        let mut d = UnitDef::super_minion();
        d.speed = 0.;
        d.hp = 2000;
        ids.push(
            g.battle
                .spawn(Team::Red, pos + Point::new(dx, 0.), d)
                .unwrap(),
        );
    }
    play_mode(&mut g, "lightning", pos, true).unwrap();
    for _ in 0..40 {
        g.step(&[]);
    }
    let strikes: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::Damage {
                source,
                target,
                requested,
                ..
            } if source == 5 => Some((e.tick, target, requested)),
            _ => None,
        })
        .collect();
    assert_eq!(
        strikes,
        vec![(1, ids[0], 460), (21, ids[1], 552), (41, ids[2], 662)]
    );
}

#[test]
fn ekko_repeat_hit_replaces_wave_haste_without_inheriting_its_visual() {
    let mut g = game("tidal_wave", 0);
    let pos = Point::new(340., 860.);
    let id = g
        .battle
        .spawn(Team::Blue, pos, units::unit("ekko"))
        .unwrap();
    play_mode(&mut g, "tidal_wave", pos, true).unwrap();
    for _ in 0..20 {
        if g.battle.actors[&id].move_haste.is_some() {
            break;
        }
        g.step(&[]);
    }
    let now = g.battle.tick;
    let ekko = &g.battle.actors[&id];
    let (start, end) = ekko.visual_state(now).tidal_haste.unwrap();
    assert_eq!(end - start, 40);
    assert_eq!(ekko.move_haste.unwrap().rate, 1300);
    assert_eq!(ekko.visual_state(end).tidal_haste, None);
    let target = g
        .battle
        .spawn(
            Team::Red,
            pos + Point::new(15., 0.),
            UnitDef::super_minion(),
        )
        .unwrap();
    let hit = Attack {
        rules: Some(&roster::rules()["ekko"]),
        ..Default::default()
    };
    for _ in 0..3 {
        g.battle.landed_resource(id, target, hit);
    }
    let ekko = &g.battle.actors[&id];
    assert_eq!(ekko.move_haste.unwrap().rate, 1800);
    assert_eq!(ekko.visual_state(now).tidal_haste, None);
}

#[test]
fn mirror_repeats_the_paid_kayle_form_even_with_a_different_balance() {
    let mut g = game("kayle", 0);
    let p = Point::new(340., 820.);
    play(&mut g, "kayle", p).unwrap();
    assert_eq!(g.players[0].gold, 4);
    assert_eq!(
        g.battle.actors[&g.players[0].active[0].unwrap().caster]
            .def
            .key,
        "kayle_ranged"
    );
    let mirror = *battle_cards().iter().find(|c| c.key == "mirror").unwrap();
    g.players[0].deck[1] = mirror;
    assert_eq!(play(&mut g, "mirror", p), Err(MatchError::Gold));
    let hand = g.hand_view(0);
    let slot = hand.hand.iter().position(|&key| key == "mirror").unwrap();
    assert_eq!(
        (hand.forms[slot], hand.costs[slot]),
        (Some("kayle_ranged"), 6)
    );
    assert!(g
        .battle
        .effect_paths
        .iter()
        .all(|path| path.kind != "mirror"));
    g.players[0].gold = 6;
    play(&mut g, "mirror", p).unwrap();
    for viewer in [Team::Blue, Team::Red] {
        let field = g.battle.snapshot_for(viewer);
        let mut mirrors = field
            .effect_paths
            .iter()
            .filter(|path| path.kind == "mirror");
        let cast = mirrors.next().unwrap();
        assert_eq!(cast.team, Team::Blue);
        assert_eq!(cast.path, vec![p]);
        assert_eq!(
            (cast.start, cast.impact, cast.end),
            (g.tick(), g.tick() + 10, g.tick() + 10)
        );
        assert!(mirrors.next().is_none());
    }
    for _ in 0..deployment::mirror_charge_ticks() {
        assert!(g.players[0].active[1].is_none());
        g.step(&[]);
    }
    assert_eq!(
        g.battle.actors[&g.players[0].active[1].unwrap().caster]
            .def
            .key,
        "kayle_ranged"
    );
}
