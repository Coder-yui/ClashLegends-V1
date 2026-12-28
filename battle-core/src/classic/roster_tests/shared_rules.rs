use super::*;
use serde_json::json;

#[test]
fn aatrox_passive_hit_uses_the_contact_line_even_when_the_attacker_faces_elsewhere() {
    let mut field = practice_field();
    let pos = Point::new(300., 320.);
    let source = field.spawn(Team::Blue, pos, units::unit("aatrox")).unwrap();
    let target = field
        .spawn(Team::Red, pos + Point::new(36., 48.), target_dummy(500))
        .unwrap();
    field.actors.get_mut(&source).unwrap().facing = Point::new(-1., 0.);
    for passive in [true, false] {
        let contact = crate::AttackContext {
            passive,
            ..Default::default()
        };
        field.commit(vec![
            crate::vitals::Change::new(source, target, -10).contact(contact)
        ]);
        let hit = field.drain_events().find_map(|e| match e.fact {
            Fact::Damage { direction, .. } => Some(direction),
            _ => None,
        });
        assert_eq!(hit, Some(passive.then_some(Point::new(0.6, 0.8))));
    }
}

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
fn corrosion_checks_contact_at_landing_and_only_the_skill_adds_a_burst() {
    let key = "corrosion";
    for choice in [None, Some(0)] {
        let mut g = game(key, 0);
        let tower = g.towers[1][0];
        let center = g.battle.actors[&tower].pos;
        let tower_hp = g.battle.actors[&tower].hp;
        let mut dummy = target_dummy(1000);
        dummy.radius = 18.;
        let edge = center + Point::new(128., 0.);
        let outside = center + Point::new(129., 0.);
        let victim = g.battle.spawn(Team::Red, edge, dummy.clone()).unwrap();
        let departed = g.battle.spawn(Team::Red, edge, dummy.clone()).unwrap();
        let arriving = g.battle.spawn(Team::Red, outside, dummy.clone()).unwrap();
        let late = g.battle.spawn(Team::Red, outside, dummy.clone()).unwrap();
        let ally = g.battle.spawn(Team::Blue, edge, dummy.clone()).unwrap();
        let protected = g.battle.spawn(Team::Red, edge, dummy).unwrap();
        g.battle
            .actors
            .get_mut(&protected)
            .unwrap()
            .effect_shield_until = 6;
        let cast = spells::SpellCast::new(
            &mut g,
            key,
            choice,
            spells::CardSpell::Corrosion,
            Team::Blue,
            center,
        );
        g.spells.push(cast);
        for tick in 0..=108 {
            g.battle.tick = tick;
            for a in g.battle.actors.values_mut() {
                a.slows.expire(tick);
            }
            if tick == 5 {
                g.battle.actors.get_mut(&departed).unwrap().pos = outside;
                g.battle.actors.get_mut(&arriving).unwrap().pos = edge;
            }
            g.battle.actors.get_mut(&late).unwrap().pos = if (8..20).contains(&tick) {
                edge
            } else {
                outside
            };
            let mut changes = Vec::new();
            g.tick_spells(&mut changes);
            g.battle.commit(changes);
            let actors = &g.battle.actors;
            if tick < 5 {
                assert_eq!(actors[&protected].effect_shield_until, 6);
            }
            let hits = (tick.saturating_sub(5) / 10) as i32;
            let (burst, tower_burst) = if choice.is_some() && tick >= 5 {
                (120, 36)
            } else {
                (0, 0)
            };
            for id in [victim, arriving] {
                assert_eq!(actors[&id].hp, 1000 - burst - hits * 60);
                assert_eq!(
                    actors[&id].effective_slows(),
                    (if (5..107).contains(&tick) { 800 } else { 1000 }, 1000)
                );
            }
            assert_eq!(actors[&tower].hp, tower_hp - tower_burst - hits * 18);
            assert_eq!(actors[&tower].effective_slows(), (1000, 1000));
            assert_eq!(actors[&late].hp, if tick < 15 { 1000 } else { 940 });
            assert_eq!(
                actors[&late].effective_slows(),
                (if (8..21).contains(&tick) { 800 } else { 1000 }, 1000)
            );
            // Blocking the initial slow/burst grants no immunity to later pulses.
            assert_eq!(actors[&protected].hp, 1000 - hits * 60);
            assert_eq!(
                actors[&protected].effective_slows(),
                (if (15..107).contains(&tick) { 800 } else { 1000 }, 1000)
            );
            for id in [ally, departed] {
                assert_eq!(actors[&id].hp, 1000);
                assert_eq!(actors[&id].effective_slows(), (1000, 1000));
            }
        }
    }
}

#[test]
fn final_spark_marks_only_unblocked_enhanced_hits_and_blinds_only_troops() {
    let key = "final_spark";
    for choice in [None, Some(0)] {
        let mut g = game(key, 0);
        let nexus = g.nexus[1];
        let mut unit = target_dummy(1000);
        unit.radius = 18.;
        let mut air = unit.clone();
        air.layer = crate::Layer::Air;
        let ground = g
            .battle
            .spawn(Team::Red, Point::new(340., 540.), unit.clone())
            .unwrap();
        let flying = g
            .battle
            .spawn(Team::Red, Point::new(340., 420.), air)
            .unwrap();
        let outside = g
            .battle
            .spawn(Team::Red, Point::new(380., 300.), unit.clone())
            .unwrap();
        let blocked = g
            .battle
            .spawn(Team::Red, Point::new(340., 300.), unit.clone())
            .unwrap();
        g.battle
            .actors
            .get_mut(&blocked)
            .unwrap()
            .effect_shield_until = 100;
        let ally = g
            .battle
            .spawn(Team::Blue, Point::new(340., 740.), unit)
            .unwrap();
        let cast = spells::SpellCast::new(
            &mut g,
            key,
            choice,
            spells::CardSpell::FinalSpark,
            Team::Blue,
            Point::new(340., 820.),
        );
        g.spells.push(cast);
        let mut damage = Vec::new();
        for tick in 0..=55 {
            g.battle.tick = tick;
            g.tick_spells(&mut damage);
        }
        assert_eq!(damage.len(), 3);
        let mut contacts = Vec::new();
        for e in g.drain_events() {
            if let Fact::SpellContact {
                key: card,
                target,
                direction,
                ..
            } = e.fact
            {
                assert_eq!(card, key);
                assert_eq!(direction, None);
                assert_eq!(e.tick, 20);
                contacts.push(target);
            }
        }
        contacts.sort_unstable();
        assert_eq!(
            contacts,
            if choice.is_some() {
                vec![nexus, ground, flying]
            } else {
                vec![]
            }
        );
        for id in [ground, flying, nexus, outside, blocked, ally] {
            assert_eq!(
                g.battle.actors[&id].visual_state(55).blind,
                choice.is_some() && [ground, flying].contains(&id)
            );
        }
    }
}

#[test]
fn cask_only_marks_unblocked_targets_for_volatile_powder() {
    let key = "explosive_cask";
    for choice in [None, Some(0)] {
        let mut g = game(key, 0);
        let tower = g.towers[1][0];
        let center = g.battle.actors[&tower].pos;
        let near = center + Point::new(80., 0.);
        let troop = g.battle.spawn(Team::Red, near, target_dummy(1000)).unwrap();
        let guarded = center + Point::new(0., 100.);
        let blocked = g
            .battle
            .spawn(Team::Red, guarded, target_dummy(1000))
            .unwrap();
        g.battle
            .actors
            .get_mut(&blocked)
            .unwrap()
            .effect_shield_until = 100;
        g.battle
            .spawn(Team::Blue, near, target_dummy(1000))
            .unwrap();
        let cast = spells::SpellCast::new(
            &mut g,
            key,
            choice,
            spells::CardSpell::Cask,
            Team::Blue,
            center,
        );
        g.spells.push(cast);
        let mut damage = Vec::new();
        for tick in 0..80 {
            g.battle.tick = tick;
            g.tick_spells(&mut damage);
        }
        assert_eq!(damage.len(), 2);
        let mut contacts = Vec::new();
        for e in g.drain_events() {
            if let Fact::SpellContact {
                key: card,
                radius,
                position,
                target,
                direction,
            } = e.fact
            {
                assert_eq!(card, key);
                assert_eq!(direction, None);
                assert_eq!(radius, Some(105.));
                assert_eq!(position, if target == tower { center } else { near });
                contacts.push(target);
            }
        }
        contacts.sort_unstable();
        assert_eq!(
            contacts,
            if choice.is_some() {
                vec![tower, troop]
            } else {
                vec![]
            }
        );
    }
}

#[test]
fn inferno_contacts_only_mark_unblocked_enemy_hits_of_the_enhanced_cast() {
    let key = "mega_inferno_bomb";
    for choice in [None, Some(0)] {
        let mut g = game(key, 0);
        let tower = g.towers[1][0];
        let center = g.battle.actors[&tower].pos;
        let origin = g.map.sides[Team::Blue.index()].nexus;
        let mut dummy = target_dummy(1000);
        dummy.radius = 18.;
        let edge = center + Point::new(178., 0.);
        let outer = g.battle.spawn(Team::Red, edge, dummy).unwrap();
        let near = center + Point::new(0., 100.);
        let protected = g.battle.spawn(Team::Red, near, target_dummy(1000)).unwrap();
        g.battle
            .actors
            .get_mut(&protected)
            .unwrap()
            .effect_shield_until = 100;
        g.battle
            .spawn(Team::Blue, near, target_dummy(1000))
            .unwrap();
        let cast = spells::SpellCast::new(
            &mut g,
            key,
            choice,
            spells::CardSpell::InfernoBomb,
            Team::Blue,
            center,
        );
        g.spells.push(cast);
        for tick in 0..80 {
            g.battle.tick = tick;
            g.tick_spells(&mut Vec::new());
        }
        let mut contacts = Vec::new();
        for e in g.drain_events() {
            if let Fact::SpellContact {
                key: card,
                radius,
                position,
                target,
                direction,
            } = e.fact
            {
                assert_eq!(card, key);
                assert_eq!(radius, Some(160.));
                let from = if target == tower { origin } else { center };
                assert_eq!(direction, (position - from).unit());
                assert_eq!(position, if target == tower { center } else { edge });
                contacts.push(target);
            }
        }
        contacts.sort_unstable();
        assert_eq!(
            contacts,
            if choice.is_some() {
                vec![tower, outer]
            } else {
                vec![]
            }
        );
    }
}

#[test]
fn stellar_pull_tracks_only_visible_unblocked_contacts_and_restarts_after_exit() {
    let key = "stellar_convergence";
    let mut game = game(key, 0);
    let center = Point::new(340., 820.);
    let point = center + Point::new(80., 0.);
    let target = game
        .battle
        .spawn(Team::Red, point, target_dummy(1000))
        .unwrap();
    let shielded = game
        .battle
        .spawn(Team::Red, center, target_dummy(1000))
        .unwrap();
    game.battle
        .actors
        .get_mut(&shielded)
        .unwrap()
        .effect_shield_until = 50;
    game.battle
        .spawn(Team::Blue, center, target_dummy(1000))
        .unwrap();
    let cast = spells::SpellCast::new(
        &mut game,
        key,
        None,
        spells::CardSpell::Stellar,
        Team::Blue,
        center,
    );
    game.spells.push(cast);
    for (tick, start) in [(0, Some(0)), (1, Some(0)), (2, None), (3, Some(3))] {
        game.battle.tick = tick;
        game.battle.actors.get_mut(&target).unwrap().pos = if tick == 2 {
            point + Point::new(150., 0.)
        } else {
            point
        };
        game.tick_spells(&mut Vec::new());
        let mut field = game.battle.snapshot();
        let spell = game.spell_views(&field).next().unwrap();
        assert_eq!(spell["pulls"], json!(start.map(|t| [(target, t)])));
        field.units.retain(|u| u.id != target);
        assert!(game
            .spell_views(&field)
            .next()
            .unwrap()
            .get("pulls")
            .is_none());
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
    let ready = world.actors[&owner].ready_tick;
    while world.tick < ready + 220 {
        world.step(&[]);
    }
    let events: Vec<_> = world.drain_events().collect();
    let starts = events.iter().filter_map(|e| match e.fact {
        Fact::ActionPhase {
            source,
            phase: "summon:start",
            ..
        } if source.owner == owner => {
            assert!(source.audio_cue("summon:start").is_none());
            Some(e.tick - ready)
        }
        _ => None,
    });
    let births = events.iter().filter_map(|e| match e.fact {
        Fact::Summoned { source, .. } if source == owner => Some(e.tick - ready),
        _ => None,
    });
    assert_eq!(starts.collect::<Vec<_>>(), [40, 200]);
    assert_eq!(births.collect::<Vec<_>>(), [40, 50, 60, 200, 210, 220]);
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
        if let Some(body) = case.get("occupant") {
            let kind = battle_cards()
                .iter()
                .find(|c| c.key == body["key"])
                .unwrap()
                .key;
            let id = g
                .battle
                .spawn(team, point(&body["point"]), units::unit(kind))
                .unwrap();
            if body["stasis"] == true {
                g.battle.control(id, Control::Stasis, 99).unwrap();
            }
        }
        let result = g.formation_placements(
            card,
            card.key,
            team,
            point(&case["point"]),
            PlacementPhase::Admission,
        );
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
        // The same board seen only after admission may require a new site.
        if let Some(expected) = case.get("release") {
            let result = g.formation_placements(
                card,
                card.key,
                team,
                point(&case["point"]),
                PlacementPhase::Release,
            );
            if expected.is_null() {
                assert!(result.is_err(), "{case}");
                continue;
            }
            let plan = result.unwrap();
            assert_eq!(plan.center, point(expected), "{case}");
            if key == "sun_disc" {
                assert_eq!(plan.members[0].1.lifecycle.decay_ticks, 800, "{case}");
            }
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
    play_mode(&mut game, "airdrop_bear", Point::new(260., 820.), true).unwrap();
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
                let entering = !before.card_state.forms.changed;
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

#[test]
fn recovery_uses_remaining_time_without_moving_the_next_release_deadline() {
    for key in ["ashe", "darius", "sett", "samira"] {
        let mut field = practice_field();
        let p = Point::new(300., 300.);
        let id = field.spawn(Team::Blue, p, units::unit(key)).unwrap();
        field
            .spawn(Team::Red, p + Point::new(50., 0.), target_dummy(5000))
            .unwrap();
        let mut first = None;
        let mut last = 0.;
        let mut anchors = 0;
        for _ in 0..100 {
            if let Some((release, _)) = first {
                let rate = match field.tick - release {
                    0..=1 => 1000,
                    2..=5 => 500,
                    6..=7 => 1500,
                    _ => 1000,
                };
                field.actors.get_mut(&id).unwrap().empowerment = Some(crate::status::Empowerment {
                    movement: 1000,
                    attack: rate,
                    damage: 1000,
                    until: 200,
                });
            }
            field.step(&[]);
            let a = &field.actors[&id];
            let Some(t) = a.attack.filter(|t| t.released) else {
                continue;
            };
            let Some((release, due)) = first else {
                first = Some((field.tick, a.next_attack));
                continue;
            };
            if t.release != release {
                // The rate can change after we started the next windup.
                // Its own cost can then bind later than the previous deadline.
                assert!(t.due >= due && a.attack_clock >= t.due, "{key}");
                assert!(a.attack_clock - u64::from(a.rates().1) < t.due, "{key}");
                break;
            }
            assert_eq!(a.next_attack, due);
            let (start, progress) = t.recovery.map_or((release, 0.), |r| {
                anchors += 1;
                (r.tick, r.progress)
            });
            let now =
                progress + (1. - progress) * (field.tick - start) as f64 / (t.end - start) as f64;
            assert!(last < now && now < 1., "{key} {last} -> {now}");
            last = now;
        }
        assert!(
            anchors > 0 && field.actors[&id].card_state.attacks.swing == 2,
            "{key}"
        );
    }
}

#[test]
fn wave_checks_each_swept_trapezoid_and_deduplicates_contacts() {
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let id = field
        .spawn(Team::Blue, pos, units::unit("kayle_ranged"))
        .unwrap();
    let actor = &field.actors[&id];
    let origin = pos + Point::new(actor.def.radius, 0.);
    let mut target = crate::targeting::Body::from(actor);
    target.pos = origin + Point::new(80., 0.);
    let wave = zones::Wave::new(actor, target, actor.def.rules.unwrap(), 0);
    let mut dummy = target_dummy(500);
    dummy.radius = 10.;
    // First step covers x=[0,21], half width 24 -> 28.2. One disc
    // touches the sloped edge, one only touches the extended corner box.
    let tangent = 24. + 10. * 0.2 + 10. * 1.04_f64.sqrt();
    let side = field
        .spawn(Team::Red, origin + Point::new(10., tangent), dummy.clone())
        .unwrap();
    let corner = field
        .spawn(Team::Red, origin + Point::new(30., -38.), dummy)
        .unwrap();
    field.tick = wave.view().start;
    field.classic.attack_waves.push(wave);
    field.advance_waves();
    assert_eq!(field.actors[&side].hp, 445);
    assert_eq!(field.actors[&corner].hp, 500);
    field.tick += 1;
    field.advance_waves();
    assert_eq!(field.actors[&side].hp, 445);
    assert_eq!(field.actors[&corner].hp, 445);
}

#[test]
fn a_tangent_lock_uses_the_same_tolerance_as_starting_the_attack() {
    use crate::targeting::Perception;
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field
        .spawn(Team::Blue, p, units::unit("ranged_minion"))
        .unwrap();
    let dummy = target_dummy(500);
    let a = &field.actors[&source];
    let reach = a.def.radius + a.def.range + dummy.radius;
    let old = field
        .spawn(Team::Red, p + Point::new(reach + 1e-12, 0.), dummy.clone())
        .unwrap();
    let closer = field
        .spawn(Team::Red, p + Point::new(0., 70.), dummy)
        .unwrap();
    let a = field.actors.get_mut(&source).unwrap();
    a.target = Some(old);
    a.activity = crate::Activity::Recover;
    let choose = |field: &Battle| {
        Perception::new(&field.actors)
            .choose(&field.actors[&source], 500.)
            .unwrap()
            .0
            .id
    };
    assert_eq!(choose(&field), old);
    field.actors.get_mut(&old).unwrap().pos.x += 0.0001;
    assert_eq!(choose(&field), closer);
}

#[test]
fn windup_transfer_keeps_only_compatible_delivery_and_target_bonuses() {
    for (kind, from, to, old_building, new_building, seen, restart) in [
        ("samira", 60., 160., false, false, false, true),
        ("samira", 160., 60., false, false, false, true),
        ("samira", 150., 160., false, false, false, false),
        ("samira", 60., 60., false, true, false, true),
        ("samira", 60., 60., true, false, false, true),
        ("missfortune", 60., 100., false, false, true, true),
        ("missfortune", 60., 100., false, false, false, false),
    ] {
        let mut b = Battle::new(crate::Arena::classic()).unwrap();
        let id = b
            .spawn(Team::Blue, Point::new(350., 820.), units::unit(kind))
            .unwrap();
        let mut dummy = target_dummy(10000);
        if old_building {
            dummy.role = Role::Building
        }
        let old = b
            .spawn(Team::Red, Point::new(350. - from, 820.), dummy)
            .unwrap();
        b.step(&[]);
        let start = b.actors[&id].attack.unwrap();
        assert!(!start.released);
        let mut dummy = target_dummy(10000);
        if new_building {
            dummy.role = Role::Building
        }
        let new = b
            .spawn(Team::Red, Point::new(350. + to, 820.), dummy)
            .unwrap();
        if seen {
            b.actors
                .get_mut(&id)
                .unwrap()
                .card_state
                .attacks
                .first_targets
                .insert(new);
        }
        b.control(old, Control::Stasis, 50).unwrap();
        b.step(&[]);
        let swing = b.actors[&id].attack.unwrap();
        assert_eq!(
            (swing.planned_target, swing.structure_target, swing.cycle),
            (new, new_building, 1)
        );
        assert_eq!(
            swing.start,
            start.start + u64::from(restart),
            "{kind} {from} -> {to}"
        );
        let close = kind == "samira" && to < 100.;
        assert_eq!(swing.close, close);
        if kind == "samira" {
            assert_eq!(swing.segment, if close { 2 } else { 0 });
        } else {
            assert_eq!(swing.first, !seen);
        }
        for _ in 0..14 {
            b.step(&[]);
        }
        let events: Vec<_> = b.drain_events().collect();
        let releases: Vec<_> = events
            .iter()
            .filter_map(|e| match e.fact {
                Fact::AttackReleased {
                    source,
                    target,
                    start,
                    ..
                } if source == id => Some((target, start, e.tick)),
                _ => None,
            })
            .collect();
        assert_eq!(releases, [(new, swing.start, swing.release)]);
        assert_eq!(
            events
                .iter()
                .filter(|e| matches!(e.fact,Fact::Fired(s,t,_) if s==id&&t==new))
                .count(),
            usize::from(!close)
        );
        let damage: Vec<_> = events
            .iter()
            .filter_map(|e| match e.fact {
                Fact::Damage {
                    source,
                    target,
                    lost,
                    ..
                } if source == id => Some((target, lost, e.tick)),
                _ => None,
            })
            .collect();
        assert_eq!(damage.len(), 1);
        assert_eq!(damage[0].0, new);
        assert_eq!(damage[0].2 == swing.release, close);
        if !new_building {
            assert_eq!(
                damage[0].1,
                match kind {
                    "samira" =>
                        if close {
                            108
                        } else {
                            72
                        },
                    _ =>
                        if seen {
                            62
                        } else {
                            93
                        },
                }
            );
        }
    }
}

#[test]
fn mirrored_drains_resolve_damage_before_steal_in_either_spawn_order() {
    for first in [Team::Blue, Team::Red] {
        for (hp, shield, remaining) in [(3, 0, None), (4, 0, Some(2)), (3, 2, Some(2))] {
            let mut b = Battle::new(crate::Arena::classic()).unwrap();
            for team in [first, first.enemy()] {
                let pos = Point::new(if team == Team::Blue { 310. } else { 410. }, 870.);
                let id = b.spawn(team, pos, units::unit("fiddlesticks")).unwrap();
                let a = b.actors.get_mut(&id).unwrap();
                a.hp = hp;
                if shield > 0 {
                    a.shields.add(shield, 100);
                }
            }
            b.step(&[]);
            for team in [Team::Blue, Team::Red] {
                assert_eq!(
                    b.actors.values().find(|a| a.team == team).map(|a| a.hp),
                    remaining
                );
            }
            let events = b.drain_events().map(|e| e.fact).collect::<Vec<_>>();
            assert_eq!(
                events
                    .iter()
                    .filter(|e| matches!(e, Fact::Damage { .. }))
                    .count(),
                2
            );
            assert_eq!(
                events.iter().filter(|e| matches!(e, Fact::Died(_))).count(),
                if remaining.is_none() { 2 } else { 0 }
            );
        }
    }
}

#[test]
fn batch_healing_cannot_rescue_a_lethal_hit_or_steal_shielded_or_excess_damage() {
    use crate::vitals::Change;
    for reverse in [false, true] {
        let mut b = Battle::new(crate::Arena::classic()).unwrap();
        let source = b
            .spawn(Team::Blue, Point::new(300., 820.), target_dummy(100))
            .unwrap();
        let a = b
            .spawn(Team::Red, Point::new(400., 820.), target_dummy(100))
            .unwrap();
        let c = b
            .spawn(Team::Red, Point::new(500., 820.), target_dummy(100))
            .unwrap();
        b.actors.get_mut(&source).unwrap().hp = 90;
        b.actors.get_mut(&a).unwrap().hp = 3;
        b.actors.get_mut(&c).unwrap().shields.add(5, 100);
        let mut changes = vec![
            Change::new(a, a, 20),
            Change::drain(source, a, 10, 500, Some(0)),
            Change::drain(source, c, 8, 500, Some(0)),
            Change::new(c, source, -10),
        ];
        if reverse {
            changes.reverse();
        }
        b.commit(changes);
        assert_eq!(b.actors[&source].hp, 83);
        assert_eq!(b.actors[&source].steal_carry, 0);
        assert!(!b.actors.contains_key(&a));
        assert_eq!(b.actors[&c].hp, 97);
        let events = b.drain_events().map(|e| e.fact).collect::<Vec<_>>();
        assert_eq!(
            events
                .iter()
                .filter(|e| matches!(e,Fact::Died(id) if *id==a))
                .count(),
            1
        );
        assert!(events
            .iter()
            .any(|e| matches!(e,Fact::Damage{target,absorbed:5,lost:3,..}if *target==c)));
    }
}

#[test]
fn competing_hits_spend_shields_and_credit_the_lethal_contact_once() {
    use crate::vitals::Change;
    for reverse in [false, true] {
        let mut b = Battle::new(crate::Arena::classic()).unwrap();
        let mut sources = [300., 400.].map(|x| {
            b.spawn(Team::Blue, Point::new(x, 820.), target_dummy(100))
                .unwrap()
        });
        let victim = b
            .spawn(Team::Red, Point::new(500., 820.), target_dummy(100))
            .unwrap();
        for id in sources {
            b.actors.get_mut(&id).unwrap().hp = 80;
        }
        if reverse {
            sources.reverse();
        }
        let [first, second] = sources;
        let target = b.actors.get_mut(&victim).unwrap();
        target.hp = 5;
        target.shields.add(3, 100);
        b.commit(vec![
            Change::drain(first, victim, 5, 1000, Some(0)),
            Change::drain(second, victim, 5, 1000, Some(0)),
            Change::drain(first, victim, 5, 1000, Some(0)),
        ]);
        assert_eq!(b.actors[&first].hp, 82);
        assert_eq!(b.actors[&second].hp, 83);
        let contacts: Vec<_> = b
            .drain_events()
            .filter_map(|event| match event.fact {
                Fact::Damage {
                    source,
                    target,
                    absorbed,
                    lost,
                    killed,
                    ..
                } if target == victim => Some((source, absorbed, lost, killed)),
                _ => None,
            })
            .collect();
        assert_eq!(contacts, [(first, 3, 2, false), (second, 0, 3, true)]);
    }
}

#[test]
fn independent_spell_pulses_recheck_defense_including_shields_gained_mid_field() {
    for (key, kind, choice, damage) in [
        ("zap", spells::CardSpell::Zap, Some(0), 55),
        ("corrosion", spells::CardSpell::Corrosion, None, 60),
        ("stellar_convergence", spells::CardSpell::Stellar, None, 6),
    ] {
        let mut g = game(key, 0);
        let center = Point::new(340., 820.);
        let victim = g
            .battle
            .spawn(Team::Red, center, target_dummy(1000))
            .unwrap();
        let other = g
            .battle
            .spawn(Team::Red, center, target_dummy(1000))
            .unwrap();
        let cast = spells::SpellCast::new(&mut g, key, choice, kind, Team::Blue, center);
        g.spells.push(cast);
        let mut pulses = 0;
        for tick in 0..=110 {
            g.battle.tick = tick;
            let before = g.battle.actors[&other].hp;
            let mut changes = vec![];
            g.tick_spells(&mut changes);
            g.battle.commit(changes);
            if before == g.battle.actors[&other].hp {
                continue;
            }
            pulses += 1;
            if pulses == 1 {
                assert_eq!(g.battle.actors[&victim].hp, g.battle.actors[&other].hp);
                g.battle
                    .actors
                    .get_mut(&victim)
                    .unwrap()
                    .effect_shield_until = 200;
            } else {
                assert_eq!(g.battle.actors[&victim].effect_shield_until, 0, "{key}");
                assert_eq!(
                    g.battle.actors[&victim].hp - g.battle.actors[&other].hp,
                    damage,
                    "{key}"
                );
            }
            if pulses == 3 {
                break;
            }
        }
        assert_eq!(pulses, if key == "zap" { 2 } else { 3 }, "{key}");
    }
}

#[test]
fn a_distant_scatter_shot_cannot_change_the_order_of_damage_and_mending() {
    for scatter in [false, true] {
        for hp in [10, 11] {
            let mut b = practice_field();
            let mut mend = target_dummy(100);
            mend.action = crate::Action::Mend { per_second: 40 };
            let mut strike = target_dummy(100);
            strike.action = crate::Action::Strike {
                damage: 10,
                windup: 1,
                interval: 10,
            };
            let victim = b.spawn(Team::Blue, Point::new(200., 200.), mend).unwrap();
            b.actors.get_mut(&victim).unwrap().hp = hp;
            b.spawn(Team::Red, Point::new(240., 200.), strike).unwrap();
            if scatter {
                b.spawn(Team::Blue, Point::new(680., 700.), units::unit("graves"))
                    .unwrap();
                let mut body = target_dummy(1000);
                body.radius = 40.;
                b.spawn(Team::Red, Point::new(800., 700.), body).unwrap();
            }
            b.step(&[]);
            assert_eq!(
                b.events
                    .iter()
                    .any(|e| matches!(e.fact, Fact::ProjectileHit { .. })),
                scatter
            );
            assert_eq!(
                b.actors.get(&victim).map(|a| a.hp),
                (hp > 10).then_some(3),
                "scatter={scatter}, hp={hp}"
            );
        }
    }
}

#[test]
fn effect_shield_blocks_one_skill_but_its_heal_waits_for_the_damage_batch() {
    let rules = roster::rules();
    for hp in [160, 161] {
        let mut b = practice_field();
        let caster = b
            .spawn(Team::Blue, Point::new(300., 300.), units::unit("malphite"))
            .unwrap();
        let victim = b
            .spawn(Team::Red, Point::new(380., 300.), units::unit("sivir"))
            .unwrap();
        b.actors.get_mut(&victim).unwrap().hp = hp;
        let mut changes = Vec::new();
        b.card_ability(
            b.context(victim),
            &rules["sivir"]["active_skills"][0],
            &mut changes,
        );
        for _ in 0..2 {
            b.nova(
                b.context(caster),
                &rules["malphite"]["active_skills"][0],
                &mut changes,
            );
        }
        b.commit(changes);
        assert_eq!(
            b.actors.get(&victim).map(|a| a.hp),
            (hp > 160).then_some(121)
        );
        assert_eq!(
            b.events
                .iter()
                .filter(|e| matches!(e.fact, Fact::EffectBlocked(id) if id == victim))
                .count(),
            1
        );
    }
}
