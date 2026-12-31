use super::*;

#[test]
fn every_spell_and_choice_deploys_from_a_frozen_deck_and_advances() {
    let mut keys = std::collections::BTreeSet::new();
    for card in battle_cards() {
        let Play::CardSpell(_, choice) = card.play else {
            continue;
        };
        keys.insert(card.key);
        let mut g = game(card.key, choice);
        let pos = Point::new(340., 860.);
        let mut dummy = UnitDef::super_minion();
        dummy.hp = 5000;
        dummy.speed = 0.;
        dummy.action = crate::Action::Idle;
        let enemy = g
            .battle
            .spawn(Team::Red, pos + Point::new(70., 0.), dummy.clone())
            .unwrap();
        let friend = g.battle.spawn(Team::Blue, pos, dummy).unwrap();
        g.battle.actors.get_mut(&friend).unwrap().hp = 3000;
        play_mode(&mut g, card.key, pos, true).unwrap();
        for step in 1..=170 {
            g.step(&[]);
            if step == 18 && card.key == "solar_flare" {
                assert!(g.battle.actors[&enemy].sunlight.is_some());
            }
            if step == 1 && card.key == "pool_of_reflection" {
                assert_eq!(g.battle.actors[&friend].shields.total(), 123);
            }
        }
        let events: Vec<_> = g.drain_events().collect();
        let cues: Vec<_> = events
            .iter()
            .filter_map(|e| match e.fact {
                Fact::ActionPhase { source, phase, .. } if source.kind == card.key => {
                    source.audio_cue(phase).map(|cue| (e.tick, cue))
                }
                _ => None,
            })
            .collect();
        let expected: &[&str] = match card.key {
            "mirror" | "void_summoning" | "corrosion" => &[],
            "airdrop_bear" => &["spell:cast", "spell:impact", "spell:enraged"],
            "convergent_pulse" => &["spell:cast", "spell:charge", "spell:hit"],
            "event_horizon" => &["spell:cast", "spell:hit"],
            "explosive_cask" | "mega_inferno_bomb" => &["spell:cast", "spell:strike"],
            "stasis" => &["spell:cast", "spell:landing", "spell:strike"],
            "final_spark" => &["spell:cast"],
            "freeze" => &["spell:cast"],
            "heal" => &["spell:impact", "spell:hit"],
            "lightning" | "zap" => &["spell:strike"],
            "medium_lightning" => &[
                "spell:cast",
                "spell:warning",
                "spell:warning_enemy",
                "spell:strike",
                "spell:hit",
            ],
            "severing_bolt" => &["spell:launch", "spell:warning", "spell:impact"],
            "solar_flare" => &["spell:cast", "spell:warning", "spell:impact"],
            "stellar_convergence" => &["spell:cast", "spell:hit", "spell:zone_end"],
            // Travel audio follows the live missile, independent of one-shot cues.
            "tidal_wave" => &["spell:cast", "spell:hit"],
            "pool_of_reflection" => &["spell:cast", "spell:zone_end"],
            k => panic!("unclassified spell {k}"),
        };
        for &phase in expected {
            assert!(
                cues.iter().any(|(_, p)| *p == phase),
                "{} {} {cues:?}",
                card.key,
                phase
            );
        }
        if card.key == "medium_lightning" {
            let time = |phase| cues.iter().find(|(_, p)| *p == phase).unwrap().0;
            assert_eq!(time("spell:strike") - time("spell:warning_enemy"), 20);
        }
        match card.key {
            "void_summoning" => assert!(
                g.battle
                    .actors
                    .values()
                    .filter(|a| a.def.key == "voidfish")
                    .count()
                    >= 10
            ),
            "airdrop_bear" => assert!(g.battle.actors.values().any(|a| a.def.key == "tibbers")),
            "freeze" | "stasis" => assert!(events
                .iter()
                .any(|e| matches!(e.fact,Fact::Controlled(id,_) if id==enemy))),
            "heal" => assert_eq!(g.battle.actors[&friend].hp, 3300),
            "solar_flare" => (),
            "tidal_wave" => assert!(!cues.iter().any(|(_, p)| *p == "spell:launch")),
            "pool_of_reflection" | "event_horizon" | "final_spark" => (),
            _ => assert!(
                events
                    .iter()
                    .any(|e| matches!(e.fact,Fact::Damage{target,..} if target==enemy)),
                "{}",
                card.key
            ),
        }
    }
    assert_eq!(keys.len(), 19);
}

#[test]
fn all_registered_units_deploy_and_cast_through_the_seat() {
    for card in battle_cards() {
        let i = match card.play {
            Play::RosterUnit(i) => i,
            Play::Formation(_) => 0,
            _ => continue,
        };
        let mut g = game(card.key, i);
        let center = Point::new(360., 820.);
        play(&mut g, card.key, center).unwrap_or_else(|err| panic!("deploy {}: {err:?}", card.key));
        let due = g.battle.actors[&g.players[0].active[0].unwrap().caster].ready_tick;
        for _ in g.tick()..due + 2 {
            g.step(&[]);
        }
        g.players[0].gold = 10;
        let caster = g.players[0].active[0].unwrap().caster;
        let a = &g.battle.actors[&caster];
        let origin = a.pos;
        let facing = a.facing;
        for distance in [55., 110.] {
            g.battle
                .spawn_near(Team::Red, origin + facing * distance, target_dummy(2500))
                .unwrap();
        }
        let mut flying = target_dummy(1500);
        flying.layer = crate::Layer::Air;
        g.battle
            .spawn_near(Team::Red, origin + facing * 65., flying)
            .unwrap();
        if card.active_spec()["requires_full_resource"] == true {
            let id = g.players[0].active[0].unwrap().caster;
            g.battle.actors.get_mut(&id).unwrap().card_state.meter.value = 5.;
        }
        cast(&mut g).unwrap_or_else(|err| panic!("cast {}: {err:?}", card.key));
        for _ in 0..50 {
            g.step(&[]);
        }
    }
}

#[test]
fn every_public_deck_choice_resolves_and_mixed_rosters_reach_a_result() {
    let catalog: serde_json::Value =
        serde_json::from_str(include_str!("../../../../content/catalog.json")).unwrap();
    let mut cards = vec![];
    let mut skills = 0;
    for item in catalog["cards"].as_array().unwrap() {
        let key = item["id"].as_str().unwrap();
        let choices: Vec<_> = battle_cards().iter().filter(|c| c.key == key).collect();
        let variants = item["skills"].as_array().unwrap();
        assert_eq!(choices.len(), variants.len().max(1), "{key}");
        for variant in variants {
            assert!(choices
                .iter()
                .any(|c| c.skill_key == variant["id"].as_str()));
            skills += 1;
        }
        cards.push(*choices[0]);
    }
    assert!(cards.len() >= 100 && skills >= 105);
    // Each pair uses disjoint pools, includes all card types and travels through
    // the same rules, costs and end-of-match detection as the service.
    let mut checkpoints = vec![];
    for start in (0..cards.len()).step_by(16) {
        let decks = [0, 8].map(|offset| {
            let picks = std::array::from_fn(|n| {
                let card = cards[(start + offset + n) % cards.len()];
                (card.key, card.skill_key)
            });
            resolve_deck(picks, battle_cards()).unwrap()
        });
        let mut g = ClassicMatch::new(start as u64 + 11, decks).unwrap();
        let mut released = 0;
        let mut samples = Vec::new();
        while g.result().is_none() {
            let commands: Vec<_> = [Team::Blue, Team::Red]
                .into_iter()
                .filter_map(|t| roster_bot_input(t, &g.view(t)))
                .collect();
            g.step(&commands);
            released += g
                .drain_events()
                .filter(|e| matches!(e.fact, Fact::AttackReleased { .. }))
                .count();
            if g.tick() == 1000 || g.result().is_some() {
                let hp = g
                    .battle
                    .actors
                    .values()
                    .map(|a| i64::from(a.hp))
                    .sum::<i64>();
                samples.push((g.tick(), hp, released));
            }
        }
        assert!(g.tick() <= 6100);
        checkpoints.push(samples);
    }
    // A replacement outside start range can no longer inherit a lost
    // target's windup. This also affects minions switching lane objectives.
    assert_eq!(
        checkpoints,
        [
            // Rebirth now uses the configured egg radius (14, formerly 12).
            vec![(1000, 16283, 115), (3700, 11870, 535)],
            // Hecarim is blocked at T2742. The next run starts from zero,
            // so he no longer reaches the 140 px speed threshold at T2756.
            vec![(1000, 13657, 137), (3700, 7962, 568)],
            vec![(1000, 14685, 258), (1951, 10526, 551)],
            // Rek'Sai rounds route corners and waits 20 steps after emerging.
            vec![(1000, 15537, 181), (3399, 11805, 774)],
            // Sivir releases at T806 and catches at T825. The return
            // counts toward recovery, so her next release is T828 (was T845).
            vec![(1000, 15476, 106), (3550, 10038, 521)],
            // At one tile both Void Spawns jump at T1477. The one with 1 HP
            // now also reaches the princess tower at T1493 for 240 damage.
            vec![(1000, 16059, 173), (3560, 9812, 730)],
            // At T2646 and T2661 the ground minion is hit, but neither
            // Yorick's splash nor Last Rites reaches Aurelion Sol above it.
            vec![(1000, 14758, 121), (3700, 10489, 520)],
        ]
    );
}
