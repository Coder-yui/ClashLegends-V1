//! The same deadlines and source/recipient rules apply across the roster.
use super::*;
use crate::{vitals::Change, Action, Cast, Control::*};

const AT: Point = Point { x: 400., y: 400. };

fn step_to(b: &mut Battle, tick: u64) {
    while b.tick < tick {
        b.step(&[]);
    }
}

fn activate(key: &'static str, index: usize) -> (Battle, Id, Id) {
    let mut b = practice_field();
    let mut def = units::unit(key);
    def.speed = 0.;
    def.action = Action::Idle;
    def.skill = Some(abilities::carried(
        &roster::rules()[key]["active_skills"][index],
    ));
    let id = b.spawn(Team::Blue, AT, def).unwrap();
    let target = b
        .spawn(Team::Red, AT + Point::new(84., 0.), target_dummy(2000))
        .unwrap();
    let a = b.actors.get_mut(&id).unwrap();
    a.hp = a.def.hp / 2;
    if key == "jayce" {
        a.card_state.forms.changed = true;
    }
    if key == "samira" {
        a.gain_resource(5., 0);
    }
    b.step(&[(
        Team::Blue,
        Cast {
            caster: id,
            aim: Aim::Instant,
        },
    )]);
    assert_eq!(b.actors[&id].card_state.cast.uses, 1, "{key}");
    (b, id, target)
}

#[test]
fn natural_expiry_checks_the_last_control_source_once_and_never_catches_up() {
    for (key, duration, damage, phase) in [
        ("target_dummy", 50, 80, "aftershock:explode"),
        ("jax", 40, 150, "counter_strike:explode"),
        ("sion", 60, 240, "shield:explode"),
        ("sand_soldier", 40, 0, ""),
        ("shurima_guard", 40, 0, ""),
    ] {
        for (kind, exit, allowed) in [
            (Stun, 3, true),
            (Freeze, 3, true),
            (Stasis, -1, true),
            (Stasis, 0, true),
            (Stasis, 1, false),
        ] {
            let (mut b, id, target) = activate(key, 0);
            let due = b.tick + duration;
            let hp = b.actors[&id].hp;
            step_to(&mut b, due - 6);
            b.control_from(id, kind, 40, 2).unwrap();
            b.control_from(id, kind, 41, (5 + exit) as u32).unwrap();
            step_to(&mut b, due - 1);
            assert_eq!(b.actors[&target].hp, 2000);
            if damage == 0 {
                assert_eq!(b.actors[&id].hp, hp);
            }
            b.step(&[]);
            assert_eq!(b.actors[&id].shields.total(), 0);
            assert_eq!(b.actors[&target].has(Stun), allowed && key == "jax");
            for tick in [due, due + 12] {
                step_to(&mut b, tick);
                assert_eq!(
                    2000 - b.actors[&target].hp,
                    if allowed { damage } else { 0 },
                    "{key} {kind:?} {exit}"
                );
                if damage == 0 {
                    assert_eq!(
                        b.actors[&id].hp,
                        if allowed { b.actors[&id].def.hp } else { hp }
                    );
                }
            }
            let events = b
                .drain_events()
                .filter(|e| matches!(e.fact,Fact::ActionPhase { phase: p, .. } if p == phase))
                .map(|e| e.tick)
                .collect::<Vec<_>>();
            assert_eq!(
                events,
                if allowed && damage > 0 {
                    vec![due]
                } else {
                    vec![]
                }
            );
        }
    }
}

#[test]
fn broken_shield_or_death_has_no_expiry_result() {
    for key in ["sion", "shurima_guard", "sand_soldier"] {
        let (mut b, id, target) = activate(key, 0);
        let shield = b.actors[&id].shields.total();
        let hp = b.actors[&id].hp;
        b.commit(vec![Change::new(target, id, -shield)]);
        step_to(&mut b, 71);
        assert_eq!((b.actors[&id].hp, b.actors[&target].hp), (hp, 2000));
    }
    for key in ["sion", "jax", "target_dummy", "hecarim", "jayce"] {
        let (mut b, id, target) = activate(key, 0);
        b.commit(vec![Change::new(target, id, -9999)]);
        if let Some(reborn) = b.actors.get_mut(&id) {
            assert_eq!(key, "sion");
            // Keep the new body's ordinary attacks out of the measurement.
            reborn.def.action = Action::Idle;
            reborn.def.speed = 0.;
        }
        step_to(&mut b, 82);
        assert_eq!(b.actors[&target].hp, 2000, "{key}");
    }
}

#[test]
fn healing_keeps_its_grid_but_a_new_cycle_waits_for_permission_to_start() {
    for kind in [Stun, Freeze, Stasis] {
        let mut b = practice_field();
        let mut def = units::unit("sona");
        def.speed = 0.;
        def.action = Action::Idle;
        let src = b.spawn(Team::Blue, AT, def).unwrap();
        let ally = b
            .spawn(Team::Blue, AT + Point::new(85., 0.), target_dummy(500))
            .unwrap();
        b.actors.get_mut(&ally).unwrap().hp = 1;
        step_to(&mut b, 52);
        assert_eq!(b.actors[&ally].hp, 19);
        b.control(src, kind, 20).unwrap();
        step_to(&mut b, 135);
        let hp = 1 + 18 * if kind == Stasis { 4 } else { 6 };
        assert_eq!(b.actors[&ally].hp, hp);
        b.control(src, kind, 10).unwrap();
        step_to(&mut b, 155);
        assert_eq!(b.actors[&ally].hp, hp);
        assert_eq!(b.actors[&src].card_state.status.heal_cycle, Some(146));
        b.step(&[]);
        assert_eq!(b.actors[&ally].hp, hp + 18);
    }
}

#[test]
fn attached_fields_spend_only_the_scheduled_pulses_and_resume_on_the_original_grid() {
    for (key, damage) in [("hecarim", 20), ("jayce", 10)] {
        for (kind, recipient, first, length) in [
            (Freeze, false, 25, 40),
            (Stun, false, 25, 40),
            (Stasis, false, 25, 40),
            (Stasis, true, 25, 40),
            (Stasis, false, 11, 1),
            (Stasis, false, 1, 79),
            (Stasis, false, 1, 80),
        ] {
            let (mut b, source, target) = activate(key, 0);
            let start = b.tick;
            let hp = b.actors[&source].hp;
            let mut hits = 0;
            for elapsed in 1..=90 {
                if elapsed == first {
                    b.control(if recipient { target } else { source }, kind, length)
                        .unwrap();
                }
                b.step(&[]);
                let skipped = kind == Stasis && (first..first + length).contains(&elapsed);
                if elapsed <= 80 && elapsed % 10 == 0 && !skipped {
                    hits += 1;
                }
                let a = &b.actors[&source];
                assert_eq!(
                    2000 - b.actors[&target].hp,
                    hits * damage,
                    "{key} {kind:?} {elapsed}"
                );
                assert_eq!(a.hp - hp, if key == "hecarim" { hits * 6 } else { 0 });
                assert_eq!(
                    a.active_field(b.tick),
                    (elapsed < 80).then_some((start, start + 80))
                );
                if key == "hecarim" {
                    assert_eq!(a.card_state.status.lifesteal.is_some(), elapsed < 80);
                }
            }
        }
    }
}

#[test]
fn sustained_actions_end_on_pose_lock_even_between_pulses_but_obey_stun_protection() {
    for (key, index, period, total, damage) in [("garen", 1, 20, 3, 60), ("samira", 0, 4, 10, 24)] {
        for control in [Freeze, Stasis, Stun] {
            let (mut b, id, target) = activate(key, index);
            step_to(&mut b, 1 + period);
            b.control(id, control, 1).unwrap();
            step_to(&mut b, 85);
            assert_eq!(
                2000 - b.actors[&target].hp,
                damage * if control == Stun { total } else { 1 }
            );
            let cancelled = b
                .drain_events()
                .filter(|e| matches!(e.fact, Fact::CastInterrupted{id: caster,..} if caster == id))
                .count();
            assert_eq!(cancelled, usize::from(control != Stun));
        }
    }
}

#[test]
fn bleed_follows_the_victim_and_never_consumes_a_second_shield() {
    for (control, on_target, loss) in [
        (Stasis, true, 30),
        (Stasis, false, 45),
        (Stun, true, 45),
        (Freeze, true, 45),
    ] {
        let mut b = practice_field();
        let src = b.spawn(Team::Blue, AT, target_dummy(500)).unwrap();
        let target = b
            .spawn(Team::Red, AT + Point::new(80., 0.), target_dummy(500))
            .unwrap();
        b.apply_bleed(src, target, &roster::rules()["darius"], false);
        b.actors.get_mut(&target).unwrap().effect_shield_until = 100;
        b.control(if on_target { target } else { src }, control, 20)
            .unwrap();
        step_to(&mut b, 20);
        assert_eq!(500 - b.actors[&target].hp, loss - 30);
        step_to(&mut b, 80);
        assert_eq!(500 - b.actors[&target].hp, loss);
        assert!(b.actors[&target].card_state.status.bleed.is_empty());
        assert_eq!(b.actors[&target].effect_shield_until, 100);
    }
}

#[test]
fn released_contacts_damage_the_target_but_personal_rewards_need_a_receiver() {
    for kind in [Stun, Freeze, Stasis] {
        let mut b = practice_field();
        let source = b.spawn(Team::Blue, AT, units::unit("samira")).unwrap();
        let target = b
            .spawn(Team::Red, AT + Point::new(140., 0.), target_dummy(500))
            .unwrap();
        b.actors.get_mut(&source).unwrap().hp = 100;
        let hit = Attack {
            rules: Some(&roster::rules()["samira"]),
            steal: 300,
            ..Default::default()
        };
        b.control(source, kind, 20).unwrap();
        b.commit(vec![
            Change::attack(source, target, 50, hit),
            Change::new(source, source, 5),
        ]);
        let a = &b.actors[&source];
        assert_eq!(b.actors[&target].hp, 450);
        assert_eq!(a.hp, if kind == Stasis { 100 } else { 120 });
        assert_eq!(
            a.card_state.meter.value,
            if kind == Stasis { 0. } else { 1. }
        );
    }
}

#[test]
fn independent_ground_pulses_survive_control_before_or_after_channel_contact() {
    for kind in [Stun, Freeze, Stasis] {
        for before in [false, true] {
            let mut b = practice_field();
            let mut def = units::unit("malzahar");
            def.action = Action::Idle;
            def.speed = 0.;
            let source = b.spawn(Team::Blue, AT, def).unwrap();
            let target = b
                .spawn(Team::Red, AT + Point::new(80., 0.), target_dummy(2000))
                .unwrap();
            let rules = &roster::rules()["malzahar"];
            let hit = Attack {
                rules: Some(rules),
                ability: Some(&rules["active_skills"][0]),
                ..Default::default()
            };
            if before {
                b.control(source, kind, 25).unwrap();
            }
            b.commit(vec![Change::attack(source, target, 10, hit)]);
            assert_eq!(b.actors[&target].has(Stun), !before);
            if !before {
                b.control(source, kind, 25).unwrap();
            }
            assert!(!b.actors[&target].has(Stun));
            assert!(b.actors[&source].card_state.cast.channel.is_none());
            step_to(&mut b, 100);
            // Voidlings make their own attacks during the same interval.
            let pulses: Vec<_> = b
                .drain_events()
                .filter_map(|e| match e.fact {
                    Fact::Health {
                        source: from,
                        target: to,
                        change: -30,
                        ..
                    } if from == source && to == target => Some(e.tick),
                    _ => None,
                })
                .collect();
            assert_eq!(pulses, (10..=100).step_by(10).collect::<Vec<_>>());
        }
    }
}

#[test]
fn tibbers_melee_hits_follow_the_aura_past_the_attack_speed_bonus() {
    for enhanced in [false, true] {
        let mut g = game("airdrop_bear", 0);
        let at = Point::new(260., 820.);
        let target = g
            .battle
            .spawn(Team::Red, at + Point::new(60., 0.), target_dummy(5000))
            .unwrap();
        play_mode(&mut g, "airdrop_bear", at, enhanced).unwrap();
        for _ in 0..35 {
            g.step(&[]);
        }
        let bear = g
            .battle
            .actors
            .values()
            .find(|a| a.def.key == "tibbers")
            .unwrap();
        let id = bear.id;
        let end = bear.deploy_start + 5 * crate::TICKS_PER_SECOND;
        assert_eq!(bear.empowerment.map(|b| b.until), enhanced.then_some(end));
        for _ in 0..160 {
            g.step(&[]);
        }
        let mut swings = [0, 0];
        let mut burns = 0;
        for event in g.drain_events() {
            if let Fact::Damage {
                source,
                target: to,
                contact,
                ..
            } = event.fact
            {
                if source != id || to != target {
                    continue;
                }
                if let Some(hit) = contact {
                    assert_eq!(hit.buff, enhanced);
                    swings[usize::from(event.tick >= end)] += 1;
                } else {
                    burns += 1;
                }
            }
        }
        assert!(swings.iter().all(|&n| n > 0));
        assert_eq!(burns > 0, enhanced);
    }
}

#[test]
fn a_spell_attached_to_a_summon_uses_the_summons_clock_and_control() {
    for kind in [Stun, Freeze, Stasis] {
        let mut g = game("airdrop_bear", 0);
        let at = Point::new(260., 820.);
        let target = g
            .battle
            .spawn(Team::Red, at + Point::new(80., 0.), target_dummy(2000))
            .unwrap();
        play_mode(&mut g, "airdrop_bear", at, true).unwrap();
        for _ in 0..35 {
            g.step(&[]);
        }
        let bear = g
            .battle
            .actors
            .values()
            .find(|a| a.def.key == "tibbers")
            .unwrap()
            .id;
        let a = g.battle.actors.get_mut(&bear).unwrap();
        a.def.action = Action::Idle;
        a.def.speed = 0.;
        g.battle.control(bear, kind, 20).unwrap();
        for _ in 0..35 {
            g.step(&[]);
        }
        let pulses: Vec<_> = g
            .drain_events()
            .filter_map(|e| match e.fact {
                Fact::Damage {
                    source,
                    target: to,
                    requested: 20,
                    ..
                } if source == bear && to == target => Some(e.tick),
                _ => None,
            })
            .collect();
        assert_eq!(
            pulses,
            if kind == Stasis {
                vec![61, 71]
            } else {
                vec![41, 51, 61, 71]
            }
        );
    }
}
