use super::*;
use clash_battle_core::{Arena, Battle, Control, Point, Team, UnitDef};

#[test]
fn only_a_visible_kayn_cast_can_supply_the_crystal_icon_on_a_seek() {
    use clash_battle_core::classic::workbench::Workbench;
    let skill = "kayn.reaping-slash";
    for kind in ["kayn", "kayn_assassin", "kayn_slayer"] {
        let mut world = Workbench::new();
        let caster = world
            .deploy(kind, Some(skill), Team::Red, Point::new(380., 420.))
            .unwrap()
            .unwrap();
        let mut streams = [Stream::for_team(0), Stream::for_team(1)];
        for tick in 0..=49 {
            if tick == 25 {
                world.cast(caster).unwrap();
            }
            if tick == 27 {
                world.kill(caster).unwrap();
            }
            let facts = world.facts();
            for (viewer, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
                let mut field = world.game().view(viewer).field;
                if viewer == Team::Blue {
                    field.units.retain(|u| u.id != caster);
                }
                stream.advance(&field, &facts, &[]);
                let badge = (25..49).contains(&tick);
                assert_eq!(
                    stream.skill_uses,
                    if badge { vec![(25, 1, skill)] } else { vec![] }
                );
                let baseline = json!(stream.history().since(None));
                let casts: Vec<_> = baseline["contactTails"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|e| e["fact"]["kind"] == "cast")
                    .collect();
                assert_eq!(casts.len(), usize::from(badge && viewer == Team::Red));
                if let Some(e) = casts.first() {
                    assert_eq!(e["fact"]["data"]["source_kind"], kind);
                    assert_eq!(e["fact"]["data"]["sourceTeam"], 1);
                    assert!(e.get("sounds").is_none());
                }
            }
            world.step();
        }
    }
}

#[test]
fn effigy_preserves_each_live_drain_path_and_only_the_first_transformation_pose() {
    let mut battle = Battle::new(Arena::classic()).unwrap();
    let id = battle
        .spawn(Team::Blue, Point::new(220., 820.), UnitDef::melee())
        .unwrap();
    let target = battle
        .spawn(Team::Red, Point::new(220., 700.), UnitDef::melee())
        .unwrap();
    let mut field = battle.snapshot();
    field.units.retain(|u| u.id == id || u.id == target);
    let mut stream = Stream::default();
    for tick in 1..=45 {
        field.tick = tick;
        for u in &mut field.units {
            if u.id == id {
                u.kind = "scarecrow";
                u.visual.drain_targets = vec![target];
            } else {
                u.position.x += 1.;
            }
        }
        stream.advance(&field, &[], &[]);
    }
    let owner = id.to_string();
    let receiver = target.to_string();
    let motion = &stream.lab_window()["motion"];
    let path = &motion[&receiver]["drain"];
    assert_eq!(path.as_array().unwrap().len(), 41);
    assert_eq!(path[0][0], 5);
    assert_eq!(path[40][0], 45);
    assert!(motion[&owner]["drain"].is_null());
    let source = &motion[&owner]["drainSource"];
    assert_eq!(source.as_array().unwrap().len(), 41);
    assert_eq!(source[0][0], 5);
    assert_eq!(source[40][0], 45);
    assert!(motion[&receiver]["drainSource"].is_null());
    assert!(motion[&owner]["awaken"].is_null());
    for tick in [46, 47, 52, 79] {
        field.tick = tick;
        let u = field.units.iter_mut().find(|u| u.id == id).unwrap();
        u.kind = "fiddlesticks";
        u.form_changed = true;
        u.visual.drain_targets.clear();
        u.visual.form_start = (tick < 51).then_some(45);
        u.position.x = tick as f64 + 200.;
        stream.advance(&field, &[], &[]);
        let motion = &stream.lab_window()["motion"];
        assert!(motion[&receiver]["drain"].is_null());
        assert!(motion[&owner]["drainSource"].is_null());
        let origin = &motion[&owner]["awaken"];
        if tick == 79 {
            assert!(origin.is_null());
        } else {
            assert_eq!(origin[0], 46);
            assert_eq!(origin[1]["x"], 246.);
        }
    }
}

#[test]
fn effigy_scrape_restores_one_second_of_visible_running_only() {
    use clash_battle_core::Activity;
    let mut battle = Battle::new(Arena::classic()).unwrap();
    let id = battle
        .spawn(Team::Blue, Point::new(220., 820.), UnitDef::melee())
        .unwrap();
    let mut field = battle.snapshot();
    field.units.retain(|u| u.id == id);
    let mut stream = Stream::default();
    let key = id.to_string();
    for t in 1..=45 {
        field.tick = t;
        let u = &mut field.units[0];
        u.kind = if t == 1 { "scarecrow" } else { "fiddlesticks" };
        u.activity = Activity::March;
        u.position.x += 1.;
        stream.advance(&field, &[], &[]);
        if t == 1 {
            assert!(stream.lab_window()["motion"][&key]["scrape"].is_null());
        }
    }
    field.units[0].facing = Point::new(1., 0.);
    stream.advance(&field, &[], &[]);
    let history = stream.history();
    assert!(json!(history.since(Some(history.cursor)))["motion"].is_null());
    let baseline = json!(history.since(None));
    let path = &baseline["motion"][&key]["scrape"];
    assert_eq!(path.as_array().unwrap().len(), 21);
    assert_eq!(path[0][0], 25);
    assert_eq!(path[20][2], json!(field.units[0].facing));
    assert_eq!(stream.lab_window()["motion"][&key]["scrape"], *path);
    field.tick += 1;
    field.units[0].controls.push(Control::Stun);
    stream.advance(&field, &[], &[]);
    assert!(stream.lab_window()["motion"][&key]["scrape"].is_null());
    field.tick += 1;
    field.units[0].controls.clear();
    stream.advance(&field, &[], &[]);
    assert_eq!(
        stream.lab_window()["motion"][&key]["scrape"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    field.tick += 1;
    field.units.clear();
    stream.advance(&field, &[], &[]);
    assert!(stream.lab_window()["motion"][&key].is_null());
}

#[test]
fn slow_tracks_only_restore_visible_steps_and_never_join_two_walks() {
    let mut battle = Battle::new(Arena::classic()).unwrap();
    let id = battle
        .spawn(Team::Blue, Point::new(220., 820.), UnitDef::melee())
        .unwrap();
    let mut field = battle.snapshot();
    field.units.retain(|u| u.id == id);
    let mut stream = Stream::default();
    for t in 1..=72 {
        field.tick = t;
        let u = &mut field.units[0];
        u.visual.walked = Some(t != 64);
        u.visual.move_slow = true;
        u.movement_rate = 700;
        u.position.x += 1.;
        let blink = Event {
            tick: t,
            sequence: 1,
            fact: Fact::Blinked(id, u.position),
        };
        let events = [blink];
        stream.advance(&field, if t == 68 { &events } else { &[] }, &[]);
        if t == 70 {
            stream.advance(&field, &[], &[]);
        }
    }
    let history = stream.history();
    let baseline = json!(history.since(None));
    assert!(json!(history.since(Some(history.cursor)))["slowStrips"].is_null());
    let strips = baseline["slowStrips"].as_array().unwrap();
    assert_eq!(strips.len(), 3);
    for (s, (start, first, count)) in strips.iter().zip([(1, 15, 49), (65, 65, 3), (68, 68, 5)]) {
        assert_eq!(s["id"], id);
        assert_eq!(s["start"], start);
        assert_eq!(s["first"], first);
        assert_eq!(s["distance"], f64::from(first - start));
        assert_eq!(s["points"].as_array().unwrap().len(), count);
    }
    field.units.clear();
    field.tick = 73;
    stream.advance(&field, &[], &[]);
    assert_eq!(
        stream.lab_window()["slowStrips"][2]["points"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    field.tick = 72 + 48;
    stream.advance(&field, &[], &[]);
    assert!(stream.lab_window()["slowStrips"].is_null());
}

#[test]
fn each_socket_recovers_only_undelivered_events_and_overflow_resets() {
    let battle = Battle::new(Arena::classic()).unwrap();
    let mut field = battle.snapshot();
    let mut stream = Stream::default();
    let mut slow = None;
    for tick in 0..36 {
        field.tick = tick;
        stream.advance(
            &field,
            &[Event {
                tick,
                sequence: tick,
                fact: Fact::FirstWave,
            }],
            &[],
        );
        let history = stream.history();
        let cursor = history.cursor;
        if tick == 0 {
            let first = json!(history.since(None));
            assert_eq!(first["baseline"], true);
            assert_eq!(first["events"], json!([]));
            slow = Some(cursor);
        } else {
            assert_eq!(
                json!(history.since(Some(cursor - 1)))["events"][0]["seq"],
                cursor
            );
            assert_eq!(json!(history.since(Some(cursor)))["events"], json!([]));
        }
        if tick == 8 {
            let skipped = json!(history.since(slow));
            assert_eq!(skipped["after"], 1);
            assert_eq!(
                skipped["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|e| e["seq"].as_u64().unwrap())
                    .collect::<Vec<_>>(),
                (2..=9).collect::<Vec<_>>()
            );
        }
        if tick == 35 {
            let expired = json!(history.since(slow));
            assert_eq!(expired["baseline"], true);
            assert_eq!(expired["after"], cursor);
            assert_eq!(expired["events"], json!([]));
        }
    }
}
#[test]
fn wallop_snapshot_restores_only_unexpired_visuals_after_a_seek() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let victims = [740., 820.].map(|y| {
        world
            .deploy("training_unit_dummy", None, Team::Red, Point::new(380., y))
            .unwrap()
            .unwrap()
    });
    let caster = world
        .deploy(
            "gnar",
            Some("gnar.rage-burst"),
            Team::Blue,
            Point::new(380., 900.),
        )
        .unwrap()
        .unwrap();
    let mut frames = Vec::new();
    for tick in 0..=117 {
        if tick == 25 {
            world.cast(caster).unwrap();
        }
        frames.push((world.game().view(Team::Blue).field, world.facts()));
        world.step();
    }
    // Like replay seeking, reconstruct a fresh stream up to each requested tick.
    for (seek, count) in [(117, 0), (116, 1), (77, 1), (76, 3), (39, 3), (36, 0)] {
        let mut stream = Stream::default();
        for (field, facts) in &frames[..=seek] {
            stream.advance(field, facts, &[]);
        }
        let tails: Vec<_> = stream.impact_tails().collect();
        assert_eq!(tails.len(), count, "tick {seek}");
        assert!(tails
            .iter()
            .all(|v| v["tick"] == 37 && v.get("sounds").is_none()));
        if count > 0 {
            assert_eq!(tails[0]["fact"]["kind"], "skillImpact");
        }
        if count > 1 {
            for (tail, target) in tails[1..].iter().zip(victims) {
                assert_eq!(tail["fact"]["data"]["key"], "gnar_wallop_hit");
                assert_eq!(tail["fact"]["data"]["target"], target);
            }
        }
    }
}

#[test]
fn predeployment_arrival_plays_once_on_the_landing_tick() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let mut stream = Stream::default();
    let id = world
        .deploy("pantheon", None, Team::Blue, Point::new(365., 825.))
        .unwrap()
        .unwrap();
    let field = world.game().view(Team::Blue).field;
    let landing = field
        .units
        .iter()
        .find(|u| u.id == id)
        .unwrap()
        .deploy_start;
    assert!(landing > 0);
    let mut heard = Vec::new();
    for _ in 0..=landing + 2 {
        let facts = world.facts();
        let field = world.game().view(Team::Blue).field;
        let cursor = stream.cursor;
        stream.advance(&field, &facts, &[]);
        for (_, _, event) in stream.events.iter().rev().take_while(|e| e.1 > cursor) {
            if event["sounds"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|s| s["owner"] == id && s["phase"] == "spawn")
            {
                heard.push(field.tick);
            }
        }
        world.step();
    }
    assert_eq!(heard, [landing]);
}

#[test]
fn stellar_execute_and_inferno_hit_keep_the_victims_plane_after_death() {
    for (def, air) in [(UnitDef::phoenix(), true), (UnitDef::melee(), false)] {
        let mut battle = Battle::new(Arena::classic()).unwrap();
        let position = Point::new(200., 820.);
        let id = battle.spawn(Team::Blue, position, def).unwrap();
        let mut field = battle.snapshot();
        let mut stream = Stream::default();
        stream.advance(&field, &[], &[]);
        field.units.retain(|u| u.id != id);
        field.tick += 1;
        let execute = Fact::ActionPhase {
            source: clash_battle_core::ActionOrigin {
                spell: true,
                owner: 50,
                kind: "stellar_convergence",
                team: Team::Red,
                form: false,
                action: "spell",
            },
            phase: "spell:execute",
            position,
            target: Some(id),
        };
        let events = [
            Event {
                tick: field.tick,
                sequence: 1,
                fact: execute,
            },
            Event {
                tick: field.tick,
                sequence: 2,
                fact: Fact::SpellContact {
                    key: "mega_inferno_bomb",
                    direction: Some(Point::new(1., 0.)),
                    radius: Some(160.),
                    target: id,
                    position,
                },
            },
            Event {
                tick: field.tick,
                sequence: 3,
                fact: Fact::Died(id),
            },
        ];
        stream.advance(&field, &events, &[]);
        assert_eq!(stream.impact_tails().count(), 2);
        for (event, tail) in stream.events.iter().zip(stream.impact_tails()) {
            assert_eq!(event.2["fact"]["data"]["targetAir"], air);
            assert_eq!(tail["fact"]["data"]["targetAir"], air);
            if tail["fact"]["kind"] == "spellContact" {
                assert_eq!(tail["fact"]["data"]["direction"], json!({"x": 1., "y": 0.}));
            }
        }
    }
}

#[test]
fn a_visible_action_phase_survives_without_a_sound_binding() {
    let battle = Battle::new(Arena::classic()).unwrap();
    let source = clash_battle_core::ActionOrigin {
        spell: true,
        owner: 50,
        kind: "silent_spell",
        team: Team::Blue,
        form: false,
        action: "cast",
    };
    let event = Event {
        tick: 0,
        sequence: 1,
        fact: Fact::ActionPhase {
            source,
            phase: "@impact",
            position: Point::default(),
            target: None,
        },
    };
    let mut stream = Stream::for_team(0);
    stream.advance(&battle.snapshot_for(Team::Blue), &[event], &[]);
    let item = &stream.events.back().unwrap().2;
    assert_eq!(item["fact"]["data"]["phase"], "cast:impact");
    assert!(item.get("sounds").is_none());
}

#[test]
fn lightning_warning_enters_only_its_intended_seats_window() {
    let battle = Battle::new(Arena::classic()).unwrap();
    let source = clash_battle_core::ActionOrigin {
        spell: true,
        owner: 50,
        kind: "medium_lightning",
        team: Team::Red,
        form: false,
        action: "spell",
    };
    let phases = [
        "spell:cast",
        "spell:warning",
        "spell:warning_enemy",
        "spell:strike",
    ];
    let facts: Vec<_> = phases
        .iter()
        .enumerate()
        .map(|(i, phase)| Event {
            tick: 0,
            sequence: i as u64,
            fact: Fact::ActionPhase {
                source,
                phase,
                position: Point::default(),
                target: None,
            },
        })
        .collect();
    for team in [Team::Blue, Team::Red] {
        let mut stream = Stream::for_team(team.index());
        stream.advance(&battle.snapshot_for(team), &facts, &[]);
        let received: Vec<_> = stream
            .events
            .iter()
            .filter_map(|(_, _, e)| e["sounds"].get(0)?.get("phase")?.as_str())
            .collect();
        let expected = if team == Team::Blue {
            vec![phases[2], phases[3]]
        } else {
            vec![phases[0], phases[1], phases[3]]
        };
        assert_eq!(received, expected);
    }
}
#[test]
fn skill_notices_are_public_once_per_successful_activation_and_expire_on_time() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let skill = "melee_minion_squad.hand-of-baron";
    let caster = world
        .deploy(
            "melee_minion_squad",
            Some(skill),
            Team::Red,
            Point::new(380., 420.),
        )
        .unwrap()
        .unwrap();
    assert!(world.cast(caster).is_err());
    world
        .deploy("zap", None, Team::Blue, Point::new(380., 820.))
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    for tick in 0..=49 {
        if tick == 25 {
            world.cast(caster).unwrap();
            world
                .deploy(
                    "zap",
                    Some("zap.multi-zap"),
                    Team::Blue,
                    Point::new(380., 820.),
                )
                .unwrap();
        }
        let facts = world.facts();
        for (viewer, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
            let mut field = world.game().view(viewer).field;
            if viewer == Team::Blue {
                field.units.retain(|unit| unit.id != caster);
            }
            stream.advance(&field, &facts, &[]);
            if (25..49).contains(&tick) {
                assert_eq!(
                    stream.skill_uses,
                    [(25, 1, skill), (25, 0, "zap.multi-zap")]
                );
            } else {
                assert!(stream.skill_uses.is_empty());
            }
            if viewer == Team::Blue {
                assert!(stream
                    .events
                    .iter()
                    .all(|(_, _, e)| e["fact"]["kind"] != "cast"));
            }
        }
        world.step();
    }
}

#[test]
fn invisible_source_leaves_no_trace_in_the_other_seats_cursor() {
    let mut b = Battle::new(Arena::classic()).unwrap();
    let source = b
        .spawn(Team::Blue, Point::new(200., 820.), UnitDef::melee())
        .unwrap();
    let mut seat = Stream::default();
    let mut field = b.snapshot_for(Team::Red);
    field.units.retain(|u| u.id != source);
    seat.advance(
        &field,
        &[Event {
            tick: 0,
            sequence: 701,
            fact: Fact::Controlled(source, Control::Freeze),
        }],
        &[],
    );
    assert_eq!(seat.window(), json!({"after":0,"cursor":0,"events":[]}));
}

#[test]
fn standard_aura_loops_once_per_ready_flag_on_both_seats() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let mut flags = Vec::new();
    for x in [300., 420.] {
        let pos = Point::new(x, 860.);
        let id = world
            .deploy("demacian_standard", None, Team::Blue, pos)
            .unwrap()
            .unwrap();
        flags.push((id, pos));
    }
    let first = flags[0].0;
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    for tick in 0..=105 {
        if tick > 0 {
            world.step();
        }
        match tick {
            24 => {
                world
                    .deploy(
                        "training_unit_dummy",
                        None,
                        Team::Blue,
                        Point::new(380., 760.),
                    )
                    .unwrap();
            }
            30 => world.control(first, Control::Freeze).unwrap(),
            55 => world.control(first, Control::Stasis).unwrap(),
            85 => world.kill(first).unwrap(),
            100 => world.kill(flags[1].0).unwrap(),
            _ => (),
        }
        let events = world.facts();
        for (side, stream) in streams.iter_mut().enumerate() {
            let field = world.game().view([Team::Blue, Team::Red][side]).field;
            stream.advance(&field, &events, &[]);
            let aura = |s: &Stream| {
                s.layers()
                    .into_iter()
                    .filter(|l| l["phase"] == "haste_aura:sustain")
                    .collect::<Vec<_>>()
            };
            let layers = aura(stream);
            let expected: Vec<_> = flags
                .iter()
                .filter(|(id, _)| {
                    tick >= 20
                        && if *id == first {
                            tick < 85 && !(55..76).contains(&tick)
                        } else {
                            tick < 100
                        }
                })
                .collect();
            assert_eq!(layers.len(), expected.len(), "seat {side} tick {tick}");
            for (id, pos) in expected {
                let layer = layers.iter().find(|l| l["owner"] == *id).unwrap();
                assert_eq!(layer["key"], 20);
                assert_eq!(layer["loop"], true);
                assert_eq!(layer["position"], json!({"x":pos.x, "y":pos.y}));
            }
            if tick == 80 {
                let mut restored = Stream::for_team(side);
                restored.advance(&field, &[], &[]);
                assert_eq!(aura(&restored), layers);
            }
        }
    }
}

#[test]
fn ward_payment_is_a_live_sound_with_a_separate_seekable_coin() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let id = world
        .deploy("gold_ward", None, Team::Red, Point::new(380., 440.))
        .unwrap()
        .unwrap();
    let mut streams = [Stream::for_team(0), Stream::for_team(1)];
    let mut payments = Vec::new();
    for t in 0..=180 {
        if t > 0 {
            world.step();
        }
        if t == 150 {
            world.kill(id).unwrap();
        }
        let events = world.facts();
        for (side, stream) in streams.iter_mut().enumerate() {
            let field = world.game().view([Team::Blue, Team::Red][side]).field;
            stream.advance(&field, &events, &[]);
            for (_, _, event) in stream
                .events
                .iter()
                .filter(|(_, _, e)| e["tick"] == t && e["fact"]["kind"] == "goldReward")
            {
                let sounds = event["sounds"].as_array().unwrap();
                assert_eq!(sounds.len(), 1);
                assert_eq!(sounds[0]["owner"], id);
                assert_eq!(sounds[0]["phase"], "bounty:gain");
                assert_eq!(sounds[0]["team"], 1);
                payments.push((side, t, event["fact"]["data"]["amount"].as_u64().unwrap()));
            }
            let coins = stream
                .impact_tails()
                .filter(|e| e["fact"]["kind"] == "goldReward")
                .collect::<Vec<_>>();
            assert_eq!(
                coins.len(),
                usize::from((120..144).contains(&t) || (150..174).contains(&t)),
                "step {t}"
            );
            assert!(coins.iter().all(|e| e.get("sounds").is_none()));
        }
    }
    assert_eq!(
        payments,
        [(0, 120, 1), (1, 120, 1), (0, 150, 2), (1, 150, 2)]
    );
}

#[test]
fn resistance_events_follow_target_visibility_and_use_the_delivery_cursor() {
    use clash_battle_core::Resistance;
    let mut world = Battle::new(Arena::classic()).unwrap();
    let id = world
        .spawn(Team::Blue, Point::new(380., 900.), UnitDef::melee())
        .unwrap();
    let mut stream = Stream::default();
    let field = world.snapshot();
    stream.advance(&field, &[], &[]);
    let before = stream.history().cursor;
    let resisted = |target, sequence| Event {
        tick: field.tick,
        sequence,
        fact: Fact::Resisted {
            target,
            resistance: Resistance::Unstoppable,
        },
    };
    stream.advance(&field, &[resisted(id, 1), resisted(id + 1, 2)], &[]);
    let history = stream.history();
    let events = json!(history.since(Some(before)));
    assert_eq!(events["events"].as_array().unwrap().len(), 1);
    assert_eq!(
        events["events"][0]["fact"],
        json!({"kind":"resisted","data":{"target":id,"resistance":"unstoppable"}})
    );
    // A seek can reconstruct the text from the snapshot without delivering the cue twice.
    let mut sample = field.clone();
    for offset in [0, 15, 16] {
        sample.tick = field.tick + offset;
        stream.advance(&sample, &[], &[]);
        let visible: Vec<_> = stream.impact_tails().collect();
        assert_eq!(visible.len(), usize::from(offset < 16));
        if let Some(tail) = visible.first() {
            assert_eq!(tail["fact"], events["events"][0]["fact"]);
            assert_eq!(tail["tick"], field.tick);
        }
    }
    assert_eq!(stream.history().cursor, history.cursor);
    assert_eq!(
        json!(history.since(Some(history.cursor)))["events"],
        json!([])
    );
}

#[test]
fn a_release_without_a_remaining_reference_is_visible_only_with_its_source() {
    let mut world = Battle::new(Arena::classic()).unwrap();
    let source = world
        .spawn(Team::Blue, Point::new(380., 900.), UnitDef::melee())
        .unwrap();
    let field = world.snapshot();
    let mut stream = Stream::default();
    let events = [
        Fact::AttackReleased {
            skill: None,
            attack: Default::default(),
            missed: true,
            source,
            target: 0,
            start: 0,
        },
        Fact::Missed { source, target: 0 },
        Fact::AttackReleased {
            skill: None,
            attack: Default::default(),
            missed: true,
            source: 9999,
            target: 0,
            start: 0,
        },
        Fact::Missed {
            source: 9999,
            target: 0,
        },
        Fact::AttackReleased {
            skill: None,
            attack: Default::default(),
            missed: true,
            source,
            target: 9999,
            start: 0,
        },
    ]
    .into_iter()
    .enumerate()
    .map(|(n, fact)| Event {
        tick: field.tick,
        sequence: n as u64 + 1,
        fact,
    })
    .collect::<Vec<_>>();
    stream.advance(&field, &events, &[]);
    let history = stream.history();
    let encoded = json!(history.since(Some(0)));
    assert_eq!(history.cursor, 2);
    assert_eq!(encoded["events"][0]["fact"]["kind"], "attackReleased");
    assert_eq!(encoded["events"][1]["fact"]["kind"], "missed");
}

#[test]
fn blind_miss_keeps_the_attacker_and_expires_without_incrementing_the_cursor() {
    let mut world = Battle::new(Arena::classic()).unwrap();
    let source = world
        .spawn(Team::Blue, Point::new(380., 900.), UnitDef::melee())
        .unwrap();
    let target = world
        .spawn(Team::Red, Point::new(380., 780.), UnitDef::melee())
        .unwrap();
    let mut field = world.snapshot();
    let mut stream = Stream::default();
    let miss = |source, target, sequence| Event {
        tick: field.tick,
        sequence,
        fact: Fact::Missed { source, target },
    };
    // Preserve the existing seat filter on both participants.
    stream.advance(
        &field,
        &[
            miss(source, target, 1),
            miss(source, 9999, 2),
            miss(9999, target, 3),
        ],
        &[],
    );
    let history = stream.history();
    assert_eq!(history.cursor, 1);
    let fact = json!({"kind":"missed","data":{"source":source,"target":target}});
    assert_eq!(json!(history.since(Some(0)))["events"][0]["fact"], fact);
    field.tick += 15;
    stream.advance(&field, &[], &[]);
    let visible: Vec<_> = stream.impact_tails().collect();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0]["fact"], fact);
    assert!(visible[0].get("sounds").is_none());
    field.tick += 1;
    stream.advance(&field, &[], &[]);
    assert_eq!(stream.impact_tails().count(), 0);
    assert_eq!(stream.history().cursor, history.cursor);
}

#[test]
fn attached_sounds_keep_their_origin_and_spend_an_expiry_in_stasis() {
    use clash_battle_core::classic::workbench::Workbench;
    for (key, skill, family, start, lifetime, overlap) in [
        (
            "hecarim",
            "hecarim.spirit-of-dread",
            "active_buff",
            30,
            80,
            5,
        ),
        (
            "hecarim",
            "hecarim.spirit-of-dread",
            "active_buff",
            30,
            80,
            21,
        ),
        (
            "jayce",
            "jayce.hyper-charge-lightning-field",
            "persistent_area",
            224,
            80,
            5,
        ),
        ("sion", "sion.soul-furnace", "explosive_shield", 70, 60, 5),
    ] {
        let mut world = Workbench::new();
        let id = world
            .deploy(key, Some(skill), Team::Blue, Point::new(380., 920.))
            .unwrap()
            .unwrap();
        for _ in 0..start {
            world.step();
        }
        world.cast(id).unwrap_or_else(|e| panic!("{key} {e:?}"));
        let mut layers = layers::Layers::default();
        let last = scene::Scene::default();
        let sustain = format!("{family}:sustain");
        let end = format!("{family}:end");
        for age in 0..=lifetime + 20 {
            if age > 0 {
                world.step();
            }
            if age == 2 {
                world.control(id, Control::Freeze).unwrap();
            }
            if age == 8 || age == lifetime - overlap {
                world.control(id, Control::Stasis).unwrap();
            }
            let field = world.game().view(Team::Blue).field;
            let sounds = layers.advance(&field, &last, &[]);
            let selected = |l: &layers::Layers| {
                l.snapshot()
                    .into_iter()
                    .filter(|s| s["phase"] == sustain && s["owner"] == id)
                    .collect::<Vec<_>>()
            };
            let active = selected(&layers);
            let audible = age < 8 || (29..lifetime - overlap).contains(&age);
            assert_eq!(active.len(), usize::from(audible), "{key} age {age}");
            if audible {
                assert_eq!(active[0]["key"], start, "{key} age {age}");
            }
            if age == 35 {
                let mut restored = layers::Layers::default();
                restored.advance(&field, &last, &[]);
                assert_eq!(selected(&restored), active, "{key}");
            }
            assert_eq!(
                sounds.iter().filter(|s| s["phase"] == end).count(),
                usize::from(overlap == 21 && age == lifetime),
                "{key} age {age}"
            );
        }
    }
}

#[test]
fn live_buff_start_can_arrive_with_the_next_frame_without_replaying_on_restore() {
    use clash_battle_core::classic::workbench::Workbench;
    let mut world = Workbench::new();
    let id = world
        .deploy(
            "masteryi",
            Some("masteryi.highlander"),
            Team::Blue,
            Point::new(380., 920.),
        )
        .unwrap()
        .unwrap();
    for _ in 0..40 {
        world.step();
    }
    world.facts();
    world.cast(id).unwrap();
    world.step();
    let field = world.game().view(Team::Blue).field;
    let last = scene::Scene::default();
    let mut live = layers::Layers::default();
    let sounds = live.advance(&field, &last, &world.facts());
    let openings = |v: &[Value]| {
        v.iter()
            .filter(|s| s["phase"] == "active_buff:start" && s["owner"] == id)
            .count()
    };
    assert_eq!(openings(&sounds), 1);
    assert_eq!(openings(&live.advance(&field, &last, &[])), 0);
    let mut restored = layers::Layers::default();
    assert_eq!(openings(&restored.advance(&field, &last, &[])), 0);
    for stream in [&live, &restored] {
        assert!(stream
            .snapshot()
            .iter()
            .any(|s| s["phase"] == "active_buff:sustain" && s["owner"] == id && s["key"] == 40));
    }
}
