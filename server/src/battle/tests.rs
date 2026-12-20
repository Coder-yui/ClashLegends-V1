use super::*;

#[test]
fn recovery_is_pinned_to_authority_and_accepts_changed_presentation_metadata() {
    let catalog: Catalog = serde_json::from_value(model::battle_catalog()).unwrap();
    let mut config = json!({"rulesVersion":RULESET,"contentVersion":catalog.version,"assetVersion":"prior-art","protocol":2});
    assert!(compatible(&config, &catalog));
    config["rulesVersion"] = json!("archived-rules");
    assert!(!compatible(&config, &catalog));
    config["rulesVersion"] = json!(RULESET);
    config["contentVersion"] = json!("different-loadout-registry");
    assert!(!compatible(&config, &catalog));
}
#[test]
fn checkpoint_restores_both_private_views_and_the_same_outcome() {
    let catalog: Catalog = serde_json::from_value(model::battle_catalog()).unwrap();
    let deck = catalog.default_loadout();
    for (ai, map) in [(false, "rift"), (true, "training-crossing")] {
        let cfg = json!({"rulesVersion":RULESET, "contentVersion":catalog.version,
            "mode":"classic", "map":map, "seed":"9655102d-42b4-41de-bc01-202611191117",
            "seats":[{"ai":false,"deck":deck},{"ai":ai,"deck":deck}]});
        let mut sim = Simulation::load(&cfg, &catalog).unwrap();
        let mut log = vec![];
        for tick in 1..=420 {
            let mut inputs = vec![];
            if tick % 23 == 0 {
                for team in TEAMS.into_iter().filter(|team| !sim.ai[team.index()]) {
                    let own = sim.game.view(team).own;
                    inputs.push(Logged {
                        input_tick: tick - 1,
                        seat: team.index(),
                        command: Command::Play {
                            enhanced: false,
                            sequence: own.acknowledged + 1,
                            version: own.version,
                            slot: 0,
                            x: 220.,
                            y: if team == Team::Blue { 820. } else { 460. },
                        },
                    });
                }
            }
            inputs.extend(sim.decisions());
            sim.step(&inputs);
            if !inputs.is_empty() {
                log.push(Batch { tick, inputs });
            }
        }
        let mut restored = Simulation::load(&cfg, &catalog).unwrap();
        restored.restore(420, decode(json!(log)).unwrap()).unwrap();
        if ai {
            assert!(log.iter().flat_map(|b| &b.inputs).any(|i| i.seat == 1));
        }
        assert!(sim
            .game
            .pending(Team::Blue)
            .eq(restored.game.pending(Team::Blue)));
        for team in TEAMS {
            assert_eq!(
                sim.streams[team.index()].window(),
                restored.streams[team.index()].window()
            );
            assert_eq!(
                SeatFrame::new(&sim, team.index(), true).encode(Some(0)),
                SeatFrame::new(&restored, team.index(), true).encode(Some(0))
            );
            assert_eq!(sim.game.view(team), restored.game.view(team));
        }
        while sim.game.result().is_none() {
            let inputs = sim.decisions();
            sim.step(&inputs);
            restored.step(&inputs);
        }
        assert_eq!(sim.game.result(), restored.game.result());
        assert_eq!(sim.game.tick(), restored.game.tick());
        assert_eq!(outcome(&sim.game), outcome(&restored.game));
    }
}

mod bandwidth {
    use super::*;
    /// Same fixed seed, input stream and seats for incremental and overlapping-window encodings.
    #[test]
    #[ignore = "release benchmark of a complete 20 Hz match"]
    fn complete_match_wire_bytes() {
        let catalog: Catalog = serde_json::from_value(model::battle_catalog()).unwrap();
        let deck = catalog.default_loadout();
        let cfg = json!({"rulesVersion":RULESET, "contentVersion":catalog.version, "mode":"classic", "map":"rift",
            "seed":"9655102d-42b4-41de-bc01-202611191117","seats":[{"ai":false,"deck":deck},{"ai":false,"deck":deck}]});
        let mut sim = Simulation::load(&cfg, &catalog).unwrap();
        let mut delivered = Some(0);
        let (mut delta, mut overlapping) = (0, 0);
        let mut baselines = Vec::new();
        while sim.game.result().is_none() {
            sim.ai.fill(true);
            let inputs = sim.decisions();
            sim.ai.fill(false);
            sim.step(&inputs);
            let mut frame = SeatFrame::new(&sim, 0, true);
            delta += frame.encode(delivered).len();
            // Include the bounded pose history in a simulated reconnect.
            baselines.push(frame.encode(None).len());
            delivered = Some(frame.history.cursor);
            overlapping += frame.full_window_bytes(sim.streams[0].window());
        }
        println!(
            "ticks={} incremental_bytes={delta} repeated_window_bytes={overlapping}",
            sim.game.tick()
        );
        baselines.sort_unstable();
        println!(
            "baseline_p95={} baseline_max={}",
            baselines[baselines.len() * 95 / 100],
            baselines.last().unwrap()
        );
        assert!(delta < overlapping);
    }
}

mod team_tests {
    use super::*;

    #[test]
    fn all_seat_combinations_keep_personal_inputs_and_recover_four_private_frames() {
        let catalog: Catalog = serde_json::from_value(model::battle_catalog()).unwrap();
        let deck = catalog.default_loadout();
        for mask in 0u8..8 {
            let seats: Vec<_> = (0..4)
                .map(|i| json!({"ai": (mask << 1) & (1 << i) != 0, "deck":deck}))
                .collect();
            let cfg = json!({"rulesVersion":RULESET, "contentVersion":catalog.version,
                "mode":"2v2", "map":"rift", "seed":"9655102d-42b4-41de-bc01-202611191117", "seats":seats});
            let mut sim = Simulation::load(&cfg, &catalog).unwrap();
            let mut log = Vec::new();
            let mut played = [false; 4];
            for tick in 1..=140 {
                let mut inputs = sim.decisions();
                assert!(inputs.iter().all(|i| sim.ai[i.seat]));
                if tick == 1 {
                    for (seat, view) in sim
                        .views
                        .iter()
                        .enumerate()
                        .filter(|(seat, _)| !sim.ai[*seat])
                    {
                        let slot = view
                            .own
                            .costs
                            .iter()
                            .position(|cost| *cost <= view.own.gold)
                            .unwrap();
                        inputs.push(Logged {
                            seat,
                            input_tick: 0,
                            command: Command::Play {
                                enhanced: false,
                                sequence: 1,
                                version: 0,
                                slot: slot as u8,
                                x: if seat >= 2 { 460. } else { 220. },
                                y: if seat % 2 == 0 { 860. } else { 420. },
                            },
                        });
                    }
                }
                let receipts = sim.step(&inputs);
                for (i, r) in inputs.iter().zip(&receipts) {
                    played[i.seat] |= r.is_ok();
                }
                if !inputs.is_empty() {
                    log.push(Batch { tick, inputs });
                }
            }
            assert_eq!(played, [true; 4], "mask {mask}");
            let mut restored = Simulation::load(&cfg, &catalog).unwrap();
            restored.restore(140, log).unwrap();
            assert!(outcome(&sim.game).is_none());
            for seat in 0..4 {
                assert_eq!(sim.views[seat], restored.views[seat]);
                let live = SeatFrame::new(&sim, seat, true).encode(None);
                assert_eq!(live, SeatFrame::new(&restored, seat, true).encode(None));
                let frame: Value = serde_json::from_str(&live).unwrap();
                assert_eq!(frame.get("result"), Some(&Value::Null));
                assert!(frame.get("stats").is_none());
            }
            if mask == 7 {
                let mut tail = Vec::new();
                while sim.game.result().is_none() {
                    let inputs = sim.decisions();
                    sim.step(&inputs);
                    if !inputs.is_empty() {
                        tail.push(Batch {
                            tick: sim.game.tick(),
                            inputs,
                        });
                    }
                }
                // Continue the restored checkpoint using the same path as replay seeking.
                restored.advance_to(sim.game.tick(), &tail);
                assert_eq!(sim.game.result(), restored.game.result());
                assert!(sim.views.iter().all(|v| v.result == sim.game.result()));
                let result = outcome(&sim.game).unwrap();
                assert_eq!(outcome(&restored.game).unwrap(), result);
                assert_public_stats(&sim, &result, &deck.cards);
            }
        }
    }

    fn assert_public_stats(sim: &Simulation, result: &Value, deck: &[String]) {
        for seat in 0..4 {
            let frame = SeatFrame::new(sim, seat, true).encode(None);
            let packet: Value = serde_json::from_str(&frame).unwrap();
            assert_eq!(&packet["result"], result);
        }
        let stats = &result["stats"];
        let teams = stats["teams"].as_array().unwrap();
        assert_eq!(teams.len(), 2);
        for (side, team) in teams.iter().enumerate() {
            let units = &sim.views[side].field.units;
            let nexus = units
                .iter()
                .find(|u| u.team.index() == side && u.kind == "nexus");
            let destroyed = sim
                .game
                .ruined_towers()
                .filter(|(_, owner, _)| owner.index() != side)
                .count();
            assert_eq!(team["towers"], destroyed);
            assert_eq!(team["nexusHp"], nexus.map_or(0, |u| u.hp));
            assert_eq!(team["nexusMaxHp"], clash_battle_core::UnitDef::nexus().hp);
            assert!(team["damage"].as_u64().unwrap() > 0);
            assert!(team["siege"].as_u64().unwrap() <= team["damage"].as_u64().unwrap());
        }
        let seats = stats["seats"].as_array().unwrap();
        assert_eq!(seats.len(), 4);
        for seat in seats {
            let cards = seat["cards"].as_array().unwrap();
            assert_eq!(seat, &json!({"cards":cards}));
            assert!(!cards.is_empty());
            for card in cards {
                assert!(deck.iter().any(|key| card["key"] == *key));
                assert!(card["plays"].as_u64().unwrap() > 0);
                assert!(card["gold"].as_u64().unwrap() > 0);
                for field in ["skills", "enhanced", "damage", "siege", "taken", "healing"] {
                    assert!(card[field].is_u64(), "{field} in {card}");
                }
            }
        }
        // Only the first seat is human here. Its seven unused cards must stay private.
        let human = seats[0]["cards"].as_array().unwrap();
        assert_eq!(human.len(), 1);
        assert_eq!(human[0]["key"], sim.views[0].own.last.unwrap());
        assert_eq!(human[0]["plays"], 1);
    }
}

#[test]
fn checkpoint_and_replay_reject_invalid_batches_before_advancing() {
    let catalog: Catalog = serde_json::from_value(model::battle_catalog()).unwrap();
    let deck = catalog.default_loadout();
    let cfg = json!({"rulesVersion": RULESET, "contentVersion": catalog.version,
        "mode": "classic", "map": "rift", "seed": "9655102d-42b4-41de-bc01-202611191117",
        "seats": [{"ai":false,"deck":deck},{"ai":true,"deck":deck}]});
    let mut sim = Simulation::load(&cfg, &catalog).unwrap();
    for ticks in [vec![0], vec![1, 1], vec![2, 1], vec![4]] {
        let log = ticks
            .into_iter()
            .map(|tick| Batch {
                tick,
                inputs: vec![],
            })
            .collect();
        assert!(sim.restore(3, log).is_err());
    }
    let input = Logged {
        input_tick: 0,
        seat: 2,
        command: Command::Activate {
            sequence: 1,
            slot: 0,
        },
    };
    assert!(sim
        .restore(
            3,
            vec![Batch {
                tick: 1,
                inputs: vec![input]
            }]
        )
        .is_err());
    assert_eq!(sim.game.tick(), 0);
    sim.restore(3, vec![]).unwrap();
    assert_eq!(sim.game.tick(), 3);
}
