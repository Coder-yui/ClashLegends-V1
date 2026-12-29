use super::*;
use clash_battle_core::{
    Action, Aim, AimKind, Arena, Battle, Cast, Effect, Point, Shape, Skill, Team, UnitDef,
};
use std::collections::BTreeSet;

fn step(b: &mut Battle, stream: &mut Stream, inputs: &[(Team, Cast)]) -> Vec<Value> {
    b.step(inputs);
    let facts: Vec<_> = b.drain_events().collect();
    let field = b.snapshot_for(Team::Blue);
    stream.advance(&field, &facts, &[]);
    stream.window()["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["tick"] == field.tick)
        .map(|e| e["fact"].clone())
        .collect()
}
#[test]
fn a_baseline_with_an_arrow_in_flight_preserves_its_hit_after_the_archer_dies() {
    check_in_flight_death(false);
}

#[test]
fn mist_walkers_leave_one_silent_birth_site_each_even_after_death() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    world
        .deploy("tombstone", None, Team::Blue, Point::new(300., 820.))
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let mut births = Vec::new();
    for _ in 0..90 {
        world.step();
        let facts = world.facts();
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let field = world.game().view(team).field;
            stream.advance(&field, &facts, &[]);
            if births.is_empty() {
                births.extend(
                    field
                        .units
                        .iter()
                        .filter(|u| u.kind == "imp")
                        .map(|u| (u.id, field.tick, u.position)),
                );
            }
            let Some(&(_, start, _)) = births.first() else {
                continue;
            };
            assert_eq!(births.len(), 2);
            let baseline = json!(stream.history().since(None));
            let tails: Vec<_> = baseline["contactTails"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|e| e["effectSource"]["kind"] == "imp")
                .collect();
            if field.tick - start >= 60 {
                assert!(tails.is_empty());
                continue;
            }
            assert_eq!(tails.len(), 2);
            for &(id, _, point) in &births {
                let cue = tails.iter().find(|e| e["fact"]["data"] == id).unwrap();
                assert_eq!(cue["tick"], start);
                assert_eq!(cue["effectSource"]["x"], point.x);
                assert_eq!(cue["effectSource"]["y"], point.y);
                assert!(cue.get("sounds").is_none());
            }
        }
        if let Some(&(id, start, _)) = births.first() {
            match world.game().view(Team::Blue).field.tick - start {
                3 => world.kill(id).unwrap(),
                60 => return,
                _ => (),
            }
        }
    }
    panic!("missing walker births or expiry");
}

#[test]
fn summoned_voidlings_restore_the_birth_site_and_body_on_separate_clocks() {
    use clash_battle_core::classic::workbench::{fixtures::damage_structure, Workbench};
    let mut world = Workbench::new();
    let summoner = world
        .deploy("malzahar", None, Team::Blue, Point::new(300., 980.))
        .unwrap()
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let mut birth = None;
    for _ in 0..120 {
        world.step();
        let facts = world.facts();
        for e in &facts {
            if let Fact::Summoned { source, child } = e.fact {
                if source == summoner {
                    birth.get_or_insert((e.tick, child));
                }
            }
        }
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let field = world.game().view(team).field;
            stream.advance(&field, &facts, &[]);
            let Some((start, id)) = birth else { continue };
            let age = field.tick - start;
            assert!(stream.window().get("contactTails").is_none());
            let baseline = json!(stream.history().since(None));
            assert_eq!(baseline["events"], json!([]));
            let mut flash = 0;
            let mut surface = 0;
            for e in baseline["contactTails"].as_array().into_iter().flatten() {
                assert!(e.get("sounds").is_none());
                let f = &e["fact"];
                if f["kind"] == "spawned" && f["data"] == id {
                    assert_eq!(e["effectSource"]["kind"], "voidling");
                    flash += 1;
                }
                if f["kind"] == "summoned" && f["data"]["child"] == id {
                    assert_eq!(e["tick"], start);
                    surface += 1;
                }
            }
            assert_eq!(flash, i32::from(age < 30));
            assert_eq!(surface, i32::from(age < 40));
        }
        if let Some((start, _)) = birth {
            match world.game().view(Team::Blue).field.tick - start {
                1 => damage_structure(&mut world, summoner, 99999),
                40 => return,
                _ => (),
            }
        }
    }
    panic!("missing voidling birth or tail expiry");
}

#[test]
fn a_visible_detached_wave_keeps_its_launch_and_first_hit_after_death() {
    use clash_battle_core::classic::workbench::{fixtures::damage_structure, Workbench};
    let mut world = Workbench::new();
    let source = world
        .deploy("kayle_ranged", None, Team::Blue, Point::new(300., 980.))
        .unwrap()
        .unwrap();
    for x in [300., 340.] {
        world
            .deploy("training_unit_dummy", None, Team::Red, Point::new(x, 780.))
            .unwrap();
    }
    // Remove both carriers from a control stream. No new contact from
    // the absent source should be revealed to that viewer.
    let mut streams = [
        Stream::for_team(0),
        Stream::for_team(1),
        Stream::for_team(1),
    ];
    let mut heard = [Vec::new(), Vec::new(), Vec::new()];
    let mut damage = [Vec::new(), Vec::new(), Vec::new()];
    let mut contacts = [Vec::new(), Vec::new(), Vec::new()];
    let mut launch = None;
    for _ in 0..65 {
        world.step();
        let field = world.game().view(Team::Blue).field;
        if launch.is_none() {
            launch = field.waves.first().map(|wave| wave.start);
        }
        if launch == Some(field.tick + 1) {
            damage_structure(&mut world, source, 99999);
        }
        let facts = world.facts();
        for (i, stream) in streams.iter_mut().enumerate() {
            let mut field = world
                .game()
                .view(if i == 0 { Team::Blue } else { Team::Red })
                .field;
            if i == 2 {
                field.waves.clear();
                field.projectiles.clear();
            }
            stream.advance(&field, &facts, &[]);
            let batch = stream.window();
            for event in batch["events"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|e| e["tick"] == field.tick)
            {
                if event["fact"]["kind"] == "damage"
                    && event["fact"]["data"]["source"] == source
                    && event["fact"]["data"]["target"] != source
                {
                    damage[i].push(event["fact"]["data"]["lost"].as_i64().unwrap());
                }
                let data = &event["fact"]["data"];
                if matches!(
                    data["phase"].as_str(),
                    Some("attack_wave:hit" | "attack_wave:followup")
                ) {
                    assert!(event["receiver"]["radius"].as_f64().unwrap() > 0.);
                    contacts[i].push((data["target"].clone(), data["phase"].clone()));
                }
                for s in event["sounds"].as_array().into_iter().flatten() {
                    if s["owner"] == source
                        && s["phase"]
                            .as_str()
                            .is_some_and(|p| p.starts_with("attack_wave:"))
                    {
                        assert!(!field.units.iter().any(|u| u.id == source));
                        assert_eq!(s["released"], true);
                        heard[i].push((field.tick, s["phase"].clone()));
                    }
                }
            }
        }
    }
    assert_eq!(heard[0], heard[1]);
    assert_eq!(heard[0].len(), 2);
    assert_eq!(heard[0][0], (launch.unwrap(), json!("attack_wave:launch")));
    assert_eq!(heard[0][1].1, "attack_wave:hit");
    assert!(heard[2].is_empty());
    assert_eq!(damage[0], [105, 55, 55]);
    assert_eq!(damage[0], damage[1]);
    assert!(damage[2].is_empty());
    assert_eq!(contacts[0], contacts[1]);
    assert_eq!(contacts[0].len(), 2);
    assert_ne!(contacts[0][0].0, contacts[0][1].0);
    assert_eq!(contacts[0][0].1, "attack_wave:hit");
    assert_eq!(contacts[0][1].1, "attack_wave:followup");
    assert!(contacts[2].is_empty());
}

#[test]
fn a_dead_casters_grasp_keeps_the_pulse_reaction_through_the_last_public_step() {
    use clash_battle_core::classic::workbench::{fixtures::damage_structure, Workbench};
    let mut world = Workbench::new();
    let source = world
        .deploy(
            "malzahar",
            Some("malzahar.nether-grasp"),
            Team::Blue,
            Point::new(300., 820.),
        )
        .unwrap()
        .unwrap();
    let target = world
        .deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(300., 700.),
        )
        .unwrap()
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let mut pulses = [Vec::new(), Vec::new()];
    let mut born = None;
    for tick in 1..=165 {
        world.step();
        if tick == 41 {
            world.cast(source).unwrap();
        } else if tick == 49 {
            damage_structure(&mut world, source, 99999);
        }
        let events = world.facts();
        for (i, stream) in streams.iter_mut().enumerate() {
            let field = world
                .game()
                .view(if i == 0 { Team::Blue } else { Team::Red })
                .field;
            stream.advance(&field, &events, &[]);
            if let Some(zone) = field.areas.iter().find(|z| z.caster == source) {
                assert_eq!((zone.source_kind, zone.effect), ("malzahar", "channel"));
                assert!(!field.units.iter().any(|u| u.id == source));
                born.get_or_insert(zone.born);
            }
            for e in stream.window()["events"].as_array().unwrap() {
                let data = &e["fact"]["data"];
                if e["tick"] == tick
                    && e["fact"]["kind"] == "damage"
                    && data["source"] == source
                    && data["target"] == target
                    && data["lost"] == 30
                {
                    let base = json!(stream.history().since(None));
                    assert_eq!(base["motion"][target.to_string()]["hit"], tick);
                    assert_eq!(base["events"], json!([]));
                    pulses[i].push(tick);
                }
            }
        }
    }
    let expected: Vec<_> = (1..=10).map(|n| born.unwrap() + 10 * n).collect();
    assert_eq!(pulses[0], expected);
    assert_eq!(pulses[1], expected);
}

#[test]
fn storm_contacts_restore_on_both_seats_after_the_egg_is_gone() {
    use clash_battle_core::classic::workbench::{fixtures::damage_structure, Workbench};
    let mut world = Workbench::new();
    let bird = world
        .deploy(
            "anivia",
            Some("anivia.glacial-storm"),
            Team::Blue,
            Point::new(300., 920.),
        )
        .unwrap()
        .unwrap();
    let victim = world
        .deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(300., 795.),
        )
        .unwrap()
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let mut zone = None;
    for tick in 1..=139 {
        world.step();
        if tick == 29 {
            world.cast(bird).unwrap();
        }
        if tick == 30 || tick == 31 {
            damage_structure(&mut world, bird, 99999);
        }
        let facts = world.facts();
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let field = world.game().view(team).field;
            stream.advance(&field, &facts, &[]);
            if tick < 29 {
                continue;
            }
            if tick < 119 {
                let area = &field.areas[0];
                assert_eq!(*zone.get_or_insert(area.id), area.id);
                assert_eq!(area.audio.unwrap().0.owner, area.id);
            } else {
                assert!(field.areas.is_empty());
            }
            if ![29, 59, 119, 138, 139].contains(&tick) {
                continue;
            }
            let base = json!(stream.history().since(None));
            let tails: Vec<_> = base["contactTails"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|e| e["fact"]["data"]["source"]["owner"] == zone.unwrap())
                .collect();
            assert!(tails.iter().all(|e| e.get("sounds").is_none()));
            let has = |phase: &str| tails.iter().any(|e| e["fact"]["data"]["phase"] == phase);
            assert_eq!(has("frost_storm:zone_full"), tick == 59);
            assert_eq!(has("frost_storm:zone_end"), (119..139).contains(&tick));
            let last_hit = tails.iter().find(|e| {
                e["fact"]["data"]["phase"] == "frost_storm:zone_hit" && e["tick"] == tick.min(119)
            });
            if tick < 139 {
                let hit = last_hit.unwrap();
                assert_eq!(hit["fact"]["data"]["target"], victim);
                assert!(hit["receiver"]["radius"].as_f64().unwrap() > 0.);
            } else {
                assert!(tails.is_empty());
            }
        }
    }
}

#[test]
fn only_a_successful_hatch_keeps_the_same_revival_take_until_its_last_sample() {
    use clash_battle_core::classic::workbench::{fixtures::damage_structure, Workbench};
    for broken in [false, true] {
        let mut world = Workbench::new();
        let bird = world
            .deploy("anivia", None, Team::Blue, Point::new(300., 820.))
            .unwrap()
            .unwrap();
        let mut streams = [Stream::for_team(0), Stream::for_team(1)];
        for tick in 0..=96 {
            if tick == 25 || (broken && tick == 84) {
                damage_structure(&mut world, bird, 99999);
            }
            let events = world.facts();
            for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
                let field = world.game().view(team).field;
                stream.advance(&field, &events, &[]);
                let layers = stream.layers();
                let revival: Vec<_> = layers
                    .iter()
                    .filter(|v| v["phase"] == "revival:sustain")
                    .collect();
                if tick == 85 {
                    let base = json!(stream.history().since(None));
                    let hatches: Vec<_> = base["contactTails"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|e| e["fact"]["data"]["phase"] == "revival:hatch")
                        .collect();
                    assert_eq!(hatches.len(), usize::from(!broken));
                    assert!(hatches.iter().all(|e| e.get("sounds").is_none()));
                }
                let end = if broken { 84 } else { 94 };
                assert_eq!(
                    revival.len(),
                    usize::from((25..end).contains(&tick)),
                    "{tick}"
                );
                if let Some(layer) = revival.first() {
                    assert_eq!(layer["owner"], bird);
                    assert_eq!(layer["key"], 25);
                    assert_eq!(layer["loop"], false);
                    if tick >= 85 {
                        assert_eq!(layer["release"], 94);
                    }
                }
            }
            world.step();
        }
    }
}

#[test]
fn baseline_rebuilds_a_released_wave_without_replaying_the_skill_or_extending_the_tail() {
    use clash_battle_core::classic::workbench::{fixtures::damage_structure, Workbench};
    let mut world = Workbench::new();
    let caster = world
        .deploy(
            "sona",
            Some("sona.crescendo"),
            Team::Blue,
            Point::new(300., 920.),
        )
        .unwrap()
        .unwrap();
    world
        .deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(300., 740.),
        )
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let mut wave = None;
    let mut stop = None;
    for tick in 1..=80 {
        world.step();
        if tick == 24 {
            world.cast(caster).unwrap();
        }
        if tick == 31 {
            damage_structure(&mut world, caster, 99999);
        }
        let events = world.facts();
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let field = world.game().view(team).field;
            stream.advance(&field, &events, &[]);
            if tick < 30 {
                continue;
            }
            let flying = field
                .projectiles
                .iter()
                .find(|p| p.owner == caster && p.volley.is_some());
            if tick == 30 {
                wave = Some(flying.unwrap().id);
                let window = stream.window();
                let releases: Vec<_> = window["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .flat_map(|event| event["sounds"].as_array().into_iter().flatten())
                    .filter(|cue| cue["phase"] == "crescendo:release")
                    .collect();
                assert_eq!(releases.len(), 1);
                assert_eq!(releases[0]["released"], true);
                assert_eq!(releases[0]["projectile"], wave.unwrap());
            }
            let id = wave.unwrap();
            let key = id.to_string();
            let history = stream.history();
            let baseline = json!(history.since(None));
            let update = json!(history.since(Some(history.cursor)));
            assert_eq!(baseline["events"], json!([]));
            assert!(update.get("shotPaths").is_none() && update.get("shotTails").is_none());
            let path = &baseline["shotPaths"][&key];
            if flying.is_some() {
                assert_eq!(path[0][0], 30);
                assert_eq!(path.as_array().unwrap().last().unwrap()[0], tick);
                continue;
            }
            let end = *stop.get_or_insert(tick);
            let tail = baseline["shotTails"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|v| v["shot"]["id"] == id);
            if tick >= end + 30 {
                assert!(tail.is_none() && path.is_null());
                continue;
            }
            let tail = tail.unwrap();
            assert_eq!(tail["stop"], end);
            assert_eq!(tail["shot"]["born"], 30);
            assert_eq!(tail["shot"]["action"], "crescendo");
            assert_eq!(tail["shot"]["owner"], caster);
            let last = path.as_array().unwrap().last().unwrap();
            assert_eq!(last[0], end - 1);
            assert_eq!(last[1], tail["shot"]["position"]);
            assert!(tail.get("aim").is_none() && tail.get("sounds").is_none());
        }
    }
    assert_eq!(stop, Some(39));
}

#[test]
fn box_waves_and_trails_restore_silently_per_seat() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let id = world
        .deploy(
            "jack_in_the_box",
            Some("jack_in_the_box.fright"),
            Team::Blue,
            Point::new(360., 880.),
        )
        .unwrap()
        .unwrap();
    for x in [220., 500.] {
        world
            .deploy("training_unit_dummy", None, Team::Red, Point::new(x, 860.))
            .unwrap();
    }
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    for tick in 1..=43 {
        world.step();
        if tick == 27 {
            world.cast(id).unwrap();
        }
        let events = world.facts();
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let field = world.game().view(team).field;
            stream.advance(&field, &events, &[]);
            if tick == 27 {
                let sounds = stream.window()["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|e| e["sounds"].as_array())
                    .flatten()
                    .filter(|s| s["kind"] == "jack_in_the_box")
                    .filter_map(|s| s["phase"].as_str())
                    .filter(|s| matches!(*s, "stealth:exit" | "active:impact"))
                    .map(str::to_owned)
                    .collect::<Vec<_>>();
                assert_eq!(sounds, ["stealth:exit", "active:impact"]);
                let waves = stream
                    .impact_tails()
                    .filter(|e| e["fact"]["data"]["source"]["kind"] == "jack_in_the_box")
                    .collect::<Vec<_>>();
                assert_eq!(waves.len(), 2);
                assert!(waves.iter().all(|e| e.get("sounds").is_none()));
                let history = stream.history();
                let baseline = json!(history.since(None));
                assert_eq!(baseline["events"], json!([]));
                let mut hits = BTreeSet::new();
                for hit in baseline["contactTails"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| e["fact"]["data"]["phase"] == "fright:hit")
                {
                    assert!(hit.get("sounds").is_none());
                    assert!(hit["receiver"]["radius"].as_f64().unwrap() > 0.);
                    let data = &hit["fact"]["data"];
                    assert_eq!(data["source"]["owner"], id);
                    assert!(hits.insert((
                        hit["tick"].as_u64().unwrap(),
                        data["target"].as_u64().unwrap()
                    )));
                }
                assert_eq!(hits.len(), 4);
                assert_eq!(hits.iter().filter(|(tick, _)| *tick == 27).count(), 2);
                let paths = baseline["shotPaths"].as_object().unwrap();
                assert_eq!(paths.len(), 2);
                for path in paths.values() {
                    assert_eq!(path[0][0], 25);
                    assert_eq!(path[2][0], 27);
                }
                assert!(stream.window().get("shotPaths").is_none());
            }
        }
    }
    for stream in streams {
        assert!(stream
            .impact_tails()
            .all(|e| e["fact"]["data"]["source"]["kind"] != "jack_in_the_box"));
        assert!(stream.history().shot_paths.is_empty());
    }
}

#[test]
fn box_volley_preserves_one_release_facing_after_its_owner_dies() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let id = world
        .deploy("jack_in_the_box", None, Team::Blue, Point::new(360., 880.))
        .unwrap()
        .unwrap();
    for x in [220., 500.] {
        world
            .deploy("training_unit_dummy", None, Team::Red, Point::new(x, 860.))
            .unwrap();
    }
    for _ in 0..25 {
        world.step();
    }
    let field = world.game().view(Team::Blue).field;
    let facing = field.units.iter().find(|u| u.id == id).unwrap().facing;
    world.kill(id).unwrap();
    world.step();
    for team in [Team::Blue, Team::Red] {
        let field = world.game().view(team).field;
        let faces: Vec<_> = field
            .projectiles
            .iter()
            .filter(|p| p.owner == id)
            .map(|p| super::super::frame::shot(p)["releaseFacing"].clone())
            .collect();
        assert_eq!(faces, [json!(facing), json!(facing)]);
    }
}

#[test]
fn a_homing_arrow_losing_its_target_has_no_impact_sound() {
    check_in_flight_death(true);
}

#[test]
fn lethal_hit_uses_the_projectiles_attack_and_impact_point() {
    use clash_battle_core::AttackContext;
    let mut b = Battle::new(Arena::classic()).unwrap();
    let tower = b
        .spawn(
            Team::Blue,
            Point::new(200., 200.),
            UnitDef {
                key: "princess_tower",
                ..UnitDef::ranged()
            },
        )
        .unwrap();
    let target = b
        .spawn(Team::Red, Point::new(256., 200.), UnitDef::melee())
        .unwrap();
    let mut field = b.snapshot_for(Team::Blue);
    let mut stream = Stream::default();
    stream.advance(&field, &[], &[]);
    // Both the projectile and its moving victim are gone in the next snapshot.
    field.tick += 1;
    field.units.retain(|u| u.id != target);
    let position = Point::new(253., 200.);
    let facts = [
        Fact::Fired(tower, target, 99),
        Fact::ProjectileHit {
            trigger: clash_battle_core::ProjectileTrigger::Recipient,
            action: None,
            path: clash_battle_core::ContactPath::Homing,
            projectile: 99,
            direction: Some(Point::new(0., 1.)),
            source_kind: "princess_tower",
            team: Team::Blue,
            attack: AttackContext {
                cycle: 4,
                ..Default::default()
            },
            target,
            position,
            splash: None,
            volley: false,
        },
        Fact::Died(target),
    ];
    let events = facts
        .into_iter()
        .enumerate()
        .map(|(i, fact)| Event {
            tick: field.tick,
            sequence: i as u64,
            fact,
        })
        .collect::<Vec<_>>();
    stream.advance(&field, &events, &[]);
    let window = stream.window();
    let hits = &window["events"][1]["sounds"];
    assert_eq!(hits.as_array().unwrap().len(), 1);
    assert_eq!(hits[0]["position"], json!(position));
    assert_eq!(hits[0]["cycle"], 4);
    assert_eq!(hits[0]["owner"], tower);
}

fn check_in_flight_death(kill_target: bool) {
    let mut b = Battle::new(Arena::classic()).unwrap();
    let from = Point::new(100., 200.);
    let to = Point::new(256., 200.);
    let finisher = Skill {
        aim: AimKind::Point,
        cast_range: 200.,
        shape: Shape::Circle { radius: 20. },
        effects: vec![Effect::Damage(500)],
        cooldown: 10,
    };
    let archer = b
        .spawn(
            Team::Blue,
            from,
            UnitDef {
                key: "ashe",
                skill: Some(finisher.clone()),
                ..UnitDef::ranged()
            },
        )
        .unwrap();
    let target = b
        .spawn(
            Team::Red,
            to,
            UnitDef {
                action: Action::Idle,
                speed: 0.,
                skill: Some(finisher),
                ..UnitDef::melee()
            },
        )
        .unwrap();
    while b.snapshot().projectiles.is_empty() && b.snapshot().tick < 30 {
        b.step(&[]);
    }
    let shot = b.snapshot().projectiles[0].id;
    b.drain_events().for_each(drop);
    let mut stream = Stream::default();
    stream.advance(&b.snapshot_for(Team::Red), &[], &[]);
    let baseline = stream.window()["cursor"].as_u64().unwrap();
    for i in 0..16 {
        let kill = [(
            if kill_target { Team::Blue } else { Team::Red },
            Cast {
                caster: if kill_target { archer } else { target },
                aim: Aim::Point(if kill_target { to } else { from }),
            },
        )];
        b.step(if i == 0 { &kill } else { &[] });
        let facts = b.drain_events().collect::<Vec<_>>();
        stream.advance(&b.snapshot_for(Team::Red), &facts, &[]);
    }
    let victim = if kill_target { target } else { archer };
    assert!(!b.snapshot().units.iter().any(|u| u.id == victim));
    assert!(!b.snapshot().projectiles.iter().any(|p| p.id == shot));
    let window = stream.window();
    let sounds: Vec<_> = window["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["seq"].as_u64().unwrap() > baseline)
        .filter_map(|e| e["sounds"].as_array())
        .flatten()
        .filter(|s| s["owner"] == archer)
        .collect();
    assert!(sounds.iter().all(|s| s["phase"] != "release"));
    let hits: Vec<_> = sounds.iter().filter(|s| s["phase"] == "hit").collect();
    let losses = window["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["fact"] == json!({"kind":"projectileLost", "data":shot}))
        .count();
    assert_eq!(losses, usize::from(kill_target));
    if kill_target {
        assert!(hits.is_empty());
        return;
    }
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["kind"], "ashe");
    assert_eq!(hits[0]["position"], json!(to));
    assert_eq!(hits[0]["key"], shot);
}

#[test]
fn melee_ranged_and_rebirth_have_observable_action_boundaries() {
    let mut b = Battle::new(Arena::classic()).unwrap();
    let mut stream = Stream::default();
    let melee = b
        .spawn(Team::Blue, Point::new(130., 220.), UnitDef::melee())
        .unwrap();
    let ranged = b
        .spawn(Team::Blue, Point::new(70., 220.), UnitDef::ranged())
        .unwrap();
    b.spawn(
        Team::Red,
        Point::new(166., 220.),
        UnitDef {
            hp: 20000,
            action: Action::Idle,
            speed: 0.,
            ..UnitDef::melee()
        },
    )
    .unwrap();
    let mut seen = BTreeSet::new();
    for _ in 0..100 {
        for fact in step(&mut b, &mut stream, &[]) {
            let d = &fact["data"];
            match fact["kind"].as_str() {
                Some("attackStarted") if d[0] == melee => {
                    seen.insert("melee");
                }
                Some("fired") if d[0] == ranged => {
                    seen.insert("ranged");
                }
                Some("projectileHit") => {
                    seen.insert("hit");
                }
                _ => (),
            }
        }
    }
    assert_eq!(seen, BTreeSet::from(["melee", "ranged", "hit"]));
    let bird = b
        .spawn(Team::Blue, Point::new(350., 380.), UnitDef::phoenix())
        .unwrap();
    let enemy = b
        .spawn(
            Team::Red,
            Point::new(500., 380.),
            UnitDef {
                skill: Some(Skill {
                    aim: AimKind::Point,
                    cast_range: 600.,
                    shape: Shape::Circle { radius: 35. },
                    effects: vec![Effect::Damage(5000)],
                    cooldown: 1,
                }),
                action: Action::Idle,
                ..UnitDef::melee()
            },
        )
        .unwrap();
    let mut events = step(
        &mut b,
        &mut stream,
        &[(
            Team::Red,
            Cast {
                caster: enemy,
                aim: Aim::Point(Point::new(350., 380.)),
            },
        )],
    );
    assert!(events.iter().any(|e| e["kind"] == "formChanged"
        && e["data"]["id"] == bird
        && e["data"]["to"] == "anivia_egg"));
    for _ in 0..60 {
        events.extend(step(&mut b, &mut stream, &[]));
    }
    assert!(events.iter().any(|e| e["kind"] == "formChanged"
        && e["data"]["id"] == bird
        && e["data"]["to"] == "anivia"));
}

#[test]
fn rocket_feedback_uses_the_actual_result_on_both_seats() {
    use clash_battle_core::classic::workbench::Workbench;
    for (kind, skill, reason) in [
        ("sivir", "sivir.spell-shield", "shield"),
        ("nocturne", "nocturne.shroud-of-darkness", "shield"),
        ("jax", "jax.counter-strike", "dodge"),
        ("sivir", "sivir.spell-shield", "miss"),
        ("sivir", "sivir.spell-shield", "hit"),
    ] {
        let mut world = Workbench::new();
        let target = world
            .deploy(kind, Some(skill), Team::Red, Point::new(360., 740.))
            .unwrap()
            .unwrap();
        // The defender must be past its deployment lock before the first launch.
        for _ in 0..20 {
            world.step();
        }
        world.facts();
        let source = world
            .deploy("jinx", None, Team::Blue, Point::new(360., 940.))
            .unwrap()
            .unwrap();
        let mut streams = [Stream::for_team(0), Stream::for_team(1)];
        let mut rocket = None;
        let mut verified = 0;
        for _ in 0..90 {
            world.step();
            let facts = world.facts();
            let mut defend = false;
            for event in &facts {
                match event.fact {
                    Fact::AttackStarted(id, _) if id == source && reason == "miss" => {
                        world.apply_status(id, "blind").unwrap()
                    }
                    Fact::Fired(id, victim, shot) if id == source => {
                        assert_ne!(reason, "miss");
                        assert_eq!(victim, target);
                        rocket = Some(shot);
                        defend = reason != "hit";
                    }
                    _ => {}
                }
            }
            let ready = facts.iter().any(|e| match e.fact {
                Fact::ProjectileDefended { projectile, .. }
                | Fact::ProjectileHit { projectile, .. } => rocket == Some(projectile),
                Fact::AttackReleased { source: id, .. } => id == source && reason == "miss",
                _ => false,
            });
            for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
                let field = world.game().view(team).field;
                stream.advance(&field, &facts, &[]);
                if !ready {
                    continue;
                }
                let delta = stream.window();
                assert!(delta.get("contactTails").is_none());
                let events = delta["events"].as_array().unwrap();
                let sounds: Vec<_> = events
                    .iter()
                    .filter_map(|e| e["sounds"].as_array())
                    .flatten()
                    .collect();
                assert_eq!(
                    sounds
                        .iter()
                        .filter(|s| s["owner"] == source && s["phase"] == "hit")
                        .count(),
                    usize::from(reason == "hit"),
                    "{kind}/{reason} {sounds:?}"
                );
                let baseline = json!(stream.history().since(None));
                assert_eq!(baseline["events"], json!([]));
                let tails: Vec<_> = baseline["contactTails"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .collect();
                assert!(tails.iter().all(|e| e.get("sounds").is_none()));
                if reason == "miss" {
                    assert!(sounds.iter().any(|s| s["owner"] == source
                        && s["phase"] == "release"
                        && s["missed"] == true));
                    assert_eq!(
                        events
                            .iter()
                            .filter(|e| e["fact"]["kind"] == "missed"
                                && e["fact"]["data"]["source"] == source)
                            .count(),
                        1
                    );
                } else {
                    let shot = rocket.unwrap();
                    let contacts: Vec<_> = events
                        .iter()
                        .filter(|e| e["fact"]["data"]["projectile"] == shot)
                        .collect();
                    assert_eq!(contacts.len(), 1);
                    let fact = &contacts[0]["fact"];
                    assert_eq!(fact["data"]["path"], "homing");
                    if reason == "hit" {
                        assert_eq!(fact["kind"], "projectileHit");
                        assert_eq!(fact["data"]["trigger"], "recipient");
                        assert!(contacts[0]["receiver"].is_object());
                        assert!(fact["data"]["splash"].is_array());
                        assert!(tails.iter().any(|e| e["fact"] == *fact));
                    } else {
                        assert_eq!(fact["kind"], "projectileDefended");
                        assert_eq!(fact["data"]["defense"], reason);
                        assert!(!tails
                            .iter()
                            .any(|e| e["fact"]["data"]["projectile"] == shot));
                        if reason == "shield" {
                            assert!(sounds.iter().any(
                                |s| s["owner"] == target && s["phase"] == "effect_shield:block"
                            ));
                            assert!(tails.iter().any(|e| e["fact"]["kind"] == "effectBlocked"
                                && e["fact"]["data"] == target
                                && e["receiver"]["air"] == (kind == "nocturne")));
                        } else {
                            assert!(events.iter().any(|e| e["fact"]["kind"] == "resisted"
                                && e["fact"]["data"]["target"] == target));
                        }
                    }
                }
                verified += 1;
            }
            if ready {
                break;
            }
            if defend {
                world
                    .cast(target)
                    .unwrap_or_else(|err| panic!("{kind}/{reason}: {err:?}"));
            }
        }
        assert_eq!(verified, 2, "{kind}/{reason}");
    }
}

#[test]
fn six_instant_paths_but_one_shield_flash_and_sound_on_both_seats() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let victim = world
        .deploy(
            "sivir",
            Some("sivir.spell-shield"),
            Team::Red,
            Point::new(360., 820.),
        )
        .unwrap()
        .unwrap();
    for _ in 0..21 {
        world.step();
    }
    world.facts();
    let field = world.game().view(Team::Blue).field;
    let at = field
        .units
        .iter()
        .find(|u| u.id == victim)
        .unwrap()
        .position;
    let source = world
        .deploy("graves", None, Team::Blue, at + Point::new(0., 72.))
        .unwrap()
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    for elapsed in 1..=30 {
        if elapsed == 20 {
            world.cast(victim).unwrap();
        }
        world.step();
        let facts = world.facts();
        let shot = facts
            .iter()
            .any(|e| matches!(e.fact,Fact::Fired(id,_,_) if id==source));
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let field = world.game().view(team).field;
            stream.advance(&field, &facts, &[]);
            if !shot {
                continue;
            }
            let rays = field
                .effect_paths
                .iter()
                .filter(|p| p.kind == "scatter")
                .collect::<Vec<_>>();
            assert_eq!(rays.len(), 6);
            assert!(rays
                .iter()
                .all(|p| p.start == field.tick && p.impact == field.tick && p.path.len() == 2));
            let window = stream.window();
            let events = window["events"].as_array().unwrap();
            let defended = events
                .iter()
                .filter(|e| {
                    e["fact"]["kind"] == "projectileDefended"
                        && e["fact"]["data"]["target"] == victim
                        && rays
                            .iter()
                            .any(|p| e["fact"]["data"]["projectile"] == p.owner)
                })
                .count();
            assert_eq!(defended, 6);
            let shields = events
                .iter()
                .filter_map(|e| e["sounds"].as_array())
                .flatten()
                .filter(|s| s["owner"] == victim && s["phase"] == "effect_shield:block")
                .count();
            assert_eq!(shields, 1);
            let baseline = json!(stream.history().since(None));
            let tails = baseline["contactTails"].as_array().unwrap();
            assert!(tails.iter().all(|e| e.get("sounds").is_none()));
            let flashes = tails
                .iter()
                .filter(|e| e["fact"]["kind"] == "effectBlocked" && e["fact"]["data"] == victim)
                .count();
            assert_eq!(flashes, 1);
            assert!(!tails.iter().any(|e| e["fact"]["kind"] == "projectileHit"
                && rays
                    .iter()
                    .any(|p| e["fact"]["data"]["projectile"] == p.owner)));
        }
        if shot {
            return;
        }
    }
    panic!("Graves never fired");
}

#[test]
fn second_strike_has_one_live_cue_and_a_silent_tail_only_if_the_attacker_survives() {
    for survives in [false, true] {
        check_second_strike(survives);
    }
}
fn check_second_strike(survives: bool) {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let source = world
        .deploy("masteryi", None, Team::Blue, Point::new(360., 880.))
        .unwrap()
        .unwrap();
    let target = world
        .deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(360., 820.),
        )
        .unwrap()
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let mut released = None;
    for _ in 0..160 {
        world.step();
        let events = world.facts();
        let tick = world.game().tick();
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let field = world.game().view(team).field;
            stream.advance(&field, &events, &[]);
            if released.is_some_and(|start| tick == start + 3) {
                assert_eq!(field.units.iter().any(|a| a.id == source), survives);
                let second = |e: &Value| {
                    e["fact"]["kind"] == "damage"
                        && e["fact"]["data"]["source"] == source
                        && e["fact"]["data"]["contact"]["hitIndex"] == 1
                };
                let live = stream.window();
                let contacts: Vec<_> = live["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| second(e))
                    .collect();
                let history = stream.history();
                let baseline = history.since(None);
                let tails: Vec<_> = baseline
                    .contact_tails
                    .iter()
                    .filter(|e| second(e))
                    .collect();
                assert_eq!(contacts.len(), usize::from(survives));
                assert_eq!(tails.len(), usize::from(survives));
                if !survives {
                    assert!(!events
                        .iter()
                        .any(|e| matches!(e.fact, Fact::Damage{source:id, ..} if id == source)));
                    continue;
                }
                let contact = contacts[0];
                assert_eq!(contact["fact"]["data"]["lost"], 26);
                assert_eq!(contact["fact"]["data"]["target"], target);
                assert_eq!(contact["fact"]["data"]["source_kind"], "masteryi");
                let sounds: Vec<_> = contact["sounds"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|s| s["phase"] == "hit")
                    .collect();
                assert_eq!(sounds.len(), 1);
                assert_eq!(sounds[0]["hitIndex"], 1);
                assert_eq!(sounds[0]["kind"], "masteryi");
                assert!(tails[0].get("sounds").is_none());
                assert_eq!(tails[0]["tick"], tick);
            }
        }
        if released.is_some_and(|start| tick == start + 3) {
            return;
        }
        if events.iter().any(|e| matches!(e.fact, Fact::AttackReleased{source:id,attack,..} if id == source && attack.cycle == 3)) {
            released = Some(tick);
            if !survives { world.kill(source).unwrap(); }
        }
    }
    panic!("third attack never released");
}

#[test]
fn a_first_contact_blast_is_not_attached_to_the_shielded_interceptor_on_either_seat() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let caster = world
        .deploy(
            "corki",
            Some("corki.missile-barrage"),
            Team::Blue,
            Point::new(360., 940.),
        )
        .unwrap()
        .unwrap();
    let victim = world
        .deploy(
            "sivir",
            Some("sivir.spell-shield"),
            Team::Red,
            Point::new(360., 810.),
        )
        .unwrap()
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    for tick in 1..=62 {
        world.step();
        if tick == 21 {
            world.cast(caster).unwrap();
            world.cast(victim).unwrap();
        }
        let facts = world.facts();
        let rocket = facts.iter().find_map(|e| match e.fact {
            Fact::ProjectileHit {
                trigger: clash_battle_core::ProjectileTrigger::FirstContact,
                projectile,
                ..
            } => Some(projectile),
            _ => None,
        });
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            stream.advance(&world.game().view(team).field, &facts, &[]);
            let Some(rocket) = rocket else { continue };
            assert!(facts
                .iter()
                .any(|e| matches!(e.fact, Fact::EffectBlocked(id) if id == victim)));
            let shot = |e: &Value| e["fact"]["data"]["projectile"] == rocket;
            let window = stream.window();
            let contacts: Vec<_> = window["events"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|e| shot(e))
                .collect();
            assert_eq!(contacts.len(), 1);
            let hit = contacts[0];
            assert_eq!(hit["fact"]["data"]["trigger"], "firstContact");
            assert_eq!(hit["fact"]["data"]["action"], "active");
            assert_eq!(hit["fact"]["data"]["target"], victim);
            assert!(hit.get("receiver").is_none());
            let cues = hit["sounds"].as_array().unwrap();
            assert_eq!(cues.len(), 1);
            assert_eq!(cues[0]["position"], hit["fact"]["data"]["position"]);
            let history = stream.history();
            let baseline = history.since(None);
            let tails: Vec<_> = baseline.contact_tails.iter().filter(|e| shot(e)).collect();
            assert_eq!(tails.len(), 1);
            assert_eq!(tails[0]["fact"]["data"]["action"], "active");
            assert!(tails[0].get("sounds").is_none());
            assert!(tails[0].get("receiver").is_none());
        }
        if rocket.is_some() {
            return;
        }
    }
    panic!("missing first-contact detonation");
}
