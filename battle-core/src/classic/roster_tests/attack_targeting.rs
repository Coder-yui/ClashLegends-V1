//! Exercise the public cast -> selection -> release -> contact path.
use super::*;
use crate::{Activity, Cast, Trajectory};

const AT: Point = Point { x: 360., y: 540. };

fn arena(key: &'static str) -> (Battle, Id) {
    let mut field = practice_field();
    let mut def = units::unit(key);
    def.speed = 0.;
    if let Some(skill) = roster::rules()[key]["active_skills"].get(0) {
        def.skill = Some(abilities::carried(skill));
    }
    let source = field.spawn(Team::Blue, AT, def).unwrap();
    (field, source)
}

fn dummy(field: &mut Battle, source: Id, gap: f64) -> Id {
    let target = target_dummy(5000);
    let offset = gap + field.actors[&source].def.radius + target.radius;
    field
        .spawn(Team::Red, AT + Point::new(offset, 0.), target)
        .unwrap()
}

fn activate(field: &mut Battle, source: Id) {
    field.step(&[(
        Team::Blue,
        Cast {
            caster: source,
            aim: Aim::Instant,
        },
    )]);
    assert!(field.actors[&source].next_skill > field.tick);
}

fn until(field: &mut Battle, step: u64) {
    while field.tick < step {
        field.step(&[]);
    }
}

#[test]
fn replacement_restarts_windup_only_for_the_same_legal_target_at_the_new_reach() {
    for (key, start, reach) in [
        ("darius", 32., 35.),
        ("teemo", 150., 160.),
        ("reksai", 39., 56.),
    ] {
        for extra in [20., 20.01] {
            let (mut field, source) = arena(key);
            let target = dummy(&mut field, source, start);
            field.step(&[]);
            let old = field.actors[&source].attack.unwrap();
            assert!(!old.released);
            field.actors.get_mut(&target).unwrap().pos.x += reach + extra - start;
            activate(&mut field, source);
            let a = &field.actors[&source];
            assert!(a.card_state.attacks.empowered.is_some());
            if extra > 20. {
                assert!(a.attack.is_none(), "{key} started outside the allowance");
                continue;
            }
            let new = a.attack.unwrap();
            assert!(new.empowered && !new.released);
            assert_eq!((new.start, new.planned_target), (field.tick, target));
            assert!(old.start < new.start);
            until(&mut field, new.release);
            assert!(field.actors[&source].attack.unwrap().released);
            assert_eq!(field.drain_events().filter(|e| matches!(e.fact, Fact::AttackReleased { source: id, .. } if id == source)).count(), 1);
            match key {
                "darius" => assert_eq!(field.actors[&target].hp, 4820),
                "teemo" => assert_eq!(field.shots[0].tracked_target(), Some(target)),
                "reksai" => assert_eq!(field.actors[&target].hp, 4910),
                _ => unreachable!(),
            }
        }
    }
}

#[test]
fn replacing_on_the_release_step_rechecks_distance_at_the_new_release() {
    let (mut field, source) = arena("darius");
    let target = dummy(&mut field, source, 32.);
    field.step(&[]);
    let due = field.actors[&source].attack.unwrap().release;
    until(&mut field, due - 1);
    field.actors.get_mut(&target).unwrap().pos.x += 13.;
    activate(&mut field, source);
    let swing = field.actors[&source].attack.unwrap();
    assert!(swing.empowered && swing.start == due && swing.release > due);
    // Moving out of the new swing's allowance cancels it. Replacing the
    // previous swing must not have dealt damage or spent the prepared blow.
    field.actors.get_mut(&target).unwrap().pos.x += 10.01;
    until(&mut field, swing.release);
    let a = &field.actors[&source];
    assert!(a.attack.is_none());
    assert_eq!(a.card_state.attacks.empowered.unwrap().1, 1);
    assert_eq!(field.actors[&target].hp, 5000);
    assert!(!field.drain_events().any(|event| matches!(
        event.fact, Fact::AttackReleased { source: id, .. } if id == source
    )));
}

#[test]
fn early_activation_and_interruptions_cannot_grant_a_fresh_start_extra_reach() {
    let (mut field, source) = arena("darius");
    activate(&mut field, source);
    assert!(field.actors[&source].attack.is_none());
    let target = dummy(&mut field, source, 45.);
    field.step(&[]);
    assert!(field.actors[&source].attack.is_none());
    field.actors.get_mut(&target).unwrap().pos.x -= 10.;
    field.step(&[]);
    assert!(field.actors[&source].pending_release().is_some());
    field.control(source, Control::Stun, 2).unwrap();
    field.actors.get_mut(&target).unwrap().pos.x += 10.;
    until(&mut field, 30);
    let a = &field.actors[&source];
    assert!(a.attack.is_none());
    assert_eq!(a.card_state.attacks.empowered.unwrap().1, 1);
    assert_eq!(field.actors[&target].hp, 5000);
}

#[test]
fn neither_retarget_nor_a_completed_swing_can_lend_distance_to_a_new_attack() {
    for released in [false, true] {
        let (mut field, source) = arena("darius");
        let old = dummy(&mut field, source, 32.);
        field.step(&[]);
        if released {
            let release = field.actors[&source].attack.unwrap().release;
            until(&mut field, release);
            field.actors.get_mut(&old).unwrap().pos.x += 13.;
            activate(&mut field, source);
        } else {
            field.control(old, Control::Stasis, 50).unwrap();
            field.actors.get_mut(&old).unwrap().pos.y += 90.;
            let new = dummy(&mut field, source, 45.);
            field.step(&[]);
            assert_eq!(field.actors[&source].target, Some(new));
        }
        assert!(field.actors[&source].attack.is_none());
    }
}

#[test]
fn a_committed_direction_needs_no_live_reference_and_still_checks_the_strip() {
    for (interrupted, blind) in [(false, false), (true, false), (false, true)] {
        let (mut field, source) = arena("soul_tentacle");
        let reference = dummy(&mut field, source, 110.);
        field.step(&[]);
        let release = field.actors[&source].attack.unwrap().release;
        field.commit(vec![crate::vitals::Change::new(source, reference, -9999)]);
        assert!(!field.actors.contains_key(&reference));
        // The new nearest target is outside the telegraph. A more distant
        // body walks into it beyond the normal range for starting a slap.
        let side = field
            .spawn(Team::Red, AT + Point::new(0., 100.), target_dummy(5000))
            .unwrap();
        let far = dummy(&mut field, source, 220.);
        if interrupted {
            field.control(source, Control::Stun, 100).unwrap();
        }
        if blind {
            field.apply_blind(source, 1);
        }
        until(&mut field, release);
        assert_eq!(field.actors[&far].hp, if interrupted { 5000 } else { 4820 });
        assert_eq!(field.actors[&side].hp, 5000);
        assert_eq!(
            field.actors[&source].attack.is_some_and(|s| s.released),
            !interrupted
        );
        let mut releases = vec![];
        let mut misses = vec![];
        for event in field.drain_events() {
            match event.fact {
                Fact::AttackReleased {
                    source: id, target, ..
                } if id == source => releases.push(target),
                Fact::Missed { source: id, target } if id == source => misses.push(target),
                _ => {}
            }
        }
        assert_eq!(releases, vec![0; usize::from(!interrupted)]);
        assert!(misses.is_empty());
        assert_eq!(field.actors[&source].blind, u8::from(blind));
    }
}

#[test]
fn a_wave_uses_the_launch_aim_even_if_the_homing_half_loses_its_target() {
    let (mut field, source) = arena("kayle_ranged");
    let target = dummy(&mut field, source, 175.);
    field.step(&[]);
    let release = field.actors[&source].attack.unwrap().release;
    field.actors.get_mut(&target).unwrap().pos.x += 35.;
    until(&mut field, release);
    assert!(matches!(field.shots[0].trajectory, Trajectory::Homing));
    assert_eq!(field.classic.attack_waves.len(), 1);
    field.control(target, Control::Stasis, 80).unwrap();
    assert!(field.shots.is_empty());
    let other = dummy(&mut field, source, 105.);
    until(&mut field, release + 16);
    assert_eq!(field.actors[&target].hp, 5000);
    assert_eq!(field.actors[&other].hp, 4945);
}

#[test]
fn a_trigger_only_attack_can_finish_and_miss_its_original_target() {
    let (mut field, source) = arena("hecarim");
    // His normal radius covers his entire tolerance band. Shrink only this
    // fixture's damage area to make an otherwise unreachable boundary visible.
    let mut spec = roster::rules()["hecarim"].clone();
    spec["attack_self_radius"] = 60.into();
    field.actors.get_mut(&source).unwrap().def.rules = Some(Box::leak(Box::new(spec)));
    let target = dummy(&mut field, source, 32.);
    field.step(&[]);
    let release = field.actors[&source].attack.unwrap().release;
    field.actors.get_mut(&target).unwrap().pos.x += 20.;
    let other = field
        .spawn(Team::Red, AT + Point::new(-55., 0.), target_dummy(5000))
        .unwrap();
    until(&mut field, release);
    assert_eq!(field.actors[&source].activity, Activity::Recover);
    assert_eq!(field.actors[&target].hp, 5000);
    assert_eq!(field.actors[&other].hp, 4920);
}

#[test]
fn a_range_override_changes_only_the_release_boundary() {
    for (extra, hit) in [(7.5, true), (7.51, false)] {
        let (mut field, source) = arena("darius");
        let mut spec = roster::rules()["darius"].clone();
        spec["release_tolerance"] = (-1).into();
        assert!(crate::rule_fields::validate(&spec).is_err());
        spec["release_tolerance"] = 7.5.into();
        crate::rule_fields::validate(&spec).unwrap();
        field.actors.get_mut(&source).unwrap().def.rules = Some(Box::leak(Box::new(spec)));
        let target = dummy(&mut field, source, 35. + extra);
        field.step(&[]);
        assert!(field.actors[&source].attack.is_none());
        field.actors.get_mut(&target).unwrap().pos.x -= extra;
        field.step(&[]);
        let due = field.actors[&source].attack.unwrap().release;
        field.actors.get_mut(&target).unwrap().pos.x += extra;
        until(&mut field, due);
        assert_eq!(field.actors[&target].hp < 5000, hit);
    }
}

#[test]
fn a_prepared_charge_inherits_one_target_once_and_keeps_its_own_range() {
    for (old, gap, launched) in [
        (false, 170., false),
        (true, 180., true),
        (true, 180.01, false),
    ] {
        let (mut field, source) = arena("xin");
        let a = field.actors.get_mut(&source).unwrap();
        a.def.skill = Some(abilities::carried(
            &roster::rules()["xin"]["active_skills"][1],
        ));
        let target = dummy(&mut field, source, if old { 36. } else { gap });
        field.step(&[]);
        assert_eq!(field.actors[&source].pending_release().is_some(), old);
        if old {
            field.actors.get_mut(&target).unwrap().pos.x += gap - 36.;
        }
        activate(&mut field, source);
        field.step(&[]);
        let a = &field.actors[&source];
        assert_eq!(a.card_state.mobility.sweep.is_some(), launched);
        if !launched {
            field.actors.get_mut(&target).unwrap().pos.x += 170. - gap;
            field.step(&[]);
            assert!(field.actors[&source]
                .card_state
                .mobility
                .prepared_charge
                .is_some());
            field.actors.get_mut(&target).unwrap().pos.x -= 10.;
            field.step(&[]);
            assert!(field.actors[&source].card_state.mobility.sweep.is_some());
        }
    }
}

#[test]
fn hook_uses_its_existing_break_range_only_after_acquisition() {
    for (gap, launched) in [(220., true), (220.01, false)] {
        let (mut field, source) = arena("blitzcrank");
        let target = dummy(&mut field, source, 190.);
        field.step(&[]);
        assert!(field.actors[&source].card_state.cast.preparation.is_none());
        field.actors.get_mut(&target).unwrap().pos.x -= 10.;
        field.step(&[]);
        let end = field.actors[&source]
            .card_state
            .cast
            .preparation
            .unwrap()
            .end;
        field.actors.get_mut(&target).unwrap().pos.x += gap - 180.;
        until(&mut field, end);
        assert_eq!(
            field
                .effect_paths
                .iter()
                .any(|p| p.owner == source && p.kind == "hook"),
            launched
        );
        assert_eq!(
            field.actors[&source].card_state.cast.attack_locked(end),
            launched
        );
        // Aiming does not fire the hook. The launch cue and the body
        // must agree on the release and the end of the return.
        let starts: Vec<_> = field
            .drain_events()
            .filter_map(|e| match e.fact {
                Fact::ActionPhase {
                    phase: "pull:start",
                    ..
                } => Some(e.tick),
                _ => None,
            })
            .collect();
        assert_eq!(starts, if launched { vec![end] } else { vec![] });
        let action = field.actors[&source].visual_state(end).action;
        assert_eq!(
            action,
            launched.then_some(("auto_pull", end - 20, end + 12))
        );
        if launched {
            until(&mut field, end + 11);
            assert_eq!(field.actors[&source].visual_state(end + 11).action, action);
            until(&mut field, end + 12);
            assert_eq!(field.actors[&source].visual_state(end + 12).action, None);
        }
    }
}

#[test]
fn a_targeted_rush_rechecks_its_building_before_committing_to_travel() {
    for (gap, launched) in [(220., true), (220.01, false)] {
        let (mut field, source) = arena("rift_herald");
        let mut building = target_dummy(5000);
        building.role = Role::Building;
        let distance = 200. + field.actors[&source].def.radius + building.radius;
        let target = field
            .spawn(Team::Red, AT + Point::new(distance, 0.), building)
            .unwrap();
        field.step(&[]);
        let end = field.actors[&source]
            .card_state
            .cast
            .preparation
            .unwrap()
            .end;
        field.actors.get_mut(&target).unwrap().pos.x += gap - 200.;
        until(&mut field, end);
        let a = &field.actors[&source];
        assert_eq!(a.card_state.mobility.sweep.is_some(), launched);
        assert_eq!(a.card_state.mobility.rush_used, launched);
    }
}

#[test]
fn facing_casts_can_start_without_a_target_and_sample_the_area_later() {
    for key in ["sett", "gnar"] {
        let (mut field, source) = arena(key);
        field.actors.get_mut(&source).unwrap().facing = Point::new(1., 0.);
        activate(&mut field, source);
        let cast = &field.actors[&source].card_state.cast;
        let impact = cast.impact_tick;
        assert!(impact > field.tick);
        assert!(field.actors[&source].target.is_none());
        let target = dummy(&mut field, source, 70.);
        until(&mut field, impact);
        assert!(field.actors[&target].hp < 5000, "{key}");
        assert!(field.actors[&source].attack.is_none());
    }
}

#[test]
fn a_rush_clips_to_the_first_solid_body_in_each_live_step() {
    for case in [
        "normal",
        "ally",
        "enemy",
        "stasis",
        "air",
        "frozen_target",
        "thawed_target",
        "lost",
        "replacement",
        "shield",
    ] {
        let (mut b, source) = arena("rift_herald");
        let mut tower = target_dummy(5000);
        tower.role = Role::Building;
        let goal = b
            .spawn(Team::Red, AT + Point::new(228., 0.), tower.clone())
            .unwrap();
        until(&mut b, 52);
        assert!(b.actors[&source].flight.is_some());
        let mut interceptor = None;
        if matches!(case, "lost" | "replacement") {
            b.commit(vec![crate::vitals::Change::new(source, goal, -6000)]);
        }
        match case {
            "ally" | "enemy" | "replacement" | "stasis" | "air" => {
                let mut unit = tower;
                if matches!(case, "air" | "stasis") {
                    unit.role = Role::Troop;
                }
                if case == "air" {
                    unit.layer = crate::Layer::Air;
                }
                let mid = b
                    .spawn(
                        if case == "ally" {
                            Team::Blue
                        } else {
                            Team::Red
                        },
                        AT + Point::new(125., 0.),
                        unit,
                    )
                    .unwrap();
                if matches!(case, "stasis" | "air") {
                    b.control(mid, Control::Stasis, 30).unwrap();
                }
                interceptor = Some(mid);
            }
            "frozen_target" | "thawed_target" => b
                .control(
                    goal,
                    Control::Stasis,
                    if case == "thawed_target" { 2 } else { 30 },
                )
                .unwrap(),
            "shield" => b.actors.get_mut(&goal).unwrap().effect_shield_until = 100,
            _ => {}
        }
        let behind = b
            .spawn(Team::Red, AT + Point::new(172., 32.), target_dummy(5000))
            .unwrap();
        while b.actors[&source].flight.is_some() && b.tick < 65 {
            b.step(&[]);
        }
        let a = &b.actors[&source];
        let crash = matches!(
            case,
            "enemy" | "normal" | "air" | "thawed_target" | "replacement" | "shield"
        );
        assert!(
            a.card_state.mobility.rush_used && a.card_state.cast.recovery_until > b.tick,
            "{case}"
        );
        let ready = a.card_state.cast.recovery_until;
        let skill = a.def.skill.as_ref().unwrap();
        assert_eq!(a.skill_ready_tick(), ready);
        assert!(
            crate::skills::activation_locked(a, skill, ready - 1),
            "{case}"
        );
        assert!(!crate::skills::activation_locked(a, skill, ready), "{case}");
        assert_eq!(a.hp, if crash { 1400 } else { 2000 }, "{case}");
        assert_eq!(
            b.actors
                .values()
                .filter(|a| a.def.key == "voidmite")
                .count(),
            if crash { 6 } else { 0 },
            "{case}"
        );
        if let Some(mid) = interceptor {
            assert_eq!(
                b.actors[&mid].hp,
                if matches!(case, "enemy" | "replacement") {
                    4500
                } else {
                    5000
                },
                "{case}"
            );
            if case != "air" {
                assert!(a.pos.x < AT.x + 125.);
                assert_eq!(b.actors[&behind].hp, 5000);
            }
        }
        if let Some(t) = b.actors.get(&goal) {
            assert_eq!(
                t.hp,
                if matches!(case, "normal" | "air" | "thawed_target") {
                    4500
                } else {
                    5000
                },
                "{case}"
            );
            assert_eq!(t.effect_shield_until, 0);
        }
        assert_eq!(
            b.drain_events()
                .filter(|e| matches!(
                    e.fact,
                    Fact::ActionPhase {
                        phase: "rush:hit",
                        ..
                    }
                ))
                .count(),
            usize::from(crash),
            "{case}"
        );
    }
}

#[test]
fn a_blocked_preparation_cannot_spend_the_passive_or_loop_in_place() {
    for before in [true, false] {
        let (mut b, source) = arena("rift_herald");
        let mut tower = target_dummy(5000);
        tower.role = Role::Building;
        b.spawn(Team::Red, AT + Point::new(230., 0.), tower.clone())
            .unwrap();
        if !before {
            until(&mut b, 30);
        }
        let wall = b
            .spawn(Team::Blue, AT + Point::new(116., 0.), tower)
            .unwrap();
        until(&mut b, 52);
        let a = &b.actors[&source];
        assert!(a.card_state.cast.preparation.is_none() && !a.card_state.mobility.rush_used);
        b.commit(vec![crate::vitals::Change::new(source, wall, -6000)]);
        b.step(&[]);
        assert!(b.actors[&source].card_state.cast.preparation.is_some());
    }
}

#[test]
fn samira_keeps_the_weapon_clock_during_cc_and_exits_inferno_with_guns() {
    for control in [Control::Freeze, Control::Stasis, Control::Stun] {
        let (mut field, source) = arena("samira");
        let target = dummy(&mut field, source, 20.);
        let stance = |b: &Battle| b.actors[&source].visual_state(b.tick).stance;
        for _ in 0..40 {
            field.step(&[]);
            if field.actors[&source].attack.is_some_and(|a| a.released) {
                break;
            }
        }
        let release = field.tick;
        field.actors.remove(&target);
        until(&mut field, release + 87);
        assert_eq!(stance(&field), Some((2, release)));
        field.control(source, control, 4).unwrap();
        for _ in 0..4 {
            field.step(&[]);
            assert_eq!(stance(&field), None);
        }
        field.step(&[]);
        assert_eq!(stance(&field), Some((2, release + 4)));
        let a = field.actors.get_mut(&source).unwrap();
        a.gain_resource(5., field.tick);
        activate(&mut field, source);
        let end = field.actors[&source].card_state.cast.end;
        until(&mut field, end - 1);
        assert_eq!(stance(&field), None);
        field.step(&[]);
        assert_eq!(stance(&field), Some((0, end - 1)));
    }
}

#[test]
fn reload_pose_uses_the_magazine_clock_through_a_freeze() {
    let (mut field, source) = arena("graves");
    dummy(&mut field, source, 70.);
    for _ in 0..40 {
        field.step(&[]);
        if field.actors[&source].rounds == 0 {
            break;
        }
    }
    let start = field.tick;
    let window = |b: &Battle| b.actors[&source].visual_state(b.tick).reload_window;
    assert_eq!(window(&field), Some((start, start + 40)));
    for _ in 0..7 {
        field.step(&[]);
    }
    field.control(source, Control::Freeze, 4).unwrap();
    let pose = field.actors[&source].frozen_pose.as_ref().unwrap();
    assert_eq!(pose.visual.reload_window, Some((start, start + 40)));
    while field.actors[&source].has(Control::Freeze) {
        assert_eq!(window(&field), None);
        field.step(&[]);
    }
    let resumed = field.tick;
    let (shifted, end) = window(&field).unwrap();
    assert_eq!(end - shifted, 40);
    assert_eq!(end, resumed + u64::from(field.actors[&source].reload_left));
    assert!(shifted > start);
    for _ in resumed..end {
        assert_eq!(window(&field), Some((shifted, end)));
        field.step(&[]);
    }
    assert_eq!(window(&field), None);
    assert_eq!(field.actors[&source].rounds, 1);
}

#[test]
fn instant_pellets_keep_independent_lines_and_one_shield_per_release_and_body() {
    for mode in ["hit", "dodge", "shield", "blind", "two", "second"] {
        let (mut b, src) = arena("graves");
        let mut body = target_dummy(5000);
        body.radius = 40.;
        body.mass = 5.;
        let victim = b.spawn(Team::Red, AT + Point::new(128., 0.), body).unwrap();
        let rear = b
            .spawn(Team::Red, AT + Point::new(205., 0.), target_dummy(5000))
            .unwrap();
        match mode {
            "blind" => b.apply_blind(src, 2),
            "dodge" => {
                b.actors
                    .get_mut(&victim)
                    .unwrap()
                    .card_state
                    .status
                    .dodge_until = 100
            }
            "hit" => {}
            _ => b.actors.get_mut(&victim).unwrap().effect_shield_until = 100,
        }
        if mode == "two" {
            let mut def = units::unit("graves");
            def.speed = 0.;
            b.spawn(Team::Blue, AT + Point::new(128., 128.), def)
                .unwrap();
            b.actors.get_mut(&rear).unwrap().hidden_until = 100;
        }
        b.step(&[]);
        let scatter = |b: &Battle| {
            b.effect_paths
                .iter()
                .filter(|p| p.kind == "scatter" && p.start == b.tick)
                .count()
        };
        assert_eq!(
            scatter(&b),
            match mode {
                "blind" => 0,
                "two" => 12,
                _ => 6,
            }
        );
        assert!(b.shots.is_empty());
        if mode == "second" {
            assert_eq!(b.actors[&victim].hp, 5000);
            until(&mut b, 19);
            assert_eq!(scatter(&b), 6);
        }
        assert_eq!(b.actors[&rear].hp, 5000);
        assert_eq!(
            b.actors[&victim].hp,
            if matches!(mode, "hit" | "two" | "second") {
                4832
            } else {
                5000
            },
            "{mode}"
        );
        assert_eq!(b.actors[&src].blind, u8::from(mode == "blind"));
        assert_eq!(
            b.drain_events()
                .filter(|e| matches!(e.fact,Fact::EffectBlocked(id) if id==victim))
                .count(),
            usize::from(matches!(mode, "shield" | "two" | "second"))
        );
    }
}

#[test]
fn a_single_spread_can_be_blocked_on_one_side_only() {
    let (mut b, src) = arena("graves");
    let mut body = target_dummy(5000);
    body.radius = 13.;
    let near = b
        .spawn(Team::Red, AT + Point::new(100., 0.), body.clone())
        .unwrap();
    let side = b
        .spawn(Team::Red, AT + Point::new(120., 30.), body)
        .unwrap();
    b.actors.get_mut(&near).unwrap().effect_shield_until = 100;
    b.step(&[]);
    assert_eq!(b.actors[&near].hp, 5000);
    assert_eq!(b.actors[&near].effect_shield_until, 0);
    assert_eq!(b.actors[&side].hp, 4972);
    assert_eq!(b.actors[&src].rounds, 1);
    assert_eq!(
        b.effect_paths
            .iter()
            .filter(|p| p.kind == "scatter" && (p.path[1] - p.path[0]).length() > 219.)
            .count(),
        1
    );
}

#[test]
fn each_new_connection_checks_once_and_only_connected_bodies_are_published() {
    for key in ["scarecrow", "fiddlesticks", "aurelionsol"] {
        let beam = key == "aurelionsol";
        let (mut b, src) = arena(key);
        let first = dummy(&mut b, src, 42.);
        let second = (!beam).then(|| dummy(&mut b, src, 104.));
        b.actors.get_mut(&first).unwrap().effect_shield_until = 150;
        b.step(&[]);
        assert_eq!(
            b.actors[&src].drain.targets,
            second.into_iter().collect::<Vec<_>>()
        );
        if let Some(t) = second {
            b.actors.get_mut(&t).unwrap().effect_shield_until = 150;
        }
        let period = if beam { 20 } else { 55 };
        until(&mut b, period);
        assert_eq!(b.actors[&first].hp, 5000);
        if let Some(t) = second {
            assert_eq!(b.actors[&t].hp, 4880);
            assert_eq!(b.actors[&t].effect_shield_until, 150);
        }
        b.step(&[]);
        assert_eq!(b.actors[&src].drain.targets, [first]);
        assert_eq!(
            b.actors[&first].hp, 4997,
            "{key} must not carry a blocked fraction"
        );
        if let Some(t) = second {
            assert_eq!(b.actors[&t].effect_shield_until, 0);
        }
    }
}

#[test]
fn a_breath_rechecks_on_target_switch_or_reconnection_before_the_second_ends() {
    let (mut b, src) = arena("aurelionsol");
    let first = dummy(&mut b, src, 45.);
    let other = dummy(&mut b, src, 99.);
    b.actors.get_mut(&other).unwrap().pos = AT + Point::new(0., -140.);
    b.step(&[]);
    b.actors.get_mut(&first).unwrap().effect_shield_until = 100;
    until(&mut b, 5);
    assert_eq!(b.actors[&first].effect_shield_until, 100);
    b.control(first, Control::Stasis, 2).unwrap();
    b.step(&[]);
    assert_eq!(b.actors[&src].drain.targets, [other]);
    assert_eq!(b.actors[&src].since, b.tick);
    assert_eq!(b.actors[&src].facing, Point::new(0., -1.));
    b.control(other, Control::Stasis, 5).unwrap();
    until(&mut b, 8);
    assert_eq!(b.actors[&first].effect_shield_until, 0);
    assert!(b.actors[&src].drain.targets.is_empty());
}

#[test]
fn an_existing_bleed_does_not_spend_a_new_effect_shield() {
    let (mut b, src) = arena("darius");
    let target = dummy(&mut b, src, 25.);
    until(&mut b, 10);
    let before = b.actors[&target].hp;
    b.actors.get_mut(&target).unwrap().effect_shield_until = 100;
    until(&mut b, 25);
    assert!(b.actors[&target].hp < before);
    assert_eq!(b.actors[&target].effect_shield_until, 100);
    until(&mut b, 34);
    assert_eq!(b.actors[&target].effect_shield_until, 0);
    assert_eq!(b.actors[&target].card_state.status.bleed[&src].stacks, 1);
}

#[test]
fn parallel_activations_keep_windup_and_replacements_restart_it() {
    for key in [
        "hecarim",
        "kayle",
        "kayle_ranged",
        "tryndamere",
        "tristana",
        "twitch",
        "jayce",
        "apex_turret",
        "ziggs",
    ] {
        let (mut b, src) = arena(key);
        dummy(&mut b, src, 25.);
        b.step(&[]);
        let old = b.actors[&src].attack.unwrap();
        assert!(!old.released, "{key}");
        activate(&mut b, src);
        let a = &b.actors[&src];
        assert_eq!(
            a.attack.unwrap().start,
            if matches!(key, "twitch" | "jayce" | "apex_turret" | "ziggs") {
                b.tick
            } else {
                old.start
            },
            "{key}"
        );
    }
}

#[test]
fn losing_the_last_drain_target_doesnt_restart_the_round() {
    for key in ["scarecrow", "fiddlesticks"] {
        let (mut b, src) = arena(key);
        let first = dummy(&mut b, src, 45.);
        b.step(&[]);
        b.control(first, Control::Stasis, 3).unwrap();
        b.step(&[]);
        assert!(b.actors[&src].drain.targets.is_empty());
        let hp = b.actors[&first].hp;
        b.actors.get_mut(&first).unwrap().effect_shield_until = 100;
        until(&mut b, 55);
        assert_eq!(b.actors[&first].hp, hp);
        assert_eq!(b.actors[&first].effect_shield_until, 100);
        b.step(&[]);
        assert_eq!(b.actors[&first].effect_shield_until, 0);
    }
}

#[test]
fn a_shielded_interceptor_detonates_the_rocket_at_first_contact() {
    let (mut b, src) = arena("corki");
    let unit = b.actors.get_mut(&src).unwrap();
    unit.def.action = crate::Action::Idle;
    unit.facing = Point::new(1., 0.);
    let mut body = target_dummy(5000);
    body.radius = 15.;
    let main = b
        .spawn(Team::Red, AT + Point::new(125., 0.), body.clone())
        .unwrap();
    let side = b
        .spawn(Team::Red, AT + Point::new(75., 35.), body.clone())
        .unwrap();
    let rear = b.spawn(Team::Red, AT + Point::new(184., 0.), body).unwrap();
    b.actors.get_mut(&main).unwrap().effect_shield_until = 100;
    activate(&mut b, src);
    until(&mut b, 20);
    assert_eq!(b.actors[&main].effect_shield_until, 0);
    assert_eq!(
        (b.actors[&main].hp, b.actors[&side].hp, b.actors[&rear].hp),
        (5000, 4900, 5000)
    );
    assert_eq!(
        b.drain_events()
            .filter(
                |e| matches!(e.fact,Fact::ProjectileHit{trigger:crate::ProjectileTrigger::FirstContact,target,splash:Some(_),..} if target==main)
            )
            .count(),
        1
    );
}

#[test]
fn preparing_a_charge_from_idle_does_not_start_a_melee_swing() {
    let (mut field, source) = arena("xin");
    field.actors.get_mut(&source).unwrap().def.skill = Some(abilities::carried(
        &roster::rules()["xin"]["active_skills"][1],
    ));
    dummy(&mut field, source, 25.);
    activate(&mut field, source);
    assert!(field.actors[&source].attack.is_none());
    field.step(&[]);
    // This short dash finishes in the launch tick.
    assert!(field.actors[&source].empowerment.is_some());
    assert!(!field
        .drain_events()
        .any(|e| matches!(e.fact,Fact::AttackStarted(id,_) if id==source)));
}

#[test]
fn wild_cards_can_cast_empty_and_never_aims_at_a_nearby_enemy() {
    for have_enemy in [false, true] {
        let (mut b, src) = arena("twisted_fate");
        b.actors.get_mut(&src).unwrap().facing = Point::new(1., 0.);
        let side = have_enemy.then(|| {
            b.spawn(Team::Red, AT + Point::new(0., 80.), target_dummy(5000))
                .unwrap()
        });
        activate(&mut b, src);
        assert_eq!(b.actors[&src].facing, Point::new(1., 0.));
        // A body entering the fan after cast start can intercept several
        // cards. The other cards continue through, but cannot hit it twice.
        let mut body = target_dummy(5000);
        body.radius = 38.;
        let close = b.spawn(Team::Red, AT + Point::new(66., 0.), body).unwrap();
        let far = dummy(&mut b, src, 160.);
        until(&mut b, 18);
        if let Some(id) = side {
            assert_eq!(b.actors[&id].hp, 5000);
        }
        assert_eq!(b.actors[&close].hp, 4900);
        assert_eq!(b.actors[&far].hp, 4900);
        assert_eq!(
            b.drain_events()
                .filter(|e| matches!(e.fact,Fact::Fired(id,_,_) if id==src))
                .count(),
            3
        );
    }
}

#[test]
fn xin_charge_starts_its_buff_at_arrival_and_only_flashes_a_successful_site_once() {
    for defense in ["none", "shield", "gone", "both"] {
        let (mut field, source) = arena("xin");
        let a = field.actors.get_mut(&source).unwrap();
        a.def.skill = Some(abilities::carried(
            &roster::rules()["xin"]["active_skills"][1],
        ));
        a.hp -= 200;
        a.card_state.attacks.swing = 2;
        let before = a.hp;
        activate(&mut field, source);
        until(&mut field, 15);
        let waiting = &field.actors[&source];
        assert!(waiting.visual_state(field.tick).charge);
        assert!(!waiting.visual_state(field.tick).buff);
        let first = dummy(&mut field, source, 110.);
        let aim = field.actors[&first].pos;
        let other = field
            .spawn(Team::Red, aim + Point::new(0., 52.), target_dummy(5000))
            .unwrap();
        field.step(&[]);
        assert!(field.actors[&source].card_state.mobility.sweep.is_some());
        match defense {
            "gone" => {
                field.actors.remove(&first);
            }
            "both" | "shield" => {
                field.actors.get_mut(&first).unwrap().effect_shield_until = 90;
                if defense == "both" {
                    field.actors.get_mut(&other).unwrap().effect_shield_until = 90;
                }
            }
            _ => {}
        }
        for _ in 0..8 {
            if field.actors[&source].empowerment.is_some() {
                break;
            }
            field.step(&[]);
        }
        let time = field.tick;
        let a = &field.actors[&source];
        assert_eq!(a.skill_buff_start(time), Some(time), "{defense}");
        assert_eq!(a.empowerment.unwrap().until, time + 100);
        assert_eq!(a.hp, before + if defense == "none" { 60 } else { 0 });
        assert_eq!(
            field.actors[&other].hp,
            if defense == "both" { 5000 } else { 4932 }
        );
        let flashes: Vec<_> = field
            .drain_events()
            .filter_map(|e| match e.fact {
                Fact::ActionPhase {
                    phase: "charge:hit",
                    position,
                    ..
                } => Some(position),
                _ => None,
            })
            .collect();
        assert_eq!(flashes, if defense == "both" { vec![] } else { vec![aim] });
    }
}

#[test]
fn the_kick_rechecks_its_bound_receiver_at_contact_but_finishes_a_missed_run() {
    // First tick already advances 21 of the 84 units. Move the original
    // receiver during the run. A second enemy stays in kicking range.
    for (gap, hidden, blind) in [
        (120., false, false),
        (120.01, false, false),
        (15., true, false),
        (170., false, true),
        (15., true, true),
    ] {
        let (mut field, source) = arena("hecarim");
        let rider = field.actors.get_mut(&source).unwrap();
        rider.activity = Activity::Chase;
        rider.contact.walked = 3.8;
        rider.card_state.mobility.marched = 136.2;
        let first = dummy(&mut field, source, 84.);
        field.step(&[]);
        let contact = field.actors[&source].flight.unwrap().end;
        let other = field
            .spawn(Team::Red, contact + Point::new(0., 65.), target_dummy(5000))
            .unwrap();
        let radii = field.actors[&source].def.radius + field.actors[&first].def.radius;
        let receiver = field.actors.get_mut(&first).unwrap();
        receiver.pos = contact + Point::new(radii + gap, 0.);
        if hidden {
            receiver.hidden_until = 50;
        }
        field.actors.get_mut(&source).unwrap().blind = u8::from(blind);
        until(&mut field, 4);
        let connects = gap <= 120. && !hidden && !blind;
        let victim = &field.actors[&first];
        assert_eq!(
            victim.hp,
            if connects { 4920 } else { 5000 },
            "gap {gap}, hidden {hidden}"
        );
        assert_eq!(victim.has(Control::Stun), connects);
        assert_eq!(victim.flight.is_some(), connects);
        assert_eq!(field.actors[&other].hp, 5000);
        assert_eq!(field.actors[&source].blind, 0);
        assert!(field.actors[&source].flight.is_some());
        let mut hit = false;
        let mut missed = None;
        for e in field.drain_events() {
            match e.fact {
                Fact::ActionPhase {
                    phase: "charge:hit",
                    ..
                } => hit = true,
                Fact::Missed { target, .. } => missed = Some(target),
                _ => {}
            }
        }
        assert_eq!(hit, connects);
        assert_eq!(missed, blind.then_some(0));
        let goal = field.actors[&source].flight.unwrap().end;
        // A hidden receiver still occupies space when the rider lands.
        // The requested endpoint is independent of that final separation.
        assert!((goal.x - contact.x - 48.).abs() < 1e-5);
        until(&mut field, 18);
        assert!(field.actors[&source].flight.is_none());
        assert!(field.actors[&source].pos.x > contact.x);
    }
}

#[test]
fn a_kick_requires_an_uninterrupted_run_and_root_stops_only_self_motion() {
    for activity in [Activity::Idle, Activity::March, Activity::Recover] {
        let (mut field, source) = arena("hecarim");
        let rider = field.actors.get_mut(&source).unwrap();
        rider.activity = activity;
        rider.card_state.mobility.marched = 139.;
        field.step(&[]);
        assert_eq!(field.actors[&source].card_state.mobility.marched, 0.);
    }

    for control in [
        Control::Root,
        Control::Stun,
        Control::Freeze,
        Control::Stasis,
    ] {
        let (mut field, source) = arena("hecarim");
        field
            .actors
            .get_mut(&source)
            .unwrap()
            .card_state
            .mobility
            .marched = 140.;
        field.control(source, control, 3).unwrap();
        assert!(!field.actors[&source].visual_state(field.tick).charge);
        assert_eq!(field.actors[&source].card_state.mobility.marched, 0.);
    }

    let (mut field, source) = arena("hecarim");
    let rider = field.actors.get_mut(&source).unwrap();
    rider.activity = Activity::Chase;
    rider.card_state.mobility.marched = 138.;
    rider.contact.walked = 2.;
    let victim = dummy(&mut field, source, 84.);
    until(&mut field, 5);
    assert!(field.actors[&source].flight.is_some());
    assert!(field.actors[&victim].flight.is_some());
    field.control(source, Control::Root, 6).unwrap();
    field.control(victim, Control::Root, 6).unwrap();
    let at = field.actors[&source].pos;
    assert!(field.actors[&source].flight.is_none());
    assert!(field.actors[&victim].flight.is_some());
    assert!(field.actors[&source]
        .visual_state(field.tick)
        .action
        .is_none());
    until(&mut field, 8);
    assert_eq!(field.actors[&source].pos, at);
    assert_eq!(field.actors[&victim].hp, 4920);
    assert!(field.actors[&victim].has(Control::Stun));
}
