use super::*;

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
fn gwen_later_snips_ignore_a_blocked_first_cut_but_require_an_unbroken_cast() {
    for cause in ["none", "stun", "freeze", "stasis", "death"] {
        let mut g = game("gwen", 0);
        play(&mut g, "gwen", Point::new(360., 980.)).unwrap();
        let caster = g.players[0].active[0].unwrap().caster;
        let a = g.battle.actors.get_mut(&caster).unwrap();
        a.ready_tick = 0;
        a.def.speed = 0.;
        a.def.action = crate::Action::Idle;
        a.card_state.meter.value = 3.;
        g.players[0].gold = 10;
        cast(&mut g).unwrap();
        let a = &g.battle.actors[&caster];
        let pos = a.pos + a.facing * (a.def.radius + 95.);
        let target = g.battle.spawn(Team::Red, pos, target_dummy(3000)).unwrap();
        g.battle
            .actors
            .get_mut(&target)
            .unwrap()
            .effect_shield_until = g.battle.tick + 100;
        for _ in 0..3 {
            g.step(&[]);
        }
        assert_eq!(g.battle.actors[&target].hp, 3000);
        assert!(g
            .drain_events()
            .any(|e| matches!(e.fact, Fact::EffectBlocked(id) if id == target)));
        match cause {
            "stun" => g.battle.control(caster, Control::Stun, 30).unwrap(),
            "freeze" => g.battle.control(caster, Control::Freeze, 1).unwrap(),
            "stasis" => g.battle.control(caster, Control::Stasis, 1).unwrap(),
            "death" => g
                .battle
                .commit(vec![crate::vitals::Change::new(target, caster, -10000)]),
            _ => {}
        }
        for _ in 0..22 {
            g.step(&[]);
        }
        let hits = g.drain_events().filter(|e| matches!(e.fact, Fact::Damage{source, target:id, ..} if source==caster && id==target)).count();
        assert_eq!(
            hits,
            if matches!(cause, "none" | "stun") {
                4
            } else {
                0
            },
            "{cause}"
        );
    }
}

#[test]
fn falling_star_stops_and_then_restarts_the_basic_beam_sound() {
    let mut g = game("aurelionsol", 0);
    play(&mut g, "aurelionsol", Point::new(360., 980.)).unwrap();
    let caster = g.players[0].active[0].unwrap().caster;
    let dragon = g.battle.actors.get_mut(&caster).unwrap();
    dragon.ready_tick = 0;
    dragon.def.speed = 0.;
    let pos = dragon.pos + dragon.facing * 100.;
    g.battle.spawn(Team::Red, pos, target_dummy(10000)).unwrap();
    let has = |actor: &crate::Actor, tick, name: &str| {
        actor
            .audio_states(tick)
            .iter()
            .any(|state| state.name == name)
    };
    g.step(&[]);
    assert!(has(
        &g.battle.actors[&caster],
        g.tick(),
        "continuous_attack"
    ));
    assert!(g.battle.actors[&caster]
        .audio_states(g.tick())
        .iter()
        .any(|state| state.name == "continuous_attack" && state.looping));
    g.players[0].gold = 10;
    cast(&mut g).unwrap();
    let end = g.battle.actors[&caster].card_state.cast.end;
    while g.tick() < end {
        let dragon = &g.battle.actors[&caster];
        assert!(has(dragon, g.tick(), "active"));
        assert!(!has(dragon, g.tick(), "continuous_attack"));
        g.step(&[]);
    }
    g.step(&[]);
    assert!(has(
        &g.battle.actors[&caster],
        g.tick(),
        "continuous_attack"
    ));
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
    for team in [Team::Blue, Team::Red] {
        assert!(field
            .snapshot_for(team)
            .units
            .iter()
            .any(|u| u.id == trap && u.hidden));
    }
    let foe = field
        .spawn(Team::Red, p + Point::new(80., 0.), target_dummy(1000))
        .unwrap();
    field.step(&[]);
    assert!(field.actors[&foe].has(Control::Stun));
    assert!(field
        .snapshot_for(Team::Red)
        .units
        .iter()
        .any(|u| u.id == trap && !u.hidden));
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
fn kayn_counts_troop_range_at_contact_and_publishes_only_the_owners_progress() {
    let mut g = game("kayn", 0);
    play(&mut g, "kayn", Point::new(340., 820.)).unwrap();
    let source = g.players[0].active[0].unwrap().caster;
    let hit = Attack {
        rules: Some(&roster::rules()["kayn"]),
        ..Default::default()
    };
    let mut position = Point::new(100., 520.);
    for (kind, range, melee, ranged) in [
        ("pix_single", None, 1, 0), // Short projectile.
        ("azir", None, 1, 1),       // Long direct attack.
        ("pix_single", Some(80.), 2, 1),
        ("pix_single", Some(80.01), 2, 2),
        ("azir", None, 2, 3),
        ("azir", None, 2, 4),
        ("pix_single", None, 2, 4), // Locked.
    ] {
        let mut def = units::unit(kind);
        if let Some(v) = range {
            def.range = v;
        }
        let foe = g.battle.spawn(Team::Red, position, def).unwrap();
        position.x += 76.;
        g.battle.actors.get_mut(&foe).unwrap().effect_shield_until = 50;
        g.battle
            .commit(vec![crate::vitals::Change::attack(source, foe, 1, hit)]);
        let own = g.view(Team::Blue).own.kayn_growth.unwrap();
        assert_eq!((own.melee, own.ranged), (melee, ranged), "{kind}");
        assert_eq!(
            own.unlocked,
            (ranged == 4).then_some(("kayn_assassin", g.tick()))
        );
        assert_eq!(
            g.view(Team::Red).own.kayn_growth,
            Some(KaynGrowth::default())
        );
    }
}

#[test]
fn area_basics_hit_stealthed_bodies_only_after_acquiring_a_visible_target() {
    for (key, damage) in [("hecarim", 80), ("soul_tentacle", 180)] {
        let mut field = practice_field();
        let origin = Point::new(300., 300.);
        let source = field.spawn(Team::Blue, origin, units::unit(key)).unwrap();
        let spawn = |field: &mut Battle, x, y| {
            field
                .spawn(Team::Red, origin + Point::new(x, y), target_dummy(500))
                .unwrap()
        };
        let hidden = spawn(&mut field, 68., 36.);
        field.actors.get_mut(&hidden).unwrap().hidden_until = 100;
        field.step(&[]);
        assert!(field.actors[&source].target.is_none());
        assert!(field.actors[&source].attack.is_none());
        let protected = spawn(&mut field, 68., -36.);
        field
            .actors
            .get_mut(&protected)
            .unwrap()
            .card_state
            .status
            .untargetable = 100;
        let primary = spawn(&mut field, 52., 0.);
        for _ in 0..40 {
            field.step(&[]);
            if field.actors[&primary].hp < 500 {
                break;
            }
        }
        assert_eq!(field.actors[&source].target, Some(primary), "{key}");
        assert_eq!(field.actors[&primary].hp, 500 - damage, "{key}");
        assert_eq!(field.actors[&hidden].hp, 500 - damage, "{key}");
        assert_eq!(field.actors[&protected].hp, 500, "{key}");
    }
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
fn jayce_external_shields_and_frozen_field_keep_separate_presentation() {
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
    assert_eq!(actor.attack.unwrap().role, Some("first_strike_attack"));
    assert!(!actor.attack_context(field.tick).buff);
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
    assert_eq!(actor.visual_state(field.tick).field_until, Some(82));
    assert!(actor
        .audio_states(field.tick)
        .iter()
        .any(|s| s.name == "persistent_area" && s.serial == 2));
}
