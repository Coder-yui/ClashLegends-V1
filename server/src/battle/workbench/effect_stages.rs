use super::*;

// Explicit frame exporters for the browser suites.
mod spells;
mod structures;
mod units;

#[test]
fn pantheon_contacts_share_the_thrust_after_the_strike_expires() {
    let mut world = Workbench::new();
    for point in [Point::new(460., 820.), Point::new(520., 830.)] {
        world
            .deploy("training_unit_dummy", None, Team::Red, point)
            .unwrap();
    }
    let caster = world
        .deploy(
            "pantheon",
            Some("pantheon.comet-spear"),
            Team::Blue,
            Point::new(380., 820.),
        )
        .unwrap()
        .unwrap();
    let mut stream = presentation::Stream::default();
    for step in 1..=173 {
        if step == 134 {
            world.cast(caster).unwrap();
        }
        world.step();
        stream.advance(&world.game().view(Team::Blue).field, &world.facts(), &[]);
        if step == 138 || step == 173 {
            let mut targets = std::collections::BTreeSet::new();
            let mut strikes = 0;
            for e in stream.impact_tails() {
                let fact = &e["fact"];
                if fact["kind"] == "skillImpact" {
                    strikes += 1;
                }
                if fact["data"]["phase"] == "spear_tap_empowered:hit" {
                    assert_eq!(fact["data"]["direction"], json!({"x": 1.0, "y": 0.0}));
                    assert!(e.get("sounds").is_none());
                    targets.insert(fact["data"]["target"].as_u64().unwrap());
                }
            }
            assert_eq!(strikes, usize::from(step == 138));
            assert_eq!(targets.len(), 2);
        }
    }
}

#[test]
fn jayce_instant_hyper_charge_release_cancels_only_the_previous_windup() {
    let mut world = Workbench::new();
    world
        .deploy("training_dummy", None, Team::Red, Point::new(380., 730.))
        .unwrap();
    let jayce = world
        .deploy(
            "jayce",
            Some("jayce.hyper-charge-lightning-field"),
            Team::Blue,
            Point::new(380., 820.),
        )
        .unwrap()
        .unwrap();
    let mut stream = presentation::Stream::default();
    for tick in 0..=340 {
        if tick == 310 || tick == 340 {
            world.cast(jayce).unwrap();
        }
        world.step();
        let facts = world.facts();
        stream.advance(&world.game().view(Team::Blue).field, &facts, &[]);
    }
    let window = stream.window();
    let events = window["events"].as_array().unwrap();
    let at_release = |kind: &str, owner: &str| {
        events
            .iter()
            .filter(|e| {
                e["tick"] == 341 && e["fact"]["kind"] == kind && e["fact"]["data"][owner] == jayce
            })
            .map(|e| e["fact"]["data"]["start"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(at_release("attackReleased", "source"), [json!(341)]);
    assert_eq!(at_release("attackCancelled", "id"), [json!(340)]);
    let field = world.game().view(Team::Blue).field;
    let shot = field
        .units
        .iter()
        .find(|u| u.id == jayce)
        .unwrap()
        .attack
        .unwrap();
    assert_eq!(shot.role, Some("first_strike_attack"));
    assert_eq!(shot.hyper_charge, Some(true));
}

#[test]
fn empty_spell_casts_do_not_emit_phantom_target_effects() {
    let rules: Value =
        serde_json::from_str(include_str!("../../../../content/battle_rules.json")).unwrap();
    let mut checked = 0;
    for (key, rule) in rules.as_object().unwrap() {
        if rule["type"] != "spell" || key == "mirror" {
            continue;
        }
        for skill in [None, rule["active_skills"][0]["id"].as_str()] {
            let mut world = Workbench::new();
            // The full-length beam at x=340 intersects the enemy nexus.
            let at = Point::new(if key == "final_spark" { 20. } else { 340. }, 820.);
            world.deploy(key, skill, Team::Blue, at).unwrap();
            let mut phases = Vec::new();
            let mut casts = 0;
            for _ in 0..=170 {
                for event in world.facts() {
                    use clash_battle_core::Fact;
                    match event.fact {
                        Fact::SpellPlayed { key: card, .. } if card == key => casts += 1,
                        Fact::Damage { .. } if key == "final_spark" => {
                            panic!("empty beam hit a target")
                        }
                        Fact::SpellContact { key: contact, .. } => {
                            panic!("empty cast {key} produced {contact}")
                        }
                        Fact::ActionPhase {
                            source,
                            phase,
                            target,
                            ..
                        } if source.kind == key => {
                            assert_eq!(target, None, "empty {key} {phase}");
                            phases.push(phase);
                        }
                        _ => {}
                    }
                }
                world.step();
            }
            assert_eq!(casts, 1, "{key}");
            let count = |name: &str| phases.iter().filter(|&&p| p == name).count();
            assert_eq!(
                count("spell:hit"),
                usize::from(key == "event_horizon"),
                "{key}"
            );
            let warns = matches!(
                key.as_str(),
                "solar_flare" | "severing_bolt" | "medium_lightning"
            );
            assert_eq!(count("spell:warning"), usize::from(warns), "{key}");
            assert_eq!(
                count("spell:warning_enemy"),
                usize::from(key == "medium_lightning"),
                "{key}"
            );
            for name in [
                "spell:meteor",
                "spell:sunlight",
                "spell:execute",
                "spell:tower_disable",
            ] {
                assert_eq!(count(name), 0, "{key} {name}");
            }
            match key.as_str() {
                "lightning" => assert_eq!(count("spell:strike"), 0),
                "zap" => assert_eq!(count("spell:strike"), 1 + usize::from(skill.is_some())),
                "medium_lightning" | "stasis" | "mega_inferno_bomb" | "explosive_cask" => {
                    assert_eq!(count("spell:strike"), 1, "{key}")
                }
                "airdrop_bear" | "solar_flare" | "severing_bolt" | "heal" => {
                    assert_eq!(count("spell:impact"), 1, "{key}")
                }
                _ => {}
            }
            checked += 1;
        }
    }
    assert_eq!(checked, 38);
}

#[test]
fn powder_keg_contacts_survive_seek_only_for_active_detonation() {
    use clash_battle_core::classic::workbench::fixtures::damage_structure;
    for active in [true, false] {
        for team in TEAMS {
            let side = team.index();
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(side);
            let mut keg = 0;
            let mut victim = 0;
            let mut phases = Vec::new();
            for tick in 0..=110 {
                match tick {
                    5 => {
                        keg = world
                            .deploy(
                                "powder_keg",
                                Some("powder_keg.volatile-powder"),
                                Team::Blue,
                                Point::new(280., 800.),
                            )
                            .unwrap()
                            .unwrap();
                        world
                            .deploy(
                                "training_unit_dummy",
                                None,
                                Team::Red,
                                Point::new(400., 820.),
                            )
                            .unwrap();
                        world
                            .deploy("training_dummy", None, Team::Red, Point::new(260., 900.))
                            .unwrap();
                        victim = world
                            .deploy(
                                "training_unit_dummy",
                                None,
                                Team::Red,
                                Point::new(185., 750.),
                            )
                            .unwrap()
                            .unwrap();
                    }
                    32 => damage_structure(&mut world, keg, 40),
                    46 => damage_structure(&mut world, victim, 999800),
                    64 if active => world.cast(keg).unwrap(),
                    64 => damage_structure(&mut world, keg, 10000),
                    _ => {}
                }
                let view = world.game().view(team);
                stream.advance(&view.field, &world.facts(), &[]);
                if matches!(tick, 5 | 32 | 64) {
                    let window = stream.window();
                    for event in window["events"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|e| e["tick"] == tick)
                    {
                        for sound in event["sounds"].as_array().into_iter().flatten() {
                            if sound["kind"] == "powder_keg" && sound["phase"] != "active:cast" {
                                phases.push((tick, sound["phase"].as_str().unwrap().to_owned()));
                            }
                        }
                    }
                }
                let path = view.field.effect_paths.iter().find(|p| p.owner == keg);
                assert_eq!(
                    path.map(|p| (p.start, p.end)),
                    (64..=104).contains(&tick).then_some((64, 104))
                );
                let hits: Vec<_> = stream
                    .impact_tails()
                    .filter(|e| e["fact"]["data"]["key"] == "powder_keg")
                    .collect();
                let expected = if active && (64..84).contains(&tick) {
                    3
                } else {
                    0
                };
                assert_eq!(hits.len(), expected, "tick {tick} team {side}");
                assert!(hits.iter().all(|e| e.get("sounds").is_none()));
                world.step();
            }
            assert_eq!(
                phases,
                [
                    (5, "spawn"),
                    (32, "hurt"),
                    (64, "death"),
                    (64, "bounty:gain")
                ]
                .map(|(t, p)| (t, p.to_owned()))
            );
        }
    }
}

#[test]
fn queen_swipes_restore_only_actual_contacts_with_their_release_roles() {
    for team in TEAMS {
        for mode in ["reksai", "enraged_reksai", "nest_reksai"] {
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(team.index());
            let mut owner = 0;
            let mut swipes = Vec::new();
            let mut ordinary = 0;
            for tick in 0..=180 {
                if tick == 5 {
                    let card = if mode == "reksai" {
                        "reksai"
                    } else {
                        "queen_nest"
                    };
                    let skill = format!("{card}.queen-s-wrath");
                    owner = world
                        .deploy(card, Some(&skill), Team::Blue, Point::new(300., 820.))
                        .unwrap()
                        .unwrap();
                    for x in [300., 340.] {
                        world
                            .deploy("training_unit_dummy", None, Team::Red, Point::new(x, 740.))
                            .unwrap();
                    }
                }
                match (tick, mode) {
                    (36, "enraged_reksai") | (92, "reksai") => world.cast(owner).unwrap(),
                    (36, "nest_reksai") => world.kill(owner).unwrap(),
                    _ => {}
                }
                let field = world.game().view(team).field;
                let facts = world.facts();
                stream.advance(&field, &facts, &[]);
                assert!(!stream.impact_tails().any(|e| {
                    e["fact"]["kind"] == "cast"
                        && e["fact"]["data"]["skill"] == "reksai.queen-s-wrath"
                }));
                for event in &facts {
                    let clash_battle_core::Fact::AttackReleased { source, target, .. } = event.fact
                    else {
                        continue;
                    };
                    if !field.units.iter().any(|u| u.id == source && u.kind == mode) {
                        continue;
                    }
                    let mut count = 0;
                    for e in stream
                        .impact_tails()
                        .filter(|e| e["tick"] == tick && e["fact"]["kind"] == "damage")
                    {
                        let data = &e["fact"]["data"];
                        assert!(e.get("sounds").is_none());
                        assert_eq!(data["source_kind"], mode);
                        assert_eq!(data["source"], source);
                        assert_eq!(data["secondary"] == true, data["target"] != target);
                        assert!(data["position"].is_object() && data["direction"].is_object());
                        count += 1;
                    }
                    if count == 0 {
                        ordinary += 1;
                    } else {
                        assert_eq!(count, 2);
                        swipes.push(tick);
                    }
                }
                world.step();
            }
            match mode {
                "reksai" => assert_eq!(swipes, [97, 121, 145]),
                "enraged_reksai" => assert_eq!(swipes, [41, 65, 89, 113, 137, 161]),
                _ => assert!(swipes.is_empty()),
            }
            assert_eq!(ordinary > 0, mode != "enraged_reksai");
        }
    }
}

#[test]
fn burrow_impacts_and_nest_activation_use_the_original_emitter_on_both_seats() {
    for team in TEAMS {
        for mode in ["empty", "crowd", "structure", "nest"] {
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(team.index());
            let mut phases = Vec::new();
            let mut owner = 0;
            let at = Point::new(300., 820.);
            let impact = 5 + 16; // 255.75 units on a direct approach at 16 units per step.
            let last_tick = if mode == "nest" { 36 } else { impact + 61 };
            for tick in 0..=last_tick {
                if tick == 5 {
                    let (card, skill) = if mode == "nest" {
                        ("queen_nest", "queen_nest.queen-s-wrath")
                    } else {
                        ("reksai", "reksai.queen-s-wrath")
                    };
                    owner = world
                        .deploy(card, Some(skill), Team::Blue, at)
                        .unwrap()
                        .unwrap();
                    if mode == "crowd" {
                        for x in [300., 340.] {
                            world
                                .deploy("training_unit_dummy", None, Team::Red, Point::new(x, 740.))
                                .unwrap();
                        }
                    } else if mode == "structure" {
                        world
                            .deploy("training_dummy", None, Team::Red, Point::new(300., 740.))
                            .unwrap();
                    }
                }
                if tick == 36 && mode == "nest" {
                    world.cast(owner).unwrap();
                }
                let view = world.game().view(team);
                stream.advance(&view.field, &world.facts(), &[]);
                let window = stream.window();
                for event in window["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| e["tick"] == tick)
                {
                    for sound in event["sounds"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|s| s["owner"] == owner && owner != 0)
                        .filter(|_| mode == "nest" || tick < impact + 20)
                    {
                        assert_ne!(sound["form"], true);
                        assert_eq!(sound["position"], serde_json::json!(at));
                        phases.push((tick, sound["phase"].as_str().unwrap().to_string()));
                    }
                }
                if mode != "nest"
                    && [impact - 1, impact, impact + 21, impact + 60, impact + 61].contains(&tick)
                {
                    let frame = field_frame(world.game(), &view, team.index(), true, &stream);
                    let paths = frame["effectPaths"].as_array().unwrap();
                    let path = paths.iter().find(|p| p["kind"] == "reksai");
                    assert_eq!(path.is_some(), tick <= impact + 60);
                    if let Some(p) = path {
                        assert_eq!(p["impact"], impact);
                        assert_eq!(p["burrowHit"] == true, mode != "empty" && tick >= impact);
                    }
                    let tails: Vec<_> = stream
                        .impact_tails()
                        .filter(|e| e["fact"]["data"]["phase"] == "deploy:hit")
                        .collect();
                    let targets = match (mode, tick == impact) {
                        ("crowd", true) => 2,
                        ("structure", true) => 1,
                        _ => 0,
                    };
                    assert_eq!(tails.len(), targets);
                    for tail in tails {
                        assert!(tail["fact"]["data"]["target"].is_number());
                        assert!(tail.get("sounds").is_none());
                    }
                }
                world.step();
            }
            let expected = match mode {
                "nest" => vec![(5, "spawn"), (36, "active:cast")],
                "crowd" | "structure" => vec![(impact, "deploy:hit")],
                _ => vec![(impact, "spawn")],
            };
            assert_eq!(
                phases,
                expected
                    .into_iter()
                    .map(|(t, p)| (t, p.to_string()))
                    .collect::<Vec<_>>(),
                "{mode}"
            );
        }
    }
}

#[test]
fn changing_effigy_during_recovery_keeps_the_channel_exit_in_both_baselines() {
    for side in TEAMS {
        let mut world = Workbench::new();
        let mut stream = presentation::Stream::for_team(side.index());
        let id = world
            .deploy(
                "scarecrow",
                Some("scarecrow.dread-effigy"),
                Team::Blue,
                Point::new(300., 820.),
            )
            .unwrap()
            .unwrap();
        world
            .deploy(
                "training_unit_dummy",
                None,
                Team::Red,
                Point::new(420., 820.),
            )
            .unwrap();
        for tick in 0..=90 {
            if tick == 89 {
                world.cast(id).unwrap();
            }
            let view = world.game().view(side);
            stream.advance(&view.field, &world.facts(), &[]);
            world.step();
        }
        let baseline = stream.lab_window();
        let keys = baseline["motion"][id.to_string()]["keys"]
            .as_array()
            .unwrap();
        assert!(keys.iter().any(|k| k[1]["activity"] == "Channeling"));
        assert!(keys.iter().any(|k| k[1]["activity"] == "Recover"));
        assert_eq!(keys.last().unwrap()[1]["activity"], "Transforming");
    }
}

#[test]
fn void_spawn_spits_at_the_source_and_lands_once_per_surviving_body() {
    for side in TEAMS {
        for (kind, count, killed) in [
            ("void_spawn_single", 1, false),
            ("void_spawn_single", 1, true),
            ("void_spawn", 2, false),
            ("void_gate", 3, false),
        ] {
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(side.index());
            let origin = Point::new(300., 820.);
            let owner = world
                .deploy(
                    kind,
                    (kind == "void_gate").then_some("void_gate.void-burst"),
                    Team::Blue,
                    origin,
                )
                .unwrap()
                .unwrap();
            let born = if kind == "void_gate" { 34 } else { 0 };
            let mut starts = vec![];
            let mut lands = vec![];
            for tick in 0..=born + 24 {
                if kind == "void_gate" && tick == born + 3 {
                    world.cast(owner).unwrap();
                }
                if killed && tick == 12 {
                    world.kill(owner).unwrap();
                }
                let field = world.game().view(side).field;
                stream.advance(&field, &world.facts(), &[]);
                let window = stream.window();
                for s in window["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| e["tick"] == tick)
                    .flat_map(|e| e["sounds"].as_array().into_iter().flatten())
                    .filter(|s| {
                        matches!(s["kind"].as_str(), Some("void_spawn" | "void_spawn_single"))
                    })
                {
                    let id = s["owner"].as_u64().unwrap();
                    if s["phase"] == "death" {
                        continue;
                    }
                    let unit = field.units.iter().find(|u| u.id == id).unwrap();
                    if s["phase"] == "spawn" {
                        assert_eq!(tick, unit.deploy_start);
                        let point = if kind == "void_gate" {
                            origin
                        } else {
                            unit.position
                        };
                        assert_eq!(s["position"], json!(point));
                        starts.push(id);
                    } else {
                        assert_eq!(s["phase"], "deploy:land");
                        assert_eq!(s["timed"], true);
                        assert_eq!(tick, unit.deploy_start + 14); // ceil(23 / 34 * 20)
                        assert_eq!(s["position"], json!(unit.visual.void_birth_origin.unwrap()));
                        lands.push(id);
                    }
                }
                world.step();
            }
            assert_eq!(starts.len(), count, "{kind}");
            if killed {
                assert!(lands.is_empty());
            } else {
                assert_eq!(starts, lands, "{kind}");
            }
        }
    }
}

#[test]
fn sacrifice_keeps_one_spin_and_one_landing_even_if_the_receiver_disappears() {
    for side in TEAMS {
        for mode in ["hit", "miss", "stasis", "killed"] {
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(side.index());
            let id = world
                .deploy(
                    "void_spawn_single",
                    Some("虚空强化"),
                    Team::Blue,
                    Point::new(300., 820.),
                )
                .unwrap()
                .unwrap();
            let target = world
                .deploy("training_dummy", None, Team::Red, Point::new(100., 820.))
                .unwrap()
                .unwrap();
            let mut phases = vec![];
            let mut impact = None;
            for tick in 0..=115 {
                match (mode, tick) {
                    ("killed", 35) => world.kill(id).unwrap(),
                    ("miss", 57) => world.kill(target).unwrap(),
                    ("stasis", 57) => world
                        .control(target, clash_battle_core::Control::Stasis)
                        .unwrap(),
                    (_, 24) => world.cast(id).unwrap(),
                    _ => {}
                }
                let view = world.game().view(side);
                stream.advance(&view.field, &world.facts(), &[]);
                let window = stream.window();
                for event in window["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| e["tick"] == tick)
                {
                    for s in event["sounds"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|s| s["owner"] == id)
                    {
                        let phase = s["phase"].as_str().unwrap();
                        if phase == "death" || phase.starts_with("sacrifice:") {
                            phases.push((tick, phase.to_owned()));
                        }
                        if phase == "sacrifice:impact" {
                            impact = Some(tick);
                            assert_eq!(s["position"], json!({"x":118.0,"y":820.0}));
                            let d = &event["fact"]["data"];
                            assert_eq!(
                                d["target"],
                                if mode == "hit" {
                                    json!(target)
                                } else {
                                    json!(null)
                                }
                            );
                            assert_eq!(d["radius"], 18.75);
                            assert_eq!(d["direction"], json!({"x":-1.0,"y":0.0}));
                        }
                    }
                }
                if let Some(start) = impact {
                    if [start + 5, start + 44].contains(&tick) {
                        let baseline = stream.lab_window();
                        let bursts: Vec<_> = baseline["contactTails"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter(|e| e["fact"]["data"]["phase"] == "sacrifice:impact")
                            .collect();
                        assert_eq!(bursts.len(), usize::from(tick < start + 44));
                        assert!(bursts
                            .iter()
                            .all(|e| e.get("sounds").is_none() && e["tick"] == start));
                    }
                }
                world.step();
            }
            if mode == "killed" {
                assert_eq!(phases, [(35, "death".to_owned())]);
            } else {
                assert_eq!(phases.len(), 2, "{mode} {phases:?}");
                assert_eq!(phases[0].1, "sacrifice:start");
                assert_eq!(phases[1], (phases[0].0 + 16, "sacrifice:impact".to_owned()));
            }
        }
    }
}
