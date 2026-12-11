use super::*;
use serde_json::json;

#[test]
fn percent_damage_uses_the_released_source_and_fixed_amount_for_all_structures() {
    for (rule, cycle, ratio, fixed) in [
        (&roster::rules()["gwen"], 1, 0.05, 20),
        (&roster::rules()["kayn_slayer"], 2, 0.03, 35),
        (&roster::rules()["jayce"]["transformed_stats"], 1, 0.08, 60),
    ] {
        let hit = Attack {
            rules: Some(rule),
            cycle,
            ..Default::default()
        };
        for hp in [500, 5000] {
            for role in [Role::Troop, Role::Building, Role::LaneTower, Role::Nexus] {
                let mut def = target_dummy(hp);
                def.role = role;
                let target = crate::Actor::new(1, Team::Red, Point::default(), def);
                assert_eq!(
                    hit.bonus(&target),
                    if role.structure() {
                        fixed
                    } else {
                        (hp as f64 * ratio).round() as i32
                    }
                );
            }
        }
    }
}

#[test]
fn spell_objective_damage_is_per_component_and_keeps_fractional_pulses() {
    let rule =
        json!({"damage":200,"objective_damage":7,"inner_damage":300,"inner_objective_damage":0});
    for role in [Role::Troop, Role::Building, Role::LaneTower, Role::Nexus] {
        let objective = matches!(role, Role::LaneTower | Role::Nexus);
        assert_eq!(
            damage::spell(&rule, "damage", "objective_damage", role),
            if objective { 7. } else { 200. }
        );
        assert_eq!(
            damage::enhanced_spell(&rule, &json!({"objective_damage":13}), role),
            if objective { 13. } else { 200. }
        );
        assert_eq!(
            damage::spell(&rule, "inner_damage", "inner_objective_damage", role),
            if objective { 0. } else { 300. }
        );
        assert_eq!(
            damage::spell(&json!({"damage":6}), "damage", "objective_damage", role),
            if objective { 6. * 0.3 } else { 6. }
        );
    }
    for (key, expected) in [("stellar_convergence", 36), ("mega_inferno_bomb", 180)] {
        let mut g = game(key, 0);
        let id = g.towers[1][0];
        let pos = g.battle.actors[&id].pos;
        play(&mut g, key, pos).unwrap();
        for _ in 0..190 {
            g.step(&[]);
        }
        let damage: i32 = g
            .drain_events()
            .filter_map(|e| match e.fact {
                Fact::Damage {
                    source,
                    target,
                    requested,
                    ..
                } if source != id && target == id => Some(requested),
                _ => None,
            })
            .sum();
        assert_eq!(damage, expected, "{key}");
    }
}

#[test]
fn stellar_execution_requires_the_skill_low_health_and_contact_with_the_inner_circle() {
    let key = "stellar_convergence";
    let center = Point::new(340., 820.);
    for (choice, edge, hp, executed) in [
        (None, 59., 149, false),
        (Some(0), 60., 149, true),
        (Some(0), 61., 149, false),
        (Some(0), 59., 150, false),
    ] {
        let mut game = game(key, 0);
        let mut target = target_dummy(1000);
        target.radius = 18.;
        let point = center + Point::new(edge + target.radius, 0.);
        let id = game.battle.spawn(Team::Red, point, target).unwrap();
        game.battle.actors.get_mut(&id).unwrap().hp = hp;
        let mut cast = spells::SpellCast::new(
            &mut game,
            key,
            choice,
            spells::CardSpell::Stellar,
            Team::Blue,
            center,
        );
        let mut changes = Vec::new();
        cast.run(&mut game, &mut changes, &mut Default::default());
        game.battle.commit(changes);
        let dead = game.battle.actors.get(&id).is_none_or(|a| a.hp <= 0);
        assert_eq!(dead, executed, "choice {choice:?}, edge {edge}, hp {hp}");
    }
}

#[test]
fn periodic_summon_has_a_visual_phase_even_without_an_audio_binding() {
    let mut world = practice_field();
    let mut def = units::unit("malzahar");
    def.key = "silent_summoner";
    let owner = world
        .spawn(Team::Blue, Point::new(300., 300.), def)
        .unwrap();
    for _ in 0..100 {
        world.step(&[]);
    }
    let events: Vec<_> = world.drain_events().collect();
    assert!(events.iter().any(
        |e| matches!(e.fact, Fact::ActionPhase { source, phase: "summon:start", .. }
        if source.owner == owner && source.audio_cue("summon:start").is_none())
    ));
    assert_eq!(
        events
            .iter()
            .filter(|e| matches!(e.fact, Fact::Summoned { source, .. } if source == owner))
            .count(),
        3
    );
}

#[test]
fn both_obstacle_and_interrupt_policies_apply_to_the_same_displacement() {
    let pos = Point::new(200., 300.);
    let facing = Point::new(1., 0.);
    for cross in [false, true] {
        for interrupt in [false, true] {
            let mut world = practice_field();
            world.map.ground_obstacles.push(crate::Rect {
                min: Point::new(245., 270.),
                max: Point::new(270., 330.),
            });
            let owner = world.spawn(Team::Blue, pos, target_dummy(1000)).unwrap();
            let spec = json!({"motion":{"dash":{"cross_obstacles":cross,"interrupt_on":if interrupt { vec!["stun"] } else { vec![] }}}});
            let end = world
                .resolve_motion(
                    owner,
                    pos,
                    facing,
                    crate::Motion::Dash {
                        distance: 150.,
                        speed: 200.,
                        extension: 0.,
                    },
                    1,
                    &spec,
                )
                .unwrap();
            assert_eq!(end.x > 300., cross);
            world.step(&[]);
            world.control(owner, Control::Stun, 12).unwrap();
            assert_eq!(world.actors[&owner].flight.is_none(), interrupt);
            for _ in 0..20 {
                world.step(&[]);
            }
            let x = world.actors[&owner].pos.x;
            assert!((x - if interrupt { 210. } else { end.x }).abs() < 0.001);
        }
    }
}

#[test]
fn formation_and_lane_minions_share_the_active_catalog_definition() {
    let mut g = game("heavy_minion_squad", 0);
    play(&mut g, "heavy_minion_squad", Point::new(260., 820.)).unwrap();
    g.spawn_wave(false, true);
    let siege: Vec<_> = g
        .battle
        .actors
        .values()
        .filter(|a| a.def.key == "siege_minion")
        .collect();
    assert!(siege.len() >= 3);
    for a in siege {
        assert!(std::ptr::eq(
            a.def.rules.unwrap(),
            &roster::rules()["siege_minion"]
        ));
        assert_eq!(
            a.hp,
            roster::rules()["siege_minion"]["hp"].as_i64().unwrap() as i32
        );
    }
}

#[test]
fn deployments_match_the_preview_fixtures() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../../../tests/deployment-cases.json")).unwrap();
    let point = |p: &serde_json::Value| Point::new(p[0].as_f64().unwrap(), p[1].as_f64().unwrap());
    for case in cases {
        let key = case["card"].as_str().unwrap();
        let card = *battle_cards().iter().find(|c| c.key == key).unwrap();
        let mut g = game(card.key, 0);
        let team = if case["side"] == 0 {
            Team::Blue
        } else {
            Team::Red
        };
        if let Some(ruin) = case.get("ruin") {
            let tower = g
                .towers
                .iter()
                .flatten()
                .find(|id| g.battle.actors[id].pos == point(ruin))
                .unwrap();
            g.battle.actors.remove(tower);
        }
        let result = g.formation_placements(card, card.key, team, point(&case["point"]));
        if let Some(expected) = case["members"].as_array() {
            let placements = result.unwrap().members;
            let actual: Vec<_> = placements.into_iter().map(|(pos, ..)| pos).collect();
            assert_eq!(
                actual,
                expected.iter().map(point).collect::<Vec<_>>(),
                "{case}"
            );
        } else {
            assert!(result.is_err(), "{case}");
        }
    }
}

#[test]
fn bear_landing_and_burn_each_select_their_own_target_damage() {
    let mut game = game("airdrop_bear", 0);
    let mut ids = vec![];
    for (x, role) in [(200., Role::Building), (320., Role::LaneTower)] {
        let mut def = target_dummy(2000);
        def.role = role;
        ids.push(
            game.battle
                .spawn(Team::Red, Point::new(x, 820.), def)
                .unwrap(),
        );
    }
    play(&mut game, "airdrop_bear", Point::new(260., 820.)).unwrap();
    for _ in 0..42 {
        game.step(&[]);
    }
    let bear = game
        .battle
        .actors
        .values()
        .find(|a| a.def.key == "tibbers")
        .unwrap()
        .id;
    let nexus = game.nexus[0];
    let hits: Vec<_> = game
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::Damage {
                source,
                target,
                requested,
                ..
            } => Some((source, target, requested)),
            _ => None,
        })
        .collect();
    for (id, land, burn) in [(ids[0], 160, 20), (ids[1], 48, 6)] {
        assert!(hits.contains(&(nexus, id, land)), "{hits:?}");
        assert!(hits.contains(&(bear, id, burn)), "{hits:?}");
    }
}

#[test]
fn rhaast_spin_uses_its_own_percentage_component_on_every_target() {
    let mut battle = practice_field();
    let caster = battle
        .spawn(
            Team::Blue,
            Point::new(300., 300.),
            units::unit("kayn_slayer"),
        )
        .unwrap();
    let mut targets = vec![];
    for (x, role) in [(245., Role::Troop), (355., Role::Building)] {
        let mut d = target_dummy(2000);
        d.role = role;
        targets.push(battle.spawn(Team::Red, Point::new(x, 300.), d).unwrap());
    }
    let mut changes = vec![];
    battle.nova(
        battle.context(caster),
        &roster::rules()["kayn_slayer"]["active_skills"][0],
        &mut changes,
    );
    battle.commit(changes);
    assert_eq!(battle.actors[&targets[0]].hp, 2000 - 90 - 60);
    assert_eq!(battle.actors[&targets[1]].hp, 2000 - 90 - 35);
}

#[test]
fn permanent_growth_survives_each_form_without_granting_health_twice() {
    let lulu = &roster::rules()["lulu"]["active_skills"][0];
    for key in ["aatrox", "jayce", "gnar", "jinx", "scarecrow"] {
        for start_in_alt in [false, true] {
            if key == "scarecrow" && !start_in_alt {
                continue; // Only the mobile form can receive Wild Growth.
            }
            let mut battle = practice_field();
            let id = battle
                .spawn(Team::Blue, Point::new(300., 300.), units::unit(key))
                .unwrap();
            if start_in_alt {
                assert!(battle.switch_card_form(id, false));
            }
            let unit = battle.actors.get_mut(&id).unwrap();
            let hp_bonus = (f64::from(unit.def.hp) * 0.3).round() as i32;
            assert!(unit.apply_permanent_growth(lulu));
            unit.hp = 150; // A switch can grant the form's own increase, never the growth bonus again.
            for _ in 0..4 {
                let before = &battle.actors[&id];
                let old_hp = before.hp;
                let old_max = before.def.hp;
                let entering = !before.card_state.changed_form;
                assert!(battle.switch_card_form(id, false));
                let rule = &roster::rules()[key];
                let base = if entering {
                    &rule["transformed_stats"]
                } else {
                    rule
                };
                let max = base["hp"].as_i64().unwrap() as i32 + hp_bonus;
                let grant = if entering && matches!(key, "gnar" | "aatrox") {
                    (max - old_max).max(0)
                } else {
                    0
                };
                let view = battle
                    .snapshot()
                    .units
                    .into_iter()
                    .find(|u| u.id == id)
                    .unwrap();
                assert!(
                    (view.radius - base["radius"].as_f64().unwrap() * 1.3).abs() < 1e-9,
                    "{key}"
                );
                assert_eq!(
                    (view.hp, view.max_hp),
                    ((old_hp + grant).min(max), max),
                    "{key}"
                );
                assert!(!battle
                    .actors
                    .get_mut(&id)
                    .unwrap()
                    .apply_permanent_growth(lulu));
            }
        }
    }
}

#[test]
fn scheduled_revert_keeps_growth_received_in_either_form() {
    let spec = &roster::rules()["lulu"]["active_skills"][0];
    for grow_before in [true, false] {
        let mut battle = practice_field();
        let base = UnitDef::melee();
        let alternate = UnitDef::ranged();
        let id = battle
            .spawn(Team::Blue, Point::new(300., 300.), base.clone())
            .unwrap();
        if grow_before {
            assert!(battle
                .actors
                .get_mut(&id)
                .unwrap()
                .apply_permanent_growth(spec));
        }
        battle
            .transform(
                id,
                crate::Transform {
                    form: UnitDef::ranged,
                    health: crate::HealthOnChange::Keep,
                    lock: 0,
                    revert_after: Some(2),
                },
            )
            .unwrap();
        let actor = battle.actors.get_mut(&id).unwrap();
        if !grow_before {
            assert!(actor.apply_permanent_growth(spec));
        }
        let bonus =
            (f64::from(if grow_before { base.hp } else { alternate.hp }) * 0.3).round() as i32;
        assert_eq!(actor.def.hp, alternate.hp + bonus);
        assert!((actor.def.radius - alternate.radius * 1.3).abs() < 1e-9);
        battle.step(&[]);
        battle.step(&[]);
        let actor = &battle.actors[&id];
        assert_eq!(actor.def.key, base.key);
        assert_eq!(actor.def.hp, base.hp + bonus);
        assert!((actor.def.radius - base.radius * 1.3).abs() < 1e-9);
    }
}
