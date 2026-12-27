use super::*;

#[test]
fn evolution_turret_late_air_spawn_wakes_before_the_first_swing() {
    for (rate, offset) in [(500, 9), (1000, 4), (1500, 3), (2000, 2)] {
        let (mut b, id) = sleeping_turret();
        b.begin_step();
        let mut air = target_dummy(500);
        air.layer = crate::Layer::Air;
        let target = b.spawn(Team::Red, Point::new(300., 300.), air).unwrap();
        b.actors.get_mut(&id).unwrap().empowerment = Some(crate::status::Empowerment {
            movement: 1000,
            attack: rate,
            damage: 1000,
            until: 100,
        });
        b.finish_step();
        let wake = b.tick;
        while b.tick < wake + 20 {
            let a = &b.actors[&id];
            assert_eq!((a.activity, a.since), (Activity::Waking, wake));
            assert!(a.attack.is_none() && a.target.is_none());
            b.step(&[]);
        }
        let a = &b.actors[&id];
        let start = b.tick;
        assert_eq!(a.attack.unwrap().start, start);
        while b.tick < start + offset + 8 {
            b.step(&[]);
        }
        let shots: Vec<_> = b
            .drain_events()
            .filter_map(|e| {
                matches!(e.fact, Fact::Fired(owner, _, _) if owner == id).then_some(e.tick)
            })
            .collect();
        assert_eq!(shots[0], start + offset);
        assert_eq!(b.actors[&target].hp, 430);
    }
}

fn evolution_field() -> (Battle, Id) {
    let mut b = practice_field();
    let id = b
        .spawn(
            Team::Blue,
            Point::new(300., 500.),
            units::unit("evolution_turret"),
        )
        .unwrap();
    (b, id)
}

fn sleeping_turret() -> (Battle, Id) {
    let (mut b, id) = evolution_field();
    for t in 1..=31 {
        b.step(&[]);
        let a = &b.actors[&id];
        let phase = match t {
            1..=10 => Activity::Idle,
            11..=30 => Activity::Folding,
            _ => Activity::Dormant,
        };
        assert_eq!(a.activity, phase, "{t}");
        assert_eq!(
            a.bar_indicators(t).is_some_and(|bar| bar.untargetable),
            t == 31
        );
    }
    (b, id)
}

#[test]
fn both_players_see_stealth_but_it_cannot_wake_a_turret() {
    for kind in ["twitch", "jack_in_the_box"] {
        let (mut b, turret) = sleeping_turret();
        let id = b
            .spawn(Team::Red, Point::new(300., 300.), units::unit(kind))
            .unwrap();
        b.step(&[]);
        for team in [Team::Blue, Team::Red] {
            let snapshot = b.snapshot_for(team);
            let unit = snapshot.units.iter().find(|u| u.id == id).unwrap();
            assert!(unit.hidden && !unit.bar.as_ref().is_some_and(|bar| bar.untargetable));
        }
        assert_eq!(b.actors[&turret].activity, Activity::Dormant);
        b.actors.get_mut(&id).unwrap().hidden_until = 0;
        b.step(&[]);
        assert_eq!(b.actors[&turret].activity, Activity::Waking);
    }
}

#[test]
fn evolution_audio_tracks_only_the_actual_transition() {
    let (mut b, id) = evolution_field();
    let sound = |b: &Battle| {
        b.actors[&id]
            .audio_states(b.tick)
            .into_iter()
            .map(|s| (s.name, s.serial, s.release, s.looping))
            .collect::<Vec<_>>()
    };
    for t in 1..=31 {
        b.step(&[]);
        let expected = match t {
            1..=10 => vec![("engine", 0, None, true)],
            11..=30 => vec![("fold", 11, Some(31), false)],
            _ => vec![],
        };
        assert_eq!(sound(&b), expected);
    }
    b.spawn(Team::Red, Point::new(300., 300.), target_dummy(500))
        .unwrap();
    for _ in 0..20 {
        b.step(&[]);
        assert_eq!(sound(&b), vec![("wake", 32, Some(52), false)]);
    }
    b.step(&[]);
    assert_eq!(b.actors[&id].activity, Activity::Windup);
    assert_eq!(sound(&b), vec![("engine", 0, None, true)]);
}

#[test]
fn evolution_turret_alert_and_attack_have_separate_inclusive_edges() {
    let (mut b, id) = sleeping_turret();
    let dummy = target_dummy(500);
    let edge = 300. + 25. + dummy.radius;
    let target = b
        .spawn(Team::Red, Point::new(edge + 260.001, 500.), dummy)
        .unwrap();
    b.step(&[]);
    assert_eq!(b.actors[&id].activity, Activity::Dormant);
    b.actors.get_mut(&target).unwrap().pos.x = edge + 260.;
    b.step(&[]);
    assert_eq!(b.actors[&id].activity, Activity::Waking);
    for _ in 0..55 {
        b.step(&[]);
    }
    assert_eq!(b.actors[&id].activity, Activity::Idle);
    assert!(b.actors[&id].attack.is_none());
    b.actors.get_mut(&target).unwrap().pos.x = edge + 220.001;
    b.step(&[]);
    assert!(b.actors[&id].attack.is_none());
    b.actors.get_mut(&target).unwrap().pos.x = edge + 220.;
    b.step(&[]);
    assert_eq!(b.actors[&id].attack.unwrap().start, b.tick);
}

#[test]
fn evolution_turret_ignores_structures_outside_attack_range_even_when_awake() {
    for role in [Role::Building, Role::LaneTower, Role::Nexus] {
        let (mut b, id) = evolution_field();
        let mut building = units::unit("target_dummy");
        building.role = role;
        let edge = 300. + 25. + building.radius + 220.;
        let target = b
            .spawn(Team::Red, Point::new(edge + 0.001, 500.), building)
            .unwrap();
        for _ in 0..11 {
            b.step(&[]);
        }
        assert_eq!(b.actors[&id].activity, Activity::Folding, "{role:?}");
        for _ in 0..21 {
            b.step(&[]);
        }
        assert_eq!(b.actors[&id].activity, Activity::Dormant, "{role:?}");
        b.actors.get_mut(&target).unwrap().pos.x = edge;
        b.step(&[]);
        assert_eq!(b.actors[&id].activity, Activity::Waking, "{role:?}");
        for _ in 0..20 {
            b.step(&[]);
        }
        assert_eq!(b.actors[&id].activity, Activity::Windup);
        assert_eq!(b.actors[&id].target, Some(target));
    }
}

#[test]
fn evolution_turret_stays_alert_only_while_a_troop_is_in_the_outer_ring() {
    for layer in [crate::Layer::Ground, crate::Layer::Air] {
        let (mut b, id) = sleeping_turret();
        b.spawn(
            Team::Red,
            Point::new(588., 500.),
            units::unit("target_dummy"),
        )
        .unwrap();
        b.step(&[]);
        assert_eq!(b.actors[&id].activity, Activity::Dormant);
        let mut troop = target_dummy(500);
        troop.layer = layer;
        let edge = 500. + 25. + troop.radius + 260.;
        let target = b.spawn(Team::Red, Point::new(300., edge), troop).unwrap();
        b.step(&[]);
        assert_eq!(b.actors[&id].activity, Activity::Waking);
        for _ in 0..35 {
            b.step(&[]);
        }
        assert_eq!(b.actors[&id].activity, Activity::Idle);
        assert!(b.actors[&id].attack.is_none());
        b.actors.get_mut(&target).unwrap().pos.y += 0.001;
        for _ in 0..31 {
            b.step(&[]);
        }
        assert_eq!(b.actors[&id].activity, Activity::Dormant);
    }
}

#[test]
fn evolution_turret_commits_fold_and_wake_but_resets_quiet_time() {
    let (mut b, id) = evolution_field();
    for _ in 0..10 {
        b.step(&[]);
    }
    let target = b
        .spawn(Team::Red, Point::new(300., 300.), target_dummy(500))
        .unwrap();
    b.step(&[]);
    assert_eq!(b.actors[&id].activity, Activity::Windup);
    b.actors.get_mut(&target).unwrap().pos.y = 100.;
    // A pending swing retains its original target until the release check.
    for _ in 0..3 {
        b.step(&[]);
        assert_eq!(b.actors[&id].activity, Activity::Windup);
    }
    for _ in 0..10 {
        b.step(&[]);
        assert_eq!(b.actors[&id].activity, Activity::Idle);
    }
    b.step(&[]);
    assert_eq!(b.actors[&id].activity, Activity::Folding);
    b.actors.get_mut(&target).unwrap().pos.y = 300.;
    for _ in 0..19 {
        b.step(&[]);
        let a = &b.actors[&id];
        assert_eq!(a.activity, Activity::Folding);
        assert!(
            a.attack.is_none() && !a.bar_indicators(b.tick).is_some_and(|bar| bar.untargetable)
        );
    }
    b.step(&[]);
    let hp = b.actors[&id].hp;
    b.actors.get_mut(&target).unwrap().pos.y = 100.;
    for _ in 0..20 {
        assert_eq!(b.actors[&id].activity, Activity::Waking);
        b.step(&[]);
    }
    assert_eq!(b.actors[&id].activity, Activity::Idle);
    assert_eq!(hp - b.actors[&id].hp, 30);
    for _ in 0..10 {
        b.step(&[]);
    }
    assert_eq!(b.actors[&id].activity, Activity::Folding);
}

#[test]
fn evolution_turret_interrupts_folding_and_waits_after_control_ends() {
    for control in [Control::Stun, Control::Freeze, Control::Stasis] {
        let (mut b, id) = evolution_field();
        for _ in 0..30 {
            b.step(&[]);
        }
        assert_eq!(b.actors[&id].activity, Activity::Folding);
        b.control(id, control, 4).unwrap();
        for _ in 0..14 {
            b.step(&[]);
            assert_eq!(b.actors[&id].activity, Activity::Idle);
            assert!(!b.actors[&id]
                .audio_states(b.tick)
                .iter()
                .any(|s| matches!(s.name, "fold" | "wake")));
        }
        b.step(&[]);
        assert_eq!(b.actors[&id].activity, Activity::Folding);
        assert_eq!(b.actors[&id].since, 45);
    }
}

#[test]
fn evolution_turret_protects_both_teams_and_halves_only_sleep_decay() {
    let (mut b, id) = sleeping_turret();
    for phase in [Activity::Dormant, Activity::Waking] {
        let hp = b.actors[&id].hp;
        if phase == Activity::Waking {
            b.spawn(Team::Red, Point::new(300., 300.), target_dummy(500))
                .unwrap();
        }
        for _ in 0..20 {
            b.step(&[]);
            let a = &b.actors[&id];
            assert_eq!(a.activity, phase);
            let body = crate::targeting::Body::from(a);
            for team in [Team::Red, Team::Blue] {
                assert!(!body.allows(team, a.pos));
            }
            assert!(a.bar_indicators(b.tick).is_some_and(|bar| bar.untargetable));
            assert_eq!(b.control(id, Control::Stun, 1), Err(Error::Controlled));
        }
        assert_eq!(
            hp - b.actors[&id].hp,
            if phase == Activity::Dormant { 15 } else { 30 }
        );
    }
    b.step(&[]);
    assert_eq!(b.actors[&id].activity, Activity::Windup);
    assert!(!b.actors[&id]
        .bar_indicators(b.tick)
        .is_some_and(|bar| bar.untargetable));
}

#[test]
fn evolution_turret_breaks_an_inflight_lock_only_when_fully_folded() {
    let (mut b, id) = evolution_field();
    let mut ranged = UnitDef::ranged();
    ranged.sight = 400.;
    ranged.range = 400.;
    ranged.speed = 0.;
    let crate::Action::Shot { ref mut speed, .. } = ranged.action else {
        panic!()
    };
    *speed = 50.;
    let foe = b.spawn(Team::Red, Point::new(300., 150.), ranged).unwrap();
    for _ in 0..30 {
        b.step(&[]);
    }
    assert_eq!(b.actors[&id].activity, Activity::Folding);
    assert_eq!(b.actors[&foe].target, Some(id));
    let shot = b.shots.iter().find(|p| p.owner == foe).unwrap().id;
    b.step(&[]);
    assert_eq!(b.actors[&id].activity, Activity::Dormant);
    assert_eq!(b.actors[&foe].target, None);
    assert!(b
        .drain_events()
        .any(|e| matches!(e.fact, Fact::ProjectileLost(n) if n==shot)));
    b.actors.get_mut(&foe).unwrap().pos.y = 300.;
    for _ in 0..20 {
        b.step(&[]);
        assert_eq!(b.actors[&foe].target, None);
    }
    b.step(&[]);
    assert_eq!(b.actors[&foe].target, Some(id));
}

#[test]
fn evolution_turret_self_repair_does_not_cancel_sleep_or_wake() {
    for phase in [Activity::Dormant, Activity::Waking] {
        let mut g = game("evolution_turret", 0);
        let pos = Point::new(140., 900.);
        play(&mut g, "evolution_turret", pos).unwrap();
        let id = g.players[0].active[0].unwrap().caster;
        let ready = g.battle.actors[&id].ready_tick;
        while g.tick() < ready + 30 {
            g.step(&[]);
        }
        assert_eq!(g.battle.actors[&id].activity, Activity::Dormant);
        if phase == Activity::Waking {
            g.battle
                .spawn(Team::Red, Point::new(140., 700.), target_dummy(500))
                .unwrap();
            g.step(&[]);
        }
        g.battle.actors.get_mut(&id).unwrap().hp = 200;
        let since = g.battle.actors[&id].since;
        cast(&mut g).unwrap();
        let a = &g.battle.actors[&id];
        assert_eq!((a.activity, a.since), (phase, since));
        assert!((438..=440).contains(&a.hp));
    }
}

fn ready_apex() -> (ClassicMatch, Id, Point) {
    let mut g = game("apex_turret", 0);
    let center = Point::new(140., 900.);
    play(&mut g, "apex_turret", center).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    let ready = g.battle.actors[&id].ready_tick;
    while g.tick() < ready {
        g.step(&[]);
    }
    g.battle.actors.get_mut(&id).unwrap().facing = Point::new(0., -1.);
    (g, id, center)
}

#[test]
fn apex_slot_uses_original_windup_ratio_for_both_shots() {
    for interval in [20, 30] {
        for laser in [false, true] {
            let (mut g, id, center) = ready_apex();
            if let crate::Action::Shot {
                interval: steps, ..
            } = &mut g.battle.actors.get_mut(&id).unwrap().def.action
            {
                *steps = interval;
            }
            if laser {
                cast(&mut g).unwrap();
                for _ in 0..45 {
                    g.step(&[]);
                }
                assert!(
                    cast(&mut g).is_err(),
                    "cannot spend a second charge before firing"
                );
                assert!(!g.battle.actors[&id]
                    .audio_states(g.tick())
                    .iter()
                    .any(|a| a.name == "laser"));
                assert!(g.battle.shots.is_empty());
            }
            g.battle
                .spawn(
                    Team::Red,
                    center + Point::new(0., -200.),
                    target_dummy(1000),
                )
                .unwrap();
            let start = g.tick() + 1;
            let release = start + if interval == 20 { 5 } else { 8 };
            while g.tick() < release {
                g.step(&[]);
            }
            let swing = g.battle.actors[&id].attack.unwrap();
            assert_eq!(
                (swing.start, swing.release, swing.empowered),
                (start, release, laser)
            );
            let audio = g.battle.actors[&id].audio_states(g.tick());
            assert_eq!(
                audio
                    .iter()
                    .find(|a| a.name == "laser")
                    .map(|a| (a.serial, a.looping)),
                laser.then_some((start, false))
            );
            assert_eq!(swing.windup_units, if interval == 20 { 5760 } else { 8641 });
            let p = g.battle.shots.iter().find(|p| p.owner == id).unwrap();
            assert_eq!(
                (p.born, p.damage, p.attack_context.empowered),
                (release, if laser { 240 } else { 130 }, laser)
            );
            while g.tick() < release + u64::from(interval) {
                g.step(&[]);
            }
            let next = g.battle.shots.iter().find(|p| p.owner == id).unwrap();
            assert_eq!(
                (next.born, next.damage, next.attack_context.empowered),
                (g.tick(), 130, false)
            );
        }
    }
}

#[test]
fn apex_restarts_windup_or_clears_recovery_and_keeps_the_inflight_shell() {
    for after in [4, 10] {
        let (mut g, id, center) = ready_apex();
        let mut dummy = target_dummy(1000);
        dummy.radius = 2.;
        let mut place = |x, y, air| {
            let mut d = dummy.clone();
            if air {
                d.layer = crate::Layer::Air;
            }
            g.battle
                .spawn(Team::Red, center + Point::new(x, y), d)
                .unwrap()
        };
        let target = place(0., -210., false);
        let splash = place(if after == 4 { 42. } else { 42.001 }, -210., false);
        let air = place(-35., -210., true);
        let start = g.tick() + 1;
        while g.tick() < start + after - 1 {
            g.step(&[]);
        }
        cast(&mut g).unwrap();
        while g.tick() < start + 54 {
            g.step(&[]);
        }
        let shots: Vec<_> = g
            .drain_events()
            .filter_map(|e| {
                matches!(e.fact, Fact::Fired(owner, _, _) if owner == id).then(|| e.tick - start)
            })
            .collect();
        assert_eq!(
            shots,
            if after == 4 {
                vec![12, 42]
            } else {
                vec![8, 18, 48]
            }
        );
        assert_eq!(g.battle.actors[&target].hp, 630);
        // At exactly 40 + body radius both the rectangle and the explosion touch.
        assert_eq!(
            g.battle.actors[&splash].hp,
            if after == 4 { 630 } else { 1000 }
        );
        assert_eq!(g.battle.actors[&air].hp, 1000);
    }
}

#[test]
fn apex_laser_survives_interrupted_windup_and_commits_once_at_release() {
    for cause in [
        Some(Control::Stun),
        Some(Control::Freeze),
        Some(Control::Stasis),
        None,
    ] {
        for elapsed in [8, 9] {
            let (mut g, id, center) = ready_apex();
            cast(&mut g).unwrap();
            let start = g.tick();
            let target = g
                .battle
                .spawn(Team::Red, center + Point::new(0., -210.), target_dummy(500))
                .unwrap();
            while g.tick() < start + elapsed {
                g.step(&[]);
            }
            if let Some(control) = cause {
                g.battle.control(id, control, 5).unwrap();
            } else {
                g.battle.actors.get_mut(&id).unwrap().hp = 0;
                g.battle.remove_dead();
            }
            while g.tick() < start + 30 {
                g.step(&[]);
            }
            let shots: Vec<_> = g
                .drain_events()
                .filter_map(|e| {
                    matches!(e.fact, Fact::Fired(owner, _, _) if owner == id)
                        .then(|| e.tick - start)
                })
                .collect();
            let fires = elapsed == 9 || cause.is_some();
            assert_eq!(shots.len(), usize::from(fires), "{cause:?} at +{elapsed}");
            if fires {
                assert_eq!(shots[0] == 9, elapsed == 9);
            }
            assert_eq!(g.battle.actors[&target].hp, if fires { 260 } else { 500 });
        }
    }
}

#[test]
fn apex_beam_aims_at_release_but_does_not_follow_its_first_target() {
    let (mut g, id, center) = ready_apex();
    cast(&mut g).unwrap();
    let mut def = target_dummy(500);
    def.radius = 10.;
    let target = g
        .battle
        .spawn(Team::Red, center + Point::new(60., -180.), def.clone())
        .unwrap();
    for _ in 0..8 {
        g.step(&[]);
    }
    g.battle.actors.get_mut(&target).unwrap().pos.x = center.x;
    g.step(&[]);
    let shot = g.battle.shots.iter().find(|p| p.owner == id).unwrap();
    assert_eq!(shot.release_facing, Point::new(0., -1.));
    g.battle.actors.get_mut(&target).unwrap().pos.x += 70.;
    let behind = g
        .battle
        .spawn(Team::Red, center + Point::new(0., -290.), def)
        .unwrap();
    for _ in 0..7 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&target].hp, 500);
    assert_eq!(g.battle.actors[&behind].hp, 260);
}

#[test]
fn apex_laser_locks_the_release_line_and_pierces_each_ground_body_once() {
    let (mut g, id, center) = ready_apex();
    cast(&mut g).unwrap();
    let start = g.tick();
    let mut dummy = target_dummy(500);
    dummy.radius = 10.;
    let mut place = |x, distance: f64, air| {
        let mut def = dummy.clone();
        if air {
            def.layer = crate::Layer::Air;
        }
        g.battle
            .spawn(Team::Red, center + Point::new(x, -distance), def)
            .unwrap_or_else(|e| panic!("{x}, {distance}: {e:?}"))
    };
    let near = place(0., 75., false);
    let side = place(50., 135., false);
    let outside = place(-50.001, 135., false);
    let air = place(0., 176., true);
    let moving = place(0., 230., false);
    let far = place(40., 410., false);
    let beyond = place(0., 410.001, false);
    let corner = place(-46., 408., false);
    let mut contacts = vec![];
    let mut fired = vec![];
    let mut hits = vec![];
    while g.tick() < start + 17 {
        g.step(&[]);
        if g.tick() == start + 9 {
            let p = g.battle.shots.iter().find(|p| p.owner == id).unwrap();
            assert_eq!(p.origin, center);
            assert_eq!(p.release_facing, Point::new(0., -1.));
            assert_eq!(p.position, center + Point::new(0., -45.));
            assert_eq!(p.radius, 40.);
            assert!(p.attack_context.empowered);
            assert_eq!(p.target, 0);
            g.battle.actors.get_mut(&moving).unwrap().pos.x += 80.;
        }
        for event in g.drain_events() {
            match event.fact {
                Fact::Fired(owner, _, _) if owner == id => fired.push(event.tick - start),
                Fact::ProjectileHit {
                    source_kind: "apex_turret",
                    target,
                    position,
                    splash,
                    ..
                } => {
                    assert!(splash.is_none());
                    contacts.push((target, position - center));
                }
                Fact::Damage {
                    source,
                    target,
                    lost,
                    ..
                } if source == id => hits.push((event.tick - start, target, lost)),
                _ => {}
            }
        }
    }
    assert_eq!(fired, [9]);
    assert_eq!(
        contacts,
        [
            (near, Point::new(0., -65.)),
            (side, Point::new(40., -135.)),
            (far, Point::new(40., -400.)),
            (corner, Point::new(-40., -400.))
        ]
    );
    assert_eq!(
        hits,
        [
            (10, near, 240),
            (11, side, 240),
            (17, far, 240),
            (17, corner, 240)
        ]
    );
    for target in [outside, air, moving, beyond] {
        assert_eq!(g.battle.actors[&target].hp, 500);
    }
}

#[test]
fn inhibitor_reinforcements_charge_on_cast_and_resolve_once_after_thirty_ticks() {
    for control in [
        None,
        Some(Control::Stun),
        Some(Control::Freeze),
        Some(Control::Stasis),
    ] {
        let mut g = game("inhibitor", 0);
        play(&mut g, "inhibitor", Point::new(380., 820.)).unwrap();
        let owner = g.players[0].active[0].unwrap().caster;
        for _ in 0..20 {
            g.step(&[]);
        }
        let gold = g.players[0].gold;
        cast(&mut g).unwrap();
        let start = g.battle.actors[&owner].card_state.cast.start;
        let completes = !matches!(control, Some(Control::Freeze | Control::Stasis));
        for elapsed in 0..=33 {
            assert_eq!(g.tick(), start + elapsed);
            if elapsed == 29 {
                if let Some(c) = control {
                    // Freeze/stasis expire before the last check. A cancelled summon cannot resume.
                    g.battle.control(owner, c, 3).unwrap();
                }
            }
            let frame = g.battle.snapshot();
            let mut flashes = frame
                .effect_paths
                .iter()
                .filter(|p| p.kind == "inhibitor_reinforcements");
            assert_eq!(
                flashes.next().map(|p| (p.owner, p.start, p.impact)),
                (elapsed < 29 || completes).then_some((owner, start, start + 30)),
                "{control:?} at +{elapsed}"
            );
            assert!(flashes.next().is_none());
            let children: Vec<_> = frame
                .units
                .iter()
                .filter(|u| u.kind == "super_minion")
                .collect();
            assert_eq!(children.len(), usize::from(completes && elapsed >= 30));
            if let Some(child) = children.first() {
                assert_eq!(child.ready_tick, start + 30);
                assert!(frame.effect_paths.iter().any(|p| p.kind == "minion_birth"
                    && p.owner == child.id
                    && p.start == start + 30));
            }
            assert_eq!(g.players[0].gold, gold - 2);
            g.step(&[]);
        }
    }
}

#[test]
fn sun_disc_builds_for_three_seconds_and_reaches_both_bridge_lane_towers() {
    for (lane, x, y, in_range) in [
        (0, 140., 740., true),
        (1, 580., 740., true),
        (0, 140., 780., false),
        (1, 580., 780., false),
    ] {
        let mut g = game("sun_disc", 0);
        play(&mut g, "sun_disc", Point::new(x, y)).unwrap();
        assert_eq!(g.players[0].gold, 3);
        let caster = g.players[0].active[0].unwrap().caster;
        let tower = g.towers[1][lane];
        let a = &g.battle.actors[&caster];
        assert_eq!(a.pos, Point::new(x, y));
        let ready = a.ready_tick;
        assert_eq!(ready - a.deploy_start, 60);
        assert_eq!(a.def.lifecycle.decay_ticks, 800);
        let mut starts = Vec::new();
        let mut shots = Vec::new();
        let mut hits = Vec::new();
        while g.tick() < ready + 55 {
            g.step(&[]);
            for event in g.drain_events() {
                match event.fact {
                    Fact::AttackStarted(id, target) if id == caster && target == tower => {
                        starts.push(event.tick);
                    }
                    Fact::Fired(id, target, _) if id == caster && target == tower => {
                        shots.push(event.tick);
                    }
                    Fact::Damage {
                        source,
                        target,
                        lost,
                        ..
                    } if source == caster && target == tower => {
                        hits.push((event.tick, lost));
                    }
                    _ => {}
                }
            }
        }
        if in_range {
            assert_eq!(starts, [ready, ready + 30]);
            assert_eq!(shots, [ready + 1, ready + 31]);
            // 480 units at 22 per step. The release step already advances the bolt.
            assert_eq!(hits, [(ready + 22, 105), (ready + 52, 105)]);
        } else {
            assert!(starts.is_empty() && shots.is_empty() && hits.is_empty());
        }
    }
}

#[test]
fn sun_disc_clock_and_interrupts_keep_one_projectile_per_release() {
    let arena = || {
        let mut b = practice_field();
        let disc = b
            .spawn(Team::Blue, Point::new(300., 600.), units::unit("sun_disc"))
            .unwrap();
        let foe = b
            .spawn(Team::Red, Point::new(300., 200.), target_dummy(5000))
            .unwrap();
        (b, disc, foe)
    };
    for (rate, first, second) in [(500, 3, 63), (1000, 2, 32), (1500, 1, 21)] {
        let (mut b, disc, _) = arena();
        b.actors.get_mut(&disc).unwrap().empowerment = Some(crate::status::Empowerment {
            movement: 1000,
            attack: rate,
            damage: 1000,
            until: 100,
        });
        for _ in 0..second {
            b.step(&[]);
        }
        let releases: Vec<_> = b
            .drain_events()
            .filter_map(|e| matches!(e.fact, Fact::Fired(id, ..) if id == disc).then_some(e.tick))
            .collect();
        assert_eq!(releases, [first, second]);
    }
    for control in [Control::Stun, Control::Freeze, Control::Stasis] {
        for elapsed in [1, 2] {
            let (mut b, disc, foe) = arena();
            for _ in 0..elapsed {
                b.step(&[]);
            }
            b.control(disc, control, 3).unwrap();
            while b.tick < 26 {
                b.step(&[]);
            }
            let shots: Vec<_> = b
                .drain_events()
                .filter_map(|e| {
                    matches!(e.fact, Fact::Fired(id, ..) if id == disc).then_some(e.tick)
                })
                .collect();
            // Unreleased windup is interrupted. A committed bolt continues.
            assert_eq!(shots, [if elapsed == 1 { 6 } else { 2 }], "{control:?}");
            assert_eq!(b.actors[&foe].hp, 4895);
        }
    }
}

#[test]
fn sun_disc_selects_all_nine_cells_of_either_teams_ruins_only() {
    let card = *battle_cards().iter().find(|c| c.key == "sun_disc").unwrap();
    let deck = representative_deck();
    for map in ["rift", "lowtide-dock"] {
        let mut g = ClassicMatch::on_map(51, [deck, deck], MatchMap::named(map).unwrap()).unwrap();
        let tile = g.map.tile_size;
        for &id in g.towers.iter().flatten() {
            let tower = g.battle.actors[&id].pos;
            let aim = |dx: i32, dy: i32| tower + Point::new(dx as f64, dy as f64) * tile;
            let plan = |g: &ClassicMatch, team, point, phase| {
                g.formation_placements(card, card.key, team, point, phase)
            };
            for team in [Team::Blue, Team::Red] {
                for dx in -2..=2 {
                    for dy in -2..=2 {
                        assert!(plan(&g, team, aim(dx, dy), PlacementPhase::Admission).is_err());
                    }
                }
            }
            g.battle.actors.remove(&id);
            for team in [Team::Blue, Team::Red] {
                for dx in -2i32..=2 {
                    for dy in -2i32..=2 {
                        let point = aim(dx, dy);
                        let result = plan(&g, team, point, PlacementPhase::Admission);
                        if dx.abs().max(dy.abs()) == 2 {
                            assert!(result.is_err(), "{map} {team:?} {point:?}");
                            continue;
                        }
                        let release = plan(&g, team, point, PlacementPhase::Release);
                        for placement in [result, release] {
                            let p = placement.unwrap();
                            assert_eq!((p.center, p.members[0].0), (tower, tower));
                            assert_eq!(p.members[0].1.lifecycle.decay_ticks, 0);
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn sun_disc_on_own_ruins_still_snaps_and_skips_decay() {
    let mut g = game("sun_disc", 0);
    g.battle.actors.remove(&g.towers[0][0]);
    play(&mut g, "sun_disc", Point::new(181., 979.)).unwrap();
    let caster = g.players[0].active[0].unwrap().caster;
    let a = &g.battle.actors[&caster];
    assert_eq!(a.pos, Point::new(140., 1020.));
    assert_eq!(a.ready_tick - a.deploy_start, 60);
    assert_eq!(a.def.lifecycle.decay_ticks, 0);
    assert!(a.bar_indicators(g.tick()).unwrap().ruin_foundation);
    for _ in 0..900 {
        g.battle.step(&[]);
    }
    assert_eq!(g.battle.actors[&caster].hp, 1200);
    g.battle
        .commit(vec![crate::vitals::Change::new(0, caster, -75)]);
    assert_eq!(g.battle.actors[&caster].hp, 1125);
    assert!(
        g.battle.actors[&caster]
            .bar_indicators(g.tick())
            .unwrap()
            .ruin_foundation
    );
}

#[test]
fn mirrored_sun_disc_selects_enemy_ruins_outside_the_deployment_zone() {
    let mut g = game("sun_disc", 0);
    g.players[0].deck[1] = *battle_cards().iter().find(|c| c.key == "mirror").unwrap();
    play(&mut g, "sun_disc", Point::new(380., 820.)).unwrap();
    let ground = &g.battle.actors[&g.players[0].active[0].unwrap().caster];
    assert!(!ground
        .bar_indicators(g.tick())
        .is_some_and(|bar| bar.ruin_foundation));
    g.players[0].gold = 10;
    g.battle.actors.remove(&g.towers[1][0]);
    let tower = Point::new(140., 260.);
    play(&mut g, "mirror", tower + Point::new(40., 40.)).unwrap();
    assert!(g
        .battle
        .effect_paths
        .iter()
        .any(|p| p.kind == "mirror" && p.path == [tower]));
    for _ in 0..deployment::mirror_charge_ticks() {
        g.step(&[]);
    }
    let copy = g
        .battle
        .actors
        .values()
        .find(|a| a.def.key == "sun_disc" && a.pos == tower)
        .unwrap();
    assert_eq!(copy.def.lifecycle.decay_ticks, 0);
    assert!(copy.bar_indicators(g.tick()).unwrap().ruin_foundation);
    assert_eq!(copy.ready_tick - copy.deploy_start, 60);
}

#[test]
fn azir_converting_a_fallen_tower_builds_a_decaying_disc_without_a_skill() {
    use crate::vitals::Change;
    let mut g = game("azir", 0);
    let tower = g.towers[1][0];
    let pos = g.battle.actors[&tower].pos;
    let azir = g
        .battle
        .spawn(Team::Blue, pos + Point::new(0., 160.), units::unit("azir"))
        .unwrap();
    let hit = Attack {
        rules: Some(&roster::rules()["azir"]),
        ..Default::default()
    };
    g.battle.commit(vec![Change::attack(azir, tower, 1, hit)]);
    g.battle.commit(vec![Change::new(0, tower, -9999)]);
    let disc = g
        .battle
        .actors
        .values()
        .find(|a| a.def.key == "sun_disc")
        .unwrap();
    assert_eq!((disc.team, disc.pos), (Team::Blue, pos));
    assert_eq!(disc.ready_tick - disc.deploy_start, 60);
    assert_eq!(disc.def.lifecycle.decay_ticks, 800);
    assert!(!disc
        .bar_indicators(g.tick())
        .is_some_and(|bar| bar.ruin_foundation));
    assert!(disc.card_state.equipped_skill.is_none());
    assert!(g.players[0].active.iter().all(Option::is_none));
}

#[test]
fn solar_aegis_only_protects_friendly_troops_touching_the_shield_circle() {
    use crate::{vitals::Change, Layer, Role};
    let mut g = game("sun_disc", 0);
    play(&mut g, "sun_disc", Point::new(380., 820.)).unwrap();
    let caster = g.players[0].active[0].unwrap().caster;
    let a = &g.battle.actors[&caster];
    assert_eq!(a.def.radius, 50.);
    let origin = a.pos;
    let ready = a.ready_tick;
    while g.tick() <= ready {
        g.step(&[]);
    }
    let mut spawn = |team, x, y, role, layer| {
        let mut d = target_dummy(2200);
        d.role = role;
        d.layer = layer;
        d.radius = 10.;
        g.battle.spawn(team, origin + Point::new(x, y), d).unwrap()
    };
    let edge = spawn(Team::Blue, 280., 0., Role::Troop, Layer::Air);
    let outside = spawn(Team::Blue, -280.01, 0., Role::Troop, Layer::Air);
    let ally = spawn(Team::Blue, 90., 0., Role::Troop, Layer::Ground);
    let enemy = spawn(Team::Red, -90., 0., Role::Troop, Layer::Ground);
    let other = spawn(Team::Blue, 0., 90., Role::Building, Layer::Ground);
    let tower = spawn(Team::Blue, 0., -90., Role::LaneTower, Layer::Ground);
    let nexus = spawn(Team::Blue, 0., 125., Role::Nexus, Layer::Ground);
    g.players[0].gold = 10;
    cast(&mut g).unwrap();
    for id in [caster, enemy, outside, other, tower, nexus] {
        assert_eq!(g.battle.actors[&id].shields.total(), 0, "id {id}");
    }
    let (start, source) = g.battle.actors[&ally].shields.solar_aegis().unwrap();
    assert_eq!(source, caster);
    for id in [ally, edge] {
        let unit = &g.battle.actors[&id];
        assert_eq!(unit.shields.total(), 180);
        assert!(unit
            .audio_states(g.tick())
            .iter()
            .any(|s| s.name == "solar_aegis" && s.looping && s.serial == start));
    }
    let b = &mut g.battle;
    b.actors.get_mut(&ally).unwrap().shields.add(20, start + 10);
    b.commit(vec![Change::delivered(enemy, ally, -20)]);
    assert!(!b.effect_paths.iter().any(|p| p.kind == "solar_block"));
    assert_eq!(b.actors[&ally].shields.total(), 180);
    b.commit(vec![Change::delivered(enemy, ally, -80)]);
    assert_eq!(b.actors[&ally].shields.total(), 100);
    assert!(b.actors[&ally].shields.solar_aegis().is_some());
    b.commit(vec![Change::delivered(enemy, ally, -100)]);
    assert!(!b.effect_paths.iter().any(|p| p.kind == "solar_block"));
    assert!(b.actors[&ally].shields.solar_aegis().is_none());
    assert_eq!(b.actors[&edge].shields.total(), 180);
    b.commit(vec![Change::delivered(enemy, caster, -5000)]);
    b.step(&[]);
    let death = b
        .effect_paths
        .iter()
        .find(|p| p.kind == "sun_disc" && p.owner == caster)
        .unwrap();
    assert!(!b.actors.contains_key(&caster));
    let origin = death.start;
    assert_eq!(death.pose.as_ref().unwrap().cast_end, origin + 16);
    assert_eq!(death.end, origin + 24);
    let has_debris = |b: &crate::Battle| {
        b.effect_paths
            .iter()
            .any(|p| p.kind == "sun_disc" && p.owner == caster)
    };
    // begin_step retires the path just before advancing beyond its exclusive end.
    while b.tick < origin + 24 {
        b.step(&[]);
    }
    assert!(has_debris(b));
    b.step(&[]);
    assert!(!has_debris(b));
    while b.tick < start + 119 {
        b.step(&[]);
    }
    assert_eq!(b.actors[&edge].shields.total(), 180);
    b.step(&[]);
    assert_eq!(b.actors[&edge].shields.total(), 0);
}

#[test]
fn pillar_pays_once_and_stasis_alone_pauses_its_passive_and_decay() {
    let mut g = game("pillar_of_ice", 0);
    let at = Point::new(380., 820.);
    play(&mut g, "pillar_of_ice", at).unwrap();
    assert_eq!(g.players[0].gold, 7);
    let id = g.players[0].active[0].unwrap().caster;
    let p = &g.battle.actors[&id];
    assert_eq!(
        (p.hp, p.def.radius, p.def.lifecycle.footprint),
        (600, 30., 3)
    );
    let ready = p.ready_tick;
    assert_eq!(ready - p.deploy_start, 20);
    assert!(cast(&mut g).is_err());
    let target = g
        .battle
        .spawn(Team::Red, at + Point::new(90., 0.), target_dummy(500))
        .unwrap();
    while g.tick() < ready {
        assert_eq!(g.battle.actors[&id].hp, 600);
        g.step(&[]);
    }
    let gold = g.players[0].gold;
    cast(&mut g).unwrap();
    assert_eq!(g.players[0].gold, gold - 1);
    assert!(cast(&mut g).is_err());
    for c in [Control::Stun, Control::Freeze, Control::Stasis] {
        g.battle.control(id, c, 4).unwrap();
        let hp = g.battle.actors[&id].hp;
        g.step(&[]);
        let suspended = c == Control::Stasis;
        assert_eq!(hp == g.battle.actors[&id].hp, suspended);
        assert_eq!(
            g.battle.actors[&target].effective_slows(),
            if suspended { (1000, 1000) } else { (700, 750) }
        );
        for _ in 0..4 {
            g.step(&[]);
        }
        assert_eq!(g.battle.actors[&target].effective_slows(), (700, 750));
    }
    let hp = g.battle.actors[&id].hp;
    for _ in 0..20 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&id].hp, hp - 30);
}

#[test]
fn tower_damage_pose_and_debris_share_inclusive_thresholds_and_skip_intermediate_stages() {
    for (before, after, expected, effect) in [
        (300, 201, 0, None),
        (201, 200, 1, Some("tower_break_1")),
        (200, 101, 1, None),
        (101, 100, 2, Some("tower_break_2")),
        (300, 50, 2, Some("tower_break_2")),
        (300, 0, 0, None),
    ] {
        let mut field = practice_field();
        let tower = UnitDef {
            key: "princess_tower",
            hp: 300,
            ..UnitDef::ranged()
        };
        let id = field
            .spawn(Team::Red, Point::new(360., 400.), tower)
            .unwrap();
        field.actors.get_mut(&id).unwrap().hp = before;
        field.commit(vec![crate::vitals::Change::new(0, id, after - before)]);
        for team in [Team::Red, Team::Blue] {
            let frame = field.snapshot_for(team);
            let unit = frame.units.iter().find(|u| u.id == id);
            assert_eq!(
                unit.and_then(|u| u.visual.tower_stage),
                (after > 0).then_some(expected)
            );
        }
        let effects: Vec<_> = field
            .effect_paths
            .iter()
            .filter(|p| p.owner == id && p.kind.starts_with("tower_break"))
            .map(|p| p.kind)
            .collect();
        assert_eq!(effects, effect.into_iter().collect::<Vec<_>>());
    }
}
