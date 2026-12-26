//! Distinguish a setting from a constant with the same current value.
use super::*;
use serde_json::{json, Value};

fn variant(key: &str, changes: Value) -> &'static Value {
    let mut rule = roster::rules()[key].clone();
    rule.as_object_mut()
        .unwrap()
        .extend(changes.as_object().unwrap().clone());
    Box::leak(Box::new(rule))
}

const POS: Point = Point { x: 400., y: 400. };

#[test]
fn death_replacement_inherits_its_own_configured_body_and_return_clock() {
    let mut g = game("anivia", 0);
    play(&mut g, "anivia", Point::new(340., 860.)).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    let field = &mut g.battle;
    let egg = &roster::rules()["anivia_egg"];
    let radius = egg["radius"].as_f64().unwrap();
    field.actors.get_mut(&id).unwrap().hp = 0;
    field.remove_dead();
    for seat in [0, 1] {
        let view = g.view_for(seat);
        let body = view.field.units.iter().find(|u| u.id == id).unwrap();
        assert_eq!((body.kind, body.radius), ("anivia_egg", radius));
    }
    let field = &mut g.battle;
    let a = &field.actors[&id];
    assert_eq!(a.def.rules, Some(egg));
    assert_eq!(a.hp, egg["hp"].as_i64().unwrap() as i32);
    assert_eq!(a.def.mass, egg["mass"].as_f64().unwrap());
    let ticks = crate::time::ceil_ticks(egg["timed_revival_delay"].as_f64().unwrap());
    for _ in 1..ticks {
        field.step(&[]);
    }
    assert_eq!(field.actors[&id].def.key, "anivia_egg");
    field.step(&[]);
    assert_eq!(field.actors[&id].def.key, "anivia");
    assert_eq!(field.actors[&id].lives, 0);
    assert!(field.actors[&id].def.skill.is_some());

    let mut field = practice_field();
    let id = field.spawn(Team::Blue, POS, units::unit("anivia")).unwrap();
    field.actors.get_mut(&id).unwrap().hp = 0;
    field.remove_dead();
    let mut melee = units::unit("melee_minion");
    melee.speed = 0.;
    let distance = radius + melee.radius + melee.range - 1.;
    field
        .spawn(Team::Red, POS + Point::new(distance, 0.), melee)
        .unwrap();
    for _ in 0..14 {
        field.step(&[]);
    }
    assert!(field.actors[&id].hp < egg["hp"].as_i64().unwrap() as i32);
}

#[test]
fn blood_rage_prices_basic_hits_and_execute_from_the_same_multiplier() {
    for (multiplier, expected) in [(1.5, 165), (3., 330)] {
        let s = variant("darius", json!({"blood_rage_damage_multiplier":multiplier}));
        let mut b = practice_field();
        let source = b
            .spawn(Team::Blue, POS, units::from_stats("darius", s, false))
            .unwrap();
        let target = b
            .spawn(Team::Red, POS + Point::new(51., 0.), target_dummy(10000))
            .unwrap();
        b.actors
            .get_mut(&source)
            .unwrap()
            .card_state
            .status
            .rage_until = 100;
        for _ in 0..24 {
            b.step(&[]);
            if b.actors[&target].hp < 10000 {
                break;
            }
        }
        assert_eq!(10000 - b.actors[&target].hp, expected);
        let attack = Attack {
            rules: Some(s),
            ability: Some(&s["active_skills"][0]),
            ..Default::default()
        };
        let hp = b.actors[&target].hp;
        b.commit(vec![crate::vitals::Change::attack(
            source, target, 1, attack,
        )]);
        // The first raging hit applied all four stacks.
        assert_eq!(hp - b.actors[&target].hp, (180. * multiplier * 2.) as i32);
    }
}

fn skill_variant(key: &str, changes: Value) -> &'static Value {
    let mut spec = roster::rules()[key]["active_skills"][0].clone();
    spec.as_object_mut()
        .unwrap()
        .extend(changes.as_object().unwrap().clone());
    Box::leak(Box::new(spec))
}

#[test]
fn every_body_and_form_uses_the_registered_stats() {
    for (key, rule) in roster::rules().as_object().unwrap() {
        if rule["type"] == "spell" || rule.get("spawn_plan").is_some() {
            continue;
        }
        for (alternate, s) in [(false, rule), (true, &rule["transformed_stats"])] {
            if !s.is_object() {
                continue;
            }
            let def = units::from_stats(key, s, alternate);
            let label = format!("{key} alternate={alternate}");
            assert!(std::ptr::eq(def.rules.unwrap(), s), "{label}");
            assert_eq!(def.hp as i64, s["hp"].as_i64().unwrap(), "{label}");
            assert_eq!(def.radius, s["radius"].as_f64().unwrap(), "{label}");
            assert_eq!(def.range, s["range"].as_f64().unwrap(), "{label}");
            assert_eq!(
                def.sight,
                s["sight"].as_f64().unwrap_or(def.range),
                "{label}"
            );
            assert_eq!(def.speed, s["speed"].as_f64().unwrap(), "{label}");
            assert_eq!(def.role.structure(), s["type"] == "building", "{label}");
            assert_eq!(
                def.layer == crate::Layer::Air,
                s["is_air"] == true,
                "{label}"
            );
            assert_eq!(def.hits_air, s["can_attack_air"] == true, "{label}");
            assert_eq!(def.buildings_only, s["building_only"] == true, "{label}");
            if let Some(mass) = s["mass"].as_f64() {
                assert_eq!(def.mass, mass, "{label}");
            }
            match def.action {
                crate::Action::Strike { damage, .. } if s.get("sacrifice_damage").is_some() => {
                    assert_eq!(
                        Some(damage as f64),
                        s["sacrifice_damage"].as_f64(),
                        "{label}"
                    )
                }
                crate::Action::Strike {
                    damage, interval, ..
                }
                | crate::Action::Shot {
                    damage, interval, ..
                } => {
                    assert_eq!(
                        damage,
                        s["damage"].as_f64().unwrap().round() as i32,
                        "{label}"
                    );
                    if let Some(seconds) = s["interval"].as_f64() {
                        assert_eq!(interval, crate::time::ceil_ticks(seconds).max(1), "{label}");
                    }
                    if let crate::Action::Shot { speed, .. } = def.action {
                        assert_eq!(speed, s["projectile_speed"].as_f64().unwrap(), "{label}");
                        if let Some(radius) = s["projectile_collision_radius"].as_f64() {
                            assert_eq!(def.weapon.radius, radius, "{label}");
                        }
                    } else {
                        assert_eq!(s["projectile_speed"].as_f64().unwrap_or(0.), 0., "{label}");
                    }
                }
                crate::Action::Drain { per_second, .. }
                | crate::Action::Beam { per_second, .. } => {
                    assert_eq!(per_second as f64, s["damage"].as_f64().unwrap(), "{label}")
                }
                crate::Action::Mend { per_second } => assert_eq!(
                    per_second as f64,
                    s["structure_mend_per_second"].as_f64().unwrap(),
                    "{label}"
                ),
                crate::Action::Idle => assert!(s["damage"].as_f64() == Some(0.), "{label}"),
            }
        }
    }
}

#[test]
fn every_deployed_member_carries_the_selected_effect_and_group_cooldown() {
    for &card in battle_cards() {
        let choice = match card.play {
            Play::RosterUnit(i) => i,
            Play::Formation(_) => 0,
            _ => continue,
        };
        let mut g = game(card.key, choice);
        play(&mut g, card.key, Point::new(360., 820.)).unwrap();
        let rule = &roster::rules()[card.key];
        let spec = &rule["active_skills"][choice];
        let group = &g.players[0].groups[0];
        let size = rule["spawn_plan"]["members"]
            .as_array()
            .map(Vec::len)
            .unwrap_or(rule["deployment_count"].as_u64().unwrap_or(1) as usize);
        assert_eq!(group.len(), size, "{}", card.key);
        assert_eq!(card.skill_key, spec["id"].as_str(), "{}", card.key);
        assert_eq!(
            Some(card.skill_uses as u64),
            spec["max_uses"].as_u64(),
            "{}",
            card.key
        );
        for &id in group {
            let a = &g.battle.actors[&id];
            let s = a.def.rules.unwrap();
            let key = spec["member_skills"].get(a.def.key).unwrap_or(&spec["id"]);
            let expected = s["active_skills"]
                .as_array()
                .unwrap()
                .iter()
                .find(|opt| opt["id"] == *key)
                .unwrap();
            let skill = a.def.skill.as_ref().unwrap();
            let [crate::Effect::CardAbility(ability)] = skill.effects.as_slice() else {
                panic!("{}", card.key)
            };
            assert!(
                std::ptr::eq(ability.spec, expected),
                "{} / {}",
                card.key,
                a.def.key
            );
            let timing = if rule.get("spawn_plan").is_some() {
                spec
            } else {
                expected
            };
            assert_eq!(
                skill.cooldown,
                crate::time::ceil_ticks(timing["cooldown"].as_f64().unwrap()).max(1),
                "{}",
                card.key
            );
        }
    }
}

#[test]
fn rewind_history_preview_and_landing_share_the_skill_clock() {
    for seconds in [0.25_f64, 0.75, 4.] {
        let skill = skill_variant("ekko", json!({"rewind_seconds":seconds}));
        let mut def = units::unit("ekko");
        def.speed = 0.;
        def.skill = Some(abilities::carried(skill));
        let mut b = practice_field();
        let id = b.spawn(Team::Blue, POS, def).unwrap();
        b.actors.get_mut(&id).unwrap().card_state.equipped_skill = skill["id"].as_str();
        for i in 1..=25 {
            b.actors.get_mut(&id).unwrap().pos.x = POS.x + i as f64;
            b.step(&[]);
        }
        let expected = Point::new(POS.x + (25. - 20. * seconds).max(1.), POS.y);
        assert_eq!(
            b.actors[&id].visual_state(b.tick).rewind_position,
            Some(expected)
        );
        b.card_ability(b.context(id), skill, &mut vec![]);
        for _ in 0..crate::time::ceil_ticks(skill["impact_delay"].as_f64().unwrap()) {
            b.step(&[]);
        }
        assert_eq!(b.actors[&id].pos, expected);
    }
}

#[test]
fn volley_paths_follow_actual_projectile_count_arc_radius_and_launch_time() {
    let standard = ["ashe", "corki", "sona", "twisted_fate"]
        .into_iter()
        .map(|key| (key, &roster::rules()[key]["active_skills"][0]));
    let altered = skill_variant(
        "ashe",
        json!({
            "projectile_collision_radius": 9.,
            "projectile_count": 4,
            "arc_degrees": 90.,
            "impact_delay": 0.3
        }),
    );
    for (key, spec) in standard.chain([("ashe", altered)]) {
        let mut b = practice_field();
        let id = b.spawn(Team::Blue, POS, units::unit(key)).unwrap();
        b.actors.get_mut(&id).unwrap().facing = Point::new(1., 0.);
        b.card_ability(b.context(id), spec, &mut vec![]);
        for _ in 0..crate::time::ceil_ticks(spec["impact_delay"].as_f64().unwrap()) {
            assert!(b.shots.is_empty(), "{key}");
            b.step(&[]);
        }
        assert_eq!(
            b.shots.len() as u64,
            spec["projectile_count"].as_u64().unwrap(),
            "{key}"
        );
        for shot in &b.shots {
            assert_eq!(
                shot.radius,
                spec["projectile_collision_radius"].as_f64().unwrap(),
                "{key}"
            );
        }
        let crate::Trajectory::Line { direction, .. } = b.shots[0].trajectory else {
            panic!("{key}")
        };
        let spread = direction.y.atan2(direction.x).to_degrees().abs() * 2.;
        assert!(
            (spread - spec["arc_degrees"].as_f64().unwrap_or(0.)).abs() < 1e-8,
            "{key} spread {spread}"
        );
    }
}

#[test]
fn one_wallop_clock_serves_both_actions_and_the_active_transformation() {
    for already_mega in [false, true] {
        let mut b = practice_field();
        let id = b.spawn(Team::Blue, POS, units::unit("gnar")).unwrap();
        if already_mega {
            assert!(b.switch_card_form(id, false));
        }
        let s = skill_variant("gnar", json!({"cast_duration":0.8,"impact_delay":0.4}));
        b.actors.get_mut(&id).unwrap().facing = Point::new(1., 0.);
        let target = b
            .spawn(Team::Red, POS + Point::new(100., 0.), target_dummy(500))
            .unwrap();
        b.card_ability(b.context(id), s, &mut vec![]);
        let state = &b.actors[&id].card_state;
        assert_eq!((state.cast.impact_tick, state.cast.end), (8, 16));
        if !already_mega {
            assert_eq!(state.forms.transition.unwrap().end(), 16);
        }
        for i in 1..=8 {
            b.step(&[]);
            assert_eq!(b.actors[&target].hp, if i < 8 { 500 } else { 380 });
        }
    }
}

#[test]
fn alternate_effect_is_selected_at_cast_and_keeps_its_pulse_clock() {
    let mut b = practice_field();
    let id = b.spawn(Team::Blue, POS, units::unit("jayce")).unwrap();
    let s = skill_variant(
        "jayce",
        json!({"attack_count":2,"tick_interval":0.25,"duration":1.,"damage":19}),
    );
    b.card_ability(b.context(id), s, &mut vec![]);
    assert_eq!(b.actors[&id].card_state.attacks.burst.unwrap().1, 2);
    b.switch_card_form(id, false);
    let target = b
        .spawn(Team::Red, POS + Point::new(60., 0.), target_dummy(1000))
        .unwrap();
    b.card_ability(b.context(id), s, &mut vec![]);
    b.switch_card_form(id, false);
    let a = b.actors.get_mut(&id).unwrap();
    a.def.action = crate::Action::Idle;
    a.def.speed = 0.;
    for i in 1..=21 {
        b.step(&[]);
        assert_eq!(b.actors[&target].hp, 1000 - 19 * (i / 5), "tick {i}");
    }
}

#[test]
fn death_form_uses_the_dying_bodys_delay_and_decay_once() {
    let mut b = practice_field();
    let spec = variant(
        "sion",
        json!({"death_form_delay":0.4, "death_form_decay_duration":3.5}),
    );
    let id = b
        .spawn(Team::Blue, POS, units::from_stats("sion", spec, false))
        .unwrap();
    b.actors.get_mut(&id).unwrap().hp = 0;
    b.remove_dead();
    let a = &b.actors[&id];
    assert_eq!(a.ready_tick, b.tick + 8);
    assert_eq!(a.def.lifecycle.decay_ticks, 70);
    assert!(a.card_state.forms.changed);
    b.actors.get_mut(&id).unwrap().hp = 0;
    b.remove_dead();
    assert!(!b.actors.contains_key(&id));
}

#[test]
fn forge_flight_uses_delay_speed_and_time_limit() {
    for (speed, limit, ticks) in [(400., 2., 12), (200., 2., 20), (200., 0.65, 13)] {
        let mut b = practice_field();
        let source = b.spawn(Team::Blue, POS, units::unit("ornn")).unwrap();
        let ally = b
            .spawn(
                Team::Blue,
                POS + Point::new(160., 0.),
                units::unit("melee_minion"),
            )
            .unwrap();
        let spec = variant(
            "ornn",
            json!({"team_attack_boost_flight_delay":0.2,
            "team_attack_boost_flight_speed":speed,"team_attack_boost_flight_max_duration":limit,
            "team_attack_boost_multiplier":1.4}),
        );
        b.release_forge(b.context(source), spec, ally);
        b.tick += ticks - 1;
        b.advance_specialists();
        assert!(b.actors[&ally].card_state.special.forged <= 1.);
        b.tick += 1;
        b.advance_specialists();
        assert_eq!(b.actors[&ally].card_state.special.forged, 1.4);
    }
}
