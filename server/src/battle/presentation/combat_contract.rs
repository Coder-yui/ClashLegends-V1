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
fn late_sparks_keep_only_the_visible_receiver_steps_without_replaying_the_hit() {
    let mut battle = Battle::new(Arena::classic()).unwrap();
    let source = battle
        .spawn(Team::Blue, Point::new(200., 820.), UnitDef::melee())
        .unwrap();
    let target = battle
        .spawn(Team::Red, Point::new(200., 760.), UnitDef::melee())
        .unwrap();
    for (kind, empowered, steps) in [
        ("kayn", false, 0),
        ("ashe", false, 3),
        ("ashe", true, 3),
        ("blitzcrank", false, 1),
        ("blitzcrank", true, 4),
        ("darius", false, 2),
        ("darius", true, 0),
        ("jax", false, 3),
        ("ornn", false, 2),
    ] {
        let mut field = battle.snapshot();
        field.units.retain(|u| u.id == source || u.id == target);
        let attacker = field.units.iter_mut().find(|u| u.id == source).unwrap();
        attacker.kind = kind;
        attacker.audio_kind = kind;
        let hit = Event {
            tick: 10,
            sequence: 1,
            fact: if kind == "ashe" {
                Fact::ProjectileHit {
                    source_kind: kind,
                    team: Team::Blue,
                    trigger: clash_battle_core::ProjectileTrigger::Recipient,
                    path: clash_battle_core::ContactPath::Homing,
                    target,
                    projectile: 77,
                    position: Point::new(200., 760.),
                    attack: Default::default(),
                    action: None,
                    direction: None,
                    splash: None,
                    volley: empowered,
                }
            } else {
                Fact::Damage {
                    source,
                    target,
                    contact: Some(clash_battle_core::AttackContext {
                        empowered,
                        ..Default::default()
                    }),
                    secondary: false,
                    direction: None,
                    requested: 5,
                    absorbed: 0,
                    lost: 5,
                    killed: false,
                }
            },
        };
        let mut visible = Stream::for_team(0);
        let mut obscured = Stream::for_team(1);
        field.tick = hit.tick;
        let mut facts = Vec::new();
        if kind == "ashe" {
            facts.push(Event {
                tick: hit.tick,
                sequence: 0,
                fact: Fact::Fired(source, target, 77),
            });
        }
        facts.push(hit);
        for viewer in [&mut visible, &mut obscured] {
            viewer.advance(&field, &facts, &[]);
        }
        let original = visible.history();
        for tick in 11..=16 {
            field.tick = tick;
            field
                .units
                .iter_mut()
                .find(|u| u.id == target)
                .unwrap()
                .position
                .x = tick as f64;
            visible.advance(&field, &[], &[]);
            let mut other = field.clone();
            if tick == 12 {
                other.units.retain(|u| u.id != target);
            }
            obscured.advance(&other, &[], &[]);
        }
        assert!(json!(original.since(None))["contactTails"][0]["receiver"]["path"].is_null());
        for (viewer, expected) in [(visible, steps), (obscured, steps.min(1))] {
            let history = viewer.history();
            let delta = json!(history.since(Some(original.cursor)));
            assert!(delta.get("contactTails").is_none());
            assert_eq!(delta["events"], json!([]));
            let tail = &json!(history.since(None))["contactTails"][0];
            assert_eq!(tail["receiver"]["x"], 200.);
            assert!(tail.get("sounds").is_none());
            assert_eq!(tail["receiver"].get("closed").is_some(), expected < steps);
            let path = tail["receiver"]["path"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            assert_eq!(path.len(), expected, "{kind} charged={empowered}");
            for (index, point) in path.iter().enumerate() {
                assert_eq!(point[0], 11 + index);
                assert_eq!(point[1], (11 + index) as f64);
            }
        }
    }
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
fn solar_aegis_restores_the_last_ring_sample_without_replaying_the_cast() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let id = world
        .deploy(
            "sun_disc",
            Some("sun_disc.solar-aegis"),
            Team::Blue,
            Point::new(300., 980.),
        )
        .unwrap()
        .unwrap();
    world
        .deploy(
            "training_unit_dummy",
            None,
            Team::Blue,
            Point::new(220., 940.),
        )
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let cast = 84;
    for tick in 1..=cast + 57 {
        world.step();
        if tick == cast {
            world.cast(id).unwrap();
        }
        let events = world.facts();
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            stream.advance(&world.game().view(team).field, &events, &[]);
            let rings: Vec<_> = stream
                .impact_tails()
                .filter(|e| {
                    e["fact"]["kind"] == "cast"
                        && e["fact"]["data"]["skill"] == "sun_disc.solar-aegis"
                })
                .collect();
            assert_eq!(rings.len(), usize::from((cast..=cast + 56).contains(&tick)));
            for e in rings {
                assert_eq!(e["tick"], cast);
                assert!(e.get("sounds").is_none());
            }
        }
    }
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
    // Non-looping projectile contacts (e.g. Teemo's blind) can still
    // draw at age 2.0. A baseline restores the last sample without audio.
    for offset in 1..=41 {
        field.tick += 1;
        stream.advance(&field, &[], &[]);
        if offset < 40 {
            continue;
        }
        let baseline = json!(stream.history().since(None));
        let hit = baseline["contactTails"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|e| {
                e["fact"]["kind"] == "projectileHit" && e["fact"]["data"]["projectile"] == 99
            });
        assert_eq!(hit.is_some(), offset == 40);
        if let Some(hit) = hit {
            assert!(hit.get("sounds").is_none());
            assert_eq!(hit["fact"]["data"]["position"], json!(position));
        }
    }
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
                        let flights = baseline["shotTails"].as_array().unwrap();
                        let stopped = flights.iter().find(|s| s["shot"]["id"] == shot).unwrap();
                        assert_eq!(stopped["defended"], fact["data"]["position"]);
                        assert!(stopped.get("sounds").is_none());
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
fn reload_cues_follow_the_magazine_on_both_seats() {
    use clash_battle_core::classic::workbench::Workbench;
    use clash_battle_core::Control;
    let open = "reload:start";
    let close = "reload:end";
    for (case, expected) in [
        ("quickdraw", vec![(29, open)]),
        ("death", vec![(29, open)]),
        ("freeze", vec![(29, open), (89, close)]),
        ("last shot", vec![(29, open), (62, open), (102, close)]),
    ] {
        let mut world = Workbench::new();
        for _ in 0..5 {
            world.step();
        }
        let owner = world
            .deploy(
                "graves",
                Some("graves.quickdraw"),
                Team::Blue,
                Point::new(300., 980.),
            )
            .unwrap()
            .unwrap();
        let dummy = |w: &mut Workbench, y| {
            w.deploy("training_unit_dummy", None, Team::Red, Point::new(300., y))
                .unwrap()
                .unwrap()
        };
        let target = dummy(&mut world, 900.);
        let mut streams = [Stream::for_team(0), Stream::for_team(1)];
        let mut cues = [Vec::new(), Vec::new()];
        for tick in 5..=103 {
            match (tick, case) {
                (28, _) => world.kill(target).unwrap(),
                (44, "quickdraw") => world.cast(owner).unwrap(),
                (49, "freeze") => world.control(owner, Control::Freeze).unwrap(),
                (61, "last shot") => {
                    dummy(&mut world, 876.);
                }
                (68, "death") => world.kill(owner).unwrap(),
                _ => {}
            }
            let facts = world.facts();
            for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
                let field = world.game().view(team).field;
                stream.advance(&field, &facts, &[]);
                let window = stream.window();
                for event in window["events"].as_array().unwrap() {
                    if event["tick"] != tick {
                        continue;
                    }
                    for sound in event["sounds"].as_array().into_iter().flatten() {
                        if sound["owner"] == owner {
                            for cue in [open, close] {
                                if sound["phase"] == cue {
                                    cues[team.index()].push((tick, cue));
                                }
                            }
                        }
                    }
                }
            }
            world.step();
        }
        for heard in cues {
            assert_eq!(heard, expected, "{case}");
        }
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
            let [release] = stream.scatter_releases.as_slice() else {
                panic!("expected one weapon pose");
            };
            assert_eq!(release.owner, source);
            assert_eq!(release.tick, field.tick);
            assert_eq!(
                release.rays,
                rays.iter()
                    .map(|p| (p.owner, Some(victim)))
                    .collect::<Vec<_>>()
            );
            let shooter = field.units.iter().find(|u| u.id == source).unwrap();
            assert_eq!(release.origin, shooter.position);
            assert_eq!(release.facing, shooter.facing);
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
            assert!(!tails.iter().any(|e| {
                e["fact"]["kind"] == "projectileHit"
                    && rays
                        .iter()
                        .any(|p| e["fact"]["data"]["projectile"] == p.owner)
            }));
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

#[test]
fn bleeding_and_shrines_keep_only_their_visible_results_after_death() {
    use clash_battle_core::classic::workbench::{fixtures::damage_structure, Workbench};

    for kind in ["darius", "scuttle_crab", "void_scuttle_crab"] {
        let mut world = Workbench::new();
        let bleed = kind == "darius";
        let owner = world
            .deploy(kind, None, Team::Blue, Point::new(300., 980.))
            .unwrap()
            .unwrap();
        let target = world
            .deploy(
                "training_unit_dummy",
                None,
                if bleed { Team::Red } else { Team::Blue },
                Point::new(300., 940.),
            )
            .unwrap()
            .unwrap();
        if !bleed {
            damage_structure(&mut world, target, 400);
        }
        let mut streams = [0, 1, 1, 1].map(Stream::for_team);
        let mut counts = [0; 4];
        let mut last = 0;
        for tick in 1..=265 {
            world.step();
            if tick == 40 {
                world.kill(owner).unwrap();
            }
            let facts = world.facts();
            let expected = facts
                .iter()
                .filter(|e| {
                    matches!(e.fact,
                Fact::Damage { source, target: id, .. } | Fact::Health { source, target: id, .. }
                if source == owner && id == target)
                })
                .count();
            for (i, stream) in streams.iter_mut().enumerate() {
                let mut field = world
                    .game()
                    .view(if i == 0 { Team::Blue } else { Team::Red })
                    .field;
                if i == 2 {
                    field.areas.clear();
                    // A different target's bleed cannot authorize this one.
                    for entry in &mut field.detached_bleeds {
                        entry.1 = owner;
                    }
                } else if i == 3 {
                    field.units.retain(|u| u.id != target);
                }
                stream.advance(&field, &facts, &[]);
                if tick <= 40 {
                    continue;
                }
                if !bleed && i < 2 && matches!(tick, 137 | 256 | 257) {
                    // The ordinary corpse has expired. The shrine still owns
                    // its follow-up body through the very last healing pulse.
                    let baseline = json!(stream.history().since(None));
                    assert_eq!(
                        baseline["motion"][owner.to_string()]["death"][0].as_u64(),
                        (tick <= 256).then_some(40)
                    );
                }
                let window = stream.window();
                let delivered = window["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| {
                        e["tick"] == tick
                            && matches!(e["fact"]["kind"].as_str(), Some("damage" | "health"))
                            && e["fact"]["data"]["source"] == owner
                            && e["fact"]["data"]["target"] == target
                    })
                    .count();
                assert_eq!(
                    delivered,
                    if i < 2 { expected } else { 0 },
                    "{kind} T{tick} stream {i}"
                );
                counts[i] += delivered;
            }
            if expected > 0 {
                last = tick;
            }
        }
        assert!(counts[0] > 0 && counts[0] == counts[1]);
        if bleed {
            assert!(last > 40 && last < 265);
        } else {
            assert_eq!((counts[0], last), (120, 256));
        }
    }
}

#[test]
fn bouncing_bomb_keeps_only_the_current_public_arc_and_its_silent_tail() {
    use clash_battle_core::classic::workbench::Workbench;

    let mut world = Workbench::new();
    let owner = world
        .deploy(
            "ziggs",
            Some("ziggs.bouncing-bomb"),
            Team::Blue,
            Point::new(300., 980.),
        )
        .unwrap()
        .unwrap();
    let target = world
        .deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(300., 820.),
        )
        .unwrap()
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let mut shot = None;
    let mut arcs = Vec::new();
    let mut schedule = None;
    let mut stop = None;
    for tick in 1..=200 {
        world.step();
        if tick == 48 {
            world.cast(owner).unwrap();
        }
        if shot.is_some() && arcs.len() == 1 && tick == arcs[0] + 2 {
            world.kill(target).unwrap();
        }
        let facts = world.facts();
        for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let field = world.game().view(team).field;
            stream.advance(&field, &facts, &[]);
            let flying = field
                .projectiles
                .iter()
                .find(|p| p.owner == owner && p.born >= 48 && shot.is_none_or(|id| p.id == id));
            if let Some(p) = flying {
                shot = Some(p.id);
                let arc = p.ground_arc().unwrap();
                assert_eq!(arc.first, Point::new(300., 820.));
                assert_eq!((arc.step, arc.hop_distance, arc.hop_ticks), (18., 60., 4));
                assert_eq!(arc.impact, p.born + 8);
                assert_eq!(schedule.get_or_insert_with(|| json!(arc)), &json!(arc));
                if arcs.len() == usize::from(p.trajectory.bounce_index()) {
                    arcs.push(tick);
                }
            }
            let Some(id) = shot else { continue };
            let baseline = json!(stream.history().since(None));
            let path = &baseline["shotPaths"][id.to_string()];
            let tail = baseline["shotTails"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|t| t["shot"]["id"] == id);
            assert_eq!(baseline["events"], json!([]));
            if flying.is_some() {
                assert!(tail.is_none());
                assert_eq!(path[0][0], *arcs.last().unwrap());
                assert_eq!(path.as_array().unwrap().last().unwrap()[0], tick);
            } else {
                let end = *stop.get_or_insert(tick);
                if tick < end + 20 {
                    let tail = tail.unwrap();
                    assert_eq!(tail["shot"]["groundArc"], *schedule.as_ref().unwrap());
                    assert_eq!(tail["shot"]["bounce"], 2);
                    assert_eq!(tail["stop"], end);
                    assert!(tail["aim"].is_null());
                    assert_eq!(path[0][0], *arcs.last().unwrap());
                } else {
                    assert!(tail.is_none() && path.is_null());
                }
            }
        }
    }
    assert_eq!(arcs.len(), 3);
    assert_eq!(arcs, [arcs[0], arcs[0] + 8, arcs[0] + 12]);
    assert_eq!(stop, Some(arcs[0] + 16));
}

#[test]
fn same_step_cast_skips_an_unshown_swing_but_instant_shots_keep_their_start() {
    use clash_battle_core::classic::workbench::Workbench;
    for (kind, skill, interrupt) in [
        ("gwen", Some("gwen.hallowed-mist"), true),
        ("graves", Some("graves.quickdraw"), false),
    ] {
        let mut world = Workbench::new();
        let id = world
            .deploy(kind, skill, Team::Blue, Point::new(300., 980.))
            .unwrap()
            .unwrap();
        world
            .deploy(
                "training_unit_dummy",
                None,
                Team::Red,
                Point::new(300., 910.),
            )
            .unwrap();
        let mut streams = [Stream::for_team(0), Stream::for_team(1)];
        let mut exercised = false;
        for _ in 0..64 {
            world.step();
            let mut facts = world.facts();
            let started = facts.iter().any(|e| {
                matches!(e.fact,
                Fact::AttackStarted(owner, _) if owner == id)
            });
            if started && interrupt {
                world.cast(id).unwrap();
                facts.extend(world.facts());
            }
            for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
                let field = world.game().view(team).field;
                stream.advance(&field, &facts, &[]);
                if !started {
                    continue;
                }
                let events = stream.window();
                let current: Vec<_> = events["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| e["tick"] == field.tick)
                    .collect();
                assert!(current.iter().any(|e| e["fact"]["kind"] == "attackStarted"));
                let phases: Vec<_> = current
                    .iter()
                    .filter_map(|e| e["sounds"].as_array())
                    .flatten()
                    .filter(|s| s["owner"] == id)
                    .map(|s| s["phase"].as_str().unwrap())
                    .collect();
                assert_eq!(phases.contains(&"windup"), !interrupt, "{kind} {phases:?}");
                assert_eq!(phases.contains(&"release"), !interrupt, "{kind} {phases:?}");
                if interrupt {
                    assert!(phases.contains(&"hallowed_mist:start"));
                }
            }
            if started {
                exercised = true;
                break;
            }
        }
        assert!(exercised, "{kind}");
    }
}

#[test]
fn forge_arrival_after_death_requires_the_visible_flight_and_recipient() {
    check_detached_arrival("forge", "forge:arrive");
}

#[test]
fn hook_impact_after_death_requires_the_visible_flight_and_recipient() {
    check_detached_arrival("hook", "pull:hit");
}

fn check_detached_arrival(kind: &str, phase: &str) {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let mut place = |key, team, x, y| {
        world
            .deploy(key, None, team, Point::new(x, y))
            .unwrap()
            .unwrap()
    };
    let (owner, target) = if kind == "hook" {
        (
            place("blitzcrank", Team::Blue, 300., 980.),
            place("training_unit_dummy", Team::Red, 300., 820.),
        )
    } else {
        (
            place("ornn", Team::Blue, 300., 980.),
            place("malphite", Team::Blue, 580., 900.),
        )
    };
    let mut streams = [0, 1, 1, 1].map(Stream::for_team);
    let mut due = None;
    for _ in 0..175 {
        world.step();
        if due.is_none() {
            let view = world.game().view(Team::Blue);
            if let Some(p) = view.field.effect_paths.iter().find(|p| p.kind == kind) {
                assert_eq!((p.owner, p.target), (owner, Some(target)));
                due = Some(p.impact);
                world.kill(owner).unwrap();
            }
        }
        let facts = world.facts();
        for (i, stream) in streams.iter_mut().enumerate() {
            let mut field = world
                .game()
                .view(if i == 0 { Team::Blue } else { Team::Red })
                .field;
            if i == 2 {
                field.effect_paths.retain(|p| p.kind != kind);
            } else if i == 3 {
                field.units.retain(|u| u.id != target);
            }
            stream.advance(&field, &facts, &[]);
            if Some(field.tick) == due {
                if kind == "forge" {
                    assert!(!field.effect_paths.iter().any(|p| p.kind == kind));
                }
                let window = stream.window();
                let arrivals = window["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| {
                        e["tick"] == field.tick
                            && e["fact"]["data"]["phase"] == phase
                            && e["fact"]["data"]["target"] == target
                            && e["sounds"][0]["phase"] == phase
                    })
                    .count();
                assert_eq!(arrivals, usize::from(i < 2));
            }
        }
    }
    assert!(due.is_some_and(|t| t < 175));
}

#[test]
fn posthumous_summons_have_their_own_public_birth_sound_and_attacks() {
    use clash_battle_core::classic::workbench::Workbench;
    for (parent, child, expected, death) in [("lulu", "pix", 2, 23), ("azir", "sun_disc", 1, 46)] {
        let mut world = Workbench::new();
        let mut place = |key, team, y| {
            world
                .deploy(key, None, team, Point::new(300., y))
                .unwrap()
                .unwrap()
        };
        let owner = place(parent, Team::Blue, 980.);
        let target = place("training_unit_dummy", Team::Red, 820.);
        let marked = (parent == "azir").then(|| place("training_dummy", Team::Red, 900.));
        let mut streams = [0, 1].map(Stream::for_team);
        let mut born = BTreeSet::new();
        let mut hits = [BTreeSet::new(), BTreeSet::new()];
        for t in 1..=150 {
            world.step();
            if t == death {
                world.kill(owner).unwrap();
            }
            if let Some(id) = marked.filter(|_| t == death + 3) {
                world.kill(id).unwrap();
            }
            let facts = world.facts();
            let births = facts
                .iter()
                .filter_map(|e| match e.fact {
                    Fact::Summoned { source, child } if source == owner => Some(child),
                    _ => None,
                })
                .collect::<Vec<_>>();
            for id in &births {
                assert!(t > death && born.insert(*id));
            }
            for (i, team) in [Team::Blue, Team::Red].into_iter().enumerate() {
                let field = world.game().view(team).field;
                streams[i].advance(&field, &facts, &[]);
                let window = streams[i].window();
                let events = window["events"].as_array().unwrap();
                for id in &births {
                    // The unavailable parent does not suppress the child's own cue.
                    assert!(!events
                        .iter()
                        .any(|e| e["fact"]["kind"] == "summoned"
                            && e["fact"]["data"]["child"] == *id));
                    assert_eq!(
                        events
                            .iter()
                            .filter(|e| e["fact"]["kind"] == "spawned"
                                && e["fact"]["data"] == *id
                                && e["sounds"][0]["phase"] == "spawn"
                                && e["sounds"][0]["kind"] == child
                                && e["sounds"][0]["owner"] == *id)
                            .count(),
                        1
                    );
                }
                for e in events {
                    let f = &e["fact"];
                    if e["tick"] == field.tick
                        && f["kind"] == "damage"
                        && f["data"]["target"] == target
                    {
                        for &id in &born {
                            if f["data"]["source"] == id {
                                hits[i].insert(id);
                            }
                        }
                    }
                }
            }
        }
        assert_eq!(born.len(), expected, "{parent}");
        assert_eq!(hits, [born.clone(), born]);
    }
}

#[test]
fn crab_dance_rearms_at_frame_zero_and_shares_order_only_with_its_own_kind() {
    use clash_battle_core::{classic::workbench::Workbench, Control};
    let mut world = Workbench::new();
    let mut owners = Vec::new();
    for (x, kind) in [
        (220., "scuttle_crab"),
        (340., "void_scuttle_crab"),
        (460., "scuttle_crab"),
    ] {
        owners.push(
            world
                .deploy(kind, None, Team::Blue, Point::new(x, 980.))
                .unwrap()
                .unwrap(),
        );
        world
            .deploy("training_dummy", None, Team::Red, Point::new(x, 900.))
            .unwrap();
    }
    let mut streams = [0, 1].map(Stream::for_team);
    let mut draws = std::collections::BTreeMap::new();
    for t in 1..165 {
        world.step();
        if t == 83 {
            world.control(owners[0], Control::Stun).unwrap();
        }
        let facts = world.facts();
        for (seat, team) in [Team::Blue, Team::Red].into_iter().enumerate() {
            let field = world.game().view(team).field;
            let stream = &mut streams[seat];
            stream.advance(&field, &facts, &[]);
            let layers = stream.layers();
            assert_eq!(layers, stream.layers());
            for &owner in &owners {
                let u = field.units.iter().find(|u| u.id == owner).unwrap();
                let cue = layers
                    .iter()
                    .find(|s| s["owner"] == owner && s["phase"] == "mend:sustain");
                if u.activity != clash_battle_core::Activity::Mending || !u.controls.is_empty() {
                    assert!(cue.is_none());
                    continue;
                }
                let cue = cue.unwrap();
                assert_eq!(cue["loop"], false);
                let start = t - (t - u.since) % 32;
                assert_eq!(cue["key"], start);
                let entries = draws.entry(u.kind).or_insert_with(Vec::new);
                if seat == 0 && start == t {
                    entries.push((owner, start));
                }
                let ordinal = entries.iter().position(|e| *e == (owner, start)).unwrap();
                assert_eq!(
                    cue["danceOrder"],
                    json!([entries[0].0, entries[0].1, ordinal])
                );
            }
        }
    }
    assert_eq!(draws.len(), 2);
    assert!(draws["void_scuttle_crab"].len() >= 4);
    assert!(draws["scuttle_crab"].len() >= 8);
    assert!(draws["scuttle_crab"]
        .iter()
        .any(|&(id, t)| id == owners[0] && (103..110).contains(&t)));
}

#[test]
fn flight_shuffle_round_is_public_shared_and_stable_through_repeated_frames() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    for x in [250., 450.] {
        world
            .deploy("sun_disc", None, Team::Blue, Point::new(x, 980.))
            .unwrap();
    }
    world
        .deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(350., 800.),
        )
        .unwrap();
    let mut streams = [0, 1].map(Stream::for_team);
    let mut launches = Vec::new();
    for _ in 0..137 {
        world.step();
        let facts = world.facts();
        for (seat, team) in [Team::Blue, Team::Red].into_iter().enumerate() {
            let field = world.game().view(team).field;
            let stream = &mut streams[seat];
            stream.advance(&field, &facts, &[]);
            for shot in &field.projectiles {
                if shot.source_kind != "sun_disc" {
                    assert!(stream.shot(shot).get("flightPrefix").is_none());
                    continue;
                }
                if seat == 0 && shot.born == field.tick {
                    launches.push((shot.id, shot.born));
                }
                let ordinal = launches.iter().position(|&(id, _)| id == shot.id).unwrap();
                let prefix = &launches[ordinal - ordinal % 3..ordinal];
                assert_eq!(stream.shot(shot)["flightPrefix"], json!(prefix));
            }
        }
    }
    assert_eq!(launches.len(), 6);
    assert_eq!(launches[0].1, launches[1].1);
}
