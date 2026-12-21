use super::*;

#[test]
fn aatrox_moves_during_both_world_ender_transitions_and_waits_to_attack() {
    // The distant tower stays a march target even outside vision.
    for starts_in_range in [false, true] {
        let mut field = practice_field();
        let mut def = units::unit("aatrox");
        def.skill = Some(abilities::carried(
            &roster::rules()["aatrox"]["active_skills"][0],
        ));
        let start = Point::new(100., 300.);
        let sword = field.spawn(Team::Blue, start, def).unwrap();
        let mut tower = target_dummy(50_000);
        tower.role = Role::LaneTower;
        let distance = if starts_in_range { 60. } else { 800. };
        field
            .spawn(Team::Red, start + Point::new(distance, 0.), tower)
            .unwrap();
        let mut previous = start;
        for tick in 1..=236 {
            let cast = [(
                Team::Blue,
                crate::Cast {
                    caster: sword,
                    aim: Aim::Instant,
                },
            )];
            field.step(if tick == 1 { &cast } else { &[] });
            let a = &field.actors[&sword];
            assert_eq!(a.card_state.forms.changed, tick < 221);
            let entering = tick <= 20;
            let reverting = (221..236).contains(&tick);
            if entering || reverting {
                if starts_in_range {
                    assert_eq!(a.activity, Activity::Transforming);
                } else {
                    assert!(matches!(a.activity, Activity::March | Activity::Chase));
                }
                assert!(crate::skills::activation_locked(
                    a,
                    a.def.skill.as_ref().unwrap(),
                    tick
                ));
                let visual = a.visual_state(tick);
                let timing = if entering { (1, 20) } else { (221, 15) };
                assert_eq!(visual.form_start.zip(visual.form_ticks), Some(timing));
                assert!(
                    a.attack.is_none(),
                    "attack during transition at tick {tick}"
                );
            }
            if starts_in_range {
                assert_eq!(
                    a.pos, start,
                    "moved away from a target in reach at tick {tick}"
                );
                if tick == 21 || tick == 236 {
                    assert_eq!(a.attack.unwrap().start, tick);
                }
            } else {
                let step = if tick <= 60 { 52. * 1.3 } else { 52. } / 20.;
                assert!(
                    (a.pos.x - previous.x - step).abs() < 1e-8,
                    "movement at tick {tick}"
                );
            }
            let bursts: Vec<_> = field
                .drain_events()
                .filter_map(|e| match e.fact {
                    Fact::WorldEnderBurst {
                        id,
                        position,
                        opening: true,
                        ..
                    } if id == sword => Some(position),
                    _ => None,
                })
                .collect();
            if tick == 6 {
                assert_eq!(bursts, [previous]);
            } else {
                assert!(bursts.is_empty());
            }
            previous = field.actors[&sword].pos;
        }
    }
}

#[test]
fn world_ender_kills_add_five_seconds_with_a_ten_second_cap_and_renew_haste() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let sword = field.spawn(Team::Blue, p, units::unit("aatrox")).unwrap();
    assert!(field.switch_card_form(sword, true));
    // Include a kill during the opening animation. The ten seconds start at tick 20.
    for (tick, due) in [(5, 220), (160, 320), (161, 361), (161, 361)] {
        while field.tick < tick {
            field.step(&[]);
        }
        let victim = field
            .spawn(Team::Red, p + Point::new(100., 0.), target_dummy(1))
            .unwrap();
        field.drain_events().for_each(drop);
        field.commit(vec![crate::vitals::Change::delivered(sword, victim, -1)]);
        let point = field.actors[&sword].pos;
        assert_eq!(
            field
                .drain_events()
                .filter(|e| matches!(
                    e.fact,
                    Fact::WorldEnderBurst { id, position, opening: false, .. }
                        if id == sword && position == point
                ))
                .count(),
            1
        );
        let a = &field.actors[&sword];
        assert_eq!(a.card_state.forms.timed_form.due.unwrap_or(0), due);
        assert_eq!(
            a.visual_state(tick).form_haste,
            Some((if tick < 160 { 0 } else { 160 }, tick + 60))
        );
        assert_eq!(a.rates().0, 1300);
    }
    while field.tick < 360 {
        field.step(&[]);
        let a = &field.actors[&sword];
        assert!(a.card_state.forms.changed);
        assert_eq!(a.rates().0, if field.tick < 221 { 1300 } else { 1000 });
    }
    field.control(sword, Control::Stun, 20).unwrap();
    field.step(&[]);
    assert!(!field.actors[&sword].card_state.forms.changed);
}

#[test]
fn deathbringer_stance_marks_only_passive_contacts_in_both_forms() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let sword = field.spawn(Team::Blue, p, units::unit("aatrox")).unwrap();
    field
        .spawn(Team::Red, p + Point::new(55., 0.), target_dummy(80_000))
        .unwrap();
    for (form, expected) in [
        (false, [false, false, false, true]),
        (true, [true, false, false, true]),
    ] {
        if form {
            assert!(field.switch_card_form(sword, true));
        }
        let mut hits = vec![];
        for _ in 0..150 {
            field.step(&[]);
            for event in field.drain_events() {
                if let Fact::Damage {
                    source,
                    contact: Some(hit),
                    ..
                } = event.fact
                {
                    if source == sword {
                        hits.push(hit.passive);
                    }
                }
            }
            if hits.len() == expected.len() {
                break;
            }
        }
        assert_eq!(hits, expected);
    }
}

#[test]
fn sword_swings_share_one_windup_and_deathbringer_tracks_speed_changes() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let sword = field.spawn(Team::Blue, p, units::unit("aatrox")).unwrap();
    field
        .spawn(Team::Red, p + Point::new(30., 0.), target_dummy(5000))
        .unwrap();
    let mut releases = Vec::new();
    while releases.len() < 4 {
        field.step(&[]);
        for event in field.drain_events().collect::<Vec<_>>() {
            if matches!(event.fact, crate::Fact::AttackReleased { source, .. } if source == sword) {
                let t = field.actors[&sword].attack.unwrap();
                releases.push((event.tick, t.segment, t.windup_units));
            }
        }
        assert!(field.tick < 90);
    }
    assert_eq!(
        releases.iter().map(|r| r.1).collect::<Vec<_>>(),
        [0, 1, 2, 3]
    );
    // All three slashes and the passive thrust inherit the same windup.
    assert_eq!(releases.iter().map(|r| r.2).collect::<Vec<_>>(), [4342; 4]);
    assert_eq!(releases[0].0, 5);
    for pair in releases.windows(2) {
        assert_eq!(pair[1].0 - pair[0].0, 22);
    }

    for (rate, expected_delta) in [(500, 3), (2000, 1)] {
        let mut field = practice_field();
        let sword = field.spawn(Team::Blue, p, units::unit("aatrox")).unwrap();
        field
            .actors
            .get_mut(&sword)
            .unwrap()
            .card_state
            .attacks
            .swing = 3;
        field
            .spawn(Team::Red, p + Point::new(30., 0.), target_dummy(5000))
            .unwrap();
        for _ in 0..3 {
            field.step(&[]);
        }
        let before = field.actors[&sword].attack.unwrap();
        field.actors.get_mut(&sword).unwrap().empowerment = Some(crate::status::Empowerment {
            movement: 1000,
            attack: rate,
            damage: 1000,
            until: 100,
        });
        let mut progress = before.progress;
        let from = field.tick;
        loop {
            field.step(&[]);
            let t = field.actors[&sword].attack.unwrap();
            assert_eq!((t.start, t.segment), (before.start, 3));
            assert!(t.progress >= progress);
            progress = t.progress;
            if t.released {
                break;
            }
            assert!(field.tick - from <= expected_delta);
        }
        assert_eq!(field.tick - from, expected_delta);
        assert_eq!(progress, 1000);
    }
}

#[test]
fn deathbringer_waits_through_buildings_and_releases_on_a_unit() {
    for role in [Role::Building, Role::LaneTower, Role::Nexus] {
        for transformed in [false, true] {
            let mut field = practice_field();
            let pos = Point::new(300., 300.);
            let sword = field.spawn(Team::Blue, pos, units::unit("aatrox")).unwrap();
            if transformed {
                assert!(field.switch_card_form(sword, true));
            }
            field.actors.get_mut(&sword).unwrap().hp = 200;
            let mut building = target_dummy(8000);
            building.role = role;
            let target = field
                .spawn(Team::Red, pos + Point::new(55., 0.), building)
                .unwrap();
            let swings = if transformed { 3 } else { 6 };
            let mut segments = vec![];
            while segments.len() < swings {
                field.step(&[]);
                for event in field.drain_events().collect::<Vec<_>>() {
                    if let Fact::Damage {
                        source,
                        target: victim,
                        requested,
                        contact: Some(hit),
                        ..
                    } = event.fact
                    {
                        if source == sword {
                            assert_eq!((victim, requested, hit.passive), (target, 88, false));
                            segments.push(hit.segment);
                        }
                    }
                }
                assert!(field.tick < 155);
            }
            let expected: &[u32] = if transformed {
                &[1, 2, 1]
            } else {
                &[0, 1, 2, 0, 1, 2]
            };
            assert_eq!(segments, expected);
            assert_eq!(field.actors[&sword].hp, 200);
            assert!(
                field.actors[&sword]
                    .visual_state(field.tick)
                    .deathbringer_ready
            );
            // Switch while winding up another ordinary attack on the building.
            while field.actors[&sword].pending_release().is_none() {
                field.step(&[]);
            }
            field.actors.remove(&target);
            let unit = field
                .spawn(Team::Red, pos + Point::new(55., 0.), target_dummy(1000))
                .unwrap();
            while field.actors[&unit].hp == 1000 {
                field.step(&[]);
                assert!(field.tick < 192);
            }
            assert_eq!(field.actors[&unit].hp, 812);
            assert_eq!(field.actors[&sword].hp, if transformed { 294 } else { 256 });
            assert!(
                !field.actors[&sword]
                    .visual_state(field.tick)
                    .deathbringer_ready
            );
        }
    }
}

#[test]
fn damage_to_structures_contributes_no_lifesteal_or_fractional_carry() {
    use crate::vitals::Change;
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, pos, target_dummy(100)).unwrap();
    field.actors.get_mut(&source).unwrap().hp = 30;
    for role in [Role::Building, Role::LaneTower, Role::Nexus, Role::Troop] {
        let mut def = target_dummy(100);
        def.role = role;
        let target = field
            .spawn(Team::Red, pos + Point::new(100., 0.), def)
            .unwrap();
        field.commit(vec![Change::skill_hit(source, target, 5, 0.5)]);
        assert_eq!(field.actors[&target].hp, 95);
        field.actors.remove(&target);
        assert_eq!(
            field.actors[&source].hp,
            if role.structure() { 30 } else { 32 }
        );
        assert_eq!(
            field.actors[&source].steal_carry,
            if role.structure() { 0 } else { 500 }
        );
    }
}
