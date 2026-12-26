use super::*;

fn draw(g: &mut ClassicMatch, key: &str) -> (HandView, usize) {
    for _ in 0..5 {
        let hand = g.view(Team::Blue).own;
        if let Some(slot) = hand.hand.iter().position(|&name| name == key) {
            return (hand, slot);
        }
        g.players[0].rotate(0, 0);
    }
    panic!("missing {key}");
}

fn command(hand: &HandView, slot: usize, enhanced: bool) -> Input {
    Input {
        team: Team::Blue,
        sequence: hand.acknowledged + 1,
        intent: Intent::Play {
            slot: slot as u8,
            version: hand.version,
            point: Point::new(340., 860.),
            enhanced,
        },
    }
}

#[test]
fn spell_payment_and_release_are_bound_to_each_hand_command() {
    let mut spells = 0;
    for card in battle_cards()
        .iter()
        .filter(|c| matches!(c.play, Play::CardSpell(..)))
    {
        spells += 1;
        for enhanced in [false, true] {
            let mut g = game(card.key, 0);
            let (hand, slot) = draw(&mut g, card.key);
            let offer = hand.spell_options[slot].unwrap();
            assert_eq!(
                (offer.slot, Some(offer.skill), offer.cost),
                (0, card.skill_key, card.skill_cost)
            );
            assert_eq!(hand.costs[slot], card.cost);
            let cost = card.cost + if enhanced { card.skill_cost } else { 0 };
            let input = command(&hand, slot, enhanced);
            assert_eq!(g.schedule(0, input), Ok(COMMAND_DELAY));
            assert_eq!(g.players[0].gold, 10 - cost);
            assert_eq!(g.players[0].version, hand.version + 1);
            assert_eq!(g.schedule(0, input), Err(MatchError::Sequence));
            let stale = Input {
                sequence: input.sequence + 1,
                ..input
            };
            assert_eq!(g.schedule(0, stale), Err(MatchError::StaleHand));
            for _ in 0..COMMAND_DELAY {
                g.step(&[]);
            }
            let releases: Vec<_> = g
                .drain_events()
                .filter_map(|e| match e.fact {
                    Fact::SpellPlayed { key, enhanced, .. } => Some((key, enhanced, e.tick)),
                    _ => None,
                })
                .collect();
            assert_eq!(releases, [(card.key, enhanced, COMMAND_DELAY)]);
            assert_eq!(g.players[0].gold, 10 - cost);
            assert!(g.players[0].active[0].is_none());
        }
    }
    assert_eq!(spells, 19);
}

#[test]
fn rejected_enhancement_cannot_spend_rotate_or_silently_downgrade() {
    let mut g = game("heal", 0);
    g.players[0].gold = 2;
    let (hand, slot) = draw(&mut g, "heal");
    assert_eq!(
        g.schedule(0, command(&hand, slot, true)),
        Err(MatchError::Gold)
    );
    let after = g.players[0].view();
    assert_eq!(
        (after.gold, after.version, after.last),
        (2, hand.version, None)
    );
    assert!(g.pending.is_empty());
    assert_eq!(
        g.schedule(0, command(&after, slot, false)),
        Ok(COMMAND_DELAY)
    );
    assert_eq!(g.players[0].gold, 0);

    for key in ["heal", "scuttle_crab"] {
        let mut g = game(key, 0);
        if key == "heal" {
            g.players[0].deck.swap(0, 3);
        }
        let (hand, slot) = draw(&mut g, key);
        assert!(hand.spell_options[slot].is_none());
        assert_eq!(
            g.schedule(0, command(&hand, slot, true)),
            Err(MatchError::NoAbility)
        );
        assert_eq!(g.players[0].gold, hand.gold);
        assert!(g.pending.is_empty());
    }
    let mut g = game("final_spark", 0);
    let (hand, slot) = draw(&mut g, "final_spark");
    let mut invalid = command(&hand, slot, true);
    if let Intent::Play { point, .. } = &mut invalid.intent {
        point.y = 200.;
    }
    assert_eq!(g.schedule(0, invalid), Err(MatchError::Placement));
    assert_eq!(
        (g.players[0].gold, g.players[0].version),
        (10, hand.version)
    );
}

#[test]
fn mirror_buys_its_own_spell_variant_without_inheriting_previous_payment() {
    for enhanced in [true, false] {
        let mut g = game("heal", 0);
        g.players[0].deck[1] = *battle_cards().iter().find(|c| c.key == "mirror").unwrap();
        let pos = Point::new(340., 860.);
        play_mode(&mut g, "heal", pos, !enhanced).unwrap();
        let (hand, slot) = draw(&mut g, "mirror");
        assert_eq!(hand.costs[slot], 2);
        assert_eq!(hand.spell_options[slot].unwrap().slot, 1);
        play_mode(&mut g, "mirror", pos, enhanced).unwrap();
        assert_eq!(g.players[0].gold, 5);
        for _ in 0..deployment::mirror_charge_ticks() {
            g.step(&[]);
        }
        let choices: Vec<_> = g
            .drain_events()
            .filter_map(|e| match e.fact {
                Fact::SpellPlayed { enhanced, .. } => Some(enhanced),
                _ => None,
            })
            .collect();
        assert_eq!(choices, [!enhanced, enhanced]);
    }
}

#[test]
fn building_keeps_its_site_and_separates_troops_on_either_team() {
    for key in ["gold_ward", "target_dummy", "inhibitor"] {
        for side in [Team::Blue, Team::Red] {
            let mut g = game(key, 0);
            let (hand, slot) = draw(&mut g, key);
            let tile = g
                .cell(Point::new(340., 860.), Team::Blue, Some(&units::unit(key)))
                .unwrap();
            let mut troop = units::unit("melee_minion");
            troop.speed = 0.;
            let a = g.battle.spawn(side, tile, troop).unwrap();
            g.battle.actors.get_mut(&a).unwrap().ready_tick = 99;
            g.schedule(0, command(&hand, slot, false)).unwrap();
            let paid = hand.gold - hand.costs[slot];
            for _ in 1..COMMAND_DELAY {
                g.step(&[]);
                assert_eq!(g.battle.actors[&a].pos, tile);
            }
            g.step(&[]);
            assert_eq!(
                g.take_seat_completions(),
                [(0, hand.acknowledged + 1, Ok(()))]
            );
            let building = g.battle.actors.values().find(|b| b.def.key == key).unwrap();
            let actor = &g.battle.actors[&a];
            assert_eq!(building.pos, tile);
            assert!((actor.pos - tile).length() >= actor.def.radius + building.def.radius + 1.5);
            let after = g.view(Team::Blue).own;
            assert_eq!(
                (after.gold, after.hand[slot], after.last),
                (paid, hand.next, Some(key))
            );
        }
    }
}

#[test]
fn simultaneous_buildings_claim_distinct_sites_in_command_order() {
    let mut g = game("target_dummy", 0);
    let (before, slot) = draw(&mut g, "target_dummy");
    let other = (slot + 1) % 4;
    let idx = g.players[0].lookup(other as u8, before.version).unwrap();
    g.players[0].deck[idx] = *battle_cards()
        .iter()
        .find(|c| c.key == "gold_ward")
        .unwrap();
    g.schedule(0, command(&before, slot, false)).unwrap();
    let after = g.view(Team::Blue).own;
    g.schedule(0, command(&after, other, false)).unwrap();
    for _ in 0..COMMAND_DELAY {
        g.step(&[]);
    }
    let done = g.take_seat_completions();
    assert_eq!(done.len(), 2);
    assert!(done.iter().all(|e| e.2.is_ok()));
    let site = |key| {
        g.battle
            .actors
            .values()
            .find(|a| a.def.key == key)
            .unwrap()
            .pos
    };
    assert_eq!(site("target_dummy"), Point::new(360., 880.));
    assert_eq!(site("gold_ward"), Point::new(360., 800.));
    assert_eq!(g.players[0].gold, after.gold - after.costs[other]);
}

#[test]
fn conflict_replays_independent_orders_and_cancels_only_dependent_draws() {
    for case in ["mirror", "new_card", "independent"] {
        let mut g = game("target_dummy", 0);
        // Two legal 2x2 sites. Only exhaustion of both should cause a refund.
        g.map.sides[0].home = [(8, 21), (4, 20)]
            .map(|(x, y)| Tiles {
                x,
                y,
                width: 2,
                height: 2,
            })
            .to_vec();
        let (hand, slot) = draw(&mut g, "target_dummy");
        let other = (slot + 1) % 4;
        if case != "new_card" {
            let idx = g.players[0].lookup(other as u8, hand.version).unwrap();
            let key = match case {
                "independent" => "zap",
                _ => "mirror",
            };
            g.players[0].deck[idx] = *battle_cards().iter().find(|c| c.key == key).unwrap();
        } else {
            let idx = g.players[0]
                .deck
                .iter()
                .position(|c| c.key == hand.next)
                .unwrap();
            g.players[0].deck[idx] = *battle_cards().iter().find(|c| c.key == "zap").unwrap();
        }
        let before = g.view(Team::Blue).own;
        let first = command(&before, slot, false);
        g.schedule(0, first).unwrap();
        let second = g.view(Team::Blue).own;
        let mut follow = command(
            &second,
            if case == "new_card" { slot } else { other },
            false,
        );
        if let Intent::Play { point, .. } = &mut follow.intent {
            *point = Point::new(180., 820.)
        }
        g.schedule(0, follow).unwrap();
        for site in [Point::new(360., 880.), Point::new(200., 840.)] {
            let blocker = g
                .battle
                .spawn(Team::Blue, site, units::unit("melee_minion"))
                .unwrap();
            g.battle.control(blocker, Control::Stasis, 99).unwrap();
        }
        for _ in 0..COMMAND_DELAY {
            g.step(&[]);
        }
        let done = g.take_seat_completions();
        assert_eq!(done.len(), 2);
        assert_eq!([done[0].1, done[1].1], [first.sequence, follow.sequence]);
        let after = g.view(Team::Blue).own;
        assert!(g.pending.is_empty());
        let board = serde_json::json!(g.stats());
        let played = &board["seats"][0]["cards"];
        if case == "mirror" || case == "new_card" {
            assert_eq!(played, &serde_json::json!([]));
            assert_eq!(done[0].2, Err(MatchError::Placement));
            assert_eq!(done[1].2, Err(MatchError::StaleHand));
            assert_eq!(
                (after.hand, after.next, after.gold, after.last),
                (before.hand, before.next, before.gold, before.last)
            );
        } else {
            assert_eq!(played.as_array().unwrap().len(), 1);
            assert_eq!(played[0]["key"], before.hand[other]);
            assert_eq!(played[0]["gold"], before.costs[other]);
            let mut expected = before.hand;
            expected[other] = before.next;
            assert_eq!(
                (after.hand, after.last, after.gold),
                (expected, Some(before.hand[other]), 10 - before.costs[other])
            );
            assert_eq!(done[0].2, Err(MatchError::Placement));
            assert_eq!(done[1].2, Ok(()));
        }
    }
}

#[test]
fn admission_cannot_reveal_a_pending_entrance_or_reorder_a_seats_draws() {
    let mut g = game("target_dummy", 0);
    let (hand, slot) = draw(&mut g, "target_dummy");
    let body = units::unit("target_dummy");
    let tile = g
        .cell(Point::new(340., 860.), Team::Blue, Some(&body))
        .unwrap();
    let blocker = g
        .battle
        .spawn(Team::Red, tile, units::unit("melee_minion"))
        .unwrap();
    g.battle.control(blocker, Control::Stasis, 99).unwrap();
    let a = g.battle.actors.get_mut(&blocker).unwrap();
    a.ready_tick = 99;
    a.deploy_start = 99;
    for team in [Team::Blue, Team::Red] {
        let visible = g
            .battle
            .snapshot_for(team)
            .units
            .iter()
            .any(|u| u.id == blocker);
        assert_eq!(visible, team == Team::Red);
        assert_eq!(g.battle.can_place(tile, &body, Some(team)), !visible);
    }
    assert!(!g.battle.can_place(tile, &body, None));
    assert_eq!(
        g.schedule(1, command(&hand, slot, false)),
        Ok(COMMAND_DELAY + 1)
    );
    let projected = g.view(Team::Blue).own;
    assert_eq!(
        g.schedule(0, command(&projected, slot, false)),
        Err(MatchError::Timing)
    );
    assert_eq!(g.view(Team::Blue).own, projected);
    for _ in 0..=COMMAND_DELAY {
        g.step(&[]);
    }
    assert_eq!(
        g.take_seat_completions(),
        [(0, hand.acknowledged + 1, Ok(()))]
    );
    assert_eq!(g.view(Team::Blue).own.hand[slot], hand.next);
    assert_eq!(g.players[0].gold, hand.gold - hand.costs[slot]);
    assert_eq!(g.battle.actors[&blocker].pos, tile);
    assert!(g
        .battle
        .actors
        .values()
        .any(|a| a.def.key == "target_dummy" && a.pos == Point::new(360., 840.)));
}

#[test]
fn mirror_waits_twice_without_blocking_following_cards() {
    for enhanced in [false, true] {
        let mut g = game("heal", 0);
        g.players[0].deck[1] = *battle_cards().iter().find(|c| c.key == "mirror").unwrap();
        play(&mut g, "heal", Point::new(340., 860.)).unwrap();
        g.drain_events().for_each(drop);
        let (hand, slot) = draw(&mut g, "mirror");
        let other = (slot + 1) % 4;
        let idx = g.players[0].lookup(other as u8, hand.version).unwrap();
        g.players[0].deck[idx] = *battle_cards().iter().find(|c| c.key == "zap").unwrap();
        let start = g.tick();
        let order = command(&hand, slot, enhanced);
        assert_eq!(g.schedule(start, order), Ok(start + 10));
        let mut played = vec![];
        let mut completed = vec![];
        for elapsed in 1..=68 {
            if elapsed == 4 {
                let view = g.view(Team::Blue).own;
                assert_eq!(
                    g.schedule(g.tick(), command(&view, other, false)),
                    Ok(start + 13)
                );
            }
            g.step(&[]);
            for team in [Team::Blue, Team::Red] {
                let view = g.view(team);
                let marks: Vec<_> = view
                    .field
                    .effect_paths
                    .iter()
                    .filter(|p| p.kind == "mirror")
                    .collect();
                assert_eq!(marks.len(), usize::from((10..=67).contains(&elapsed)));
                if let Some(m) = marks.first() {
                    assert_eq!((m.start, m.impact), (start + 10, start + 20));
                    assert_eq!(m.end > m.impact, elapsed >= 20);
                    assert_eq!(m.source_kind.is_some(), enhanced);
                }
            }
            completed.extend(g.take_completions().into_iter().map(|(_, seq, res)| {
                res.unwrap();
                (seq, elapsed)
            }));
            played.extend(g.drain_events().filter_map(|e| match e.fact {
                Fact::SpellPlayed { key, enhanced, .. } => Some((key, enhanced, elapsed)),
                _ => None,
            }));
        }
        assert_eq!(played, [("zap", false, 13), ("heal", enhanced, 20)]);
        assert_eq!(completed, [(order.sequence + 1, 13), (order.sequence, 20)]);
        assert_eq!(g.players[0].last_card().unwrap().key, "zap");
    }
}

#[test]
fn mirror_rechecks_the_site_without_recharging_or_refunding() {
    for (when, blocker, stasis, y) in [
        (1, "target_dummy", false, 800.),
        (11, "target_dummy", false, 800.),
        (11, "melee_minion", false, 880.),
        (1, "melee_minion", true, 840.),
        (11, "melee_minion", true, 840.),
    ] {
        let mut g = game("target_dummy", 0);
        g.players[0].deck[1] = *battle_cards().iter().find(|c| c.key == "mirror").unwrap();
        play(&mut g, "target_dummy", Point::new(180., 820.)).unwrap();
        let (hand, slot) = draw(&mut g, "mirror");
        let order = command(&hand, slot, false);
        g.schedule(g.tick(), order).unwrap();
        let original = Point::new(360., 880.);
        let site = Point::new(360., y);
        let mut mark_id = 0;
        let mut block = 0;
        for step in 1..=20 {
            if step == when {
                block = g
                    .battle
                    .spawn(Team::Blue, original, units::unit(blocker))
                    .unwrap();
                g.battle.actors.get_mut(&block).unwrap().ready_tick = 999;
                if stasis {
                    g.battle.control(block, Control::Stasis, 99).unwrap();
                }
            }
            g.step(&[]);
            if step < 20 {
                assert!(g.take_completions().is_empty());
            }
            if step == 10 || step == 20 {
                let marks: Vec<_> = g
                    .battle
                    .effect_paths
                    .iter()
                    .filter(|p| p.kind == "mirror")
                    .collect();
                assert_eq!(marks.len(), 1);
                let mark = marks[0];
                assert_eq!(mark.path[0], if step < when { original } else { site });
                if step == 10 {
                    mark_id = mark.owner;
                }
                assert_eq!(mark.owner, mark_id);
                assert_eq!(mark.end > mark.impact, step == 20);
            }
        }
        assert_eq!(g.take_completions(), [(Team::Blue, order.sequence, Ok(()))]);
        assert_eq!(g.players[0].gold, hand.gold - hand.costs[slot]);
        assert_eq!(g.view(Team::Blue).own.hand[slot], hand.next);
        assert!(g
            .battle
            .actors
            .values()
            .any(|a| a.id != block && a.def.key == "target_dummy" && a.pos == site));
        let b = &g.battle.actors[&block];
        if blocker == "melee_minion" && !stasis {
            assert!((b.pos - original).length() >= 36.5);
        } else {
            assert_eq!(b.pos, original);
        }
    }
}

fn card_order(source: &'static str, mirrored: bool) -> (ClassicMatch, HandView, usize) {
    let mut g = game(source, 0);
    let key = if mirrored {
        g.players[0].deck[1] = *battle_cards().iter().find(|c| c.key == "mirror").unwrap();
        play(&mut g, source, Point::new(180., 820.)).unwrap();
        "mirror"
    } else {
        source
    };
    let (hand, slot) = draw(&mut g, key);
    (g, hand, slot)
}

#[test]
fn admission_rejects_an_already_occupied_tile_before_payment() {
    for (source, mirrored) in ["melee_minion", "target_dummy"]
        .into_iter()
        .flat_map(|key| [(key, false), (key, true)])
    {
        let (mut g, hand, slot) = card_order(source, mirrored);
        g.battle
            .spawn(
                Team::Blue,
                Point::new(360., 880.),
                units::unit("target_dummy"),
            )
            .unwrap();
        assert_eq!(
            g.schedule(g.tick(), command(&hand, slot, false)),
            Err(MatchError::Placement)
        );
        let after = g.view(Team::Blue).own;
        assert_eq!(
            (after.gold, after.version, after.hand),
            (hand.gold, hand.version, hand.hand)
        );
        assert!(g.pending.is_empty());
    }
}

#[test]
fn stealthed_box_blocks_the_opponents_placement_before_payment() {
    for source in ["melee_minion", "target_dummy"] {
        let (mut g, hand, slot) = card_order(source, false);
        let site = Point::new(360., 880.);
        let trap = g
            .battle
            .spawn(Team::Red, site, units::unit("jack_in_the_box"))
            .unwrap();
        let view = g.view(Team::Blue);
        assert!(view.field.units.iter().any(|u| u.id == trap && u.hidden));
        assert!(!g
            .battle
            .can_place(site, &units::unit(source), Some(Team::Blue)));
        assert_eq!(
            g.schedule(0, command(&hand, slot, false)),
            Err(MatchError::Placement)
        );
        let after = g.view(Team::Blue).own;
        assert_eq!(after.acknowledged, hand.acknowledged + 1);
        assert_eq!(
            (after.gold, after.version, after.hand),
            (hand.gold, hand.version, hand.hand)
        );
        assert!(g.pending.is_empty());
    }
}

#[test]
fn release_reuses_the_original_aim_when_a_temporary_obstruction_disappears() {
    let (mut g, hand, slot) = card_order("melee_minion", true);
    let aim = Point::new(340., 860.);
    g.schedule(g.tick(), command(&hand, slot, false)).unwrap();
    let building = g
        .battle
        .spawn(Team::Blue, aim, units::unit("tombstone"))
        .unwrap();
    let mark = |g: &ClassicMatch| {
        g.battle
            .effect_paths
            .iter()
            .find(|p| p.kind == "mirror")
            .unwrap()
            .path[0]
    };
    for _ in 0..COMMAND_DELAY {
        g.step(&[]);
    }
    assert!((mark(&g) - aim).length() > g.map.tile_size);
    g.battle.actors.remove(&building);
    for _ in 0..deployment::mirror_charge_ticks() {
        g.step(&[]);
    }
    assert_eq!(mark(&g), aim);
    assert!(g
        .battle
        .actors
        .values()
        .any(|a| a.def.key == "melee_minion" && a.pos == aim));
}

#[test]
fn troop_release_projects_onto_the_body_boundary_without_snapping_or_refunding() {
    // Same obstruction before an ordinary release, before the mark, and during charge.
    for (mirrored, when) in [(false, 1), (true, 1), (true, 11)] {
        let (mut g, hand, slot) = card_order("melee_minion", mirrored);
        let order = command(&hand, slot, false);
        let start = g.tick();
        assert_eq!(g.schedule(start, order), Ok(start + COMMAND_DELAY));
        let building = Point::new(360., 880.);
        let desired = Point::new(340., 860.);
        let expected = building + (desired - building).unit().unwrap() * (23. + 12. + 1.5);
        let due = if mirrored { 20 } else { 10 };
        for step in 1..=due {
            if step == when {
                g.battle
                    .spawn(Team::Blue, building, units::unit("target_dummy"))
                    .unwrap();
            }
            g.step(&[]);
            if step < due {
                assert!(g.take_completions().is_empty());
            }
            if mirrored && (step == 10 || step == 20) {
                let path = g
                    .battle
                    .effect_paths
                    .iter()
                    .find(|p| p.kind == "mirror")
                    .unwrap();
                let site = if step < when { desired } else { expected };
                assert!(
                    (path.path[0] - site).length() < 0.001,
                    "{step} {:?}",
                    path.path
                );
            }
        }
        assert_eq!(g.take_completions(), [(Team::Blue, order.sequence, Ok(()))]);
        let after = g.view(Team::Blue).own;
        assert_eq!(
            (after.gold, after.hand[slot]),
            (hand.gold - hand.costs[slot], hand.next)
        );
        let mut copies = g
            .battle
            .actors
            .values()
            .filter(|a| a.def.key == "melee_minion" && a.deploy_start == start + due);
        let pos = copies.next().unwrap().pos;
        assert!(copies.next().is_none());
        assert!((pos - expected).length() < 0.001, "{pos:?}");
        assert_eq!(
            g.battle
                .actors
                .values()
                .find(|a| a.def.key == "target_dummy")
                .unwrap()
                .pos,
            building
        );
    }
}

#[test]
fn troop_release_respects_individual_formation_offsets_and_air_layer() {
    for key in ["heavy_minion_squad", "anivia"] {
        let mut g = game(key, 0);
        let (hand, slot) = draw(&mut g, key);
        g.schedule(0, command(&hand, slot, false)).unwrap();
        let center = Point::new(340., 860.);
        let building = Point::new(360., 840.);
        g.battle
            .spawn(Team::Blue, building, units::unit("target_dummy"))
            .unwrap();
        for _ in 0..COMMAND_DELAY {
            g.step(&[]);
        }
        assert_eq!(
            g.take_completions(),
            [(Team::Blue, hand.acknowledged + 1, Ok(()))]
        );
        let pos = |key| {
            g.battle
                .actors
                .values()
                .find(|a| a.def.key == key)
                .unwrap()
                .pos
        };
        if key == "anivia" {
            assert_eq!(pos(key), center);
        } else {
            let front = center - Point::new(0., 50.);
            let expected = building + (front - building).unit().unwrap() * (21. + 23. + 1.5);
            assert!((pos("super_minion") - expected).length() < 0.001);
            assert_eq!(pos("siege_minion"), center + Point::new(0., 50.));
        }
    }
}
