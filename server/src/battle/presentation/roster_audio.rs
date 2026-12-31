use super::*;
use clash_battle_core::{
    classic::{battle_cards, workbench::Workbench},
    Point, Team,
};

#[derive(Default)]
struct Evidence {
    sounds: BTreeMap<String, Value>,
    frames: BTreeMap<String, Value>,
}

fn observe(world: &mut Workbench, stream: &mut Stream, team: Team, witnessed: &mut Evidence) {
    let facts = world.facts();
    let view = world.game().view(team);
    let before = stream.cursor;
    stream.advance(&view.field, &facts, &[]);
    let layers = stream.layers();
    let from_events = stream
        .events
        .iter()
        .rev()
        .take_while(|(_, seq, _)| *seq > before)
        .filter_map(|(_, _, v)| v["sounds"].as_array())
        .flatten();
    for sound in from_events.chain(layers.iter()) {
        let mut sig = sound.clone();
        let obj = sig.as_object_mut().unwrap();
        for key in ["position", "key", "owner", "group", "projectile", "release"] {
            obj.remove(key);
        }
        if let Some(c) = obj.get_mut("cycle") {
            *c = json!(c.as_u64().unwrap_or(1).min(12));
        }
        let key = sig.to_string();
        if sound.get("loop").is_some() {
            // Retain the first uninterrupted lifetime of this layer. A
            // delayed Play (Herald F11) cannot be tested at its first tick.
            let sample = witnessed.frames.entry(key).or_insert_with(
                || json!({"start":view.field.tick,"end":view.field.tick,"soundLayers":[sound]}),
            );
            if sample["end"] == view.field.tick
                && sample["soundLayers"][0]["owner"] == sound["owner"]
                && sample["soundLayers"][0]["key"] == sound["key"]
            {
                sample["end"] = json!(view.field.tick + 1);
            }
        } else {
            witnessed.sounds.entry(key).or_insert(sig);
        }
    }
    // Retain actual frame inputs. The browser owns the cue selection and
    // continues its visual clock after the simulation stops at nexus death.
    for path in &view.field.effect_paths {
        if matches!(path.kind, "nexus" | "inhibitor_reinforcements" | "pantheon")
            || (path.kind == "mirror" && path.end > path.impact)
        {
            let key = format!("path/{}/{}", path.kind, path.team.index());
            witnessed.frames.entry(key).or_insert_with(
                || json!({"start":path.start, "end":path.end, "effectPaths":[path]}),
            );
        }
    }
    for shot in &view.field.projectiles {
        let sound = &shot.attack_context;
        let key = format!(
            "shot/{}/{}/{}/{}/{}",
            shot.source_kind,
            shot.team.index(),
            sound.form,
            sound.cycle,
            shot.volley.is_some()
        );
        witnessed.frames.entry(key).or_insert_with(
            || json!({"start":view.field.tick, "shots":[super::super::frame::shot(shot)]}),
        );
    }
    for area in &view.field.areas {
        if let Some((s, phase, _)) = &area.audio {
            let key = format!("area/{}/{}/{}/{}", s.kind, s.team.index(), s.form, phase);
            witnessed
                .frames
                .entry(key)
                .or_insert_with(|| json!({"start":view.field.tick, "areas":[area]}));
        }
    }
    for spell in world.game().spell_views(&view.field) {
        let key = format!("spell/{}/{}", spell["key"], spell["team"]);
        if spell.get("pulls").is_some() {
            witnessed
                .frames
                .entry(format!("{key}/pull"))
                .or_insert_with(|| json!({"start":view.field.tick, "spells":[spell]}));
        }
        witnessed.frames.entry(key).or_insert_with(
            || json!({"start":spell["born"], "end":spell["end"], "spells":[spell]}),
        );
    }
}

fn specialist_encounters(witnessed: &mut Evidence) -> usize {
    let cases = [
        ("gnar", 160.),
        ("blitzcrank", 120.),
        ("hecarim", 400.),
        ("corki", 160.),
        ("jayce", 120.),
        ("evolution_turret", 280.),
        ("kayn", 120.),
        ("kayn_assassin", 120.),
        ("kayn_slayer", 120.),
        ("scarecrow", 160.),
        ("rift_herald", 360.),
        // Spin shares the second impact pool. Also witness a real second basic hit.
        ("rift_herald", 90.),
        ("aatrox", 80.),
        ("event_horizon", 120.),
        ("gwen", 120.),
        ("aurelionsol", 120.),
        ("void_scuttle_crab", 80.),
        ("jinx", 180.),
        // Outside the emergence circle, W_hit does not replace W_buffdeactivate.
        ("reksai", 180.),
        ("target_dummy", 100.),
    ];
    for (key, distance) in cases {
        let mut world = Workbench::new();
        let mut stream = Stream::default();
        let skill = battle_cards()
            .iter()
            .find(|c| c.key == key)
            .and_then(|c| c.skill_key.map(str::to_owned))
            .or_else(|| {
                clash_battle_core::classic::workbench::objects()
                    .into_iter()
                    .find(|o| o["id"] == key)
                    .and_then(|o| o["skills"][0]["id"].as_str().map(str::to_owned))
            });
        let center = Point::new(140., 820.);
        let target = Point::new(center.x, center.y - distance);
        let actor = world
            .deploy(key, skill.as_deref(), Team::Blue, center)
            .unwrap();
        if key == "event_horizon" {
            world
                .deploy("melee_minion", None, Team::Red, target)
                .unwrap();
        } else if key != "evolution_turret" && key != "aurelionsol" {
            world
                .deploy("training_dummy", None, Team::Red, target)
                .unwrap();
        }
        observe(&mut world, &mut stream, Team::Blue, witnessed);
        for i in 0..860 {
            if key == "evolution_turret" && i == 150 {
                world
                    .deploy(
                        "training_dummy",
                        None,
                        Team::Red,
                        center - Point::new(0., 120.),
                    )
                    .unwrap();
            }
            if key == "aurelionsol" && i % 44 == 8 {
                let _ = world.deploy(
                    "melee_minion",
                    None,
                    Team::Red,
                    center - Point::new(0., 80.),
                );
            }
            if key == "hecarim" && i == 165 {
                let pos = world
                    .game()
                    .view(Team::Blue)
                    .field
                    .units
                    .into_iter()
                    .find(|u| Some(u.id) == actor)
                    .map(|u| u.position)
                    .unwrap_or(center);
                let _ = world.deploy("melee_minion", None, Team::Red, pos - Point::new(0., 100.));
            }
            if let Some(id) = actor {
                // Ensure the mobile form's death is covered independently of
                // who survives the general crowd encounter.
                if key == "scarecrow" && i == 180 {
                    assert!(world
                        .game()
                        .view(Team::Blue)
                        .field
                        .units
                        .iter()
                        .any(|u| u.id == id && u.kind == "fiddlesticks"));
                    world.kill(id).unwrap();
                    observe(&mut world, &mut stream, Team::Blue, witnessed);
                    break;
                }
                let attempt = match key {
                    "rift_herald" if distance == 90. => false,
                    "scarecrow" => i == 91,
                    "gnar" => i == 255,
                    "aurelionsol" => i == 700,
                    "jayce" => [192, 410, 630].contains(&i),
                    "corki" => i % 60 == 30,
                    "gwen" => i == 24,
                    _ => i % 60 == 31,
                };
                if attempt {
                    let _ = world.cast(id);
                }
            }
            world.step();
            observe(&mut world, &mut stream, Team::Blue, witnessed);
        }
    }
    cases.len()
}

// Exercise production mechanics much faster than the socket clock. The optional
// report retains witnesses, including conditions needed by the web cue selector.
#[test]
#[ignore = "full roster audio audit"]
fn exercise_audio_roster() {
    let mut witnessed = Evidence::default();
    let mut loadouts = 0;
    let mut cases: Vec<_> = battle_cards()
        .iter()
        .map(|c| (c.key.to_owned(), c.skill_key.map(str::to_owned)))
        .collect();
    let catalog_count = cases.len();
    for obj in clash_battle_core::classic::workbench::objects() {
        let id = obj["id"].as_str().unwrap();
        if !cases.iter().any(|(key, _)| key == id) {
            cases.push((
                id.to_owned(),
                obj["skills"]
                    .get(0)
                    .and_then(|s| s["id"].as_str())
                    .map(str::to_owned),
            ));
        }
    }
    for (key, skill) in &cases {
        for siege in [false, true] {
            let mut world = Workbench::new();
            let mut stream = Stream::for_team(usize::from(siege));
            let tower = world.game().map().sides[Team::Blue.index()].towers[0];
            let pos = if siege {
                tower - Point::new(0., 168.)
            } else {
                Point::new(365., 825.)
            };
            let team = if siege { Team::Red } else { Team::Blue };
            let enemy = if siege { Team::Blue } else { Team::Red };
            let forward = if siege { 1. } else { -1. };
            let place = |x, y| pos + Point::new(x, y * forward);
            for (who, side, x, y) in [
                ("training_dummy", enemy, 0., 65.),
                ("melee_minion", enemy, 40., 10.),
                ("super_minion", enemy, 35., 65.),
                ("melee_minion", team, -20., -30.),
                ("ashe", team, -10., -70.),
            ] {
                world.deploy(who, None, side, place(x, y)).unwrap();
            }
            let actor = [
                pos,
                place(-45., -95.),
                place(-85., 65.),
                place(-125., -75.),
                place(-85., -155.),
                Point::new(365., 420.),
                Point::new(340., 820.),
                Point::new(260., 340.),
            ]
            .into_iter()
            .find_map(|p| {
                world
                    .deploy(
                        key,
                        if key == "mirror" && siege {
                            Some("mirror")
                        } else {
                            skill.as_deref()
                        },
                        team,
                        p,
                    )
                    .ok()
            })
            .unwrap_or_else(|| panic!("{} {:?}", key, skill.as_deref()));
            loadouts += 1;
            for i in 0..if siege { 800 } else { 360 } {
                if (!siege && [200, 255, 300].contains(&i)) || (siege && i >= 625 && i % 24 == 0) {
                    let aim = actor
                        .and_then(|id| {
                            world
                                .game()
                                .view(team)
                                .field
                                .units
                                .into_iter()
                                .find(|u| u.id == id)
                        })
                        .map_or(pos, |u| u.position);
                    for _ in 0..8 {
                        let _ = world.deploy("mega_inferno_bomb", None, enemy, aim);
                    }
                }
                if let Some(id) = actor {
                    if i == if siege { 450 } else { 100 } {
                        let _ = world.transform(id);
                    }
                    if (siege && i % 61 == 47) || (!siege && i % 27 == 19) {
                        let _ = world.cast(id);
                    }
                }
                if !siege && i == 55 {
                    world
                        .deploy("pool_of_reflection", None, Team::Blue, pos)
                        .unwrap();
                }
                if !siege && i == 80 {
                    world.deploy("stasis", None, Team::Red, pos).unwrap();
                }
                if siege && i % 100 == 39 {
                    let _ = world.deploy("melee_minion", None, enemy, place(0., 35.));
                }
                if siege && i == 525 {
                    let _ = world.deploy("medium_lightning", None, team, tower);
                    let _ = world.deploy("medium_lightning", None, enemy, place(0., 35.));
                }
                world.step();
                observe(&mut world, &mut stream, team, &mut witnessed);
            }
        }
    }
    loadouts += specialist_encounters(&mut witnessed);
    let mut detailed_stream = Stream::default();
    loadouts +=
        clash_battle_core::classic::workbench::fixtures::audio_encounters(|first, world| {
            if first {
                detailed_stream = Stream::default();
            }
            observe(world, &mut detailed_stream, Team::Blue, &mut witnessed);
        });
    assert!(loadouts >= 100 && witnessed.sounds.len() + witnessed.frames.len() > 200);
    if let Ok(path) = std::env::var("CLASH_AUDIO_AUDIT") {
        let report = json!({
            "loadouts":catalog_count, "cases":loadouts,
            "sounds":witnessed.sounds.into_values().collect::<Vec<_>>(),
            "frames":witnessed.frames.into_values().collect::<Vec<_>>(),
        });
        std::fs::write(path, report.to_string()).unwrap();
    }
}
