use super::*;
use crate::Cast;

const START: Point = Point { x: 380., y: 600. };

fn slash_field(kind: &'static str, position: Point) -> (Battle, Id) {
    let mut field = practice_field();
    let mut def = units::unit(kind);
    def.action = crate::Action::Idle;
    def.skill = Some(abilities::carried(
        &roster::rules()[kind]["active_skills"][0],
    ));
    let id = field.spawn(Team::Blue, position, def).unwrap();
    field.actors.get_mut(&id).unwrap().facing = Point::new(0., -1.);
    (field, id)
}

#[test]
fn kayn_commands_and_paused_casts_share_distance_and_fractional_recovery() {
    for (kind, steps) in [
        ("kayn", 8.6),
        ("kayn_assassin", 8.6 * 68. / 88.),
        ("kayn_slayer", 8.6),
    ] {
        for (speed, change) in [(1000, 0), (500, 0), (1500, 0), (500, 3), (1500, 3)] {
            let (mut command, a) = slash_field(kind, START);
            let (mut paused, b) = slash_field(kind, START);
            let input = Cast {
                caster: a,
                aim: crate::Aim::Instant,
            };
            let factor = f64::from(speed) / 1000.;
            let landing = f64::from(change) + (steps - f64::from(change)) / factor;
            let hit = (landing + 5.6).ceil() as u64;
            let lock = (landing + 11.4).ceil() as u64;
            // A change after three complete strides affects stride four.
            let first_adjusted = if change == 0 { 0 } else { change as u64 + 1 };
            for age in 0..=lock {
                if age == first_adjusted {
                    for (world, id) in [(&mut command, a), (&mut paused, b)] {
                        if speed < 1000 {
                            world.apply_slow(id, 0, speed, 1000, 100);
                        } else if speed > 1000 {
                            world.actors.get_mut(&id).unwrap().move_haste =
                                Some(crate::model::MoveHaste {
                                    until: 100,
                                    rate: speed,
                                    wave_start: None,
                                });
                        }
                    }
                }
                if age == 0 {
                    command.step(&[(Team::Blue, input)]);
                    paused.step(&[]);
                    paused
                        .cast(Team::Blue, Cast { caster: b, ..input }, &mut vec![])
                        .unwrap();
                } else {
                    command.step(&[]);
                    paused.step(&[]);
                }
                let actor = &command.actors[&a];
                let other = &paused.actors[&b];
                assert_eq!(actor.pos, other.pos);
                let clock = &actor.card_state.cast;
                let [offset, rate, stop] = clock.slash.unwrap();
                assert_eq!(clock.slash, other.card_state.cast.slash);
                let t = age as f64;
                let p =
                    (t.min(f64::from(change)) + factor * (t - f64::from(change)).max(0.)) / steps;
                assert!(
                    (actor.pos.y - (START.y - 120. * p.min(1.))).abs() < 1e-6,
                    "{kind} {speed} after {change} at {age}: {:?} vs {p}",
                    actor.pos
                );
                assert_eq!(actor.flight.is_some(), t < landing);
                if t < landing {
                    assert!((offset + rate * t - p).abs() < 1e-7);
                }
                if t > f64::from(change) || change == 0 {
                    assert!((stop - landing).abs() < 1e-7);
                    assert_eq!((clock.impact_tick, clock.end), (1 + hit, 1 + lock));
                }
                assert_eq!(clock.attack_locked(command.tick), age < lock);
                assert_eq!(clock.move_locked(command.tick), age < lock);
            }
            for world in [&mut command, &mut paused] {
                let spins: Vec<_> = world
                    .drain_events()
                    .filter_map(|e| {
                        matches!(
                            e.fact,
                            Fact::ActionPhase {
                                phase: "active:spin",
                                ..
                            }
                        )
                        .then_some(e.tick)
                    })
                    .collect();
                assert_eq!(spins, [hit + 1]);
            }
        }
    }
}

#[test]
fn kayn_cannot_hit_a_path_when_facing_out_of_the_arena() {
    let start = Point::new(300., units::unit("kayn").radius);
    let (mut field, caster) = slash_field("kayn", start);
    let mut target = target_dummy(500);
    target.radius = 18.;
    let id = field
        .spawn(Team::Red, start + Point::new(0., 37.5), target)
        .unwrap();
    field.step(&[(
        Team::Blue,
        Cast {
            caster,
            aim: crate::Aim::Instant,
        },
    )]);
    let a = &field.actors[&caster];
    assert!(a.flight.is_none() && a.card_state.mobility.sweep.is_none());
    assert_eq!(a.card_state.cast.slash, Some([0.; 3]));
    assert_eq!(a.card_state.cast.end, 13);
    for _ in 0..5 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&id].hp, 500);
    field.step(&[]);
    assert_eq!(field.actors[&id].hp, 410);
}

#[test]
fn root_rejects_mobility_before_payment_and_rechecks_a_reserved_cast() {
    for (kind, choice) in [
        ("graves", 0),
        ("kayn", 0),
        ("ornn", 0),
        ("xin", 1),
        ("belveth", 0),
    ] {
        for reserved in [false, true] {
            let mut g = game(kind, choice);
            play(&mut g, kind, Point::new(300., 980.)).unwrap();
            for _ in 0..25 {
                g.step(&[]);
            }
            let before = g.hand_view(0);
            let active = before.active[0].unwrap();
            let id = active.caster;
            let input = Input {
                team: Team::Blue,
                sequence: before.acknowledged + 1,
                intent: Intent::Activate {
                    slot: 0,
                    aim: Aim::Instant,
                },
            };
            assert!(!g.view(Team::Blue).buttons[0].as_ref().unwrap().locked);
            let due = reserved.then(|| g.schedule(g.tick(), input).unwrap());
            g.battle.control(id, Control::Root, 30).unwrap();
            assert!(g.view(Team::Blue).buttons[0].as_ref().unwrap().locked);
            let blocked = MatchError::Rule(Error::Controlled);
            if let Some(due) = due {
                assert!(g.players[0].gold < before.gold);
                while g.tick() < due {
                    g.step(&[]);
                }
                let events = g.take_completions();
                assert_eq!(events.len(), 1);
                assert_eq!(events[0].2, Err(blocked), "{kind}");
            } else {
                assert_eq!(g.schedule(g.tick(), input), Err(blocked), "{kind}");
            }
            assert_eq!(g.players[0].gold, before.gold);
            assert_eq!(g.players[0].active[0], Some(active));
            let a = &g.battle.actors[&id];
            assert!(a.flight.is_none() && a.card_state.mobility.prepared_charge.is_none());
            assert_eq!(a.card_state.cast.uses, 0);
        }
    }
    // Crescent Guard is still available under the same control.
    let mut g = game("xin", 0);
    play(&mut g, "xin", Point::new(300., 980.)).unwrap();
    for _ in 0..25 {
        g.step(&[]);
    }
    let source = g.hand_view(0).active[0].unwrap().caster;
    g.battle.control(source, Control::Root, 20).unwrap();
    assert!(!g.view(Team::Blue).buttons[0].as_ref().unwrap().locked);
    cast(&mut g).unwrap();
}

#[test]
fn root_withdraws_only_unfinished_dashes_and_keeps_an_armed_charge() {
    for (key, elapsed, interrupted) in [
        ("kayn", 3, true),
        ("kayn", 9, false),
        ("kayn_assassin", 7, false),
        ("kayn_slayer", 1, true),
        ("ornn", 2, true),
        ("ornn", 9, true),
        ("ornn", 18, false),
        ("graves", 3, true),
        ("graves", 8, false),
    ] {
        let (mut b, id) = slash_field(key, START);
        b.step(&[(
            Team::Blue,
            Cast {
                caster: id,
                aim: Aim::Instant,
            },
        )]);
        for _ in 0..elapsed {
            b.step(&[]);
        }
        let prior = b.actors[&id].card_state.cast.end;
        b.control(id, Control::Root, 1).unwrap();
        let a = &b.actors[&id];
        assert!(
            a.flight.is_none() && a.card_state.mobility.sweep.is_none(),
            "{key} {elapsed}"
        );
        assert_eq!(
            a.card_state.cast.end,
            if interrupted { b.tick } else { prior },
            "{key} {elapsed}"
        );
        let stopped = a.pos;
        for _ in 0..25 {
            b.step(&[]);
        }
        assert_eq!(b.actors[&id].pos, stopped);
        let events: Vec<_> = b.drain_events().map(|e| e.fact).collect();
        assert_eq!(
            events
                .iter()
                .filter(|e| matches!(e, Fact::CastInterrupted { .. }))
                .count(),
            usize::from(interrupted)
        );
        if key.starts_with("kayn") {
            assert_eq!(
                events.iter().any(|e| matches!(
                    e,
                    Fact::ActionPhase {
                        phase: "active:spin",
                        ..
                    }
                )),
                !interrupted
            );
        }
    }
    let mut b = practice_field();
    let mut def = units::unit("xin");
    def.skill = Some(abilities::carried(
        &roster::rules()["xin"]["active_skills"][1],
    ));
    let id = b.spawn(Team::Blue, START, def).unwrap();
    b.step(&[(
        Team::Blue,
        Cast {
            caster: id,
            aim: Aim::Instant,
        },
    )]);
    let a = &b.actors[&id];
    assert!(crate::skills::activation_locked(
        a,
        a.def.skill.as_ref().unwrap(),
        b.tick
    ));
    b.control(id, Control::Root, 10).unwrap();
    b.spawn(Team::Red, START + Point::new(0., -150.), target_dummy(1000))
        .unwrap();
    while b.actors[&id].has(Control::Root) {
        assert!(b.actors[&id].card_state.mobility.prepared_charge.is_some());
        b.step(&[]);
    }
    let a = &b.actors[&id];
    assert!(a.flight.is_some() && a.card_state.mobility.sweep.is_some());
    assert!(a.card_state.mobility.prepared_charge.is_none());
    b.control(id, Control::Root, 10).unwrap();
    assert!(b.actors[&id].card_state.mobility.sweep.is_none());
    assert!(b.drain_events().any(
        |e| matches!(e.fact,Fact::CastInterrupted{action:"charge_strike",start,..}if start==e.tick)
    ));
}
