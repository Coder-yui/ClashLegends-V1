use super::*;
use crate::{Action, Activity, Aim, Battle, Cast, Role, UnitDef};
use Point as P;

fn world() -> Battle {
    Battle::new(Arena::classic()).unwrap()
}
fn idle() -> UnitDef {
    UnitDef {
        action: Action::Idle,
        ..UnitDef::melee()
    }
}
fn tower() -> UnitDef {
    UnitDef {
        role: Role::LaneTower,
        radius: 50.,
        hp: 1_000_000,
        speed: 0.,
        ..idle()
    }
}
fn settle(b: &mut Battle) {
    resolve(&b.map, &mut b.actors, b.tick, false)
}
fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 0.001, "{actual} != {expected}");
}

#[test]
fn growth_uses_wall_clearance_and_passes_pressure_on_without_walk_credit() {
    for gap in [0., 2., 6.] {
        let mut b = world();
        let x = 12. + gap;
        let a = b.spawn(Team::Blue, P::new(x, 300.), idle()).unwrap();
        let c = b.spawn(Team::Blue, P::new(x + 24., 300.), idle()).unwrap();
        settle(&mut b);
        b.actors.get_mut(&a).unwrap().set_radius(15.6);
        b.step(&[]);
        let expected = (x - 1.8).max(15.6); // free pair shares the expansion until the wall takes over
        close(b.actors[&a].pos.x, expected);
        let end = b.actors[&c].pos;
        close(end.x, expected + 27.6);
        assert_eq!(b.actors[&c].contact.walked, 0.);
        b.actors.get_mut(&a).unwrap().set_radius(12.);
        b.step(&[]);
        assert_eq!(b.actors[&c].pos, end);
    }
}
#[test]
fn baron_growth_at_bridge_bank_can_still_chase() {
    let mut b = world();
    let id = b
        .spawn(Team::Blue, P::new(94., 640.), UnitDef::baron_melee())
        .unwrap();
    b.spawn(Team::Red, P::new(140., 500.), idle()).unwrap();
    b.step(&[(
        Team::Blue,
        Cast {
            caster: id,
            aim: Aim::Instant,
        },
    )]);
    close(b.actors[&id].def.radius, 15.6);
    for _ in 1..50 {
        let a = &b.actors[&id];
        assert!(movement::query(&b.map, &[], a).legal(a.pos));
        if a.activity == Activity::Windup {
            return;
        }
        b.step(&[]);
    }
    panic!("grew but could not leave bridge");
}
#[test]
fn narrow_passage_retains_requested_size_until_clear() {
    let mut b = world();
    for r in &mut b.map.ground_obstacles {
        r.min.y = 500.;
        r.max.y = 780.;
    }
    b.spawn(Team::Red, P::new(140., 150.), tower()).unwrap();
    let id = b
        .spawn(Team::Blue, P::new(140., 640.), UnitDef::melee())
        .unwrap();
    settle(&mut b);
    b.actors.get_mut(&id).unwrap().set_radius(75.);
    settle(&mut b);
    let a = &b.actors[&id];
    assert!(a.def.radius < 75. && a.def.radius > 50.);
    close(a.nominal_radius(), 75.);
    assert!(movement::query(&b.map, &[], a).legal(a.pos));
    for _ in 0..110 {
        let previous = b.actors[&id].pos;
        b.step(&[]);
        let a = &b.actors[&id];
        assert!(a.pos.y < previous.y);
        assert!(movement::query(&b.map, &[], a).legal(a.pos));
        if a.contact.requested.is_none() {
            break;
        }
    }
    assert!(b.actors[&id].pos.y < 425.);
    close(b.actors[&id].def.radius, 75.);
    assert!(b.actors[&id].contact.requested.is_none());
}
#[test]
fn fixed_growth_pushes_without_reeling_neighbors_back() {
    let mut b = world();
    let a = b.spawn(Team::Blue, P::new(200., 300.), tower()).unwrap();
    let c = b.spawn(Team::Blue, P::new(263.5, 300.), idle()).unwrap();
    settle(&mut b);
    for radius in [60., 50.] {
        b.actors.get_mut(&a).unwrap().set_radius(radius);
        settle(&mut b);
        close(b.actors[&a].pos.x, 200.);
        close(b.actors[&c].pos.x, 273.5);
    }
}
#[test]
fn identical_contacts_for_birth_blink_landing_and_layer_change() {
    let run = |case| {
        let mut b = world();
        for i in 0..25 {
            b.spawn(
                Team::Blue,
                P::new(250. + 25. * (i % 5) as f64, 250. + 25. * (i / 5) as f64),
                idle(),
            )
            .unwrap();
        }
        let dest = P::new(300., 300.);
        let start = P::new(100., 300.);
        settle(&mut b);
        match case {
            0 => {
                b.spawn(Team::Blue, dest, idle()).unwrap();
            }
            1 => {
                let id = b.spawn(Team::Blue, start, idle()).unwrap();
                settle(&mut b);
                b.blink_to(id, dest, &serde_json::Value::Null).unwrap();
            }
            2 => {
                let id = b.spawn(Team::Blue, start, idle()).unwrap();
                settle(&mut b);
                b.displace(id, P::new(1., 0.), 200., 4000., 0.).unwrap();
            }
            _ => {
                let id = b
                    .spawn(
                        Team::Blue,
                        dest,
                        UnitDef {
                            layer: Layer::Air,
                            ..idle()
                        },
                    )
                    .unwrap();
                settle(&mut b);
                b.replace_form(id, idle(), crate::HealthOnChange::Keep, None)
                    .unwrap();
            }
        }
        b.step(&[]);
        let positions: Vec<_> = b.actors.values().map(|a| a.pos).collect();
        assert!((positions[12] - positions[25]).length() > 23.);
        positions
    };
    let expected = run(0);
    for case in 1..4 {
        let actual = run(case);
        let error = actual
            .iter()
            .zip(&expected)
            .map(|(x, y)| (*x - *y).length())
            .fold(0., f64::max);
        assert!(error < 0.001, "case {case} error {error}");
    }
}
#[test]
fn faster_followers_push_heavy_leaders_and_pass_off_axis() {
    for offset in [0., 12.] {
        let mut b = world();
        b.spawn(Team::Red, P::new(600., 300.), tower()).unwrap();
        let front = b
            .spawn(
                Team::Blue,
                P::new(200., 300.),
                UnitDef {
                    radius: 24.,
                    mass: 8.,
                    speed: 44.,
                    sight: 600.,
                    ..UnitDef::melee()
                },
            )
            .unwrap();
        let rear = b
            .spawn(
                Team::Blue,
                P::new(164., 300. + offset),
                UnitDef {
                    mass: 2.,
                    speed: 60.,
                    sight: 600.,
                    ..UnitDef::melee()
                },
            )
            .unwrap();
        for _ in 0..20 {
            b.step(&[]);
        }
        if offset == 0. {
            close(b.actors[&front].pos.x, 247.2);
            close(b.actors[&rear].pos.x, 211.2);
            close(b.actors[&front].contact.walked, 2.2);
        } else {
            for _ in 20..100 {
                b.step(&[]);
            }
            assert!(b.actors[&rear].pos.x > b.actors[&front].pos.x);
        }
    }
}
#[test]
fn crowd_crosses_bridge_and_reaches_both_sides_of_tower() {
    let mut b = world();
    let center = P::new(140., 260.);
    let tower = b.spawn(Team::Red, center, tower()).unwrap();
    for i in 0..56 {
        b.spawn(
            Team::Blue,
            P::new(102.5 + 25. * (i % 4) as f64, 706. + 25. * (i / 4) as f64),
            UnitDef::melee(),
        )
        .unwrap();
    }
    for _ in 0..400 {
        b.step(&[]);
        for a in b.actors.values().filter(|a| a.id != tower) {
            assert!(movement::query(&b.map, &[], a).legal(a.pos));
            assert!((a.pos - center).length() >= 63.5);
        }
        b.drain_events().for_each(drop);
    }
    let units = b.actors.values().filter(|a| a.id != tower);
    let reach = units
        .clone()
        .filter(|a| (a.pos - center).length() <= a.def.range + a.def.radius + 50. + 1e-6)
        .count();
    let behind = units.clone().filter(|a| a.pos.y < center.y).count();
    let left = units.filter(|a| a.pos.y > 600.).count();
    assert!(
        reach >= 16 && behind >= 6 && left == 0,
        "in range {reach}, behind {behind}, left {left}"
    );
}

#[test]
fn field_is_continuous_and_never_counts_as_walking() {
    let mut b = world();
    let a = b.spawn(Team::Blue, P::new(100., 300.), idle()).unwrap();
    let c = b.spawn(Team::Blue, P::new(150., 300.), idle()).unwrap();
    b.actors.get_mut(&a).unwrap().field_shift = P::new(100., 0.);
    b.step(&[]);
    close(b.actors[&c].pos.x - b.actors[&a].pos.x, 24.);
    close(b.actors[&c].pos.x, 187.);
    close(b.actors[&a].contact.walked, 0.);
    close(b.actors[&c].contact.walked, 0.);
}
#[test]
fn stasis_fixes_only_until_the_last_source_ends() {
    let mut b = world();
    let a = b.spawn(Team::Blue, P::new(100., 300.), idle()).unwrap();
    let c = b.spawn(Team::Blue, P::new(124., 300.), idle()).unwrap();
    for source in [100, 101] {
        b.control_from(c, Control::Stasis, source, 30).unwrap();
    }
    for source in [100, 101] {
        b.remove_control(c, Control::Stasis, source).unwrap();
        b.actors.get_mut(&a).unwrap().field_shift = P::new(6., 0.);
        b.step(&[]);
        close(b.actors[&c].pos.x, if source == 100 { 124. } else { 127. });
    }
}
#[test]
fn interrupted_traversal_rejoins_with_current_size() {
    let mut b = world();
    let id = b.spawn(Team::Blue, P::new(100., 300.), idle()).unwrap();
    let other = b.spawn(Team::Blue, P::new(150., 300.), idle()).unwrap();
    b.displace(id, P::new(1., 0.), 200., 1000., 0.).unwrap();
    b.step(&[]);
    assert_eq!(b.actors[&other].pos, b.actors[&id].pos);
    b.actors.get_mut(&id).unwrap().set_radius(18.);
    b.control(id, Control::Stasis, 2).unwrap();
    b.step(&[]);
    let a = &b.actors[&id];
    assert!(a.flight.is_none());
    close(a.pos.x, 150.);
    close((b.actors[&other].pos - a.pos).length(), 30.);
}

#[test]
fn expanding_structure_cannot_eject_a_neighbor_through_a_wall() {
    let mut b = world();
    b.map.land_obstacles.push(crate::Rect {
        min: P::new(275., 0.),
        max: P::new(276., 600.),
    });
    let id = b.spawn(Team::Blue, P::new(200., 300.), tower()).unwrap();
    let peer = b
        .spawn(
            Team::Blue,
            P::new(263., 300.),
            UnitDef {
                radius: 11.,
                ..idle()
            },
        )
        .unwrap();
    settle(&mut b);
    b.actors.get_mut(&id).unwrap().set_radius(82.);
    settle(&mut b);
    let a = &b.actors[&peer];
    assert!(a.pos.x < 264.);
    assert!(movement::query(&b.map, &movement::blockers(&b.actors), a).legal(a.pos));
}

#[test]
fn bridge_crowds_do_not_turn_in_place() {
    use std::collections::VecDeque;
    for count in [32, 64, 128] {
        let mut b = world();
        let mut traces = BTreeMap::new();
        for i in 0..count {
            let row = i / 2;
            let offset = (row / 8) as f64 * 25.;
            let (team, y) = if i % 2 == 0 {
                (Team::Blue, 800. + offset)
            } else {
                (Team::Red, 480. - offset)
            };
            let def = UnitDef {
                hp: 10000,
                sight: 600.,
                ..if row % 4 == 0 {
                    UnitDef::ranged()
                } else {
                    UnitDef::melee()
                }
            };
            let id = b
                .spawn(team, P::new(80. + (row % 8) as f64 * 23., y), def)
                .unwrap();
            traces.insert(id, VecDeque::new());
        }
        for _ in 0..240 {
            b.step(&[]);
            for a in b.actors.values() {
                assert!(movement::query(&b.map, &[], a).legal(a.pos));
                let trace = traces.get_mut(&a.id).unwrap();
                trace.push_back((a.target, a.activity, a.pos, a.facing));
                if trace.len() > 11 {
                    trace.pop_front();
                }
                if trace.len() < 11
                    || !matches!(a.activity, Activity::Chase | Activity::March)
                    || trace.iter().any(|s| s.0 != a.target || s.1 != a.activity)
                {
                    continue;
                }
                let (mut path, mut turn) = (0., 0.);
                for (prev, next) in trace.iter().zip(trace.iter().skip(1)) {
                    path += (next.2 - prev.2).length();
                    turn += (prev.3.x * next.3.y - prev.3.y * next.3.x).atan2(prev.3.dot(next.3));
                }
                assert!(
                    path >= a.def.radius || turn.abs() < std::f64::consts::TAU,
                    "{count} units, actor {} tick {}: path {path}, rotation {turn}",
                    a.id,
                    b.tick
                );
            }
            b.drain_events().for_each(drop);
        }
    }
}

#[test]
fn phasing_is_symmetric_and_returns_to_normal_contacts_when_removed() {
    for reverse in [true, false] {
        let mut b = world();
        let ghost = UnitDef {
            rules: crate::classic::units::unit("kassadin").rules,
            ..idle()
        };
        let mut defs = [ghost, idle()];
        if reverse {
            defs.reverse();
        }
        let [first, second] = defs;
        let a = b.spawn(Team::Blue, P::new(100., 300.), first).unwrap();
        let c = b.spawn(Team::Red, P::new(100., 300.), second).unwrap();
        settle(&mut b);
        assert_eq!(b.actors[&a].pos, b.actors[&c].pos);
        b.actors
            .get_mut(&if reverse { c } else { a })
            .unwrap()
            .def
            .rules = None;
        settle(&mut b);
        close((b.actors[&a].pos - b.actors[&c].pos).length(), 24.);
    }
}
