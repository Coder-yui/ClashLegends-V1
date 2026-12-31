use super::*;

const PANTHEON_REVEAL: u64 = 45;
const PANTHEON_READY: u64 = PANTHEON_REVEAL + 30;
const FIRST_RELEASE: u64 = PANTHEON_READY + 3;
const FULL_RELEASE: u64 = FIRST_RELEASE + 3 * 18;

fn pantheon_at_max_range() -> (Workbench, Id, Id) {
    let mut w = Workbench::new();
    let dummy = w
        .deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(380., 740.),
        )
        .unwrap()
        .unwrap();
    let id = w
        .deploy(
            "pantheon",
            Some("pantheon.comet-spear"),
            Team::Blue,
            Point::new(380., 820.),
        )
        .unwrap()
        .unwrap();
    (w, id, dummy)
}

fn pantheon_entry_field() -> Workbench {
    let mut w = Workbench::new();
    // Keep map geometry but isolate the deployment from the lane towers' shots.
    for a in w.game.battle.actors.values_mut() {
        a.def.action = Action::Idle;
    }
    w
}

#[test]
fn pantheon_sweeps_only_the_current_segment_with_a_flat_back_and_round_front() {
    // Positions relative to the spear. An 18-unit dummy just touches the
    // side at 98, the flat back at -278 and the front tip at +98.
    for team in [Team::Blue, Team::Red] {
        let sign = crate::movement::forward(team);
        // Keep the rear tangent clear of the base crystal.
        let mark = Point::new(260., if team == Team::Blue { 820. } else { 460. });
        for (side, along, contact) in [
            (0., -278., Some(31)),
            (0., -278.01, None),
            (-90.8, -274.4, Some(31)),
            (-90.8, -274.41, None),
            (98., -240., Some(31)), // At impact the first strip has only its rear extension.
            (98., -230., Some(32)),
            (98., -190., Some(33)),
            (98.01, -190., None),
            (0., 0., Some(37)),
            (0., 23., Some(38)),
            (0., 54., Some(40)), // The spear just touches the 18-unit dummy.
            (0., 54.01, Some(40)),
            (0., 80., Some(42)),
            (0., 98., Some(44)),
            (0., 98.01, None),
            (58.8, 78.4, Some(44)),
            (58.8, 78.41, None),
        ] {
            let mut w = pantheon_entry_field();
            let id = w.deploy("pantheon", None, team, mark).unwrap().unwrap();
            let d = w
                .deploy("training_unit_dummy", None, team.enemy(), mark)
                .unwrap()
                .unwrap();
            let target = w.game.battle.actors.get_mut(&d).unwrap();
            target.pos = mark + Point::new(side, along * sign);
            let hp = target.hp;
            for t in 1..PANTHEON_READY {
                w.step();
                let spear = t >= 20 && side.hypot(along) <= 54.;
                let swept = contact.is_some_and(|step| t >= step);
                let damage = 120 * i32::from(spear) + 100 * i32::from(swept);
                assert_eq!(
                    w.game.battle.actors[&d].hp,
                    hp - damage,
                    "{team:?} side {side} along {along} at {t}"
                );
                let a = &w.game.battle.actors[&id];
                assert_eq!(a.card_state.meter.value, 0.);
                assert!(a.attack.is_none());
            }
        }
    }
}

#[test]
fn pantheon_spear_samples_the_circle_once_without_reserving_sweep_hits() {
    let mark = Point::new(380., 820.);
    for skill in [None, Some("pantheon.comet-spear")] {
        let mut w = pantheon_entry_field();
        for _ in 0..7 {
            w.step();
        }
        let id = w
            .deploy("pantheon", skill, Team::Blue, mark)
            .unwrap()
            .unwrap();
        let mut add = |team, x, y| {
            w.deploy("training_unit_dummy", None, team, Point::new(x, y))
                .unwrap()
                .unwrap()
        };
        let shield = add(Team::Red, 340., 820.);
        let ally = add(Team::Blue, 380., 780.);
        let air = add(Team::Red, 420., 820.);
        let late = add(Team::Red, 500., 820.);
        let leaving = add(Team::Red, 380., 860.);
        let actors = &mut w.game.battle.actors;
        actors.get_mut(&shield).unwrap().effect_shield_until = 80;
        actors.get_mut(&air).unwrap().def.layer = crate::Layer::Air;
        for t in 1..=44 {
            if t == 21 {
                let actors = &mut w.game.battle.actors;
                actors.get_mut(&late).unwrap().pos = mark;
                actors.get_mut(&leaving).unwrap().pos = Point::new(540., 860.);
            }
            w.step();
            let actors = &w.game.battle.actors;
            let lost = |key| actors[&key].def.hp - actors[&key].hp;
            assert_eq!((lost(ally), lost(air)), (0, 0));
            assert_eq!(actors[&shield].effect_shield_until > 0, t < 20);
            assert_eq!(lost(leaving), if t >= 20 { 120 } else { 0 });
            assert_eq!(lost(late), if t >= 37 { 100 } else { 0 });
            if t == 44 {
                assert_eq!(lost(shield), 100);
            }
            assert_eq!(actors[&id].card_state.meter.value, 0.);
            assert!(!actors[&id].visible_to(Team::Red, w.game.tick()));
        }
    }
}

#[test]
fn pantheon_entry_respects_shields_layers_and_targets_entering_behind_the_wave() {
    let mut w = pantheon_entry_field();
    let mark = Point::new(380., 820.);
    let id = w
        .deploy("pantheon", None, Team::Blue, mark)
        .unwrap()
        .unwrap();
    let mut add = |team, x, y| {
        w.deploy("training_unit_dummy", None, team, Point::new(x, y))
            .unwrap()
            .unwrap()
    };
    let shield = add(Team::Red, 380., 1020.);
    let air = add(Team::Red, 420., 980.);
    let ally = add(Team::Blue, 340., 980.);
    let late = add(Team::Red, 500., 1020.);
    let after = add(Team::Red, 540., 820.);
    let actors = &mut w.game.battle.actors;
    actors.get_mut(&air).unwrap().def.layer = crate::Layer::Air;
    actors.get_mut(&shield).unwrap().effect_shield_until = 60;
    for t in 1..=PANTHEON_REVEAL {
        if t == 45 {
            // The wave is over. The terminal shock and pickup cannot deal damage.
            w.game.battle.actors.get_mut(&after).unwrap().pos = Point::new(380., 740.);
        }
        if t == 36 {
            w.game.battle.actors.get_mut(&late).unwrap().pos = Point::new(420., 1020.);
        }
        w.step();
        let actors = &w.game.battle.actors;
        for target in [shield, air, ally, late, after] {
            assert_eq!(actors[&target].hp, actors[&target].def.hp);
        }
        assert_eq!(actors[&shield].effect_shield_until > 0, t < 31);
        assert_eq!(crate::contact::solid(&actors[&id]), t >= PANTHEON_REVEAL);
    }
}

#[test]
fn pantheon_joins_contact_once_at_the_mark_and_unlocks_after_thirty_ticks() {
    let mut w = pantheon_entry_field();
    let mark = Point::new(380., 820.);
    let d = w
        .deploy("training_unit_dummy", None, Team::Red, mark)
        .unwrap()
        .unwrap();
    let id = w
        .deploy("pantheon", Some("pantheon.comet-spear"), Team::Blue, mark)
        .unwrap()
        .unwrap();
    let path = w
        .game
        .battle
        .effect_paths
        .iter()
        .find(|p| p.owner == id)
        .unwrap();
    assert_eq!(
        (path.start, path.impact, path.end),
        (0, PANTHEON_REVEAL, 113)
    );
    assert_eq!(path.path, [mark]);
    for t in 0..PANTHEON_READY {
        let actors = &w.game.battle.actors;
        let a = &actors[&id];
        assert_eq!(
            (a.deploy_start, a.ready_tick),
            (PANTHEON_REVEAL, PANTHEON_READY)
        );
        assert_eq!(a.activity, crate::Activity::Deploying);
        assert_eq!(a.visible_to(Team::Red, t), t >= PANTHEON_REVEAL);
        assert_eq!(a.hidden_until, 0);
        assert_eq!(
            crate::targeting::Body::from(a).allows(Team::Red, mark),
            t >= PANTHEON_REVEAL
        );
        if t < PANTHEON_REVEAL {
            assert_eq!((a.pos, actors[&d].pos), (mark, mark));
            assert!(w.control(id, Control::Root).is_err());
        } else if t == PANTHEON_REVEAL {
            assert!((a.pos - actors[&d].pos).length() > 39.);
            w.control(id, Control::Root).unwrap();
        }
        assert!(w.cast(id).is_err());
        w.step();
    }
    assert_eq!(
        w.game.battle.actors[&id].attack.unwrap().start,
        PANTHEON_READY
    );
    w.cast(id).unwrap();
}

#[test]
fn pantheon_settles_a_new_building_only_after_finishing_the_marked_sweep() {
    let mut w = pantheon_entry_field();
    let mark = Point::new(380., 820.);
    let id = w
        .deploy("pantheon", None, Team::Blue, mark)
        .unwrap()
        .unwrap();
    for _ in 0..10 {
        w.step();
    }
    let building = w
        .deploy("training_dummy", None, Team::Red, mark)
        .unwrap()
        .unwrap();
    let hp = w.game.battle.actors[&building].hp;
    for t in 11..=PANTHEON_REVEAL {
        w.step();
        let actors = &w.game.battle.actors;
        let damage = match t {
            ..20 => 0,
            20..37 => 120,
            _ => 220,
        };
        assert_eq!(actors[&building].hp, hp - damage);
        assert_eq!(actors[&building].pos, mark);
        if t < PANTHEON_REVEAL {
            assert_eq!(actors[&id].pos, mark);
        } else {
            assert!((actors[&id].pos - mark).length() >= 40. - 1e-8);
        }
    }
}

#[test]
fn pantheon_scales_the_windup_and_continues_from_the_release_pose() {
    for rate in [500_u16, 1000, 1250, 1500, 2000] {
        let (mut w, id, dummy) = pantheon_at_max_range();
        w.game.battle.actors.get_mut(&id).unwrap().empowerment = Some(crate::status::Empowerment {
            movement: 1000,
            attack: rate,
            damage: 1000,
            until: 200,
        });
        for _ in 0..PANTHEON_READY {
            w.step();
        }
        let first = w.game.battle.actors[&id].attack.unwrap();
        let steps = 3426_u64.div_ceil(u64::from(rate));
        assert_eq!(first.windup_units, 3426);
        assert_eq!(first.release, first.start + steps - 1);
        let before = w.game.battle.actors[&dummy].hp;
        while w.game.tick() < first.release {
            assert_eq!(w.game.battle.actors[&dummy].hp, before);
            w.step();
        }
        assert_eq!(w.game.battle.actors[&dummy].hp, before - 72);
        let pose = w.game.battle.actors[&id]
            .card_state
            .attacks
            .swing_playback
            .as_ref()
            .unwrap();
        assert_eq!(
            (pose.tick, pose.rate, pose.elapsed),
            (first.release, rate, 0)
        );
        w.apply_status(id, "attackSlow").unwrap();
        w.step();
        let pose = w.game.battle.actors[&id]
            .card_state
            .attacks
            .swing_playback
            .as_ref()
            .unwrap();
        assert_eq!(pose.tick, first.release + 1);
        assert_eq!((pose.rate, pose.elapsed), (rate / 2, u64::from(rate)));
    }
}

#[test]
fn pantheon_repeats_the_four_swings_on_the_attack_clock() {
    // Include the wrap back to the first spear strike. Neither the shield
    // strike nor the longer third clip may hold the next attack for idle.
    for rate in [500_u16, 1000, 1250, 1500, 2000] {
        let (mut w, id, dummy) = pantheon_at_max_range();
        w.game.battle.actors.get_mut(&id).unwrap().empowerment = Some(crate::status::Empowerment {
            movement: 1000,
            attack: rate,
            damage: 1000,
            until: 300,
        });
        let period = 18_000_u64.div_ceil(u64::from(rate));
        let windup = 3426_u64.div_ceil(u64::from(rate));
        let mut hp = w.game.battle.actors[&dummy].hp;
        for i in 0..5 {
            let start = PANTHEON_READY + i * period;
            let release = start + windup - 1;
            while w.game.tick() < release {
                w.step();
                let tick = w.game.tick();
                let a = &w.game.battle.actors[&id];
                if tick == 42 {
                    hp -= 100; // The deployment sweep also hits this target.
                }
                if tick < start {
                    assert!(a.attack.is_none_or(|s| s.start < start));
                } else {
                    let s = a.attack.unwrap();
                    assert_eq!(
                        (s.start, s.release, u64::from(s.segment)),
                        (start, release, i)
                    );
                    assert_eq!(s.released, tick == release);
                }
                if tick == release {
                    hp -= 72;
                }
                assert_eq!(
                    w.game.battle.actors[&dummy].hp, hp,
                    "rate {rate} tick {tick}"
                );
            }
        }
    }
}

#[test]
fn pantheon_release_grace_applies_only_to_a_committed_windup() {
    for (distance, hit) in [(100., true), (100.01, false)] {
        let (mut w, id, dummy) = pantheon_at_max_range();
        while w.game.tick() < FIRST_RELEASE - 1 {
            w.step();
        }
        let actors = &mut w.game.battle.actors;
        assert_eq!(actors[&id].attack.unwrap().release, FIRST_RELEASE);
        let hp = actors[&dummy].hp;
        actors.get_mut(&dummy).unwrap().pos = Point::new(380., 820. - distance);
        w.control(id, Control::Root).unwrap();
        w.step();
        assert_eq!(
            w.game.battle.actors[&dummy].hp,
            hp - if hit { 72 } else { 0 }
        );
        while w.game.tick() < PANTHEON_READY + 18 {
            w.step();
        }
        let actor = &w.game.battle.actors[&id];
        assert_eq!(actor.card_state.attacks.swing, u32::from(hit));
        assert!(actor.attack.is_none());
    }
}

#[test]
fn pantheon_short_spear_starts_at_center_and_spends_only_full_stacks() {
    use crate::Layer;
    for (cast_tick, damage, remaining) in [(FIRST_RELEASE, 120, 2.), (FULL_RELEASE, 240, 0.)] {
        // Both casts replace recovery on the very step the attack earned a stack.
        // The 18-unit target circle can touch the 200 × 40 centre-based
        // rectangle at either end, along its sides, or around a corner.
        for (side, ahead, layer, hit) in [
            (0., 218., Layer::Ground, true),
            (0., 218.01, Layer::Ground, false),
            (38., 110., Layer::Ground, true),
            (38.01, 110., Layer::Ground, false),
            (-38., 110., Layer::Ground, true),
            (-38.01, 110., Layer::Ground, false),
            (40., 80., Layer::Ground, false),
            (38., 0., Layer::Ground, true),
            (38., -0.01, Layer::Ground, false),
            (30.8, -14.4, Layer::Ground, true),
            (30.8, -14.41, Layer::Ground, false),
            (30.8, 214.4, Layer::Ground, true),
            (30.8, 214.41, Layer::Ground, false),
            (20., -18., Layer::Ground, true),
            (20., -18.01, Layer::Ground, false),
            (0., 135., Layer::Air, false),
            (0., -60., Layer::Ground, false),
        ] {
            let (mut w, id, dummy) = pantheon_at_max_range();
            while w.game.tick() < cast_tick {
                w.step();
            }
            // Isolate the spear boundary from the river at the far end.
            w.game.battle.map.land_obstacles.clear();
            w.game.battle.map.ground_obstacles.clear();
            let pos = w.game.battle.actors[&id].pos;
            // Near-edge probes overlap the normal caster (22 + 18). Isolate
            // the strip geometry there without changing the target's radius.
            if ahead <= 0. {
                w.game.battle.actors.get_mut(&id).unwrap().def.radius = 8.;
            }
            let mut def = w.game.battle.actors[&dummy].def.clone();
            def.layer = layer;
            let hp = def.hp;
            let target = w
                .game
                .battle
                .spawn(Team::Red, pos + Point::new(side, -ahead), def)
                .unwrap();
            let before = w.game.battle.actors[&dummy].hp;
            w.cast(id).unwrap();
            let cast = &w.game.battle.actors[&id].card_state.cast;
            assert_eq!((cast.impact_tick, cast.end), (cast_tick + 5, cast_tick + 8));
            w.facts();
            for step in 1..=8 {
                w.step();
                let contacts = w
                    .facts()
                    .into_iter()
                    .filter_map(|e| match e.fact {
                        crate::Fact::ActionPhase {
                            source,
                            phase: "@hit",
                            position,
                            target: Some(receiver),
                        } if source.owner == id => Some((receiver, position)),
                        _ => None,
                    })
                    .collect::<Vec<_>>();
                let actors = &w.game.battle.actors;
                assert_eq!(
                    contacts.len(),
                    if step == 5 { 1 + usize::from(hit) } else { 0 }
                );
                for (receiver, at) in contacts {
                    assert_eq!(actors[&receiver].pos, at);
                    assert!(receiver == dummy || (hit && receiver == target));
                }
                let loss = if step < 5 { 0 } else { damage };
                assert_eq!(actors[&dummy].hp, before - loss);
                assert_eq!(
                    actors[&target].hp,
                    hp - if hit { loss } else { 0 },
                    "{side} {ahead} {layer:?}"
                );
                assert_eq!(actors[&id].pos, pos);
                if step < 8 {
                    assert!(actors[&id].attack.is_none());
                } else {
                    let next = actors[&id].attack.unwrap();
                    assert_eq!((next.start, next.release), (cast_tick + 8, cast_tick + 11));
                }
            }
            assert_eq!(w.game.battle.actors[&id].card_state.meter.value, remaining);
        }
    }
}

#[test]
fn pantheon_short_spear_samples_the_target_on_step_five_only() {
    for (cast_tick, damage) in [(FIRST_RELEASE, 120), (FULL_RELEASE, 240)] {
        for inside_at_impact in [true, false] {
            let (mut w, id, dummy) = pantheon_at_max_range();
            while w.game.tick() < cast_tick {
                w.step();
            }
            let center = w.game.battle.actors[&dummy].pos;
            let outside = center + Point::new(39., 0.);
            let hp = w.game.battle.actors[&dummy].hp;
            w.cast(id).unwrap();
            w.facts();
            // Cross the side of the strip just before impact and cross back
            // before the old deadline. Neither step 4 nor step 6 can hit.
            for step in 1..=8 {
                let inside = if step == 5 {
                    inside_at_impact
                } else {
                    !inside_at_impact
                };
                w.game.battle.actors.get_mut(&dummy).unwrap().pos =
                    if inside { center } else { outside };
                w.step();
                let facts = w.facts();
                assert_eq!(facts.iter().filter(|e| matches!(e.fact,
                    crate::Fact::SkillImpact { caster, skill: "pantheon.comet-spear", enhanced, position, .. }
                    if caster == id && enhanced == (damage == 240) && position == w.game.battle.actors[&id].pos
                )).count(), usize::from(step == 5));
                assert_eq!(facts.iter().filter(|e| matches!(e.fact,
                    crate::Fact::ActionPhase { source, phase: "@hit", .. } if source.owner == id
                )).count(), usize::from(step == 5 && inside_at_impact));
                let loss = if inside_at_impact && step >= 5 {
                    damage
                } else {
                    0
                };
                assert_eq!(w.game.battle.actors[&dummy].hp, hp - loss, "step {step}");
            }
        }
    }
}

#[test]
fn pantheon_contacts_an_absorbing_shield_but_not_a_spell_block() {
    for block in [false, true] {
        let (mut w, id, dummy) = pantheon_at_max_range();
        for _ in 0..FIRST_RELEASE {
            w.step();
        }
        let target = w.game.battle.actors.get_mut(&dummy).unwrap();
        let hp = target.hp;
        if block {
            target.effect_shield_until = FIRST_RELEASE + 11;
        } else {
            target.shields.add(150, FIRST_RELEASE + 11);
        }
        w.cast(id).unwrap();
        w.facts();
        for _ in 0..5 {
            w.step();
        }
        let target = &w.game.battle.actors[&dummy];
        assert_eq!(target.hp, hp);
        assert_eq!(target.effect_shield_until, 0);
        let contacts = w
            .facts()
            .into_iter()
            .filter(|e| {
                matches!(
                    e.fact,
                    crate::Fact::ActionPhase { source, phase: "@hit", target: Some(victim), .. }
                        if source.owner == id && victim == dummy
                )
            })
            .count();
        assert_eq!(contacts, usize::from(!block));
    }
}

#[test]
fn pantheon_only_activates_once_while_equipped_and_full() {
    for equipped in [false, true] {
        let (mut w, id, _) = pantheon_at_max_range();
        if !equipped {
            w.game
                .battle
                .actors
                .get_mut(&id)
                .unwrap()
                .card_state
                .equipped_skill = None;
        }
        for _ in 0..FULL_RELEASE + 4 {
            w.step();
        }
        let meter = &w.game.battle.actors[&id].card_state.meter;
        assert_eq!(meter.value, if equipped { 4. } else { 0. });
        if equipped {
            assert_eq!(meter.updated, FULL_RELEASE);
        }
    }
}

#[test]
fn pantheon_preserves_only_released_stationary_swings() {
    let (mut w, id, dummy) = pantheon_at_max_range();
    for _ in 0..PANTHEON_READY {
        w.step();
    }
    let first = w.game.battle.actors[&id].attack.unwrap();
    assert_eq!(
        (first.start, first.release, first.segment),
        (PANTHEON_READY, FIRST_RELEASE, 0)
    );
    let before = w.game.battle.actors[&dummy].hp;
    w.control(id, Control::Freeze).unwrap();
    for _ in 0..10 {
        w.step();
        assert!(w.game.battle.actors[&id]
            .card_state
            .attacks
            .swing_playback
            .is_none());
    }
    assert_eq!(w.game.battle.actors[&dummy].hp, before);
    for _ in 0..12 {
        w.step();
        if w.game.battle.actors[&id].attack.is_some() {
            break;
        }
    }
    let retry = w.game.battle.actors[&id].attack.unwrap();
    assert_eq!(retry.segment, 0);
    assert!(!retry.released);
    w.apply_status(id, "attackSlow").unwrap();
    w.step();
    let slowed = w.game.battle.actors[&id].attack.unwrap();
    assert_eq!(slowed.release, retry.start + 5);
    assert!(slowed.progress > 0 && slowed.progress < 1000);
    while w.game.tick() < slowed.release {
        assert_eq!(w.game.battle.actors[&dummy].hp, before);
        w.step();
    }
    assert_eq!(w.game.battle.actors[&dummy].hp, before - 72);
    w.control(id, Control::Root).unwrap();
    w.kill(dummy).unwrap();
    w.step();
    let actor = &w.game.battle.actors[&id];
    assert!(actor.attack.is_none());
    let pose = actor.card_state.attacks.swing_playback.as_ref().unwrap();
    assert_eq!((pose.windup, pose.rate, pose.elapsed), (3426, 500, 0));
    assert_eq!(pose.release, slowed.release);
    // Without a target the stationary strike can finish. A new target in
    // reach with no active swing enters the idle wait, even under root.
    w.deploy(
        "training_unit_dummy",
        None,
        Team::Red,
        Point::new(380., 740.),
    )
    .unwrap();
    w.step();
    let actor = &w.game.battle.actors[&id];
    assert_eq!(actor.activity, crate::Activity::WaitingToAttack);
    assert!(actor.attack.is_none());
    assert!(actor.card_state.attacks.swing_playback.is_none());

    // Let the replacement take a real strike before checking interruption.
    for _ in 0..40 {
        w.step();
        if w.game.battle.actors[&id].attack.is_some_and(|a| a.released) {
            break;
        }
    }
    let actor = &w.game.battle.actors[&id];
    assert_eq!(actor.activity, crate::Activity::Recover);
    assert!(actor.card_state.attacks.swing_playback.is_some());
    w.control(id, Control::Stun).unwrap();
    w.step();
    assert!(w.game.battle.actors[&id]
        .card_state
        .attacks
        .swing_playback
        .is_none());
}

#[test]
fn searing_charge_wall_contact_truncates_the_original_footsteps() {
    for (wall, expected, impact) in [
        (916., vec![37], 39),
        (860., vec![37, 41], 41),
        (820., vec![37, 41, 44], 44),
        (780., vec![37, 41, 44], 46),
    ] {
        let mut world = Workbench::new();
        for _ in 0..5 {
            world.step();
        }
        let caster = world
            .deploy(
                "ornn",
                Some("ornn.searing-charge"),
                Team::Blue,
                Point::new(300., 980.),
            )
            .unwrap()
            .unwrap();
        world
            .deploy("training_dummy", None, Team::Red, Point::new(300., wall))
            .unwrap();
        let mut steps = Vec::new();
        let mut hits = Vec::new();
        let mut previous = world.game.battle.actors[&caster].pos;
        for tick in 5..60 {
            if tick == 30 {
                world.cast(caster).unwrap();
            }
            for event in world.facts() {
                if let crate::Fact::ActionPhase {
                    source,
                    phase,
                    position,
                    ..
                } = event.fact
                {
                    if source.owner != caster {
                        continue;
                    }
                    match phase {
                        "charge:step" => {
                            assert_eq!(position, previous);
                            steps.push(event.tick);
                        }
                        "charge:impact" => hits.push(event.tick),
                        _ => {}
                    }
                }
            }
            previous = world.game.battle.actors[&caster].pos;
            world.step();
        }
        assert_eq!(steps, expected, "wall at {wall}");
        assert_eq!(hits, [impact], "wall at {wall}");
    }
}

#[test]
fn spell_creation_audio_belongs_to_the_cast_even_when_empty_or_crowded() {
    for (key, cue, due) in [
        ("event_horizon", "spell:hit", 15),
        ("solar_flare", "spell:warning", 5),
    ] {
        for count in 0..=2 {
            let mut world = Workbench::new();
            let at = Point::new(340., 820.);
            for dx in [-120., 120.].into_iter().take(count) {
                world
                    .deploy(
                        "training_unit_dummy",
                        None,
                        Team::Red,
                        at + Point::new(dx, 0.),
                    )
                    .unwrap();
            }
            world.deploy(key, None, Team::Blue, at).unwrap();
            let mut starts = Vec::new();
            for _ in 0..90 {
                for event in world.facts() {
                    if let crate::Fact::ActionPhase {
                        source,
                        phase,
                        position,
                        target,
                    } = event.fact
                    {
                        if source.kind == key && phase == cue {
                            starts.push((event.tick, position, target));
                        }
                    }
                }
                world.step();
            }
            assert_eq!(starts, [(due, at, None)], "{key}, {count} targets");
        }
    }
}

#[test]
fn severing_bolt_contacts_match_damage_bonuses_once_per_target() {
    for enhanced in [false, true] {
        for (isolated, rooted) in [(true, false), (false, true), (true, true), (false, false)] {
            let mut world = Workbench::new();
            let at = Point::new(340., 820.);
            let target = world
                .deploy("training_unit_dummy", None, Team::Red, at)
                .unwrap()
                .unwrap();
            if !isolated {
                world
                    .deploy(
                        "training_unit_dummy",
                        None,
                        Team::Red,
                        at + Point::new(40., 0.),
                    )
                    .unwrap();
            }
            let skill = enhanced.then_some("severing_bolt.severing-thunder");
            world
                .deploy("severing_bolt", skill, Team::Blue, at)
                .unwrap();
            for tick in 0..35 {
                if rooted && tick == 25 {
                    world.control(target, Control::Root).unwrap();
                }
                world.step();
            }
            let facts = world.facts();
            let contacts: Vec<_> = facts
                .iter()
                .filter_map(|e| match e.fact {
                    crate::Fact::SpellContact { target, key, .. } => Some((target, key)),
                    _ => None,
                })
                .collect();
            let expected = if isolated || rooted {
                vec![(
                    target,
                    if enhanced {
                        "severing_bolt_passive"
                    } else {
                        "severing_bolt"
                    },
                )]
            } else {
                vec![]
            };
            assert_eq!(contacts, expected);
            let damage = match (isolated, rooted, enhanced) {
                (true, _, true) => 420,
                (true, _, false) | (false, true, true) => 300,
                (false, true, false) => 240,
                _ => 120,
            };
            assert!(facts.iter().any(|e| matches!(e.fact, crate::Fact::Damage {
                target: id, requested, .. } if id == target && requested == damage)));
        }
    }
}

#[test]
fn terrain_entry_and_surviving_restoration_shield_publish_actual_healing() {
    let mut world = Workbench::new();
    let kayn = world
        .deploy("kayn", None, Team::Blue, Point::new(380., 820.))
        .unwrap()
        .unwrap();
    let guard = world
        .deploy("sand_soldier", None, Team::Blue, Point::new(480., 820.))
        .unwrap()
        .unwrap();
    let battle = &mut world.game.battle;
    let wall = battle.map.ground_obstacles[0];
    let a = battle.actors.get_mut(&kayn).unwrap();
    a.ready_tick = 0;
    a.pos = (wall.min + wall.max) * 0.5;
    a.hp -= 20;
    let a = battle.actors.get_mut(&guard).unwrap();
    a.hp -= 12;
    a.shields.restoration(100, battle.tick + 1);
    world.step();
    world.step();
    let health = world
        .facts()
        .into_iter()
        .filter_map(|e| match e.fact {
            crate::Fact::Health {
                source,
                target,
                change,
                heal_cast: None,
            } if source == target => Some((target, change)),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(health, [(guard, 12), (kayn, 20)]);
    let battle = &world.game.battle;
    for id in [guard, kayn] {
        let start = battle.actors[&id]
            .visual_state(battle.tick)
            .heal_pulse_start
            .unwrap();
        assert!(start <= battle.tick);
        assert!(battle.actors[&id]
            .visual_state(start + crate::vitals::HEAL_PULSE_TICKS)
            .heal_pulse_start
            .is_none());
    }
}

#[test]
fn protected_haymaker_keeps_its_direction_and_impact_after_stun_and_knockback() {
    let mut world = Workbench::new();
    let pos = Point::new(380., 820.);
    let sett = world
        .deploy("sett", Some("sett.haymaker"), Team::Blue, pos)
        .unwrap()
        .unwrap();
    world
        .deploy("training_dummy", None, Team::Red, Point::new(380., 720.))
        .unwrap();
    while world.game.tick() <= world.game.battle.actors[&sett].ready_tick {
        world.step();
    }
    world.cast(sett).unwrap();
    for _ in 0..8 {
        world.step();
    }
    let battle = &mut world.game.battle;
    let facing = battle.actors[&sett].facing;
    let start = battle.actors[&sett].pos;
    let due = battle.actors[&sett].card_state.cast.impact_tick;
    battle.control(sett, Control::Stun, 3).unwrap();
    battle
        .resolve_motion(
            sett,
            start - Point::new(40., 0.),
            facing,
            crate::Motion::Knockback {
                distance: 28.,
                ticks: 4,
                mass_cap: 1.,
            },
            battle.tick + 1,
            &serde_json::Value::Null,
        )
        .unwrap();
    while world.game.tick() < due {
        world.step();
    }
    let a = &world.game.battle.actors[&sett];
    assert!(!a.has(Control::Stun));
    assert!(a.card_state.cast.end > due);
    assert_ne!(a.pos, start);
    let origin = a.pos + facing * a.def.radius;
    let impacts = world
        .facts()
        .into_iter()
        .filter_map(|event| match event.fact {
            crate::Fact::SkillImpact {
                caster,
                position,
                direction,
                ..
            } if caster == sett => Some((event.tick, position, direction)),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(impacts, [(due, origin, facing)]);
}

#[test]
fn generic_speed_and_walk_progress_are_independent_of_external_motion() {
    let mut w = Workbench::new();
    let id = w
        .deploy("sett", None, Team::Blue, Point::new(140., 820.))
        .unwrap()
        .unwrap();
    for _ in 0..60 {
        w.step();
        if w.game.battle.actors[&id].contact.walked > 0. {
            break;
        }
    }
    w.apply_status(id, "moveHaste").unwrap();
    w.step();
    let a = &w.game.battle.actors[&id];
    let state = a.visual_state(w.game.tick());
    assert_eq!(a.rates().0, 1500);
    assert_eq!(state.walked, Some(true));
    assert!(state.tidal_haste.is_none());
    let before = a.pos;
    w.apply_status(id, "moveSlow").unwrap();
    w.control(id, Control::Root).unwrap();
    w.game.battle.actors.get_mut(&id).unwrap().field_shift = Point::new(6., 0.);
    w.step();
    let a = &w.game.battle.actors[&id];
    let state = a.visual_state(w.game.tick());
    assert!(a.pos.x > before.x);
    assert!(state.move_slow);
    assert_ne!(state.walked, Some(true));
    for _ in 0..20 {
        w.step();
    }
    let a = &w.game.battle.actors[&id];
    assert_eq!(a.rates().0, 1000);
    assert!(!a.visual_state(w.game.tick()).move_slow);
}

#[test]
fn overlapping_controls_keep_one_pose_and_restore_only_live_debuffs() {
    let mut w = Workbench::new();
    let id = w
        .deploy("sett", None, Team::Blue, Point::new(380., 820.))
        .unwrap()
        .unwrap();
    w.apply_status(id, "blind").unwrap();
    w.apply_status(id, "moveSlow").unwrap();
    w.apply_status(id, "attackSlow").unwrap();
    let a = &w.game.battle.actors[&id];
    assert_eq!(a.effective_slows(), (500, 500));
    w.game.battle.control(id, Control::Freeze, 50).unwrap();
    let pose = w.game.battle.actors[&id].frozen_pose.clone().unwrap();
    w.step();
    w.game.battle.control(id, Control::Stasis, 40).unwrap();
    assert!(w.apply_status(id, "attackSlow").is_err());
    assert!(w.game.battle.control(id, Control::Stun, 5).is_err());
    while w.game.battle.actors[&id].has(Control::Stasis) {
        w.step();
    }
    let a = &w.game.battle.actors[&id];
    assert_eq!(a.frozen_pose.as_ref(), Some(&pose));
    assert!(a.has(Control::Freeze));
    assert!(a.visual_state(w.game.tick()).blind);
    assert_eq!(a.effective_slows(), (1000, 1000));
    w.game
        .battle
        .remove_control(id, Control::Freeze, 0)
        .unwrap();
    assert!(w.game.battle.actors[&id].frozen_pose.is_none());
}

#[test]
fn every_catalog_choice_and_system_object_can_enter_a_paused_field() {
    let pos = Point::new(340., 420.);
    for c in battle_cards() {
        if matches!(c.play, Play::Mirror) {
            continue;
        }
        let mut world = Workbench::new();
        world
            .deploy(c.key, c.skill_key, Team::Blue, pos)
            .unwrap_or_else(|e| panic!("{} {:?}: {e:?}", c.key, c.skill_key));
        assert_eq!(world.game().tick(), 0);
    }
    for entry in objects() {
        let key = entry["id"].as_str().unwrap();
        if battle_cards().iter().any(|c| c.key == key) {
            continue;
        }
        let skills = entry["skills"].as_array().unwrap();
        for choice in std::iter::once(None).chain(skills.iter().map(|s| s["id"].as_str())) {
            let mut world = Workbench::new();
            let id = world.deploy(key, choice, Team::Red, pos).unwrap().unwrap();
            assert_eq!(world.equipped(id), choice, "{key}");
            world.step();
        }
    }
}

#[test]
fn selections_keep_their_group_and_mirror_history_is_per_team() {
    let mut w = Workbench::new();
    let pos = Point::new(340., 820.);
    let a = w
        .deploy(
            "melee_minion_squad",
            Some("melee_minion_squad.hand-of-baron"),
            Team::Blue,
            pos,
        )
        .unwrap()
        .unwrap();
    let squad = w.batch(a).unwrap().to_vec();
    assert!(squad.len() > 1);
    assert!(w.deploy("mirror", Some("mirror"), Team::Red, pos).is_err());
    assert_eq!(
        w.deploy("mirror", Some("mirror"), Team::Blue, Point::new(500., 820.))
            .unwrap(),
        None
    );
    for _ in 0..10 {
        assert!(!w
            .game
            .battle
            .effect_paths
            .iter()
            .any(|p| p.kind == "mirror"));
        w.step();
    }
    let mut mirrors = w
        .game
        .battle
        .effect_paths
        .iter()
        .filter(|p| p.kind == "mirror");
    assert_eq!(mirrors.next().unwrap().path, vec![Point::new(500., 820.)]);
    assert!(mirrors.next().is_none());
    for _ in 0..10 {
        assert_eq!(w.game.lab_groups.len(), 1);
        w.step();
    }
    let b = w.game.lab_groups[1][0];
    assert_eq!(w.batch(b).unwrap().len(), squad.len());
    assert!(w.batch(b).unwrap().iter().all(|id| !squad.contains(id)));
    assert_eq!(w.equipped(b), w.equipped(a));
    for _ in 0..48 {
        w.step();
    }
    w.cast(squad[1]).unwrap();
    w.cast(a).unwrap();
    w.cast(squad[1]).unwrap();
    w.control(squad[1], Control::Freeze).unwrap();
    assert!(w
        .game
        .battle
        .effect_paths
        .iter()
        .all(|p| p.kind != "mirror"));
    assert!(w.game.battle.actors[&squad[1]].has(Control::Freeze));
    assert!(!w.game.battle.actors[&a].has(Control::Freeze));
}

#[test]
fn baron_shell_uses_release_state_and_splashes_once_at_the_primary_target() {
    for team in [Team::Blue, Team::Red] {
        let mut w = Workbench::new();
        let at = Point::new(300., 340.);
        let mut dummy = |side, offset| {
            let id = w
                .deploy("training_unit_dummy", None, side, at + offset)
                .unwrap()
                .unwrap();
            // Place the dummy precisely on either side of the circle after cell snapping.
            w.game.battle.actors.get_mut(&id).unwrap().pos = at + offset;
            id
        };
        let primary = dummy(team.enemy(), Point::default());
        let edge = dummy(team.enemy(), Point::new(-78., 0.));
        dummy(team.enemy(), Point::new(78.01, 0.));
        dummy(team, Point::new(0., -39.));
        let cannon = w
            .deploy(
                "siege_minion",
                Some("siege_minion.hand-of-baron"),
                team,
                Point::new(300., 460.),
            )
            .unwrap()
            .unwrap();
        let mut normal = false;
        let mut empowered = false;
        let mut past_old_duration = false;
        for tick in 0..190 {
            if tick == 60 {
                w.cast(cannon).unwrap();
            }
            w.step();
            let facts = w.facts();
            for event in &facts {
                if let crate::Fact::ProjectileHit {
                    source_kind: "siege_minion",
                    target,
                    splash,
                    attack,
                    ..
                } = event.fact
                {
                    assert_eq!(target, primary);
                    let actual: Vec<_> = facts
                        .iter()
                        .filter_map(|e| match e.fact {
                            crate::Fact::Damage {
                                source,
                                target,
                                requested,
                                ..
                            } if source == cannon => Some((target, requested)),
                            _ => None,
                        })
                        .collect();
                    if attack.baron {
                        assert_eq!(splash, Some((at, 60., false)));
                        assert_eq!(actual, [(primary, 87), (edge, 87)]);
                        empowered = true;
                        past_old_duration |= tick > 160;
                    } else {
                        assert_eq!(splash, None);
                        assert_eq!(actual, [(primary, 58)]);
                        normal = true;
                    }
                }
            }
        }
        assert!(normal && empowered && past_old_duration);
    }
}

#[test]
fn permanent_baron_and_wild_growth_remain_composed() {
    let mut w = Workbench::new();
    let minion = w
        .deploy(
            "super_minion",
            Some("super_minion.hand-of-baron"),
            Team::Blue,
            Point::new(340., 820.),
        )
        .unwrap()
        .unwrap();
    let lulu = w
        .deploy(
            "lulu",
            Some("lulu.wild-growth"),
            Team::Blue,
            Point::new(370., 820.),
        )
        .unwrap()
        .unwrap();
    for _ in 0..25 {
        w.step();
    }
    // Lulu and the super minion cost the same. Her first cast selects herself.
    w.cast(lulu).unwrap();
    for _ in 0..21 {
        w.step();
    }
    w.cast(minion).unwrap();
    w.cast(lulu).unwrap();
    for _ in 0..6 {
        w.step();
    }
    let actor = &w.game.battle.actors[&minion];
    assert!((actor.def.radius - 21. * 1.15 * 1.3).abs() < 1e-8);
    let permanent_hp = actor.def.hp;
    assert!(permanent_hp > 720);
    for _ in 0..101 {
        w.step();
    }
    let actor = &w.game.battle.actors[&minion];
    assert!((actor.def.radius - 21. * 1.15 * 1.3).abs() < 1e-8);
    assert_eq!(actor.def.hp, permanent_hp);
    // The enemy tower has damaged the shield during these 101 ticks.
    assert!((1..140).contains(&actor.shields.total()));
}

#[test]
fn minion_card_deployments_play_one_birth_at_each_members_position() {
    for team in [Team::Blue, Team::Red] {
        for card in [
            "melee_minion",
            "ranged_minion",
            "siege_minion",
            "super_minion",
            "melee_minion_squad",
            "ranged_minion_squad",
            "heavy_minion_squad",
            "siege_minion_squad",
            "super_minion_squad",
            "minion_squad",
        ] {
            let mut world = Workbench::new();
            world
                .deploy(card, None, team, Point::new(380., 820.))
                .unwrap()
                .unwrap();
            let battle = &world.game.battle;
            let members: Vec<_> = battle
                .actors
                .values()
                .filter(|a| a.team == team && !a.def.role.structure())
                .map(|a| (a.id, a.pos))
                .collect();
            assert!(!members.is_empty());
            for tick in 0..=25 {
                let births: Vec<_> = world
                    .game
                    .battle
                    .effect_paths
                    .iter()
                    .filter(|p| p.kind == "minion_birth")
                    .collect();
                assert_eq!(
                    births.len(),
                    if tick <= 24 { members.len() } else { 0 },
                    "{card} {team:?}"
                );
                if tick <= 24 {
                    for &(id, pos) in &members {
                        assert!(
                            births.iter().any(|p| p.owner == id
                                && p.team == team
                                && p.path == [pos]
                                && p.start == 0
                                && p.impact == 0
                                && p.end == 24),
                            "{card} {id}"
                        );
                    }
                }
                world.step();
            }
        }
    }
}

#[test]
fn void_regeneration_hits_keep_the_release_state_across_cast_expiry_and_death() {
    // The first and third attacks leave on T32 and T82. Keep them in flight
    // while regeneration starts, expires, or replaces their shooter.
    for (cast, release, kill, expected) in [
        (33, 32, false, false),
        (24, 82, false, true),
        (24, 32, true, true),
    ] {
        let mut w = Workbench::new();
        let fish = w
            .deploy(
                "voidfish_ranged_single",
                Some("虚空再生"),
                Team::Blue,
                Point::new(380., 940.),
            )
            .unwrap()
            .unwrap();
        w.deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(380., 820.),
        )
        .unwrap();
        let mut shot = None;
        let mut hit = None;
        while w.game.tick() < release + 10 {
            if w.game.tick() == cast {
                w.cast(fish).unwrap();
            }
            if kill && w.game.tick() == release + 1 {
                w.kill(fish).unwrap();
            }
            w.step();
            for event in w.facts() {
                match event.fact {
                    crate::Fact::Fired(id, _, p) if id == fish && event.tick == release => {
                        shot = Some(p);
                    }
                    crate::Fact::ProjectileHit {
                        projectile, attack, ..
                    } if Some(projectile) == shot => {
                        assert!(event.tick > release + 1);
                        if release == 82 {
                            assert!(event.tick >= cast + 60);
                        }
                        assert_eq!(hit.replace(attack.buff), None);
                    }
                    _ => {}
                }
            }
        }
        assert_eq!(hit, Some(expected), "cast {cast}, release {release}");
    }
}

#[test]
fn void_regeneration_redeploys_each_fish_once_at_its_death_site() {
    for (key, skill, count) in [
        ("voidfish_ranged_single", "虚空再生", 1),
        ("voidfish_ranged", "voidfish_ranged.void-regeneration", 3),
        (
            "voidfish_ranged_army",
            "voidfish_ranged_army.void-regeneration",
            6,
        ),
    ] {
        let mut w = Workbench::new();
        let first = w
            .deploy(key, Some(skill), Team::Blue, Point::new(380., 820.))
            .unwrap()
            .unwrap();
        let originals = w.batch(first).unwrap().to_vec();
        assert_eq!(originals.len(), count);
        let deploy = w.game.battle.actors[&first].ready_tick;
        assert_eq!(deploy, 20);
        for _ in 0..=deploy {
            w.step();
        }
        w.cast(first).unwrap();
        let start = w.game.tick();
        let mut children = Vec::new();
        for id in originals {
            // The lab normally has no seats. Simulate blue's second player.
            w.game.battle.owners.insert(id, 2);
            let b = &w.game.battle;
            let a = &b.actors[&id];
            let v = a.visual_state(start);
            assert_eq!(v.regeneration_start, Some(start));
            assert_eq!(v.regeneration_until, Some(start + 60));
            let (pos, seat) = (a.pos, b.owners[&id]);
            w.kill(id).unwrap();
            let child = w
                .facts()
                .into_iter()
                .find_map(|e| match e.fact {
                    crate::Fact::Summoned { source, child } if source == id => Some(child),
                    _ => None,
                })
                .unwrap();
            let b = &w.game.battle;
            assert!(!b.actors.contains_key(&id));
            let new = &b.actors[&child];
            assert_eq!(new.def.key, "voidfish_ranged_single");
            assert_eq!(
                (new.team, new.pos, b.owners[&child]),
                (Team::Blue, pos, seat)
            );
            assert_eq!((new.deploy_start, new.ready_tick), (start, start + deploy));
            assert_eq!(new.hp, new.def.hp);
            assert!(new.def.skill.is_none() && new.card_state.equipped_skill.is_none());
            assert!(new.card_state.lifecycle.death_spawn.is_none() && w.batch(child).is_none());
            children.push(child);
        }
        for _ in 0..deploy {
            for id in &children {
                let a = &w.game.battle.actors[id];
                assert!(matches!(a.activity, crate::Activity::Deploying));
                assert!(a.target.is_none());
            }
            w.step();
        }
        for id in children {
            assert!(!matches!(
                w.game.battle.actors[&id].activity,
                crate::Activity::Deploying
            ));
            assert!(w.cast(id).is_err());
            w.kill(id).unwrap();
        }
        assert!(!w
            .game
            .battle
            .actors
            .values()
            .any(|a| a.def.key == "voidfish_ranged_single"));
    }
}

#[test]
fn void_regeneration_expiry_only_prevents_new_eggs() {
    let mut w = Workbench::new();
    let id = w
        .deploy(
            "voidfish_ranged",
            Some("voidfish_ranged.void-regeneration"),
            Team::Blue,
            Point::new(380., 940.),
        )
        .unwrap()
        .unwrap();
    let group = w.batch(id).unwrap().to_vec();
    for _ in 0..21 {
        w.step();
    }
    w.cast(id).unwrap();
    for _ in 0..59 {
        w.step();
    }
    w.kill(id).unwrap();
    w.step();
    let survivor = &w.game.battle.actors[&group[1]];
    assert_eq!(
        survivor.visual_state(w.game.tick()).regeneration_until,
        None
    );
    w.kill(group[1]).unwrap();
    for _ in 0..20 {
        w.step();
    }
    let mut children = w
        .game
        .battle
        .actors
        .values()
        .filter(|a| a.def.key == "voidfish_ranged_single");
    assert!(!matches!(
        children.next().unwrap().activity,
        crate::Activity::Deploying
    ));
    assert!(children.next().is_none());
}

#[test]
fn killing_one_member_while_paused_emits_its_death_and_preserves_the_group() {
    let mut world = Workbench::new();
    let id = world
        .deploy(
            "melee_minion_squad",
            None,
            Team::Blue,
            Point::new(340., 820.),
        )
        .unwrap()
        .unwrap();
    let members = world.batch(id).unwrap().to_vec();
    world.kill(id).unwrap();
    assert_eq!(world.game().tick(), 0);
    assert!(world
        .facts()
        .iter()
        .any(|event| matches!(event.fact, crate::Fact::Died(dead) if dead == id)));
    assert_eq!(world.batch(members[1]).unwrap(), &members[1..]);
    assert!(world.kill(id).is_err());
}

#[test]
fn sandbox_runs_past_regulation_without_waves_or_a_result() {
    let mut w = Workbench::new();
    for tick in [99, w.game.mode.regulation - 1, w.game.mode.end] {
        w.game.battle.tick = tick;
        w.step();
        assert_eq!(w.game().view(Team::Blue).field.units.len(), 6);
        assert!(w.game().result().is_none());
    }
}

#[test]
fn building_displaces_ground_troops_even_in_a_paused_lab() {
    for team in [Team::Blue, Team::Red] {
        let mut w = Workbench::new();
        let pos = Point::new(340., 860.);
        let ground = w
            .deploy("training_unit_dummy", None, team.enemy(), pos)
            .unwrap()
            .unwrap();
        let flying = w.deploy("corki", None, team, pos).unwrap().unwrap();
        let tower = w.deploy("tombstone", None, team, pos).unwrap().unwrap();
        let actors = &w.game.battle.actors;
        assert_eq!(w.game.tick(), 0);
        assert_eq!(actors[&tower].pos, pos);
        assert_eq!(actors[&flying].pos, pos);
        assert!(
            (actors[&ground].pos - pos).length()
                >= actors[&ground].def.radius + actors[&tower].def.radius + 1.5
        );
    }
}

#[test]
fn ward_progress_tracks_payments_and_overdue_income_in_a_full_lab() {
    let mut lab = Workbench::new();
    let id = lab
        .deploy("gold_ward", None, Team::Blue, Point::new(380., 820.))
        .unwrap()
        .unwrap();
    let ready = lab.game.battle.actors[&id].ready_tick;
    let bar = |lab: &Workbench| {
        lab.game.battle.actors[&id]
            .bar_indicators(lab.game.tick())
            .and_then(|b| b.resource)
    };
    let payouts = |lab: &mut Workbench| {
        lab.facts()
            .into_iter()
            .filter_map(|e| match e.fact {
                crate::Fact::GoldReward { source, amount, .. } if source.owner == id => {
                    Some((e.tick, amount))
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let advance = |lab: &mut Workbench, end| {
        while lab.game.tick() < end {
            lab.step();
        }
    };
    lab.game.players[0].gold = 10;
    assert_eq!(bar(&lab), None);
    for (age, value) in [
        (0, 0.),
        (50, 50.),
        (99, 99.),
        (100, 100.),
        (101, 1.),
        (199, 99.),
    ] {
        advance(&mut lab, ready + age);
        assert_eq!(bar(&lab), Some((value, 100.)));
    }
    assert_eq!(payouts(&mut lab), [(ready + 100, 1)]);
    lab.control(id, Control::Freeze).unwrap();
    advance(&mut lab, ready + 205);
    assert_eq!(bar(&lab), Some((100., 100.)));
    assert!(payouts(&mut lab).is_empty());
    advance(&mut lab, ready + 225);
    let delayed = payouts(&mut lab);
    assert_eq!(delayed.len(), 1);
    let paid = delayed[0].0;
    assert_eq!(bar(&lab), Some(((lab.game.tick() - paid) as f64, 100.)));
    advance(&mut lab, paid + 100);
    assert_eq!(payouts(&mut lab), [(paid + 100, 1)]);
    lab.kill(id).unwrap();
    assert_eq!(payouts(&mut lab), [(paid + 100, 2)]);
    assert!(payouts(&mut lab).is_empty());
}

#[test]
fn pillar_uses_target_edges_and_only_expands_the_radius_for_five_seconds() {
    for team in [Team::Blue, Team::Red] {
        let mut w = Workbench::new();
        for actor in w.game.battle.actors.values_mut() {
            actor.def.action = Action::Idle;
        }
        let pos = Point::new(380., 880.);
        let source = w
            .deploy(
                "pillar_of_ice",
                Some("pillar_of_ice.frozen-domain"),
                team,
                pos,
            )
            .unwrap()
            .unwrap();
        let pos = w.game.battle.actors[&source].pos;
        let mut target = |key, side, x, y| {
            let id = w
                .deploy(key, None, side, Point::new(340., 740.))
                .unwrap()
                .unwrap();
            w.game.battle.actors.get_mut(&id).unwrap().pos = pos + Point::new(x, y);
            id
        };
        let ground = target("training_unit_dummy", team.enemy(), 128., 0.);
        let air = target("training_unit_dummy", team.enemy(), -128.01, 0.);
        let building = target("training_dummy", team.enemy(), 0., -218.);
        let outside = target("training_dummy", team.enemy(), 0., 218.01);
        let ally = target("training_unit_dummy", team, 0., -90.);
        w.game.battle.actors.get_mut(&air).unwrap().def.layer = crate::Layer::Air;
        // Expanding a continuous aura is not a fresh hostile hit. Check both
        // a unit already in the field and one reached only after activation.
        for id in [ground, air] {
            let unit = w.game.battle.actors.get_mut(&id).unwrap();
            unit.effect_shield_until = 150;
        }
        let normal = (1000, 1000);
        let slow = (700, 750);
        for tick in 1..=122 {
            w.step();
            if tick == 21 {
                w.cast(source).unwrap();
            }
            let actors = &w.game.battle.actors;
            let expanded = (22..121).contains(&tick);
            assert_eq!(
                actors[&source].slow_field_radius(tick),
                Some(if (21..121).contains(&tick) {
                    200.
                } else {
                    110.
                })
            );
            assert!(actors[&source].attack.is_none());
            for id in [ground, air] {
                assert_eq!(actors[&id].effect_shield_until, 150, "aura at {tick}");
            }
            assert_eq!(
                actors[&ground].effective_slows(),
                if tick >= 20 { slow } else { normal },
                "ground {tick}"
            );
            for id in [air, building] {
                assert_eq!(
                    actors[&id].effective_slows(),
                    if expanded { slow } else { normal },
                    "{id:?} at {tick}"
                );
            }
            for id in [outside, ally] {
                assert_eq!(actors[&id].effective_slows(), normal);
            }
        }
        w.game.battle.apply_slow(ground, 0, 600, 900, 130);
        w.step();
        assert_eq!(w.game.battle.actors[&ground].effective_slows(), (600, 750));
        w.kill(source).unwrap();
        w.step();
        assert_eq!(w.game.battle.actors[&ground].effective_slows(), (600, 900));
    }
}

#[test]
fn late_root_dates_the_idle_pose_at_the_edit_even_while_paused() {
    let mut w = Workbench::new();
    let id = w
        .deploy("twitch", None, Team::Blue, Point::new(300., 980.))
        .unwrap()
        .unwrap();
    let ready = w.game.battle.actors[&id].ready_tick;
    for _ in 0..ready + 4 {
        w.step();
    }
    let now = w.game.tick();
    assert!(w.game.battle.actors[&id].activity.walking());
    w.control(id, Control::Root).unwrap();
    let unit = &w.game.battle.actors[&id];
    assert_eq!(unit.activity, crate::Activity::Idle);
    assert_eq!(unit.since, now);
    let serial = unit.action_serial;
    w.step();
    let unit = &w.game.battle.actors[&id];
    assert_eq!((unit.action_serial, unit.since), (serial, now));
}
