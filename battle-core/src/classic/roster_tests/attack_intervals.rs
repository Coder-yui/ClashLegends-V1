use super::*;

#[test]
fn first_swing_checks_both_radii_and_the_current_forms_air_permission() {
    use crate::Layer;
    // Keep the expected reach independent of the target selector. A formation
    // contributes its individual members, not a single enclosing radius.
    for (kind, alternate, range, air) in [
        ("princess_tower", false, 240., true),
        ("sun_disc", false, 400., true),
        ("jack_in_the_box", false, 160., true),
        ("aatrox", false, 64., false),
        ("aatrox", true, 64., true),
        ("jayce", false, 180., true),
        ("jayce", true, 32., false),
        ("melee_minion", false, 32., false),
        ("ranged_minion", false, 150., true),
        ("siege_minion", false, 170., true),
        ("super_minion", false, 32., false),
        ("tibbers", false, 32., false),
        ("voidfish", false, 32., true),
        ("voidfish_ranged", false, 140., true),
        ("voidfish_ranged_army", false, 140., true),
        ("voidfish_ranged_single", false, 140., true),
        ("pantheon", false, 40., false),
    ] {
        let def = match kind {
            "princess_tower" => UnitDef::tower(),
            _ if alternate => {
                units::from_stats(kind, &roster::rules()[kind]["transformed_stats"], true)
            }
            _ => units::unit(kind),
        };
        for team in [Team::Blue, Team::Red] {
            for layer in [Layer::Ground, Layer::Air] {
                for (radius, delta) in [(12., -0.01), (18., 0.), (30., 0.), (18., 0.01)] {
                    let mut field = practice_field();
                    field.classic_attack_nodes = true;
                    let p = Point::new(500., if team == Team::Blue { 600. } else { 400. });
                    let source = field.spawn(team, p, def.clone()).unwrap();
                    let mut enemy = target_dummy(5000);
                    enemy.layer = layer;
                    enemy.radius = radius;
                    let d = def.radius + range + radius + delta;
                    let pos = p + Point::new(0., if team == Team::Blue { -d } else { d });
                    let target = field.spawn(team.enemy(), pos, enemy).unwrap();
                    field.step(&[]);
                    let expected = delta <= 0. && (layer == Layer::Ground || air);
                    let started = field.drain_events().any(|e| {
                        matches!(e.fact, Fact::AttackStarted(a, b) if a == source && b == target)
                    });
                    assert_eq!(
                        started, expected,
                        "{kind}/{alternate} {team:?} {layer:?} {d}"
                    );
                    if expected {
                        assert_eq!(field.actors[&source].pos, p);
                    }
                }
            }
        }
    }
}

#[test]
fn combat_clock_tracks_resolved_contacts_and_successful_control() {
    use crate::vitals::Change;
    let mut field = practice_field();
    let source = field
        .spawn(Team::Blue, Point::new(300., 300.), UnitDef::melee())
        .unwrap();
    let target = field
        .spawn(Team::Red, Point::new(330., 300.), target_dummy(5000))
        .unwrap();
    field.step(&[]);
    assert!(field.actors[&source].attack.is_some());
    let clock = |b: &Battle, id| b.actors[&id].last_combat_tick;
    assert_eq!(clock(&field, source), None, "windup is not contact");
    let victim = field.actors.get_mut(&target).unwrap();
    victim.effect_shield_until = 100;
    victim.shields.add(100, 100);
    field.commit(vec![Change::new(source, target, -20)]);
    assert_eq!((clock(&field, source), clock(&field, target)), (None, None));
    field.commit(vec![Change::new(source, target, -20)]);
    let hit = Some(field.tick);
    assert_eq!((clock(&field, source), clock(&field, target)), (hit, hit));
    assert_eq!(field.actors[&target].hp, 5000);
    field.step(&[]);
    field.commit(vec![Change::new(source, target, 10)]);
    assert!(field.control(target, Control::Root, 0).is_err());
    assert_eq!(clock(&field, target), hit);
    field
        .control_from(target, Control::Root, source, 30)
        .unwrap();
    let rooted = Some(field.tick);
    field.step(&[]);
    assert_eq!(
        (clock(&field, source), clock(&field, target)),
        (hit, rooted)
    );
    field
        .control_from(target, Control::Root, source, 30)
        .unwrap();
    assert_eq!(clock(&field, target), Some(field.tick));
}

#[test]
fn walking_preserves_attack_intervals_except_on_configured_swings() {
    // Ticks from one release to the next, including the time spent chasing.
    for (key, swing, chase_ticks, expected) in [
        ("darius", 1, 1, 24),
        ("darius", 1, 25, 30), // The interval elapsed while walking. Only windup remains.
        ("ashe", 1, 1, 20),
        ("sett", 1, 1, 12),
        ("sett", 2, 0, 28),
        ("sett", 2, 1, 4), // One chase tick, then the three-tick left punch.
        ("graves", 1, 1, 2),
        ("tryndamere", 1, 22, 34),
        ("tryndamere", 1, 23, 30),
    ] {
        let mut field = practice_field();
        let p = Point::new(300., 300.);
        let def = units::unit(key);
        let reach = def.radius + def.range + target_dummy(5000).radius;
        let source = field.spawn(Team::Blue, p, def).unwrap();
        let close = p + Point::new(50., 0.);
        let target = field.spawn(Team::Red, close, target_dummy(5000)).unwrap();
        while field.actors[&source].card_state.attacks.swing < swing {
            field.step(&[]);
            assert!(field.tick < 100, "{key} failed to attack");
        }
        let released = field.tick;
        for _ in 0..chase_ticks {
            let before = field.actors[&source].pos;
            field.actors.get_mut(&target).unwrap().pos = before + Point::new(reach + 20., 0.);
            field.step(&[]);
            assert_ne!(field.actors[&source].pos, before, "{key} failed to chase");
        }
        field.actors.get_mut(&target).unwrap().pos =
            field.actors[&source].pos + Point::new(50., 0.);
        while field.actors[&source].card_state.attacks.swing == swing {
            field.step(&[]);
            assert!(
                field.tick - released <= expected,
                "{key} swing {swing} was late"
            );
        }
        assert_eq!(
            field.tick - released,
            expected,
            "{key} swing {swing}, {chase_ticks} chase ticks"
        );
    }
}

#[test]
fn kill_chase_and_repeated_stops_keep_the_next_release_without_replaying_the_tail() {
    use crate::Activity;
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, p, units::unit("darius")).unwrap();
    let victim = field
        .spawn(Team::Red, p + Point::new(50., 0.), target_dummy(1))
        .unwrap();
    let far = p + Point::new(165., 0.);
    let next = field.spawn(Team::Red, far, target_dummy(5000)).unwrap();
    while field.actors[&source].card_state.attacks.swing == 0 {
        field.step(&[]);
        assert!(field.tick < 20);
    }
    let released = field.tick;
    let due = field.actors[&source].next_attack;
    assert!(!field.actors.contains_key(&victim));
    assert!(field.actors[&source].attack.unwrap().released);
    for _ in 0..2 {
        field.actors.get_mut(&next).unwrap().pos = far;
        let before = field.actors[&source].pos;
        field.step(&[]);
        let a = &field.actors[&source];
        assert_eq!(a.activity, Activity::Chase);
        assert_ne!(a.pos, before);
        assert!(a.attack.is_none());
        let stop = a.pos;
        field.actors.get_mut(&next).unwrap().pos = stop + Point::new(60., 0.);
        field.step(&[]);
        let a = &field.actors[&source];
        assert_eq!(a.target, Some(next));
        assert_eq!(a.pos, stop);
        assert_eq!(a.activity, Activity::WaitingToAttack);
        assert!(a.attack.is_none() && a.pending_release().is_none());
        assert_eq!(a.next_attack, due);
    }
    field.control_from(source, Control::Stun, next, 2).unwrap();
    field.step(&[]);
    assert_eq!(field.actors[&source].activity, Activity::Idle);
    let mut windup = false;
    while field.tick < released + 24 {
        field.step(&[]);
        let a = &field.actors[&source];
        if field.tick < released + 24 {
            assert_eq!(a.card_state.attacks.swing, 1);
            assert_eq!(a.next_attack, due);
            if a.activity == Activity::Windup {
                assert!(!a.attack.unwrap().released);
                windup = true;
            }
        }
    }
    assert!(windup);
    assert_eq!(field.actors[&source].card_state.attacks.swing, 2);
}

#[test]
fn control_does_not_refund_a_committed_attack() {
    for control in [
        Control::Stun,
        Control::Freeze,
        Control::Stasis,
        Control::Taunt,
    ] {
        let mut field = practice_field();
        let p = Point::new(300., 300.);
        let source = field.spawn(Team::Blue, p, units::unit("darius")).unwrap();
        let old = field
            .spawn(Team::Red, p + Point::new(50., 0.), target_dummy(5000))
            .unwrap();
        let other = field
            .spawn(Team::Red, p + Point::new(-60., 0.), target_dummy(5000))
            .unwrap();
        for _ in 0..5 {
            field.step(&[]);
        }
        let due = field.actors[&source].next_attack;
        assert_eq!(field.actors[&source].target, Some(old));
        assert!(field.actors[&source].attack.unwrap().released);
        field.control_from(source, control, other, 3).unwrap();
        assert!(field.actors[&source].attack.is_none());
        assert_eq!(field.actors[&source].next_attack, due);
        for step in 1..=24 {
            field.step(&[]);
            let a = &field.actors[&source];
            if control == Control::Taunt && step == 1 {
                assert_eq!(a.target, Some(other));
            }
            assert_eq!(
                a.card_state.attacks.swing,
                if step == 24 { 2 } else { 1 },
                "{control:?} +{step}"
            );
        }
    }
}

#[test]
fn forced_movement_counts_toward_the_existing_attack_interval() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, p, units::unit("darius")).unwrap();
    field
        .spawn(Team::Red, p + Point::new(50., 0.), target_dummy(5000))
        .unwrap();
    for _ in 0..5 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&source].card_state.attacks.swing, 1);
    field
        .displace(source, Point::new(0., 1.), 10., 40., 0.)
        .unwrap();
    for _ in 0..23 {
        field.step(&[]);
    }
    assert_ne!(field.actors[&source].pos, p);
    assert_eq!(field.actors[&source].card_state.attacks.swing, 1);
    field.step(&[]);
    assert_eq!(field.actors[&source].card_state.attacks.swing, 2);
}

#[test]
fn losing_a_target_and_reacquiring_without_walking_preserves_setts_interval() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, p, units::unit("sett")).unwrap();
    let close = p + Point::new(50., 0.);
    let target = field.spawn(Team::Red, close, target_dummy(5000)).unwrap();
    // The left punch lands on T3, the right on T15, the next left on T43.
    for _ in 0..15 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&source].card_state.attacks.swing, 2);
    field.actors.get_mut(&target).unwrap().pos = Point::new(900., 900.);
    field.step(&[]);
    assert_eq!(field.actors[&source].activity, crate::Activity::Idle);
    field.actors.get_mut(&target).unwrap().pos = close;
    for _ in 0..26 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&source].card_state.attacks.swing, 2);
    field.step(&[]);
    assert_eq!(field.actors[&source].card_state.attacks.swing, 3);
}

#[test]
fn minion_attack_events_are_identical_for_both_teams() {
    for def in [
        UnitDef::melee(),
        UnitDef::ranged(),
        UnitDef::siege(),
        UnitDef::super_minion(),
    ] {
        let trace = |team: Team| {
            let mut field = practice_field();
            field.classic_attack_nodes = true;
            let p = Point::new(300., 300.);
            let attacker = field.spawn(team, p, def.clone()).unwrap();
            field
                .spawn(team.enemy(), p + Point::new(45., 0.), target_dummy(5000))
                .unwrap();
            let mut events = Vec::new();
            let mut windups = Vec::new();
            for tick in 1..=120 {
                if tick == 3 || tick == 40 {
                    field.actors.get_mut(&attacker).unwrap().empowerment =
                        Some(crate::status::Empowerment {
                            movement: 1000,
                            attack: if tick == 3 { 500 } else { 1800 },
                            damage: 1000,
                            until: 90,
                        });
                }
                field.step(&[]);
                for event in field.drain_events() {
                    let label = match event.fact {
                        Fact::AttackStarted(..) => "start",
                        Fact::AttackReleased { .. } => "release",
                        Fact::Fired(..) => "projectile",
                        Fact::Damage { .. } => "damage",
                        _ => continue,
                    };
                    events.push((tick, label));
                }
                if let Some(attack) = field.actors[&attacker].attack {
                    if attack.start == tick {
                        // Check the full precision clock as well as rounded tick events.
                        windups.push((attack.segment, attack.windup_units));
                    }
                }
            }
            (events, windups)
        };
        let blue = trace(Team::Blue);
        assert!(
            blue.0.iter().filter(|(_, e)| *e == "damage").count() >= 3,
            "{}",
            def.key
        );
        assert!(blue.1.len() >= 3, "{}", def.key);
        assert_eq!(
            blue.0.iter().any(|(_, e)| *e == "projectile"),
            matches!(def.action, crate::Action::Shot { .. })
        );
        assert_eq!(blue, trace(Team::Red), "{}", def.key);
    }
}
