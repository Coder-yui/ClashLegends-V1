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
fn deployment_preflight_and_release_use_the_same_physical_site() {
    for (key, offset) in [
        ("gold_ward", Point::new(0., 45.5)),
        ("target_dummy", Point::new(0., 46.5)),
        ("inhibitor", Point::new(16.435, 61.336)),
    ] {
        for occupied in [false, true] {
            let mut g = game(key, 0);
            let (hand, slot) = draw(&mut g, key);
            let tile = g
                .cell(Point::new(340., 860.), Team::Blue, Some(&units::unit(key)))
                .unwrap();
            g.battle
                .spawn(
                    Team::Blue,
                    if occupied { tile } else { tile + offset },
                    units::unit("melee_minion"),
                )
                .unwrap();
            let res = g.schedule(0, command(&hand, slot, false));
            if occupied {
                assert_eq!(res, Err(MatchError::Placement));
            } else {
                assert_eq!(res, Ok(COMMAND_DELAY));
                let preview = g.view(Team::Blue).own;
                assert_eq!(preview.last, Some(key));
                assert_eq!(preview.hand[slot], hand.next);
                for _ in 0..COMMAND_DELAY {
                    g.step(&[]);
                }
                assert_eq!(
                    g.take_seat_completions(),
                    [(0, hand.acknowledged + 1, Err(MatchError::Placement))]
                );
                assert!(g.view(Team::Blue).own.version > preview.version);
            }
            let after = g.view(Team::Blue).own;
            assert_eq!(
                (after.hand, after.next, after.gold, after.last),
                (hand.hand, hand.next, hand.gold, hand.last)
            );
            assert_eq!(after.acknowledged, hand.acknowledged + 1);
            assert!(!g.battle.actors.values().any(|a| a.def.key == key));
        }
    }
}

#[test]
fn conflict_replays_independent_orders_and_cancels_only_dependent_draws() {
    for case in ["mirror", "new_card", "independent", "same_site"] {
        let mut g = game("target_dummy", 0);
        let (hand, slot) = draw(&mut g, "target_dummy");
        let other = (slot + 1) % 4;
        if case != "new_card" {
            let idx = g.players[0].lookup(other as u8, hand.version).unwrap();
            let key = match case {
                "independent" => "zap",
                "same_site" => "gold_ward",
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
        if case != "same_site" {
            if let Intent::Play { point, .. } = &mut follow.intent {
                *point = Point::new(180., 820.)
            }
            let blocker = g
                .battle
                .spawn(
                    Team::Blue,
                    Point::new(360., 880.),
                    units::unit("melee_minion"),
                )
                .unwrap();
            g.battle.actors.get_mut(&blocker).unwrap().ready_tick = 99;
        }
        g.schedule(0, follow).unwrap();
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
            let good = if case == "same_site" { slot } else { other };
            assert_eq!(played.as_array().unwrap().len(), 1);
            assert_eq!(played[0]["key"], before.hand[good]);
            assert_eq!(played[0]["gold"], before.costs[good]);
            let mut expected = before.hand;
            expected[good] = before.next;
            assert_eq!(
                (after.hand, after.last, after.gold),
                (expected, Some(before.hand[good]), 10 - before.costs[good])
            );
            assert_eq!(done[usize::from(case == "independent")].2, Ok(()));
            assert!(done[usize::from(case == "same_site")].2.is_err());
        }
    }
}

#[test]
fn admission_cannot_reveal_a_hidden_occupant_or_reorder_a_seats_draws() {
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
    let a = g.battle.actors.get_mut(&blocker).unwrap();
    a.ready_tick = 99;
    a.hidden_until = 99;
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
        [(0, hand.acknowledged + 1, Err(MatchError::Placement))]
    );
    assert_eq!(g.view(Team::Blue).own.hand, hand.hand);
}
