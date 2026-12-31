//! End-to-end checks for one release, independent strikes and per-target effects.
use super::*;
use crate::{Cast, Layer, Resistance};

const POS: Point = Point { x: 480., y: 480. };

fn arena(key: &'static str, prior: u32, active: Option<usize>) -> (Battle, Id, Id) {
    let mut b = practice_field();
    let mut unit = units::unit(key);
    unit.speed = 0.;
    unit.skill =
        active.map(|index| abilities::carried(&roster::rules()[key]["active_skills"][index]));
    let source = b.spawn(Team::Blue, POS, unit).unwrap();
    let a = b.actors.get_mut(&source).unwrap();
    a.hp = 200;
    a.card_state.attacks.swing = prior;
    let target = dummy(&mut b, 56., 0.);
    (b, source, target)
}
fn dummy(b: &mut Battle, x: f64, y: f64) -> Id {
    b.spawn(Team::Red, POS + Point::new(x, y), target_dummy(1000))
        .unwrap()
}
fn advance(b: &mut Battle, steps: u64) {
    for _ in 0..steps {
        b.step(&[]);
    }
}
fn fire(b: &mut Battle, id: Id, active: bool) {
    if active {
        b.step(&[(
            Team::Blue,
            Cast {
                caster: id,
                aim: Aim::Instant,
            },
        )]);
    } else {
        b.step(&[])
    }
    let t = b.actors[&id].attack.unwrap();
    assert_eq!(t.empowered, active);
    let remaining = t.release - b.tick;
    advance(b, remaining);
    assert!(b.actors[&id].attack.is_some_and(|t| t.released));
}
fn guard(b: &mut Battle, id: Id) {
    b.actors.get_mut(&id).unwrap().effect_shield_until = 100;
}
fn dodge(b: &mut Battle, id: Id) {
    b.actors.get_mut(&id).unwrap().card_state.status.dodge_until = 100;
}
fn absorb(b: &mut Battle, id: Id) {
    b.actors.get_mut(&id).unwrap().shields.add(500, 100);
}

#[test]
fn double_strike_commits_once_before_defenses_and_rechecks_the_second_contact() {
    for (first, second, damage, evades) in [
        ("", "", 78, 0),
        ("shield", "", 26, 0),
        ("dodge", "", 26, 1),
        ("", "shield", 52, 0),
        ("", "dodge", 52, 1),
        ("dodge", "dodge", 0, 2),
        ("blind", "", 0, 0),
        ("", "blind", 78, 0),
        ("", "stasis", 52, 0),
    ] {
        let (mut b, id, a) = arena("masteryi", 2, None);
        match first {
            "blind" => b.apply_blind(id, 2),
            "shield" => guard(&mut b, a),
            "dodge" => dodge(&mut b, a),
            _ => {}
        }
        fire(&mut b, id, false);
        assert_eq!(b.actors[&a].hp, if first.is_empty() { 948 } else { 1000 });
        b.actors.get_mut(&a).unwrap().card_state.status.dodge_until = 0;
        match second {
            "blind" => b.apply_blind(id, 1),
            "shield" => guard(&mut b, a),
            "dodge" => dodge(&mut b, a),
            "stasis" => b.control(a, Control::Stasis, 1).unwrap(),
            _ => {}
        }
        advance(&mut b, 3);
        assert_eq!(1000 - b.actors[&a].hp, damage, "{first}/{second}");
        assert_eq!(
            b.actors[&id].blind,
            u8::from(first == "blind" || second == "blind")
        );
        assert_eq!(b.actors[&id].card_state.attacks.swing, 3);
        let events: Vec<_> = b.drain_events().map(|e| e.fact).collect();
        let contacts: Vec<_> = events
            .iter()
            .filter_map(|f| match f {
                Fact::Damage {
                    contact: Some(c),
                    source,
                    ..
                } if *source == id => Some(c.hit_index),
                _ => None,
            })
            .collect();
        let mut expected = Vec::new();
        if first.is_empty() {
            expected.push(None);
        }
        if damage == 26 || damage == 78 {
            expected.push(Some(1));
        }
        assert_eq!(contacts, expected, "{first}/{second}");
        assert_eq!(
            events
                .iter()
                .filter(|f| matches!(f, Fact::AttackReleased { .. }))
                .count(),
            1
        );
        assert_eq!(
            events
                .iter()
                .filter(|f| matches!(
                    f,
                    Fact::Resisted {
                        resistance: Resistance::Dodge,
                        ..
                    }
                ))
                .count(),
            evades
        );
    }
}

#[test]
fn double_strike_never_transfers_the_second_hit_after_death() {
    let (mut b, id, a) = arena("masteryi", 2, None);
    let other = dummy(&mut b, -60., 0.);
    b.actors.get_mut(&a).unwrap().hp = 20;
    fire(&mut b, id, false);
    advance(&mut b, 3);
    assert!(!b.actors.contains_key(&a));
    assert_eq!(b.actors[&other].hp, 1000);
}

#[test]
fn last_rites_requires_primary_contact_before_splash_and_heals_once() {
    for (defense, amounts, heal) in [
        ("none", [220, 220, 220], 120),
        ("shield", [0, 0, 0], 0),
        ("dodge", [0, 0, 0], 0),
        ("all", [0, 0, 0], 0),
        ("absorb", [0, 0, 0], 120),
        ("only_building", [220, 0, 0], 120),
        ("blind", [0, 0, 0], 0),
    ] {
        let (mut b, id, a) = arena("yorick", 0, Some(0));
        let c = dummy(&mut b, 56., 36.);
        let d = dummy(&mut b, 56., -36.);
        let far = dummy(&mut b, 110., 0.);
        let air = dummy(&mut b, 89., 0.);
        b.actors.get_mut(&air).unwrap().def.layer = Layer::Air;
        match defense {
            "blind" => b.apply_blind(id, 1),
            "shield" => guard(&mut b, a),
            "dodge" => dodge(&mut b, a),
            "all" | "absorb" | "only_building" => {
                guard(&mut b, d);
                dodge(&mut b, c);
                match defense {
                    "absorb" => absorb(&mut b, a),
                    "only_building" => b.actors.get_mut(&a).unwrap().def.role = Role::Building,
                    _ => guard(&mut b, a),
                }
            }
            _ => {}
        }
        fire(&mut b, id, true);
        assert_eq!(
            [a, c, d].map(|t| 1000 - b.actors[&t].hp),
            amounts,
            "{defense}"
        );
        assert_eq!(b.actors[&id].hp, 200 + heal, "{defense}");
        assert_eq!([air, far].map(|t| b.actors[&t].hp), [1000; 2]);
        assert!(b.actors[&id].card_state.attacks.empowered.is_none());
    }
}
#[test]
fn normal_shovel_splashes_only_after_the_primary_applies() {
    let (mut b, id, a) = arena("yorick", 0, None);
    let c = dummy(&mut b, 56., 36.);
    guard(&mut b, a);
    fire(&mut b, id, false);
    assert_eq!([a, c].map(|t| b.actors[&t].hp), [1000; 2]);
    for key in ["yorick", "jax"] {
        let (mut b, id, _) = arena(key, 0, None);
        let ground = dummy(&mut b, 56., 36.);
        let air = dummy(&mut b, 56., -36.);
        b.actors.get_mut(&air).unwrap().def.layer = Layer::Air;
        fire(&mut b, id, false);
        assert!(b.actors[&ground].hp < 1000);
        assert_eq!(b.actors[&air].hp, 1000);
    }
}
#[test]
fn overlapping_cleave_has_one_defense_and_rounds_once_after_actual_hp_loss() {
    for (defense, damage, heal) in [
        ("none", [150, 55, 55], 78),
        ("shield", [0, 55, 55], 33),
        ("dodge", [0, 55, 55], 33),
        ("partial", [50, 55, 55], 48),
        ("building", [150, 55, 55], 62),
        ("only_building", [0, 55, 0], 0),
        ("main_building", [150, 55, 55], 33),
        ("blind", [0, 0, 0], 0),
        ("overkill", [1, 1, 1], 1),
        ("outside", [95, 55, 55], 62),
    ] {
        let (mut b, id, a) = arena("nocturne", 0, Some(1));
        let c = dummy(&mut b, -60., 0.);
        let d = dummy(&mut b, 0., 60.);
        match defense {
            "shield" => guard(&mut b, a),
            "dodge" => dodge(&mut b, a),
            "partial" => b.actors.get_mut(&a).unwrap().shields.add(100, 100),
            "building" => b.actors.get_mut(&c).unwrap().def.role = Role::Building,
            "main_building" => b.actors.get_mut(&a).unwrap().def.role = Role::Building,
            "only_building" => {
                guard(&mut b, a);
                b.actors.get_mut(&c).unwrap().def.role = Role::Building;
                dodge(&mut b, d);
            }
            "blind" => b.apply_blind(id, 1),
            "overkill" => {
                for target in [a, c, d] {
                    b.actors.get_mut(&target).unwrap().hp = 1;
                }
            }
            _ => {}
        }
        if defense == "outside" {
            b.step(&[(
                Team::Blue,
                Cast {
                    caster: id,
                    aim: Aim::Instant,
                },
            )]);
            let remaining = b.actors[&id].attack.unwrap().release - b.tick;
            b.actors.get_mut(&a).unwrap().pos.x = POS.x + 85.;
            advance(&mut b, remaining);
        } else {
            fire(&mut b, id, true);
        }
        let initial = if defense == "overkill" { 1 } else { 1000 };
        assert_eq!(
            [a, c, d].map(|t| initial - b.actors.get(&t).map_or(0, |a| a.hp)),
            damage,
            "{defense}"
        );
        assert_eq!(b.actors[&id].hp, 200 + heal, "{defense}");
        let facts = b.drain_events().collect::<Vec<_>>();
        assert_eq!(
            facts
                .iter()
                .filter(|e| matches!(e.fact, Fact::AttackReleased {
            source, skill: Some("nocturne.umbra-blades"), missed, ..
        } if source == id && missed == (defense=="blind")))
                .count(),
            1
        );
        let count = facts
            .iter()
            .filter(|e| {
                matches!(
                    e.fact,
                    Fact::Damage { target, .. } | Fact::EffectBlocked(target)
                        | Fact::Resisted { target, .. } if target == a
                )
            })
            .count();
        assert_eq!(count, usize::from(defense != "blind"), "{defense}");
    }
}

#[test]
fn structure_contacts_can_heal_on_hit_but_never_fund_lifesteal() {
    for role in [Role::Building, Role::LaneTower, Role::Nexus, Role::Troop] {
        for (key, prior, skill, flat) in [
            ("yorick", 0, Some(0), 120),
            ("xin", 2, None, 60),
            ("kayn_slayer", 0, None, 35),
            ("nocturne", 0, Some(1), 0),
        ] {
            for defense in ["none", "absorb", "effect"] {
                let (mut b, id, a) = arena(key, prior, skill);
                b.actors.get_mut(&a).unwrap().def.role = role;
                let source = b.actors.get_mut(&id).unwrap();
                source.steal_carry = 123;
                source.card_state.status.lifesteal = Some((100, 0.5, 1.));
                match defense {
                    "absorb" => absorb(&mut b, a),
                    "effect" => guard(&mut b, a),
                    _ => {}
                }
                fire(&mut b, id, skill.is_some());
                let who = format!("{role:?} {key} {defense}");
                let hp = b.actors[&id].hp;
                assert_eq!(b.actors[&a].hp < 1000, defense == "none", "{who}");
                let expected = 200 + if defense == "effect" { 0 } else { flat };
                if role == Role::Troop && defense == "none" {
                    assert!(hp > expected, "{who}");
                } else {
                    assert_eq!(hp, expected, "{who}");
                    assert_eq!(b.actors[&id].steal_carry, 123, "{who}");
                }
            }
        }
    }
}

#[test]
fn same_tick_segments_do_not_share_a_shield_or_a_heal_limit() {
    use crate::vitals::Change;
    let (mut field, id, a) = arena("yorick", 0, Some(0));
    let b = dummy(&mut field, 56., 36.);
    guard(&mut field, a);
    // Synthetic flat-heal area. Last Rites itself now uses on-hit splash.
    let hit = Attack {
        ability: Some(&roster::rules()["yorick"]["active_skills"][0]),
        ..Attack::default()
    };
    // Same source and targets, two distinct areas submitted in one batch.
    let mut changes = Vec::new();
    for _ in 0..2 {
        let start = changes.len();
        for target in [a, b] {
            changes.push(Change::area_contact(
                id,
                target,
                10,
                hit,
                target == a,
                start,
            ));
        }
    }
    field.commit(changes);
    assert_eq!([a, b, id].map(|i| field.actors[&i].hp), [990, 980, 440]);
}

#[test]
fn conflicting_or_negative_attack_areas_are_rejected() {
    let mut spec = roster::rules()["yorick"].clone();
    crate::rule_fields::validate(&spec).unwrap();
    spec["active_skills"][0]["target_area_radius"] = (-1).into();
    assert!(crate::rule_fields::validate(&spec).is_err());
    spec["active_skills"][0]["target_area_radius"] = 35.into();
    spec["active_skills"][0]["cleave_radius"] = 70.into();
    assert!(crate::rule_fields::validate(&spec).is_err());
}

#[test]
fn a_single_contact_gates_control_and_percent_damage_but_absorption_only_reduces_lifesteal() {
    for (key, prior, damage) in [("daisy", 2, 160), ("aatrox", 3, 188)] {
        for defense in ["", "dodge", "effect", "absorb", "blind"] {
            let (mut b, id, a) = arena(key, prior, None);
            match defense {
                "dodge" => {
                    dodge(&mut b, a);
                    guard(&mut b, a);
                }
                "effect" => guard(&mut b, a),
                "absorb" => absorb(&mut b, a),
                "blind" => {
                    b.apply_blind(id, 1);
                    guard(&mut b, a);
                }
                _ => {}
            }
            fire(&mut b, id, false);
            assert_eq!(
                b.actors[&a].hp,
                if defense.is_empty() {
                    1000 - damage
                } else {
                    1000
                },
                "{key} {defense}"
            );
            assert_eq!(
                b.actors[&a].has(Control::Stun),
                key == "daisy" && matches!(defense, "" | "absorb")
            );
            assert_eq!(
                b.actors[&id].hp,
                if key == "aatrox" && defense.is_empty() {
                    256
                } else {
                    200
                }
            );
            assert_eq!(
                b.actors[&a].effect_shield_until > b.tick,
                matches!(defense, "blind" | "dodge")
            );
            assert_eq!(b.actors[&id].card_state.attacks.swing, prior + 1);
        }
    }
}

#[test]
fn one_blind_check_launches_both_sword_and_wave_or_neither() {
    for (defense, damage, side) in [
        ("none", 160, 55),
        ("shield", 55, 55),
        ("dodge", 55, 55),
        ("blind", 0, 0),
    ] {
        let (mut b, id, a) = arena("kayle_ranged", 0, None);
        b.actors.get_mut(&a).unwrap().pos.x += 50.;
        let other = dummy(&mut b, 143., 0.);
        match defense {
            "blind" => b.apply_blind(id, 2),
            "shield" => guard(&mut b, a),
            "dodge" => dodge(&mut b, a),
            _ => {}
        }
        fire(&mut b, id, false);
        assert_eq!(b.actors[&id].blind, u8::from(defense == "blind"));
        if defense != "blind" {
            b.apply_blind(id, 1);
        }
        advance(&mut b, 11);
        assert_eq!(b.actors[&a].hp, 1000 - damage, "{defense}");
        assert_eq!(b.actors[&other].hp, 1000 - side, "{defense}");
        assert_eq!(b.actors[&id].blind, 1);
        let evades = b.drain_events().filter(|e| matches!(e.fact,Fact::Resisted{target,resistance:Resistance::Dodge} if target==a)).count();
        assert_eq!(evades, if defense == "dodge" { 1 } else { 0 });
    }
}

#[test]
fn hecarim_starts_the_field_immediately_and_rechecks_only_on_each_pulse() {
    let (mut b, source, target) = arena("hecarim", 0, Some(0));
    // Outside the regular spin and inside Spirit of Dread.
    b.actors.get_mut(&target).unwrap().pos = POS + Point::new(113., 0.);
    b.step(&[(
        Team::Blue,
        Cast {
            caster: source,
            aim: Aim::Instant,
        },
    )]);
    assert!(b.actors[&source].card_state.status.lifesteal.is_some());
    advance(&mut b, 9);
    assert_eq!(b.actors[&target].hp, 1000);
    advance(&mut b, 1);
    assert_eq!(b.actors[&target].hp, 980);
    guard(&mut b, target);
    advance(&mut b, 9);
    assert_eq!(b.actors[&target].effect_shield_until, 100);
    advance(&mut b, 1);
    assert_eq!(b.actors[&target].effect_shield_until, 0);
    assert_eq!(b.actors[&target].hp, 980);
    advance(&mut b, 70);
    assert_eq!(b.actors[&target].hp, 860);
    assert_eq!(b.actors[&source].hp, 242);
}

#[test]
fn aimed_skill_attacks_do_not_consume_blind_or_trigger_counter_strike() {
    for (key, active) in [
        ("sivir", None),
        ("ziggs", None),
        ("ziggs", Some(0)),
        ("apex_turret", Some(0)),
    ] {
        let (mut b, source, target) = arena(key, 0, active);
        b.actors.get_mut(&target).unwrap().pos = POS + Point::new(110., 0.);
        b.apply_blind(source, 1);
        dodge(&mut b, target);
        fire(&mut b, source, active.is_some());
        advance(&mut b, 16);
        assert!(b.actors[&target].hp < 1000, "{key}");
        assert_eq!(b.actors[&source].blind, 1, "{key}");
        assert!(!b.drain_events().any(|e| matches!(
            e.fact,
            Fact::Resisted {
                resistance: Resistance::Dodge,
                ..
            }
        )));
    }
}

#[test]
fn delayed_strike_needs_a_live_attacker_while_released_sword_and_wave_do_not() {
    for key in ["masteryi", "kayle_ranged"] {
        let (mut b, source, target) = arena(key, 2, None);
        if key == "kayle_ranged" {
            b.actors.get_mut(&target).unwrap().pos.x += 50.;
        }
        fire(&mut b, source, false);
        let other = dummy(&mut b, 143., 0.);
        b.commit(vec![crate::vitals::Change::new(target, source, -1000)]);
        assert!(!b.actors.contains_key(&source));
        advance(&mut b, 11);
        let totals = (1000 - b.actors[&target].hp, 1000 - b.actors[&other].hp);
        assert_eq!(
            totals,
            if key == "masteryi" {
                (52, 0)
            } else {
                (160, 55)
            },
            "{key}"
        );
    }
}

#[test]
fn delayed_melee_uses_the_released_lock_and_never_reacquires_a_lost_target() {
    for interruption in ["stun", "stasis", "freeze", "lost", "air"] {
        let (mut b, source, target) = arena("masteryi", 2, None);
        fire(&mut b, source, false);
        let other = dummy(&mut b, -60., 0.);
        // The paid swing no longer uses sight, attack range or a new aim.
        let a = b.actors.get_mut(&target).unwrap();
        a.pos.x += 200.;
        a.hidden_until = 100;
        match interruption {
            "stun" => b.control(source, Control::Stun, 10).unwrap(),
            "stasis" => b.control(source, Control::Stasis, 10).unwrap(),
            "freeze" => b.control(source, Control::Freeze, 10).unwrap(),
            "lost" => {
                b.control(target, Control::Stasis, 1).unwrap();
                b.remove_control(target, Control::Stasis, 0).unwrap();
            }
            "air" => a.def.layer = Layer::Air,
            _ => unreachable!(),
        }
        advance(&mut b, 3);
        let lost = matches!(interruption, "lost" | "air");
        assert_eq!(
            b.actors[&target].hp,
            if lost { 948 } else { 922 },
            "{interruption}"
        );
        assert_eq!(b.actors[&other].hp, 1000);
    }
}

#[test]
fn first_strike_is_paid_on_a_blind_release_but_not_a_cancelled_windup() {
    for cancel in [true, false] {
        let (mut field, owner, target) = arena("missfortune", 0, None);
        field.apply_blind(owner, 1);
        if cancel {
            field.step(&[]);
            assert!(field.actors[&owner].pending_release().is_some());
            field.control(owner, Control::Stun, 25).unwrap();
            advance(&mut field, 12);
        } else {
            fire(&mut field, owner, false);
        }
        let a = &field.actors[&owner];
        assert_eq!(a.blind, u8::from(cancel));
        assert_eq!(
            a.card_state.attacks.first_targets.contains(&target),
            !cancel
        );
        assert_eq!(field.actors[&target].hp, 1000);
        assert!(field.shots.is_empty());
        if !cancel {
            advance(&mut field, 24);
            assert_eq!(field.actors[&target].hp, 938);
            assert!(field.drain_events().any(|e| matches!(e.fact, Fact::AttackReleased{source,attack,missed:false,..} if source==owner && !attack.first)));
        }
    }
}

#[test]
fn rage_is_spent_once_on_actual_windup_even_if_cancelled_or_retargeted() {
    for case in ["stun", "lost", "transfer", "normal"] {
        let (mut field, owner, target) = arena("tryndamere", 0, None);
        let full = case != "normal";
        let a = field.actors.get_mut(&owner).unwrap();
        a.card_state.meter.value = if full { 2. } else { 1. };
        a.next_attack = 50_000;
        // Repeated planning while waiting cannot spend rage or start a swing.
        advance(&mut field, 3);
        let a = field.actors.get_mut(&owner).unwrap();
        assert!(a.attack.is_none());
        assert_eq!(a.card_state.meter.value, if full { 2. } else { 1. });
        a.next_attack = 0;
        field.step(&[]);
        let a = &field.actors[&owner];
        let started = a.attack.unwrap();
        assert_eq!(started.segment, if full { 2 } else { 0 });
        assert!(!started.released);
        let left = if full { 0. } else { 1. };
        assert_eq!(a.card_state.meter.value, left);
        assert_eq!(
            a.bar_indicators(field.tick).unwrap().resource,
            Some((left, 2.))
        );
        let other = if case == "transfer" {
            Some(dummy(&mut field, 0., 56.))
        } else {
            None
        };
        if other.is_some() || case == "lost" {
            field.control(target, Control::Stasis, 40).unwrap();
        } else {
            field.control(owner, Control::Stun, 40).unwrap();
        }
        let remaining = started.release - field.tick;
        advance(&mut field, remaining);
        let a = &field.actors[&owner];
        assert_eq!(a.card_state.meter.value, left, "{case}");
        assert_eq!(a.card_state.attacks.swing, u32::from(other.is_some()));
        assert_eq!(field.actors[&target].hp, 1000);
        if let Some(id) = other {
            assert_eq!(a.attack.unwrap().start, started.start);
            assert_eq!(field.actors[&id].hp, 640);
        }
    }
}

#[test]
fn rage_builds_only_on_contact_and_a_critical_release_cannot_refund_itself() {
    for initial in [0., 1., 2.] {
        for defense in ["open", "absorb", "shield", "dodge", "blind"] {
            let (mut field, owner, target) = arena("tryndamere", 0, None);
            field.actors.get_mut(&owner).unwrap().card_state.meter.value = initial;
            match defense {
                "blind" => field.apply_blind(owner, 1),
                "dodge" => dodge(&mut field, target),
                "shield" => guard(&mut field, target),
                "absorb" => absorb(&mut field, target),
                _ => {}
            }
            let clocks = [owner, target].map(|id| (id, field.actors[&id].last_combat_tick));
            fire(&mut field, owner, false);
            let critical = initial == 2.;
            let hit = !matches!(defense, "blind" | "dodge");
            let expected = if critical {
                0.
            } else {
                initial + f64::from(hit)
            };
            let a = &field.actors[&owner];
            assert_eq!(
                a.card_state.meter.value, expected,
                "initial={initial}, {defense}"
            );
            assert_eq!(
                a.bar_indicators(field.tick).unwrap().resource,
                Some((expected, 2.))
            );
            assert_eq!(a.attack.unwrap().segment == 2, critical);
            // The effect shield still grants hit credit. Only an applied blow
            // refreshes the damage clock, including a fully absorbed one.
            let applied = matches!(defense, "open" | "absorb");
            for (id, before) in clocks {
                assert_eq!(
                    field.actors[&id].last_combat_tick,
                    if applied { Some(field.tick) } else { before },
                    "{initial}/{defense}/{id}"
                );
            }
            let damage = if defense != "open" {
                0
            } else if critical {
                360
            } else {
                180
            };
            assert_eq!(field.actors[&target].hp, 1000 - damage);
            assert_eq!(
                field
                    .events
                    .iter()
                    .any(|e| matches!(e.fact, Fact::Damage{target:id,..} if id==target)),
                applied
            );
        }
    }
}

#[test]
fn blocked_contacts_progress_only_the_attackers_meter_stacks_and_hit_counters() {
    for (key, gain) in [
        ("gwen", 1.),
        ("samira", 2.),
        ("jax", 0.),
        ("kayle_ranged", 0.),
        ("gnar", 0.),
        ("ekko", 0.),
    ] {
        for shield in [true, false] {
            let (mut field, owner, target) = arena(key, 0, None);
            if shield {
                guard(&mut field, target);
            } else {
                dodge(&mut field, target);
            }
            fire(&mut field, owner, false);
            advance(&mut field, 6);
            let a = &field.actors[&owner];
            assert_eq!(
                a.card_state.meter.value,
                if shield { gain } else { 0. },
                "{key}"
            );
            let count = match key {
                "jax" | "kayle_ranged" => a
                    .card_state
                    .attacks
                    .hit_haste
                    .map_or(0, |(_, n, _)| n as u32),
                "gnar" => a.card_state.forms.hits,
                "ekko" => a
                    .card_state
                    .attacks
                    .repeat_hits
                    .get(&target)
                    .copied()
                    .unwrap_or(0) as u32,
                _ => continue,
            };
            assert_eq!(count, u32::from(shield), "{key}");
        }
    }
}

#[test]
fn undying_rage_grants_full_rage_now_but_only_upgrades_a_new_windup() {
    for timing in ["before", "during", "release", "already_full", "retarget"] {
        let (mut field, owner, target) = arena("tryndamere", 0, Some(0));
        let initial = if timing == "already_full" { 2. } else { 1. };
        field.actors.get_mut(&owner).unwrap().card_state.meter.value = initial;
        let cast = [(
            Team::Blue,
            Cast {
                caster: owner,
                aim: Aim::Instant,
            },
        )];
        field.step(if timing == "before" { &cast } else { &[] });
        let started = field.actors[&owner].attack.unwrap();
        let critical = matches!(timing, "before" | "already_full");
        let segment = if critical { 2 } else { 0 };
        assert_eq!(started.segment, segment, "{timing}");
        let meter_after_start = match timing {
            "before" => 2.,
            "already_full" => 0.,
            _ => 1.,
        };
        assert_eq!(
            field.actors[&owner].card_state.meter.value, meter_after_start,
            "{timing}"
        );
        if timing == "release" {
            let left = started.release - field.tick - 1;
            advance(&mut field, left);
        }
        if timing != "before" {
            field.step(&cast);
        }
        assert_eq!(field.actors[&owner].card_state.meter.value, 2.);
        let victim = if timing == "retarget" {
            let next = dummy(&mut field, 0., 56.);
            field.control(target, Control::Stasis, 80).unwrap();
            next
        } else {
            target
        };
        let left = started.release - field.tick;
        advance(&mut field, left);
        let a = &field.actors[&owner];
        let swing = a.attack.unwrap();
        assert!(swing.released, "{timing}");
        assert_eq!(
            (swing.start, swing.segment, swing.release),
            (started.start, started.segment, started.release),
            "{timing}"
        );
        assert_eq!(a.card_state.meter.value, 2., "{timing}");
        let after_first = if critical { 640 } else { 820 };
        assert_eq!(field.actors[&victim].hp, after_first, "{timing}");
        let stages = field
            .drain_events()
            .filter_map(|e| match e.fact {
                Fact::AttackReleased { source, attack, .. } if source == owner => {
                    Some(attack.segment)
                }
                Fact::Damage {
                    source,
                    contact: Some(attack),
                    ..
                } if source == owner => Some(attack.segment),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(stages, [segment, segment], "{timing}");
        for _ in 0..48 {
            field.step(&[]);
            if field.actors[&victim].hp < after_first {
                break;
            }
        }
        assert_eq!(field.actors[&victim].hp, after_first - 360, "{timing}");
        let a = &field.actors[&owner];
        assert_eq!(a.attack.unwrap().segment, 2);
        assert_eq!(a.card_state.meter.value, 2.);
    }
}

#[test]
fn free_critical_windup_never_pays_a_second_time_at_release() {
    for expires_on_release in [true, false] {
        let (mut field, owner, target) = arena("tryndamere", 0, Some(0));
        field.step(&[(
            Team::Blue,
            Cast {
                caster: owner,
                aim: Aim::Instant,
            },
        )]);
        let started = field.actors[&owner].attack.unwrap();
        assert_eq!(started.segment, 2);
        field
            .actors
            .get_mut(&owner)
            .unwrap()
            .card_state
            .status
            .undying = started.release + u64::from(!expires_on_release);
        let left = started.release - field.tick;
        advance(&mut field, left);
        assert_eq!(field.actors[&target].hp, 640);
        assert_eq!(field.actors[&owner].card_state.meter.value, 2.);
    }
}

#[test]
fn growth_counts_the_blocked_primary_but_never_a_dodge_or_a_splash() {
    use crate::vitals::Change;
    let (mut field, owner, target) = arena("kayn", 0, None);
    let attack = Attack {
        rules: field.actors[&owner].def.rules,
        cycle: 1,
        ..Attack::default()
    };
    let strike = Change::attack(owner, target, 100, attack);
    dodge(&mut field, target);
    field.commit(vec![strike]);
    field
        .actors
        .get_mut(&target)
        .unwrap()
        .card_state
        .status
        .dodge_until = 0;
    guard(&mut field, target);
    field.commit(vec![Change::strike(
        owner,
        target,
        100,
        attack.strike_type(),
    )]);
    for n in 1..=6 {
        guard(&mut field, target);
        field.commit(vec![strike]);
        assert_eq!(field.actors[&target].hp, 1000);
        assert_eq!(
            field.deployment_form("kayn", Team::Blue, 10),
            if n == 6 { "kayn_slayer" } else { "kayn" }
        );
    }
}

#[test]
fn splash_prices_each_recipient_with_its_own_marks_and_reduction() {
    let (mut field, owner, target) = arena("yorick", 0, Some(0));
    let bystander = dummy(&mut field, 56., 36.);
    let marked = dummy(&mut field, 56., -36.);
    let origin = field.actors[&owner].action_origin();
    let a = field.actors.get_mut(&target).unwrap();
    a.card_state.status.reduction = Some((100, 0.5, &serde_json::Value::Null));
    a.sunlight = Some((origin, 100, 40));
    field.actors.get_mut(&marked).unwrap().sunlight = Some((origin, 100, 40));
    fire(&mut field, owner, true);
    assert_eq!(
        [target, bystander, marked].map(|id| 1000 - field.actors[&id].hp),
        [130, 220, 260]
    );
}

#[test]
fn sivir_recovers_during_both_legs_and_the_catch_does_not_add_a_second_cooldown() {
    let (mut b, source, target) = arena("sivir", 0, Some(0));
    fire(&mut b, source, false);
    let first = b.tick;
    let cycle = b.actors[&source].attack.unwrap().cycle;
    // The first travel step is the release itself. Even if her clock is
    // ready early, the weapon must return before she can start a new attack.
    advance(&mut b, 18);
    assert_eq!(b.actors[&source].attack.unwrap().cycle, cycle);
    assert!(b.shots.iter().any(|s| s.owner == source));
    advance(&mut b, 1);
    assert_eq!(b.actors[&target].hp, 860);
    assert!(b.shots.iter().all(|s| s.owner != source));
    assert!(b.actors[&source].attack.is_none());
    let catch = b.actors[&source].card_state.presentation.visual_action;
    assert_eq!(catch, Some(("attack:return", b.tick, b.tick + 4)));
    b.step(&[(
        Team::Blue,
        Cast {
            caster: source,
            aim: Aim::Instant,
        },
    )]);
    let owner = &b.actors[&source];
    assert_eq!(owner.effect_shield_until, b.tick + 30);
    let second = owner.attack.unwrap();
    assert_eq!(second.cycle, cycle + 1);
    assert_eq!(second.start, first + 20);
    assert_eq!(owner.card_state.presentation.visual_action, catch);
    advance(&mut b, second.release - first - 20);
    assert!(b.actors[&source].attack.unwrap().released);
    assert!(b.shots.iter().any(|s| s.owner == source));
}

#[test]
fn ziggs_executes_only_below_the_post_damage_threshold_for_each_structure() {
    for (role, threshold) in [
        (Role::Building, 150),
        (Role::LaneTower, 100),
        (Role::Nexus, 100),
    ] {
        for empowered in [false, true] {
            for offset in [-1, 0, 1] {
                let (mut field, source, target) = arena("ziggs", 0, empowered.then_some(0));
                let victim = field.actors.get_mut(&target).unwrap();
                victim.def.role = role;
                victim.pos = POS + Point::new(140., 0.);
                victim.hp = threshold + offset + 70;
                fire(&mut field, source, empowered);
                for _ in 0..15 {
                    if field
                        .actors
                        .get(&target)
                        .is_none_or(|t| t.hp < threshold + offset + 70)
                    {
                        break;
                    }
                    field.step(&[]);
                }
                let hp = field.actors.get(&target).map_or(0, |a| a.hp);
                assert_eq!(
                    hp,
                    if offset < 0 { 0 } else { threshold + offset },
                    "{role:?} empowered={empowered}, offset={offset}"
                );
            }
        }
    }
}
