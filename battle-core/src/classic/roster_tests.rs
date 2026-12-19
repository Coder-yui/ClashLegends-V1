use super::*;
use crate::Fact;

fn game(key: &'static str, choice: usize) -> ClassicMatch {
    let mut deck = representative_deck();
    let carried = *battle_cards()
        .iter()
        .filter(|c| c.key == key)
        .nth(choice)
        .unwrap();
    if let Some(i) = deck.iter().position(|c| c.key == key) {
        deck.swap(0, i);
    }
    deck[0] = carried;
    let choices = deck.map(|c| {
        let live = battle_cards()
            .iter()
            .find(|c2| c2.key == c.key && (c.skill_key.is_none() || c2.skill_key == c.skill_key))
            .unwrap();
        (c.key, live.skill_key)
    });
    let deck = resolve_deck(choices, battle_cards()).unwrap();
    let mut g = ClassicMatch::new(0, [deck, deck]).unwrap();
    g.players[0].gold = 10;
    g
}
fn play(g: &mut ClassicMatch, key: &str, point: Point) -> Result<(), MatchError> {
    play_mode(g, key, point, false)
}
fn play_mode(
    g: &mut ClassicMatch,
    key: &str,
    point: Point,
    enhanced: bool,
) -> Result<(), MatchError> {
    for _ in 0..5 {
        let view = g.players[0].view();
        if let Some(slot) = view.hand.iter().position(|&c| c == key) {
            return g.step_immediate(&[Input {
                team: Team::Blue,
                sequence: view.acknowledged + 1,
                intent: Intent::Play {
                    enhanced,
                    slot: slot as u8,
                    version: view.version,
                    point,
                },
            }])[0];
        }
        g.players[0].rotate(0, 0);
    }
    panic!("absent card {key}")
}
fn cast(g: &mut ClassicMatch) -> Result<(), MatchError> {
    let sequence = g.players[0].ack + 1;
    g.step_immediate(&[Input {
        team: Team::Blue,
        sequence,
        intent: Intent::Activate {
            slot: 0,
            aim: Aim::Instant,
        },
    }])[0]
}
#[test]
fn inhibitor_reinforcements_charge_on_cast_and_resolve_once_after_thirty_ticks() {
    for control in [
        None,
        Some(Control::Stun),
        Some(Control::Freeze),
        Some(Control::Stasis),
    ] {
        let mut g = game("inhibitor", 0);
        play(&mut g, "inhibitor", Point::new(380., 820.)).unwrap();
        let owner = g.players[0].active[0].unwrap().caster;
        for _ in 0..20 {
            g.step(&[]);
        }
        let gold = g.players[0].gold;
        cast(&mut g).unwrap();
        let start = g.battle.actors[&owner].card_state.cast.start;
        let completes = !matches!(control, Some(Control::Freeze | Control::Stasis));
        for elapsed in 0..=33 {
            assert_eq!(g.tick(), start + elapsed);
            if elapsed == 29 {
                if let Some(c) = control {
                    // Freeze/stasis expire before the last check. A cancelled summon cannot resume.
                    g.battle.control(owner, c, 3).unwrap();
                }
            }
            let frame = g.battle.snapshot();
            let mut flashes = frame
                .effect_paths
                .iter()
                .filter(|p| p.kind == "inhibitor_reinforcements");
            assert_eq!(
                flashes.next().map(|p| (p.owner, p.start, p.impact)),
                (elapsed < 29 || completes).then_some((owner, start, start + 30)),
                "{control:?} at +{elapsed}"
            );
            assert!(flashes.next().is_none());
            let children: Vec<_> = frame
                .units
                .iter()
                .filter(|u| u.kind == "super_minion")
                .collect();
            assert_eq!(children.len(), usize::from(completes && elapsed >= 30));
            if let Some(child) = children.first() {
                assert_eq!(child.ready_tick, start + 30);
                assert!(frame.effect_paths.iter().any(|p| p.kind == "minion_birth"
                    && p.owner == child.id
                    && p.start == start + 30));
            }
            assert_eq!(g.players[0].gold, gold - 2);
            g.step(&[]);
        }
    }
}

#[test]
fn mixed_formation_costs_once_and_only_transfers_to_its_survivors() {
    let mut g = game("heavy_minion_squad", 0);
    let point = Point::new(260., 820.);
    play(&mut g, "heavy_minion_squad", point).unwrap();
    let ids = g.players[0].groups[0].clone();
    assert_eq!(ids.len(), 2);
    assert_eq!(g.battle.actors[&ids[0]].def.key, "super_minion");
    assert_eq!(g.battle.actors[&ids[1]].def.key, "siege_minion");
    assert_eq!(
        g.battle.actors[&ids[1]].pos - g.battle.actors[&ids[0]].pos,
        Point::new(0., 100.)
    );
    assert_eq!(cast(&mut g), Err(MatchError::Rule(Error::Controlled)));
    for _ in 0..20 {
        g.step(&[]);
    }
    let gold = g.players[0].gold;
    let formation = *battle_cards()
        .iter()
        .find(|c| c.key == "heavy_minion_squad")
        .unwrap();
    assert_eq!(formation.caster_price(&g.battle.actors[&ids[1]]), 2);
    cast(&mut g).unwrap();
    assert_eq!(g.players[0].gold, gold - 2);
    assert_eq!(g.battle.actors[&ids[0]].rates(), (1350, 1000, 1350));
    assert_eq!(g.battle.actors[&ids[0]].shields.total(), 140);
    assert_eq!(g.battle.actors[&ids[1]].rates(), (1000, 1000, 1500));
    g.battle.actors.remove(&ids[0]);
    g.step(&[]);
    assert_eq!(
        g.players[0].active[0],
        Some(Active {
            caster: ids[1],
            uses: 0
        })
    );
    g.battle.actors.remove(&ids[1]);
    g.step(&[]);
    assert_eq!(g.players[0].active[0], None);
}
#[test]
fn redemption_selects_allies_at_impact_and_converts_only_actual_overflow() {
    let pos = Point::new(360., 740.);
    let mut g = game("heal", 0);
    let mut dummy = UnitDef::super_minion();
    dummy.speed = 0.;
    dummy.action = crate::Action::Idle;
    let away = Point::new(570., 740.);
    let mut spawn = |team, point, hp| {
        let id = g.battle.spawn(team, point, dummy.clone()).unwrap();
        g.battle.actors.get_mut(&id).unwrap().hp = hp;
        id
    };
    let leaving = spawn(Team::Blue, pos, 620);
    let entering = spawn(Team::Blue, away, 620);
    let full = spawn(Team::Blue, pos, 720);
    let injured = spawn(Team::Blue, pos, 120);
    let enemy = spawn(Team::Red, Point::new(360., 440.), 120);
    let blocked = spawn(Team::Blue, pos, 620);
    g.battle.actors.get_mut(&blocked).unwrap().grievous_wounds = true;
    play_mode(&mut g, "heal", pos, true).unwrap();
    assert_eq!(g.players[0].gold, 7);
    for _ in 0..49 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&injured].hp, 120);
    assert_eq!(g.battle.actors[&full].shields.total(), 0);
    g.battle.actors.get_mut(&leaving).unwrap().pos = away;
    g.battle.actors.get_mut(&entering).unwrap().pos = pos;
    g.battle.actors.get_mut(&enemy).unwrap().pos = pos;
    g.step(&[]);
    for (id, hp, shield) in [
        (leaving, 620, 0),
        (entering, 720, 200),
        (full, 720, 300),
        (injured, 420, 0),
        (enemy, 120, 0),
        (blocked, 620, 0),
    ] {
        let actor = &g.battle.actors[&id];
        assert_eq!((actor.hp, actor.shields.total()), (hp, shield));
        assert_eq!(
            actor.card_state.status.heal_pulse_start == Some(g.battle.tick),
            id == entering || id == injured
        );
    }
    let hit_targets: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ActionPhase {
                phase: "spell:hit",
                source,
                target,
                ..
            } if source.kind == "heal" => target,
            _ => None,
        })
        .collect();
    assert_eq!(hit_targets, [entering, full, injured]);
    for _ in 0..59 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&full].shields.total(), 300);
    g.step(&[]);
    assert_eq!(g.battle.actors[&full].shields.total(), 0);
}
#[test]
fn redemption_plays_the_ground_impact_on_an_empty_cast() {
    let mut g = game("heal", 0);
    let point = Point::new(380., 740.);
    play_mode(&mut g, "heal", point, true).unwrap();
    for _ in 0..50 {
        g.step(&[]);
    }
    let phases: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ActionPhase {
                phase,
                source,
                position,
                target,
            } if source.kind == "heal" => Some((phase, position, target)),
            _ => None,
        })
        .collect();
    assert_eq!(phases, [("spell:impact", point, None)]);
}
#[test]
fn lightning_strikes_distinct_targets_on_fixed_ticks() {
    let mut g = game("lightning", 0);
    let pos = Point::new(350., 900.);
    let mut ids = vec![];
    for dx in [-50., 0., 50.] {
        let mut d = UnitDef::super_minion();
        d.speed = 0.;
        d.hp = 2000;
        ids.push(
            g.battle
                .spawn(Team::Red, pos + Point::new(dx, 0.), d)
                .unwrap(),
        );
    }
    play_mode(&mut g, "lightning", pos, true).unwrap();
    for _ in 0..40 {
        g.step(&[]);
    }
    let strikes: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::Damage {
                source,
                target,
                requested,
                ..
            } if source == 5 => Some((e.tick, target, requested)),
            _ => None,
        })
        .collect();
    assert_eq!(
        strikes,
        vec![(1, ids[0], 460), (21, ids[1], 552), (41, ids[2], 662)]
    );
}

#[test]
fn ekko_repeat_hit_replaces_wave_haste_without_inheriting_its_visual() {
    let mut g = game("tidal_wave", 0);
    let pos = Point::new(340., 860.);
    let id = g
        .battle
        .spawn(Team::Blue, pos, units::unit("ekko"))
        .unwrap();
    play_mode(&mut g, "tidal_wave", pos, true).unwrap();
    for _ in 0..20 {
        if g.battle.actors[&id].move_haste.is_some() {
            break;
        }
        g.step(&[]);
    }
    let now = g.battle.tick;
    let ekko = &g.battle.actors[&id];
    let (start, end) = ekko.visual_state(now).tidal_haste.unwrap();
    assert_eq!(end - start, 40);
    assert_eq!(ekko.move_haste.unwrap().rate, 1300);
    assert_eq!(ekko.visual_state(end).tidal_haste, None);
    let target = g
        .battle
        .spawn(
            Team::Red,
            pos + Point::new(15., 0.),
            UnitDef::super_minion(),
        )
        .unwrap();
    let hit = Attack {
        rules: Some(&roster::rules()["ekko"]),
        ..Default::default()
    };
    for _ in 0..3 {
        g.battle.landed_resource(id, target, hit);
    }
    let ekko = &g.battle.actors[&id];
    assert_eq!(ekko.move_haste.unwrap().rate, 1800);
    assert_eq!(ekko.visual_state(now).tidal_haste, None);
}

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
        serde_json::from_str(include_str!("../../../content/catalog.json")).unwrap();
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
    // classic-27 restarts incompatible windups and settles lifesteal after damage. Hold the mixed-deck outcomes
    // fixed through structural changes, including the number of released strikes.
    assert_eq!(
        checkpoints,
        [
            vec![(1000, 16283, 117), (3700, 11913, 536)],
            vec![(1000, 13745, 137), (3597, 9357, 539)],
            vec![(1000, 14740, 255), (1984, 9435, 579)],
            vec![(1000, 15552, 187), (3360, 12096, 758)],
            vec![(1000, 15822, 104), (3605, 11366, 509)],
            vec![(1000, 15479, 174), (3622, 11770, 810)],
            vec![(1000, 14957, 121), (3555, 9541, 529)],
        ]
    );
}

#[test]
fn samira_blades_and_bullets_keep_their_animation_segment_and_contact_source() {
    for (distance, first_segment) in [(55., 2), (160., 0)] {
        let mut g = game("samira", 0);
        play(&mut g, "samira", Point::new(360., 980.)).unwrap();
        let caster = g.players[0].active[0].unwrap().caster;
        let a = g.battle.actors.get_mut(&caster).unwrap();
        a.ready_tick = 0;
        a.def.speed = 0.;
        let p = a.pos + a.facing * distance;
        let target = g.battle.spawn(Team::Red, p, target_dummy(10000)).unwrap();
        let mut swings = Vec::new();
        let mut blades = Vec::new();
        let mut bullets = std::collections::BTreeSet::new();
        let mut impacts = 0;
        for _ in 0..110 {
            g.step(&[]);
            for event in g.drain_events().collect::<Vec<_>>() {
                match event.fact {
                    Fact::AttackStarted(id, victim) if id == caster && victim == target => {
                        swings.push(g.battle.actors[&caster].attack.unwrap().segment);
                    }
                    Fact::Damage {
                        source,
                        target: victim,
                        contact: Some(sound),
                        ..
                    } if source == caster && victim == target => blades.push(sound.segment),
                    Fact::Fired(id, victim, shot) if id == caster && victim == target => {
                        bullets.insert(shot);
                    }
                    Fact::ProjectileHit {
                        projectile,
                        target: victim,
                        ..
                    } if victim == target && bullets.contains(&projectile) => {
                        impacts += 1;
                    }
                    _ => (),
                }
            }
        }
        assert_eq!(&swings[..2], &[first_segment, first_segment + 1]);
        if first_segment == 2 {
            assert_eq!(&blades[..2], &swings[..2]);
            assert!(bullets.is_empty());
        } else {
            assert!(blades.is_empty());
            assert!(impacts >= 2);
        }
    }
}

#[test]
fn gwen_snips_use_saved_stacks_and_confirmed_contact_on_each_slice() {
    for stacks in 0..=3 {
        for offset in [None, Some(52.), Some(0.)] {
            let mut g = game("gwen", 0);
            play(&mut g, "gwen", Point::new(360., 980.)).unwrap();
            let caster = g.players[0].active[0].unwrap().caster;
            let a = g.battle.actors.get_mut(&caster).unwrap();
            a.ready_tick = 0;
            a.def.speed = 0.;
            a.def.action = crate::Action::Idle;
            a.card_state.meter.value = stacks as f64;
            g.players[0].gold = 10;
            cast(&mut g).unwrap();
            let a = &g.battle.actors[&caster];
            let start = a.card_state.cast.start;
            let action = format!("active_{stacks}");
            assert_eq!(a.card_state.cast.action, action);
            assert!(a
                .audio_states(start)
                .iter()
                .any(
                    |layer| layer.family.sustain == Some(format!("{action}:sustain").as_str())
                        && !layer.looping
                ));
            if let Some(lateral) = offset {
                let right = Point::new(-a.facing.y, a.facing.x);
                let pos = a.pos + a.facing * (a.def.radius + 95.);
                let target = pos + right * lateral;
                g.battle
                    .spawn(Team::Red, target, target_dummy(3000))
                    .unwrap();
                if lateral == 0. {
                    g.battle
                        .spawn(Team::Red, pos + right * 52., target_dummy(3000))
                        .unwrap();
                }
            }
            for _ in 0..32 {
                g.step(&[]);
            }
            let hits: Vec<_> = g
                .drain_events()
                .filter_map(|e| match e.fact {
                    Fact::ActionPhase { source, phase, .. }
                        if source.owner == caster
                            && source
                                .audio_cue(phase)
                                .is_some_and(|cue| cue.contains(":hit_")) =>
                    {
                        Some((e.tick - start, source.phase_name(phase).into_owned()))
                    }
                    _ => None,
                })
                .collect();
            let delays: &[u64] = match stacks {
                0 => &[2, 21],
                1 => &[2, 19, 21],
                2 => &[2, 16, 19, 21],
                _ => &[2, 13, 16, 19, 21],
            };
            let expected: Vec<_> = offset
                .into_iter()
                .flat_map(|lateral| {
                    delays
                        .iter()
                        .enumerate()
                        .map(|(i, t)| {
                            let phase = if i == 0 {
                                "first"
                            } else if i + 1 == delays.len() {
                                "last"
                            } else {
                                "middle"
                            };
                            (
                                *t,
                                format!(
                                    "{action}:hit_{phase}{}",
                                    if lateral == 0. { "_center" } else { "" }
                                ),
                            )
                        })
                        .collect::<Vec<_>>()
                })
                .collect();
            assert_eq!(hits, expected, "stacks={stacks}, offset={offset:?}");
        }
    }
}

#[test]
fn independent_star_survives_its_owner_but_unreleased_star_dies_with_owner() {
    for (age, expected) in [(4, false), (12, true)] {
        let mut g = game("aurelionsol", 0);
        let p = Point::new(360., 980.);
        play(&mut g, "aurelionsol", p).unwrap();
        let caster = g.players[0].active[0].unwrap().caster;
        let a = g.battle.actors.get_mut(&caster).unwrap();
        a.ready_tick = 0;
        a.def.speed = 0.;
        a.def.action = crate::Action::Idle;
        let center = a.pos + a.facing * 175.;
        let mut def = UnitDef::super_minion();
        def.action = crate::Action::Idle;
        def.speed = 0.;
        let target = g.battle.spawn(Team::Red, center, def).unwrap();
        g.players[0].gold = 10;
        cast(&mut g).unwrap();
        for _ in 0..age {
            g.step(&[]);
        }
        g.battle
            .commit(vec![crate::vitals::Change::new(target, caster, -9999)]);
        for _ in 0..45 {
            g.step(&[]);
        }
        let hits=g.drain_events().filter(|e|matches!(e.fact,Fact::Damage{source,target:other,requested:120,..} if source==caster && other==target)).count();
        assert_eq!(hits, usize::from(expected));
    }
}

#[test]
fn bleed_stacks_are_per_source_and_execute_kill_banks_a_free_recast() {
    let mut g = game("darius", 0);
    let p = Point::new(360., 860.);
    play(&mut g, "darius", p).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    let s = &roster::rules()["darius"];
    let target = g
        .battle
        .spawn(Team::Red, p + Point::new(15., 0.), UnitDef::super_minion())
        .unwrap();
    let other = g
        .battle
        .spawn(Team::Blue, p + Point::new(24., 0.), units::unit("darius"))
        .unwrap();
    let hit = Attack {
        rules: Some(s),
        ..Default::default()
    };
    for source in [id, id, other, id, id] {
        g.battle
            .commit(vec![crate::vitals::Change::attack(source, target, 1, hit)]);
    }
    assert_eq!(
        g.battle.actors[&target].card_state.status.bleed[&id].stacks,
        4
    );
    assert_eq!(
        g.battle.actors[&target].card_state.status.bleed[&other].stacks,
        1
    );
    g.battle.actors.get_mut(&id).unwrap().ready_tick = 0;
    g.players[0].gold = 10;
    cast(&mut g).unwrap();
    let cooldown = g.battle.actors[&id].next_skill;
    g.battle.actors.get_mut(&target).unwrap().hp = 60;
    let attack = Attack::release(g.battle.actors.get_mut(&id).unwrap(), 1);
    g.battle
        .commit(vec![crate::vitals::Change::attack(id, target, 1, attack)]);
    assert_eq!(g.view(Team::Blue).active_cost[0], 0);
    let uses = g.players[0].active[0].unwrap().uses;
    let gold = g.players[0].gold;
    cast(&mut g).unwrap();
    assert_eq!(
        (
            g.players[0].gold,
            g.players[0].active[0].unwrap().uses,
            g.battle.actors[&id].next_skill
        ),
        (gold, uses, cooldown)
    );
}

#[test]
fn mirror_repeats_the_paid_kayle_form_even_with_a_different_balance() {
    let mut g = game("kayle", 0);
    let p = Point::new(340., 820.);
    play(&mut g, "kayle", p).unwrap();
    assert_eq!(g.players[0].gold, 4);
    assert_eq!(
        g.battle.actors[&g.players[0].active[0].unwrap().caster]
            .def
            .key,
        "kayle_ranged"
    );
    assert_eq!(g.players[0].last_card().unwrap().cost, 6);
    let mirror = *battle_cards().iter().find(|c| c.key == "mirror").unwrap();
    g.players[0].deck[1] = mirror;
    assert_eq!(play(&mut g, "mirror", p), Err(MatchError::Gold));
    assert!(g
        .battle
        .effect_paths
        .iter()
        .all(|path| path.kind != "mirror"));
    g.players[0].gold = 6;
    play(&mut g, "mirror", p).unwrap();
    for viewer in [Team::Blue, Team::Red] {
        let field = g.battle.snapshot_for(viewer);
        let mut mirrors = field
            .effect_paths
            .iter()
            .filter(|path| path.kind == "mirror");
        let cast = mirrors.next().unwrap();
        assert_eq!(cast.team, Team::Blue);
        assert_eq!(cast.path, vec![p]);
        assert_eq!((cast.start, cast.end), (g.tick(), g.tick() + 13));
        assert!(mirrors.next().is_none());
    }
    assert_eq!(
        g.battle.actors[&g.players[0].active[1].unwrap().caster]
            .def
            .key,
        "kayle_ranged"
    );
}

fn practice_field() -> Battle {
    Battle::new(crate::Arena {
        width: 1000.,
        height: 1000.,
        land_obstacles: Vec::new(),
        ground_obstacles: Vec::new(),
    })
    .unwrap()
}
fn target_dummy(hp: i32) -> UnitDef {
    let mut d = UnitDef::melee();
    d.hp = hp;
    d.action = crate::Action::Idle;
    d.speed = 0.;
    d
}

#[test]
fn combat_clock_tracks_resolved_contacts_and_successful_control() {
    use crate::vitals::Change;
    let mut field = practice_field();
    let source = field
        .spawn(Team::Blue, Point::new(300., 300.), UnitDef::melee())
        .unwrap();
    let target = field
        .spawn(Team::Red, Point::new(330., 300.), target_dummy(5000))
        .unwrap();
    field.step(&[]);
    assert!(field.actors[&source].attack.is_some());
    let clock = |b: &Battle, id| b.actors[&id].last_combat_tick;
    assert_eq!(clock(&field, source), None, "windup is not contact");
    let victim = field.actors.get_mut(&target).unwrap();
    victim.effect_shield_until = 100;
    victim.shields.add(100, 100);
    field.commit(vec![Change::new(source, target, -20)]);
    assert_eq!((clock(&field, source), clock(&field, target)), (None, None));
    field.commit(vec![Change::new(source, target, -20)]);
    let hit = Some(field.tick);
    assert_eq!((clock(&field, source), clock(&field, target)), (hit, hit));
    assert_eq!(field.actors[&target].hp, 5000);
    field.step(&[]);
    field.commit(vec![Change::new(source, target, 10)]);
    assert!(field.control(target, Control::Root, 0).is_err());
    assert_eq!(clock(&field, target), hit);
    field
        .control_from(target, Control::Root, source, 30)
        .unwrap();
    let rooted = Some(field.tick);
    field.step(&[]);
    assert_eq!(
        (clock(&field, source), clock(&field, target)),
        (hit, rooted)
    );
    field
        .control_from(target, Control::Root, source, 30)
        .unwrap();
    assert_eq!(clock(&field, target), Some(field.tick));
}

#[test]
fn walking_preserves_attack_intervals_except_on_configured_swings() {
    // Ticks from one release to the next, including the time spent chasing.
    for (key, swing, chase_ticks, expected) in [
        ("darius", 1, 1, 24),
        ("darius", 1, 25, 30), // The interval elapsed while walking. Only windup remains.
        ("ashe", 1, 1, 20),
        ("sett", 1, 1, 12),
        ("sett", 2, 0, 28),
        ("sett", 2, 1, 7),
        ("graves", 1, 1, 4),
        ("tryndamere", 1, 13, 34),
        ("tryndamere", 1, 14, 30),
    ] {
        let mut field = practice_field();
        let p = Point::new(300., 300.);
        let def = units::unit(key);
        let reach = def.radius + def.range + target_dummy(5000).radius;
        let source = field.spawn(Team::Blue, p, def).unwrap();
        let close = p + Point::new(50., 0.);
        let target = field.spawn(Team::Red, close, target_dummy(5000)).unwrap();
        while field.actors[&source].card_state.attacks.swing < swing {
            field.step(&[]);
            assert!(field.tick < 100, "{key} failed to attack");
        }
        let released = field.tick;
        for _ in 0..chase_ticks {
            let before = field.actors[&source].pos;
            field.actors.get_mut(&target).unwrap().pos = before + Point::new(reach + 20., 0.);
            field.step(&[]);
            assert_ne!(field.actors[&source].pos, before, "{key} failed to chase");
        }
        field.actors.get_mut(&target).unwrap().pos =
            field.actors[&source].pos + Point::new(50., 0.);
        while field.actors[&source].card_state.attacks.swing == swing {
            field.step(&[]);
            assert!(
                field.tick - released <= expected,
                "{key} swing {swing} was late"
            );
        }
        assert_eq!(
            field.tick - released,
            expected,
            "{key} swing {swing}, {chase_ticks} chase ticks"
        );
    }
}

#[test]
fn kill_chase_and_repeated_stops_keep_the_next_release_without_replaying_the_tail() {
    use crate::Activity;
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, p, units::unit("darius")).unwrap();
    let victim = field
        .spawn(Team::Red, p + Point::new(50., 0.), target_dummy(1))
        .unwrap();
    let far = p + Point::new(165., 0.);
    let next = field.spawn(Team::Red, far, target_dummy(5000)).unwrap();
    while field.actors[&source].card_state.attacks.swing == 0 {
        field.step(&[]);
        assert!(field.tick < 20);
    }
    let released = field.tick;
    let due = field.actors[&source].next_attack;
    assert!(!field.actors.contains_key(&victim));
    assert!(field.actors[&source].attack.unwrap().released);
    for _ in 0..2 {
        field.actors.get_mut(&next).unwrap().pos = far;
        let before = field.actors[&source].pos;
        field.step(&[]);
        let a = &field.actors[&source];
        assert_eq!(a.activity, Activity::Chase);
        assert_ne!(a.pos, before);
        assert!(a.attack.is_none());
        let stop = a.pos;
        field.actors.get_mut(&next).unwrap().pos = stop + Point::new(60., 0.);
        field.step(&[]);
        let a = &field.actors[&source];
        assert_eq!(a.target, Some(next));
        assert_eq!(a.pos, stop);
        assert_eq!(a.activity, Activity::WaitingToAttack);
        assert!(a.attack.is_none() && a.pending_release().is_none());
        assert_eq!(a.next_attack, due);
    }
    field.control_from(source, Control::Stun, next, 2).unwrap();
    field.step(&[]);
    assert_eq!(field.actors[&source].activity, Activity::Idle);
    let mut windup = false;
    while field.tick < released + 24 {
        field.step(&[]);
        let a = &field.actors[&source];
        if field.tick < released + 24 {
            assert_eq!(a.card_state.attacks.swing, 1);
            assert_eq!(a.next_attack, due);
            if a.activity == Activity::Windup {
                assert!(!a.attack.unwrap().released);
                windup = true;
            }
        }
    }
    assert!(windup);
    assert_eq!(field.actors[&source].card_state.attacks.swing, 2);
}

#[test]
fn control_does_not_refund_a_committed_attack() {
    for control in [
        Control::Stun,
        Control::Freeze,
        Control::Stasis,
        Control::Taunt,
    ] {
        let mut field = practice_field();
        let p = Point::new(300., 300.);
        let source = field.spawn(Team::Blue, p, units::unit("darius")).unwrap();
        let old = field
            .spawn(Team::Red, p + Point::new(50., 0.), target_dummy(5000))
            .unwrap();
        let other = field
            .spawn(Team::Red, p + Point::new(-60., 0.), target_dummy(5000))
            .unwrap();
        for _ in 0..7 {
            field.step(&[]);
        }
        let due = field.actors[&source].next_attack;
        assert_eq!(field.actors[&source].target, Some(old));
        assert!(field.actors[&source].attack.unwrap().released);
        field.control_from(source, control, other, 3).unwrap();
        assert!(field.actors[&source].attack.is_none());
        assert_eq!(field.actors[&source].next_attack, due);
        for step in 1..=24 {
            field.step(&[]);
            let a = &field.actors[&source];
            if control == Control::Taunt && step == 1 {
                assert_eq!(a.target, Some(other));
            }
            assert_eq!(
                a.card_state.attacks.swing,
                if step == 24 { 2 } else { 1 },
                "{control:?} +{step}"
            );
        }
    }
}

#[test]
fn forced_movement_counts_toward_the_existing_attack_interval() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, p, units::unit("darius")).unwrap();
    field
        .spawn(Team::Red, p + Point::new(50., 0.), target_dummy(5000))
        .unwrap();
    for _ in 0..7 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&source].card_state.attacks.swing, 1);
    field
        .displace(source, Point::new(0., 1.), 10., 40., 0.)
        .unwrap();
    for _ in 0..23 {
        field.step(&[]);
    }
    assert_ne!(field.actors[&source].pos, p);
    assert_eq!(field.actors[&source].card_state.attacks.swing, 1);
    field.step(&[]);
    assert_eq!(field.actors[&source].card_state.attacks.swing, 2);
}

#[test]
fn losing_a_target_and_reacquiring_without_walking_preserves_setts_interval() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, p, units::unit("sett")).unwrap();
    let close = p + Point::new(50., 0.);
    let target = field.spawn(Team::Red, close, target_dummy(5000)).unwrap();
    for _ in 0..18 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&source].card_state.attacks.swing, 2);
    field.actors.get_mut(&target).unwrap().pos = Point::new(900., 900.);
    field.step(&[]);
    assert_eq!(field.actors[&source].activity, crate::Activity::Idle);
    field.actors.get_mut(&target).unwrap().pos = close;
    for _ in 0..26 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&source].card_state.attacks.swing, 2);
    field.step(&[]);
    assert_eq!(field.actors[&source].card_state.attacks.swing, 3);
}

#[test]
fn conversion_mark_and_channel_zone_outlive_their_source() {
    let pos = Point::new(300., 300.);
    let mut field = practice_field();
    let azir = field.spawn(Team::Blue, pos, units::unit("azir")).unwrap();
    let foe = field
        .spawn(Team::Red, pos + Point::new(50., 0.), target_dummy(300))
        .unwrap();
    let hit = Attack {
        rules: Some(&roster::rules()["azir"]),
        ..Default::default()
    };
    field.commit(vec![crate::vitals::Change::attack(azir, foe, 1, hit)]);
    field.commit(vec![crate::vitals::Change::new(foe, azir, -9999)]);
    field.commit(vec![crate::vitals::Change::new(0, foe, -9999)]);
    assert!(field
        .actors
        .values()
        .any(|a| a.def.key == "sand_soldier" && a.team == Team::Blue));

    let mut field = practice_field();
    let source = field
        .spawn(Team::Blue, pos, units::unit("malzahar"))
        .unwrap();
    let foe = field
        .spawn(Team::Red, pos + Point::new(60., 0.), target_dummy(1000))
        .unwrap();
    let s = &roster::rules()["malzahar"]["active_skills"][0];
    let hit = Attack {
        rules: Some(&roster::rules()["malzahar"]),
        ability: Some(s),
        ..Default::default()
    };
    field.commit(vec![crate::vitals::Change::attack(source, foe, 10, hit)]);
    assert!(field.actors[&foe].has(Control::Stun));
    field.commit(vec![crate::vitals::Change::new(foe, source, -9999)]);
    assert!(!field.actors[&foe].has(Control::Stun));
    for _ in 0..100 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&foe].hp, 690);
}

#[test]
fn hook_closes_the_gap_and_trap_reveals_once() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field
        .spawn(Team::Blue, p, units::unit("blitzcrank"))
        .unwrap();
    let foe = field
        .spawn(Team::Red, p + Point::new(160., 0.), target_dummy(2000))
        .unwrap();
    for _ in 0..19 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&foe].pos, p + Point::new(160., 0.));
    for _ in 0..18 {
        field.step(&[]);
    }
    assert!((field.actors[&foe].pos - field.actors[&source].pos).length() < 70.);

    let mut field = practice_field();
    let trap = field
        .spawn(Team::Blue, p, units::unit("jack_in_the_box"))
        .unwrap();
    assert!(!field
        .snapshot_for(Team::Red)
        .units
        .iter()
        .any(|u| u.id == trap));
    let foe = field
        .spawn(Team::Red, p + Point::new(80., 0.), target_dummy(1000))
        .unwrap();
    field.step(&[]);
    assert!(field.actors[&foe].has(Control::Stun));
    assert!(field
        .snapshot_for(Team::Red)
        .units
        .iter()
        .any(|u| u.id == trap));
    for _ in 0..22 {
        field.step(&[]);
    }
    assert!(!field.actors[&foe].has(Control::Stun));
    assert!(field.actors[&foe].hp < 1000);
}

#[test]
fn kayn_growth_is_locked_per_seat_and_excludes_already_deployed_units() {
    let mut g = game("kayn", 0);
    let p = Point::new(340., 820.);
    play(&mut g, "kayn", p).unwrap();
    let caster = g.players[0].active[0].unwrap().caster;
    let mut def = target_dummy(1000);
    def.range = 180.;
    let foe = g.battle.spawn(Team::Red, p, def).unwrap();
    let hit = Attack {
        rules: Some(&roster::rules()["kayn"]),
        ..Default::default()
    };
    for _ in 0..4 {
        g.battle
            .commit(vec![crate::vitals::Change::attack(caster, foe, 1, hit)]);
    }
    assert_eq!(g.battle.actors[&caster].def.key, "kayn");
    assert_eq!(
        g.battle.deployment_form("kayn", Team::Blue, 10),
        "kayn_assassin"
    );
    assert_eq!(g.battle.deployment_form("kayn", Team::Red, 10), "kayn");
    g.players[0].gold = 10;
    play(&mut g, "kayn", p).unwrap();
    let new = g.players[0].active[0].unwrap().caster;
    assert_eq!(g.battle.actors[&new].def.key, "kayn_assassin");
    assert_eq!(g.view(Team::Blue).active_cost[0], 1);
}

#[test]
fn twitch_breaks_stealth_on_attack_and_reenters_after_two_idle_seconds() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, p, units::unit("twitch")).unwrap();
    field.commit(vec![crate::vitals::Change::new(0, source, -5)]);
    assert!(field.actors[&source].hidden_until > 0);
    let target = field
        .spawn(Team::Red, p + Point::new(60., 0.), target_dummy(1000))
        .unwrap();
    field.step(&[]);
    assert_eq!(field.actors[&source].hidden_until, 0);
    field.commit(vec![crate::vitals::Change::new(source, target, -9999)]);
    field.step(&[]); // The combat decision cancels the outstanding windup.
    assert_eq!(field.actors[&source].activity, crate::Activity::Idle);
    for _ in 0..39 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&source].hidden_until, 0);
    field.step(&[]);
    assert!(field.actors[&source].hidden_until > 0);
}

#[test]
fn jayce_consumes_his_three_fast_attacks_and_sett_shield_decays() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let mut jayce = units::unit("jayce");
    let s = &roster::rules()["jayce"]["active_skills"][0];
    jayce.skill = Some(abilities::carried(s));
    let source = field.spawn(Team::Blue, p, jayce).unwrap();
    field
        .spawn(Team::Red, p + Point::new(70., 0.), target_dummy(5000))
        .unwrap();
    field.step(&[(
        Team::Blue,
        crate::Cast {
            caster: source,
            aim: Aim::Instant,
        },
    )]);
    assert!(field.actors[&source].rates().1 > 1000);
    for _ in 0..80 {
        field.step(&[]);
    }
    assert!(field.actors[&source].card_state.attacks.swing >= 3);
    assert_eq!(field.actors[&source].rates().1, 1000);
    let mut sett = units::unit("sett");
    sett.skill = Some(abilities::carried(
        &roster::rules()["sett"]["active_skills"][0],
    ));
    let id = field
        .spawn(Team::Blue, p + Point::new(0., 90.), sett)
        .unwrap();
    let max = roster::rules()["sett"]["skill_resource_max"]
        .as_f64()
        .unwrap();
    field
        .actors
        .get_mut(&id)
        .unwrap()
        .gain_resource(max, field.tick);
    field.step(&[(
        Team::Blue,
        crate::Cast {
            caster: id,
            aim: Aim::Instant,
        },
    )]);
    assert_eq!(field.actors[&id].shields.total(), 300);
    for _ in 0..20 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&id].shields.total(), 150);
}

#[test]
fn jayce_external_shields_and_interrupted_field_keep_separate_presentation() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let mut jayce = units::unit("jayce");
    jayce.skill = Some(abilities::carried(
        &roster::rules()["jayce"]["active_skills"][0],
    ));
    let id = field.spawn(Team::Blue, p, jayce).unwrap();
    field
        .spawn(Team::Red, p + Point::new(50., 0.), target_dummy(5000))
        .unwrap();
    field.actors.get_mut(&id).unwrap().effect_shield_until = 100;
    field.step(&[]);
    let actor = &field.actors[&id];
    assert_eq!(actor.attack.unwrap().hyper_charge, Some(false));
    assert!(!actor.attack_sound(field.tick).buff);
    assert!(!actor.visual_state(field.tick).buff);
    assert!(actor
        .audio_states(field.tick)
        .iter()
        .all(|s| s.name != "active_buff"));

    field.actors.get_mut(&id).unwrap().card_state.forms.changed = true;
    field.step(&[(
        Team::Blue,
        crate::Cast {
            caster: id,
            aim: Aim::Instant,
        },
    )]);
    assert!(field.actors[&id]
        .visual_state(field.tick)
        .field_until
        .is_some());
    field.control(id, Control::Freeze, 30).unwrap();
    field.step(&[]);
    let actor = &field.actors[&id];
    assert!(actor.visual_state(field.tick).field_until.is_none());
    assert!(actor
        .audio_states(field.tick)
        .iter()
        .all(|s| s.name != "persistent_area"));
}

#[test]
fn scheduled_deploy_binds_price_and_form_before_the_tenth_tick() {
    let mut game = game("kayle", 0);
    while !game.players[0].view().hand.contains(&"kayle") {
        game.players[0].rotate(0, 0)
    }
    let hand = game.players[0].view();
    let slot = hand.hand.iter().position(|k| *k == "kayle").unwrap();
    let input = Input {
        team: Team::Blue,
        sequence: 1,
        intent: Intent::Play {
            enhanced: false,
            slot: slot as u8,
            version: hand.version,
            point: Point::new(220., 820.),
        },
    };
    assert_eq!(game.schedule(3, input), Err(MatchError::Timing));
    assert_eq!(game.schedule(0, input), Ok(10));
    assert_eq!(game.schedule(0, input), Err(MatchError::Sequence));
    assert_eq!(game.players[0].gold, 10 - hand.costs[slot]);
    assert_eq!(game.players[0].version, hand.version + 1);
    for _ in 1..10 {
        game.step(&[]);
    }
    assert!(game
        .battle
        .actors
        .values()
        .all(|a| a.def.key != "kayle_ranged"));
    game.step(&[]);
    assert!(game
        .battle
        .actors
        .values()
        .any(|a| a.def.key == "kayle_ranged"));
    assert_eq!(game.take_completions(), vec![(Team::Blue, 1, Ok(()))]);
    assert_eq!(game.schedule(0, input), Err(MatchError::Timing));
}
#[test]
fn queued_skill_cancels_on_control_and_refunds_only_a_living_owner() {
    for killed in [false, true] {
        let mut g = game("scuttle_crab", 0);
        play(&mut g, "scuttle_crab", Point::new(260., 820.)).unwrap();
        for _ in 0..24 {
            g.step(&[]);
        }
        let before = g.players[0].view();
        let active = before.active[0].unwrap();
        let input = Input {
            team: Team::Blue,
            sequence: before.acknowledged + 1,
            intent: Intent::Activate {
                slot: 0,
                aim: Aim::Instant,
            },
        };
        let due = g.schedule(g.tick(), input).unwrap();
        let charged = g.players[0].gold;
        assert!(charged < before.gold);
        if killed {
            g.battle.actors.remove(&active.caster);
        } else {
            g.battle
                .control(active.caster, Control::Freeze, 30)
                .unwrap();
        }
        while g.tick() < due {
            g.step(&[]);
        }
        let completion = g.take_completions();
        assert_eq!(completion.len(), 1);
        assert!(completion[0].2.is_err());
        assert_eq!(
            g.players[0].gold,
            if killed { charged } else { before.gold }
        );
    }
}

mod control_rules;
mod movement_intent;
mod production;
mod projectile_targets;
mod shared_rules;

#[test]
fn minion_attack_events_are_identical_for_both_teams() {
    for def in [
        UnitDef::melee(),
        UnitDef::ranged(),
        UnitDef::siege(),
        UnitDef::super_minion(),
    ] {
        let trace = |team: Team| {
            let mut field = practice_field();
            field.classic_attack_nodes = true;
            let p = Point::new(300., 300.);
            let attacker = field.spawn(team, p, def.clone()).unwrap();
            field
                .spawn(team.enemy(), p + Point::new(45., 0.), target_dummy(5000))
                .unwrap();
            let mut events = Vec::new();
            let mut windups = Vec::new();
            for tick in 1..=120 {
                if tick == 3 || tick == 40 {
                    field.actors.get_mut(&attacker).unwrap().empowerment =
                        Some(crate::status::Empowerment {
                            movement: 1000,
                            attack: if tick == 3 { 500 } else { 1800 },
                            damage: 1000,
                            until: 90,
                        });
                }
                field.step(&[]);
                for event in field.drain_events() {
                    let label = match event.fact {
                        Fact::AttackStarted(..) => "start",
                        Fact::AttackReleased { .. } => "release",
                        Fact::Fired(..) => "projectile",
                        Fact::Damage { .. } => "damage",
                        _ => continue,
                    };
                    events.push((tick, label));
                }
                if let Some(attack) = field.actors[&attacker].attack {
                    if attack.start == tick {
                        // Check the full precision clock as well as rounded tick events.
                        windups.push((attack.segment, attack.windup_units));
                    }
                }
            }
            (events, windups)
        };
        let blue = trace(Team::Blue);
        assert!(
            blue.0.iter().filter(|(_, e)| *e == "damage").count() >= 3,
            "{}",
            def.key
        );
        assert!(blue.1.len() >= 3, "{}", def.key);
        assert_eq!(
            blue.0.iter().any(|(_, e)| *e == "projectile"),
            matches!(def.action, crate::Action::Shot { .. })
        );
        assert_eq!(blue, trace(Team::Red), "{}", def.key);
    }
}

#[test]
fn aatrox_moves_during_both_world_ender_transitions_and_waits_to_attack() {
    // The distant tower stays a march target even outside vision.
    for starts_in_range in [false, true] {
        let mut field = practice_field();
        let mut def = units::unit("aatrox");
        def.skill = Some(abilities::carried(
            &roster::rules()["aatrox"]["active_skills"][0],
        ));
        let start = Point::new(100., 300.);
        let sword = field.spawn(Team::Blue, start, def).unwrap();
        let mut tower = target_dummy(50_000);
        tower.role = Role::LaneTower;
        let distance = if starts_in_range { 60. } else { 800. };
        field
            .spawn(Team::Red, start + Point::new(distance, 0.), tower)
            .unwrap();
        let mut previous = start;
        for tick in 1..=236 {
            let cast = [(
                Team::Blue,
                crate::Cast {
                    caster: sword,
                    aim: Aim::Instant,
                },
            )];
            field.step(if tick == 1 { &cast } else { &[] });
            let a = &field.actors[&sword];
            assert_eq!(a.card_state.forms.changed, tick < 221);
            let entering = tick <= 20;
            let reverting = (221..236).contains(&tick);
            if entering || reverting {
                if starts_in_range {
                    assert_eq!(a.activity, Activity::Transforming);
                } else {
                    assert!(matches!(a.activity, Activity::March | Activity::Chase));
                }
                assert!(crate::skills::activation_locked(
                    a,
                    a.def.skill.as_ref().unwrap(),
                    tick
                ));
                let visual = a.visual_state(tick);
                let timing = if entering { (1, 20) } else { (221, 15) };
                assert_eq!(visual.form_start.zip(visual.form_ticks), Some(timing));
                assert!(
                    a.attack.is_none(),
                    "attack during transition at tick {tick}"
                );
            }
            if starts_in_range {
                assert_eq!(
                    a.pos, start,
                    "moved away from a target in reach at tick {tick}"
                );
                if tick == 21 || tick == 236 {
                    assert_eq!(a.attack.unwrap().start, tick);
                }
            } else {
                let step = if tick <= 60 { 52. * 1.3 } else { 52. } / 20.;
                assert!(
                    (a.pos.x - previous.x - step).abs() < 1e-8,
                    "movement at tick {tick}"
                );
            }
            let bursts: Vec<_> = field
                .drain_events()
                .filter_map(|e| match e.fact {
                    Fact::WorldEnderBurst {
                        id,
                        position,
                        opening: true,
                        ..
                    } if id == sword => Some(position),
                    _ => None,
                })
                .collect();
            if tick == 6 {
                assert_eq!(bursts, [previous]);
            } else {
                assert!(bursts.is_empty());
            }
            previous = field.actors[&sword].pos;
        }
    }
}

#[test]
fn world_ender_kills_add_five_seconds_with_a_ten_second_cap_and_renew_haste() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let sword = field.spawn(Team::Blue, p, units::unit("aatrox")).unwrap();
    assert!(field.switch_card_form(sword, true));
    // Include a kill during the opening animation. The ten seconds start at tick 20.
    for (tick, due) in [(5, 220), (160, 320), (161, 361), (161, 361)] {
        while field.tick < tick {
            field.step(&[]);
        }
        let victim = field
            .spawn(Team::Red, p + Point::new(100., 0.), target_dummy(1))
            .unwrap();
        field.drain_events().for_each(drop);
        field.commit(vec![crate::vitals::Change::delivered(sword, victim, -1)]);
        let point = field.actors[&sword].pos;
        assert_eq!(
            field
                .drain_events()
                .filter(|e| matches!(
                    e.fact,
                    Fact::WorldEnderBurst { id, position, opening: false, .. }
                        if id == sword && position == point
                ))
                .count(),
            1
        );
        let a = &field.actors[&sword];
        assert_eq!(a.card_state.forms.timed_form.due.unwrap_or(0), due);
        assert_eq!(
            a.visual_state(tick).form_haste,
            Some((if tick < 160 { 0 } else { 160 }, tick + 60))
        );
        assert_eq!(a.rates().0, 1300);
    }
    while field.tick < 360 {
        field.step(&[]);
        let a = &field.actors[&sword];
        assert!(a.card_state.forms.changed);
        assert_eq!(a.rates().0, if field.tick < 221 { 1300 } else { 1000 });
    }
    field.control(sword, Control::Stun, 20).unwrap();
    field.step(&[]);
    assert!(!field.actors[&sword].card_state.forms.changed);
}

#[test]
fn deathbringer_stance_marks_only_passive_contacts_in_both_forms() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let sword = field.spawn(Team::Blue, p, units::unit("aatrox")).unwrap();
    field
        .spawn(Team::Red, p + Point::new(55., 0.), target_dummy(80_000))
        .unwrap();
    for (form, expected) in [
        (false, [false, false, false, true]),
        (true, [true, false, false, true]),
    ] {
        if form {
            assert!(field.switch_card_form(sword, true));
        }
        let mut hits = vec![];
        for _ in 0..150 {
            field.step(&[]);
            for event in field.drain_events() {
                if let Fact::Damage {
                    source,
                    contact: Some(hit),
                    ..
                } = event.fact
                {
                    if source == sword {
                        hits.push(hit.passive);
                    }
                }
            }
            if hits.len() == expected.len() {
                break;
            }
        }
        assert_eq!(hits, expected);
    }
}

#[test]
fn sword_release_tracks_the_selected_clip_and_speed_changes_during_windup() {
    let mut field = practice_field();
    let p = Point::new(300., 300.);
    let sword = field.spawn(Team::Blue, p, units::unit("aatrox")).unwrap();
    field
        .spawn(Team::Red, p + Point::new(30., 0.), target_dummy(5000))
        .unwrap();
    let mut releases = Vec::new();
    while releases.len() < 4 {
        field.step(&[]);
        for event in field.drain_events().collect::<Vec<_>>() {
            if matches!(event.fact, crate::Fact::AttackReleased { source, .. } if source == sword) {
                let t = field.actors[&sword].attack.unwrap();
                releases.push((event.tick, t.segment, t.windup_units));
            }
        }
        assert!(field.tick < 90);
    }
    assert_eq!(
        releases.iter().map(|r| r.1).collect::<Vec<_>>(),
        [0, 1, 2, 3]
    );
    assert!(releases[0].2 > releases[1].2 && releases[1].2 > releases[2].2);
    assert!(releases[3].2 > releases[0].2);
    for pair in releases.windows(2) {
        assert_eq!(pair[1].0 - pair[0].0, 22);
    }

    for (rate, expected_delta) in [(500, 12), (2000, 3)] {
        let mut field = practice_field();
        let sword = field.spawn(Team::Blue, p, units::unit("aatrox")).unwrap();
        field
            .actors
            .get_mut(&sword)
            .unwrap()
            .card_state
            .attacks
            .swing = 3;
        field
            .spawn(Team::Red, p + Point::new(30., 0.), target_dummy(5000))
            .unwrap();
        for _ in 0..3 {
            field.step(&[]);
        }
        let before = field.actors[&sword].attack.unwrap();
        field.actors.get_mut(&sword).unwrap().empowerment = Some(crate::status::Empowerment {
            movement: 1000,
            attack: rate,
            damage: 1000,
            until: 100,
        });
        let mut progress = before.progress;
        let from = field.tick;
        loop {
            field.step(&[]);
            let t = field.actors[&sword].attack.unwrap();
            assert_eq!((t.start, t.segment), (before.start, 3));
            assert!(t.progress >= progress);
            progress = t.progress;
            if t.released {
                break;
            }
            assert!(field.tick - from <= expected_delta);
        }
        assert_eq!(field.tick - from, expected_delta);
        assert_eq!(progress, 1000);
    }
}

#[test]
fn gnar_wallop_stays_planted_in_a_crowd_and_hits_its_marked_strip() {
    use crate::timeline::Origin;
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let gnar = field.spawn(Team::Blue, pos, units::unit("gnar")).unwrap();
    let neighbor = field
        .spawn(Team::Blue, pos + Point::new(0., 26.), target_dummy(500))
        .unwrap();
    let mut dummy = target_dummy(500);
    dummy.radius = 1.;
    let targets = [(249., 39.), (252., 0.), (100., 42.)].map(|(x, y)| {
        field
            .spawn(Team::Red, pos + Point::new(x, y), dummy.clone())
            .unwrap()
    });
    let direction = Point::new(1., 0.);
    field.actors.get_mut(&gnar).unwrap().facing = direction;
    let ctx = Origin {
        caster: gnar,
        team: Team::Blue,
        origin: pos,
        source_pos: pos,
        direction,
    };
    field.card_ability(
        ctx,
        &roster::rules()["gnar"]["active_skills"][0],
        &mut Vec::new(),
    );
    for tick in 1..24 {
        field.step(&[]);
        let a = &field.actors[&gnar];
        assert_eq!(a.def.radius, 30.);
        assert_eq!(a.pos, pos);
        assert!(a.attack.is_none());
        assert_eq!(a.facing, direction);
        let inside = &field.actors[&targets[0]];
        assert_eq!(inside.hp, if tick < 12 { 500 } else { 380 });
        assert_eq!(inside.has(crate::Control::Stun), tick >= 12);
        let hit_sounds = field
            .drain_events()
            .filter(|e| {
                matches!(
                    e.fact,
                    Fact::ActionPhase {
                        source, phase, ..
                    } if source.audio_cue(phase) == Some("transform_active:hit")
                )
            })
            .count();
        assert_eq!(hit_sounds, usize::from(tick == 12));
        assert!(targets[1..].iter().all(|id| field.actors[id].hp == 500));
    }
    assert!(field.actors[&neighbor].pos.y > pos.y + 26.);
}

#[test]
fn gnar_wallop_uses_the_current_front_edge_and_fixed_dimensions() {
    use crate::timeline::Origin;
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let direction = Point::new(1., 0.);
    let gnar = field.spawn(Team::Blue, pos, units::unit("gnar")).unwrap();
    let mut dummy = target_dummy(500);
    dummy.radius = 1.;
    let targets = [(32., 39.), (258., 39.), (261., 0.), (120., 42.), (100., 0.)].map(|(x, y)| {
        field
            .spawn(Team::Red, pos + Point::new(x, y), dummy.clone())
            .unwrap()
    });
    field.actors.get_mut(&gnar).unwrap().facing = direction;
    let ctx = Origin {
        caster: gnar,
        team: Team::Blue,
        origin: pos,
        source_pos: pos,
        direction,
    };
    field.card_ability(
        ctx,
        &roster::rules()["gnar"]["active_skills"][0],
        &mut Vec::new(),
    );
    for _ in 0..11 {
        field.step(&[]);
    }
    // A size buff arrives after cast start. The strip now spans X 39..259, Y ±40.
    // A protected unit inside the strip must not emit a Wallop contact.
    field
        .actors
        .get_mut(&targets[4])
        .unwrap()
        .effect_shield_until = 100;
    let radius = 30. * 1.3;
    field.actors.get_mut(&gnar).unwrap().def.radius = radius;
    field.step(&[]);
    assert_eq!(
        targets.map(|id| field.actors[&id].hp),
        [500, 380, 500, 500, 500]
    );
    let mut contacts = Vec::new();
    let impacts: Vec<_> = field
        .drain_events()
        .filter_map(|event| match event.fact {
            Fact::SkillImpact {
                caster, position, ..
            } if caster == gnar => Some(position),
            Fact::SpellContact {
                key: "gnar_wallop_hit",
                target,
                ..
            } => {
                contacts.push(target);
                None
            }
            _ => None,
        })
        .collect();
    assert_eq!(impacts, [pos + direction * radius]);
    assert_eq!(contacts, [targets[1]]);
}

#[test]
fn gnar_boomerang_in_flight_and_headbutt_use_their_released_form() {
    for role in [Role::Troop, Role::Building, Role::LaneTower, Role::Nexus] {
        let mut field = practice_field();
        let pos = Point::new(300., 300.);
        let gnar = field.spawn(Team::Blue, pos, units::unit("gnar")).unwrap();
        let mut dummy = target_dummy(1000);
        dummy.role = role;
        let target = field
            .spawn(Team::Red, pos + Point::new(140., 0.), dummy)
            .unwrap();
        while field.shots.is_empty() {
            field.step(&[]);
            assert!(field.tick < 20);
        }
        assert!(field.switch_card_form(gnar, true));
        let end = field.actors[&gnar]
            .card_state
            .forms
            .transition
            .unwrap()
            .end();
        while field.tick + 1 < end {
            field.step(&[]);
            assert!(field.actors[&gnar].attack.is_none());
        }
        assert_eq!(field.actors[&gnar].pos, pos);
        assert_eq!(field.actors[&target].hp, 950);
        assert_eq!(field.actors[&gnar].card_state.forms.hits, 0);
        while field.actors[&target].hp == 950 {
            field.step(&[]);
            assert!(field.tick < end + 100);
        }
        let attack = field.actors[&gnar].attack.unwrap();
        let (role_name, damage) = if role.structure() {
            ("attack_structure", 128)
        } else {
            ("attack", 85)
        };
        assert_eq!(attack.role, Some(role_name));
        assert_eq!(field.actors[&target].hp, 950 - damage);
        assert_eq!(field.actors[&gnar].card_state.forms.hits, 1);
    }
}

#[test]
fn deathbringer_waits_through_buildings_and_releases_on_a_unit() {
    for role in [Role::Building, Role::LaneTower, Role::Nexus] {
        for transformed in [false, true] {
            let mut field = practice_field();
            let pos = Point::new(300., 300.);
            let sword = field.spawn(Team::Blue, pos, units::unit("aatrox")).unwrap();
            if transformed {
                assert!(field.switch_card_form(sword, true));
            }
            field.actors.get_mut(&sword).unwrap().hp = 200;
            let mut building = target_dummy(8000);
            building.role = role;
            let target = field
                .spawn(Team::Red, pos + Point::new(55., 0.), building)
                .unwrap();
            let swings = if transformed { 3 } else { 6 };
            let mut segments = vec![];
            while segments.len() < swings {
                field.step(&[]);
                for event in field.drain_events().collect::<Vec<_>>() {
                    if let Fact::Damage {
                        source,
                        target: victim,
                        requested,
                        contact: Some(hit),
                        ..
                    } = event.fact
                    {
                        if source == sword {
                            assert_eq!((victim, requested, hit.passive), (target, 88, false));
                            segments.push(hit.segment);
                        }
                    }
                }
                assert!(field.tick < 155);
            }
            let expected: &[u32] = if transformed {
                &[1, 2, 1]
            } else {
                &[0, 1, 2, 0, 1, 2]
            };
            assert_eq!(segments, expected);
            assert_eq!(field.actors[&sword].hp, 200);
            assert!(
                field.actors[&sword]
                    .visual_state(field.tick)
                    .deathbringer_ready
            );
            // Switch while winding up another ordinary attack on the building.
            while field.actors[&sword].pending_release().is_none() {
                field.step(&[]);
            }
            field.actors.remove(&target);
            let unit = field
                .spawn(Team::Red, pos + Point::new(55., 0.), target_dummy(1000))
                .unwrap();
            while field.actors[&unit].hp == 1000 {
                field.step(&[]);
                assert!(field.tick < 192);
            }
            assert_eq!(field.actors[&unit].hp, 812);
            assert_eq!(field.actors[&sword].hp, if transformed { 294 } else { 256 });
            assert!(
                !field.actors[&sword]
                    .visual_state(field.tick)
                    .deathbringer_ready
            );
        }
    }
}

#[test]
fn damage_to_structures_contributes_no_lifesteal_or_fractional_carry() {
    use crate::vitals::Change;
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let source = field.spawn(Team::Blue, pos, target_dummy(100)).unwrap();
    field.actors.get_mut(&source).unwrap().hp = 30;
    for role in [Role::Building, Role::LaneTower, Role::Nexus, Role::Troop] {
        let mut def = target_dummy(100);
        def.role = role;
        let target = field
            .spawn(Team::Red, pos + Point::new(100., 0.), def)
            .unwrap();
        field.commit(vec![Change::skill_hit(source, target, 5, 0.5)]);
        assert_eq!(field.actors[&target].hp, 95);
        field.actors.remove(&target);
        assert_eq!(
            field.actors[&source].hp,
            if role.structure() { 30 } else { 32 }
        );
        assert_eq!(
            field.actors[&source].steal_carry,
            if role.structure() { 0 } else { 500 }
        );
    }
}

#[test]
fn sun_disc_builds_for_three_seconds_and_reaches_both_bridge_lane_towers() {
    for (lane, x, y, in_range) in [
        (0, 140., 740., true),
        (1, 580., 740., true),
        (0, 140., 780., false),
        (1, 580., 780., false),
    ] {
        let mut g = game("sun_disc", 0);
        play(&mut g, "sun_disc", Point::new(x, y)).unwrap();
        assert_eq!(g.players[0].gold, 3);
        let caster = g.players[0].active[0].unwrap().caster;
        let tower = g.towers[1][lane];
        let a = &g.battle.actors[&caster];
        assert_eq!(a.pos, Point::new(x, y));
        let ready = a.ready_tick;
        assert_eq!(ready - a.deploy_start, 60);
        assert_eq!(a.def.lifecycle.decay_ticks, 800);
        let mut starts = Vec::new();
        let mut shots = Vec::new();
        let mut hit = false;
        while g.tick() < ready + 55 {
            g.step(&[]);
            for event in g.drain_events() {
                match event.fact {
                    Fact::AttackStarted(id, target) if id == caster && target == tower => {
                        starts.push(event.tick);
                    }
                    Fact::Fired(id, target, _) if id == caster && target == tower => {
                        shots.push(event.tick);
                    }
                    Fact::Damage { source, target, .. } if source == caster && target == tower => {
                        hit = true;
                    }
                    _ => {}
                }
            }
        }
        if in_range {
            assert_eq!(starts, [ready, ready + 30]);
            assert_eq!(shots, [ready + 3, ready + 33]);
        } else {
            assert!(starts.is_empty() && shots.is_empty());
        }
        assert_eq!(hit, in_range);
    }
}

#[test]
fn sun_disc_on_own_ruins_still_snaps_and_skips_decay() {
    let mut g = game("sun_disc", 0);
    g.battle.actors.remove(&g.towers[0][0]);
    play(&mut g, "sun_disc", Point::new(141., 1019.)).unwrap();
    let caster = g.players[0].active[0].unwrap().caster;
    let a = &g.battle.actors[&caster];
    assert_eq!(a.pos, Point::new(140., 1020.));
    assert_eq!(a.ready_tick - a.deploy_start, 60);
    assert_eq!(a.def.lifecycle.decay_ticks, 0);
    for _ in 0..100 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&caster].hp, 1200);
}

#[test]
fn solar_aegis_only_protects_friendly_troops_touching_the_shield_circle() {
    use crate::{vitals::Change, Layer, Role};
    let mut g = game("sun_disc", 0);
    play(&mut g, "sun_disc", Point::new(380., 820.)).unwrap();
    let caster = g.players[0].active[0].unwrap().caster;
    let a = &g.battle.actors[&caster];
    assert_eq!(a.def.radius, 50.);
    let origin = a.pos;
    let ready = a.ready_tick;
    while g.tick() <= ready {
        g.step(&[]);
    }
    let mut spawn = |team, x, y, role, layer| {
        let mut d = target_dummy(2200);
        d.role = role;
        d.layer = layer;
        d.radius = 10.;
        g.battle.spawn(team, origin + Point::new(x, y), d).unwrap()
    };
    let edge = spawn(Team::Blue, 280., 0., Role::Troop, Layer::Air);
    let outside = spawn(Team::Blue, -280.01, 0., Role::Troop, Layer::Air);
    let ally = spawn(Team::Blue, 90., 0., Role::Troop, Layer::Ground);
    let enemy = spawn(Team::Red, -90., 0., Role::Troop, Layer::Ground);
    let other = spawn(Team::Blue, 0., 90., Role::Building, Layer::Ground);
    let tower = spawn(Team::Blue, 0., -90., Role::LaneTower, Layer::Ground);
    let nexus = spawn(Team::Blue, 0., 125., Role::Nexus, Layer::Ground);
    g.players[0].gold = 10;
    cast(&mut g).unwrap();
    for id in [caster, enemy, outside, other, tower, nexus] {
        assert_eq!(g.battle.actors[&id].shields.total(), 0, "id {id}");
    }
    let (start, source) = g.battle.actors[&ally].shields.solar_aegis().unwrap();
    assert_eq!(source, caster);
    for id in [ally, edge] {
        let unit = &g.battle.actors[&id];
        assert_eq!(unit.shields.total(), 180);
        assert!(unit
            .audio_states(g.tick())
            .iter()
            .any(|s| s.name == "solar_aegis" && s.looping && s.serial == start));
    }
    let b = &mut g.battle;
    b.actors.get_mut(&ally).unwrap().shields.add(20, start + 10);
    b.commit(vec![Change::delivered(enemy, ally, -20)]);
    assert!(!b.effect_paths.iter().any(|p| p.kind == "solar_block"));
    assert_eq!(b.actors[&ally].shields.total(), 180);
    b.commit(vec![Change::delivered(enemy, ally, -80)]);
    assert_eq!(b.actors[&ally].shields.total(), 100);
    assert!(b.actors[&ally].shields.solar_aegis().is_some());
    b.commit(vec![Change::delivered(enemy, ally, -100)]);
    assert!(!b.effect_paths.iter().any(|p| p.kind == "solar_block"));
    assert!(b.actors[&ally].shields.solar_aegis().is_none());
    assert_eq!(b.actors[&edge].shields.total(), 180);
    b.commit(vec![Change::delivered(enemy, caster, -5000)]);
    b.step(&[]);
    let death = b
        .effect_paths
        .iter()
        .find(|p| p.kind == "sun_disc" && p.owner == caster)
        .unwrap();
    assert!(!b.actors.contains_key(&caster));
    let origin = death.start;
    assert_eq!(death.pose.as_ref().unwrap().cast_end, origin + 16);
    assert_eq!(death.end, origin + 24);
    let has_debris = |b: &crate::Battle| {
        b.effect_paths
            .iter()
            .any(|p| p.kind == "sun_disc" && p.owner == caster)
    };
    // begin_step retires the path just before advancing beyond its exclusive end.
    while b.tick < origin + 24 {
        b.step(&[]);
    }
    assert!(has_debris(b));
    b.step(&[]);
    assert!(!has_debris(b));
    while b.tick < start + 119 {
        b.step(&[]);
    }
    assert_eq!(b.actors[&edge].shields.total(), 180);
    b.step(&[]);
    assert_eq!(b.actors[&edge].shields.total(), 0);
}

mod spell_selection;
