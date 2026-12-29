//! Card costs, deployment groups, airborne attacks and released effects.
//! Use the paid hand and the real skill slot. Keep unrelated tower fire out.
use super::*;
use crate::{vitals::Change, Action, Layer, ProjectileTrigger};

const POS: Point = Point { x: 360., y: 900. };

fn deploy(key: &'static str, slot: usize, gold: u8) -> (ClassicMatch, Id) {
    let mut g = game(key, slot);
    g.players[0].gold = gold;
    for a in g.battle.actors.values_mut() {
        a.def.action = Action::Idle;
    }
    play(&mut g, key, POS).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    assert_eq!(g.battle.actors[&id].def.layer, Layer::Air);
    for a in g
        .battle
        .actors
        .values_mut()
        .filter(|a| a.def.layer == Layer::Air)
    {
        a.def.speed = 0.;
    }
    (g, id)
}

fn until(g: &mut ClassicMatch, end: u64) {
    while g.tick() < end {
        assert!(g.result.is_none());
        g.step(&[]);
    }
}

#[test]
fn storm_releases_immediately_and_only_locks_the_body_for_one_second() {
    for attacking in [false, true] {
        let (mut g, id) = deploy("anivia", 0, 10);
        let pos = g.battle.actors[&id].pos;
        if attacking {
            g.battle
                .spawn(Team::Red, pos + Point::new(0., -125.), target_dummy(1000))
                .unwrap();
        }
        until(&mut g, 21);
        g.battle.actors.get_mut(&id).unwrap().def.speed = 36.;
        cast(&mut g).unwrap();
        let start = g.tick();
        let body = &g.battle.actors[&id];
        assert_eq!(body.card_state.cast.impact_tick, start);
        assert_eq!(body.card_state.cast.end, start + 20);
        assert_eq!(body.card_state.cast.uses, 1);
        assert!(!g.battle.classic.casts.iter().any(|j| j.ctx.caster == id));
        let zones = g.battle.snapshot().areas;
        let zone = &zones[0];
        assert_eq!(zone.born, start);
        for age in 0..20 {
            until(&mut g, start + age);
            let bird = &g.battle.actors[&id];
            assert_eq!(bird.pos, pos);
            assert!(bird.attack.is_none());
        }
        until(&mut g, start + 20);
        let bird = &g.battle.actors[&id];
        if attacking {
            assert_eq!(bird.attack.unwrap().start, start + 20);
        } else {
            assert_ne!(bird.pos, pos);
        }
        assert_eq!(g.battle.snapshot().areas[0].position, zone.position);
    }
}

#[test]
fn storm_keeps_growing_and_finishes_after_rebirth_or_shatter() {
    for broken in [false, true] {
        let (mut g, id) = deploy("anivia", 0, 10);
        // A successful hatch occurs before the last three pulses.
        g.battle.actors.get_mut(&id).unwrap().def.action = Action::Idle;
        let pos = g.battle.actors[&id].pos;
        let enemy = g
            .battle
            .spawn(Team::Red, pos + Point::new(0., -125.), target_dummy(1000))
            .unwrap();
        until(&mut g, 21);
        cast(&mut g).unwrap();
        let impact = g.tick();
        let gold = g.players[0].gold;
        assert_eq!(g.battle.actors[&enemy].hp, 991);
        g.battle.commit(vec![Change::delivered(enemy, id, -9999)]);
        g.battle.remove_dead();
        let egg = &g.battle.actors[&id];
        assert_eq!(egg.def.key, "anivia_egg");
        assert_eq!(egg.card_state.cast.end, impact);
        assert_eq!(egg.card_state.cast.uses, 1);
        assert_eq!(g.players[0].gold, gold);
        let areas = g.battle.snapshot().areas;
        assert_eq!(areas.len(), 1);
        let z = &areas[0];
        let (origin, phase, start) = z.audio.unwrap();
        assert_eq!((z.source_kind, z.effect), ("anivia", "frost_storm"));
        assert_eq!(
            (origin.owner, origin.kind, origin.team),
            (z.id, "anivia", Team::Blue)
        );
        assert_eq!((phase, start), ("frost_storm:zone_sustain", impact));
        assert_eq!(z.shape, crate::Shape::Circle { radius: 45. });
        assert_eq!(
            g.battle.actors[&id].visual_state(impact).revival_until,
            Some(impact + 60)
        );
        if broken {
            until(&mut g, impact + 4);
            g.battle.commit(vec![Change::delivered(enemy, id, -9999)]);
            g.battle.remove_dead();
        }
        for pulse in 1..=9 {
            until(&mut g, impact + 10 * pulse - 1);
            let old = g.battle.actors[&enemy].hp;
            g.step(&[]);
            let victim = &g.battle.actors[&enemy];
            assert_eq!(victim.hp, old - if pulse < 3 { 9 } else { 27 });
            assert_eq!(victim.rates().0, if pulse < 3 { 800 } else { 700 });
        }
        assert!(g.battle.snapshot().areas.is_empty());
        let phases: Vec<_> = g
            .battle
            .drain_events()
            .filter_map(|e| match e.fact {
                crate::Fact::ActionPhase {
                    source,
                    phase,
                    target,
                    ..
                } if source.owner == z.id => Some((e.tick - impact, phase, target)),
                _ => None,
            })
            .collect();
        let hits: Vec<_> = phases
            .iter()
            .filter(|(_, p, t)| *p == "@zone_hit" && *t == Some(enemy))
            .map(|v| v.0)
            .collect();
        assert_eq!(hits, (0..=9).map(|n| n * 10).collect::<Vec<_>>());
        assert!(phases.contains(&(30, "@zone_full", None)));
        assert!(phases.contains(&(90, "@zone_end", None)));
        assert_eq!(g.battle.actors[&enemy].hp, 784);
        assert_eq!(
            g.battle.actors.get(&id).map(|a| a.def.key),
            (!broken).then_some("anivia")
        );
    }
}

#[test]
fn storm_checks_current_range_and_shields_on_each_tick() {
    let (mut g, id) = deploy("anivia", 0, 10);
    g.battle.actors.get_mut(&id).unwrap().def.action = Action::Idle;
    let center = g.battle.actors[&id].pos + Point::new(0., -125.);
    let [blocked, edge, outside] = [0., 90., -96.].map(|x| {
        let mut def = target_dummy(1000);
        def.radius = 5.;
        if x > 0. {
            def.layer = Layer::Air;
        }
        g.battle
            .spawn(Team::Red, center + Point::new(x, 0.), def)
            .unwrap()
    });
    g.battle
        .actors
        .get_mut(&blocked)
        .unwrap()
        .effect_shield_until = 100;
    until(&mut g, 21);
    cast(&mut g).unwrap();
    let start = g.tick();
    for age in 0..=90 {
        until(&mut g, start + age);
        let areas = g.battle.snapshot().areas;
        if age < 90 {
            assert_eq!(areas.len(), 1);
            let z = &areas[0];
            assert_eq!(z.phase, if age < 30 { "growth" } else { "sustain" });
            let crate::Shape::Circle { radius } = z.shape else {
                panic!()
            };
            assert!((radius - (45. + 1.5 * age.min(30) as f64)).abs() < 1e-8);
            assert_eq!(z.next_tick, start + (age / 10 + 1) * 10);
        } else {
            assert!(areas.is_empty());
        }
        if age < 10 {
            assert_eq!(g.battle.actors[&blocked].hp, 1000);
        }
        if age < 30 {
            assert_eq!(g.battle.actors[&edge].hp, 1000);
        }
    }
    assert_eq!(g.battle.actors[&blocked].hp, 793);
    assert_eq!(g.battle.actors[&edge].hp, 811);
    assert_eq!(g.battle.actors[&outside].hp, 1000);
    assert!(!g.battle.drain_events().any(|e| e.tick == start
        && matches!(e.fact,
        crate::Fact::ActionPhase { phase: "@zone_hit",target: Some(t),.. } if t == blocked)));
}

#[test]
fn a_crescendo_already_in_flight_hits_air_and_ground_once_after_its_caster_dies() {
    let (mut g, id) = deploy("sona", 0, 10);
    let pos = g.battle.actors[&id].pos;
    let mut targets = Vec::new();
    for (layer, x, y) in [
        (Layer::Ground, 0., -190.),
        (Layer::Air, 55., -240.),
        (Layer::Air, 120., -240.),
    ] {
        let mut def = target_dummy(1000);
        def.layer = layer;
        targets.push(
            g.battle
                .spawn(Team::Red, pos + Point::new(x, y), def)
                .unwrap(),
        );
    }
    until(&mut g, 21);
    cast(&mut g).unwrap();
    let release = g.tick() + 6;
    until(&mut g, release);
    assert!(g
        .battle
        .snapshot()
        .projectiles
        .iter()
        .any(|shot| shot.owner == id && shot.volley.is_some()));
    g.battle
        .commit(vec![Change::delivered(targets[0], id, -9999)]);
    g.battle.remove_dead();
    until(&mut g, release + 11);
    for (i, victim) in targets.into_iter().enumerate() {
        let a = &g.battle.actors[&victim];
        assert_eq!(a.hp, if i < 2 { 860 } else { 1000 });
        assert_eq!(a.has(Control::Stun), i < 2);
    }
}

#[test]
fn only_a_block_before_the_shroud_expires_grants_two_seconds_of_haste() {
    for (age, blocked) in [(29, true), (30, false)] {
        let (mut g, id) = deploy("nocturne", 0, 10);
        let victim = g
            .battle
            .spawn(Team::Red, POS + Point::new(0., -55.), target_dummy(4000))
            .unwrap();
        until(&mut g, 21);
        let swing = g.battle.actors[&id].attack.unwrap();
        cast(&mut g).unwrap();
        let start = g.tick();
        let a = &g.battle.actors[&id];
        assert_eq!(a.attack.unwrap().start, swing.start);
        assert_eq!(a.effect_shield_until, start + 30);
        assert!(a.visual_state(start).buff);
        until(&mut g, start + age);
        assert_eq!(g.battle.actors[&id].visual_state(g.tick()).buff, blocked);
        g.battle.commit(vec![
            Change::new(victim, id, -40),
            Change::new(victim, id, -10),
        ]);
        assert_eq!(g.battle.actors[&id].hp, if blocked { 550 } else { 510 });
        assert!(!g.battle.actors[&id].visual_state(g.tick()).buff);
        assert_eq!(
            g.drain_events()
                .filter(|e| matches!(e.fact, Fact::EffectBlocked(v) if v == id))
                .count(),
            usize::from(blocked)
        );
        until(&mut g, start + age + 39);
        assert!(!g.battle.actors[&id].visual_state(g.tick()).buff);
        assert_eq!(
            g.battle.actors[&id].rates().1,
            if blocked { 1300 } else { 1000 }
        );
        g.step(&[]);
        assert_eq!(g.battle.actors[&id].rates().1, 1000);
    }
}

#[test]
fn kayle_selects_one_paid_body_and_resets_haste_after_the_last_contact() {
    for (gold, kind, cost) in [(5, "kayle", 3), (6, "kayle_ranged", 6)] {
        let (mut g, id) = deploy("kayle", 0, gold);
        assert_eq!(g.players[0].gold, gold - cost);
        assert_eq!(g.battle.actors[&id].def.key, kind);
        let victim = g
            .battle
            .spawn(Team::Red, POS + Point::new(0., -70.), target_dummy(5000))
            .unwrap();
        until(&mut g, 21);
        let swing = g.battle.actors[&id].attack.unwrap();
        let max = g.battle.actors[&id].hp;
        g.battle.commit(vec![Change::delivered(victim, id, -200)]);
        cast(&mut g).unwrap();
        let a = &g.battle.actors[&id];
        assert_eq!((a.hp, a.rates().0), (max - 40, 1300));
        assert_eq!(a.attack.unwrap().start, swing.start);
        let mut contacts = 0;
        let mut last = 0;
        let mut full = None;
        for _ in 0..160 {
            g.step(&[]);
            let a = &g.battle.actors[&id];
            if let Some((end, stacks, rate)) = a.card_state.attacks.hit_haste {
                if end != last {
                    contacts += 1;
                    last = end;
                    assert_eq!(end, g.tick() + 60);
                    assert_eq!(stacks, contacts.min(4));
                    assert_eq!(rate, 1000 + 100 * u16::from(stacks));
                    if contacts == 4 {
                        full = Some(g.tick());
                    }
                    assert_eq!(
                        a.visual_state(g.tick()).kayle_enrage,
                        full.map(|t| (t, end))
                    );
                    if contacts == 5 {
                        break;
                    }
                }
            }
        }
        assert_eq!(contacts, 5);
        g.battle.commit(vec![Change::delivered(id, victim, -9999)]);
        until(&mut g, last - 1);
        assert_eq!(
            g.battle.actors[&id].card_state.attacks.hit_haste,
            Some((last, 4, 1400))
        );
        g.step(&[]);
        assert!(g.battle.actors[&id].card_state.attacks.hit_haste.is_none());
        until(&mut g, last + 9);
        assert_eq!(
            g.battle.actors[&id].visual_state(g.tick()).kayle_enrage,
            full.map(|t| (t, last))
        );
        g.step(&[]);
        assert!(g.battle.actors[&id]
            .visual_state(g.tick())
            .kayle_enrage
            .is_none());
    }
}

#[test]
fn each_detached_wave_sounds_once_after_its_first_unblocked_contact() {
    let mut b = practice_field();
    let source = b
        .spawn(Team::Blue, POS, units::unit("kayle_ranged"))
        .unwrap();
    let actor = &b.actors[&source];
    let origin = POS + Point::new(actor.def.radius, 0.);
    let mut aim = crate::targeting::Body::from(actor);
    aim.pos = origin + Point::new(80., 0.);
    let wave = |tick| zones::Wave::new(actor, aim, actor.def.rules.unwrap(), tick);
    b.classic.attack_waves = vec![wave(0), wave(1)];
    let mut dummy = target_dummy(500);
    dummy.radius = 3.;
    let [first, second, together, last] = [10., 29., 33., 116.].map(|x| {
        b.spawn(Team::Red, origin + Point::new(x, 0.), dummy.clone())
            .unwrap()
    });
    b.actors.get_mut(&first).unwrap().effect_shield_until = 90;
    b.commit(vec![Change::delivered(first, source, -9999)]);
    assert!(!b.actors.contains_key(&source));
    let launch = b.classic.attack_waves[0].view().start;
    for tick in launch..launch + 8 {
        b.tick = tick;
        b.advance_waves();
    }
    let mut followups = vec![];
    let hits: Vec<_> = b
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ActionPhase {
                phase: "attack_wave:followup",
                target: Some(id),
                source: owner,
                ..
            } => {
                assert_eq!(owner.owner, source);
                assert!(owner.audio_cue("attack_wave:followup").is_none());
                followups.push(id);
                None
            }
            Fact::ActionPhase {
                phase: "attack_wave:hit",
                target,
                source: owner,
                ..
            } => Some((e.tick, owner.owner, target.unwrap())),
            _ => None,
        })
        .collect();
    // The first sweep is shielded. The second wave may sound on the same
    // step as the first one's next contact, even after the caster has died.
    assert_eq!(
        hits,
        [(launch + 1, source, second), (launch + 1, source, first)]
    );
    followups.sort_unstable();
    assert_eq!(followups, [second, together, together, last, last]);
    assert_eq!(b.actors[&first].hp, 445);
    for id in [second, together, last] {
        assert_eq!(b.actors[&id].hp, 390);
    }
    assert!(b.classic.attack_waves.is_empty());
}

#[test]
fn five_beam_kills_upgrade_the_first_and_only_falling_star() {
    let (mut g, id) = deploy("aurelionsol", 0, 10);
    for i in 1..=5 {
        let enemy = g
            .battle
            .spawn(Team::Red, POS + Point::new(0., -100.), target_dummy(1))
            .unwrap();
        for _ in 0..30 {
            g.step(&[]);
            if !g.battle.actors.contains_key(&enemy) {
                break;
            }
        }
        assert_eq!(
            g.view(Team::Blue).skill_resource[0],
            Some((f64::from(i), 5., false))
        );
    }
    let center = POS + Point::new(0., -175.);
    let main = g
        .battle
        .spawn(Team::Red, center, target_dummy(1000))
        .unwrap();
    let side = g
        .battle
        .spawn(Team::Red, center + Point::new(200., 0.), target_dummy(1000))
        .unwrap();
    cast(&mut g).unwrap();
    let release = g.tick();
    assert_eq!(g.battle.actors[&id].card_state.cast.action, "active_strong");
    assert_eq!(g.players[0].active[0].unwrap().uses, 0);
    assert_eq!(g.battle.actors[&id].card_state.meter.value, 0.);
    until(&mut g, release + 5);
    g.battle.commit(vec![Change::delivered(main, id, -9999)]);
    until(&mut g, release + 44);
    assert_eq!(g.battle.actors[&main].hp, 1000);
    g.step(&[]);
    assert_eq!(g.battle.actors[&main].hp, 820);
    assert!(g.battle.actors[&main].has(Control::Stun));
    let stages: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ActionPhase {
                source,
                phase: p @ ("@start" | "@impact"),
                ..
            } if source.action == "active_strong" => Some((p, source.owner)),
            _ => None,
        })
        .collect();
    assert_eq!(stages.len(), 2);
    let star = stages[0].1;
    assert_ne!(star, id);
    assert_eq!(stages, [("@start", star), ("@impact", star)]);
    until(&mut g, release + 105);
    assert_eq!(
        (g.battle.actors[&main].hp, g.battle.actors[&side].hp),
        (765, 945)
    );
}

#[test]
fn corki_keeps_each_rocket_variant_and_a_single_blast_even_after_death() {
    let (mut g, id) = deploy("corki", 0, 10);
    g.battle.actors.get_mut(&id).unwrap().def.action = Action::Idle;
    let pos = g.battle.actors[&id].pos;
    let main = g
        .battle
        .spawn(Team::Red, pos + Point::new(0., -200.), target_dummy(1000))
        .unwrap();
    let mut air = target_dummy(1000);
    air.layer = Layer::Air;
    let side = g
        .battle
        .spawn(Team::Red, pos + Point::new(44., -188.), air)
        .unwrap();
    for (start, action, remaining) in [
        (25, "active", 900),
        (85, "active", 800),
        (145, "active_big", 620),
    ] {
        until(&mut g, start - 1);
        g.battle.actors.get_mut(&id).unwrap().facing = Point::new(0., -1.);
        cast(&mut g).unwrap();
        until(&mut g, start + 3);
        let shot = g
            .battle
            .snapshot()
            .projectiles
            .into_iter()
            .find(|s| s.owner == id)
            .unwrap();
        assert_eq!((shot.born, shot.cast_action), (start + 3, action));
        if action == "active_big" {
            assert_eq!(g.players[0].active[0].unwrap().uses, 0);
            g.battle.commit(vec![Change::delivered(main, id, -9999)]);
        }
        until(&mut g, start + 20);
        let hits: Vec<_> = g
            .drain_events()
            .filter_map(|e| match e.fact {
                Fact::ProjectileHit {
                    trigger: ProjectileTrigger::FirstContact,
                    projectile,
                    action,
                    splash: Some((_, radius, _)),
                    ..
                } => Some((projectile, action, radius)),
                _ => None,
            })
            .collect();
        assert_eq!(hits, [(shot.id, Some(action), 55.)]);
        assert_eq!(
            (g.battle.actors[&main].hp, g.battle.actors[&side].hp),
            (remaining, remaining)
        );
    }
}

#[test]
fn pix_reassigns_the_cast_to_survivors_and_limits_each_instances_health() {
    let (mut g, first) = deploy("pix", 0, 10);
    assert_eq!(g.players[0].groups[0].len(), 5);
    let other = g
        .battle
        .spawn(Team::Blue, POS + Point::new(100., 0.), units::unit("pix"))
        .unwrap();
    let enemy = g
        .battle
        .spawn(Team::Red, POS + Point::new(0., -60.), target_dummy(10000))
        .unwrap();
    g.battle.commit(vec![Change::delivered(enemy, first, -999)]);
    until(&mut g, 21);
    let group = g.players[0].groups[0].clone();
    assert_eq!(group.len(), 4);
    assert_eq!(g.players[0].active[0].unwrap().caster, group[0]);
    cast(&mut g).unwrap();
    assert_eq!(g.players[0].active[0].unwrap().uses, 0);
    for id in &group {
        let a = &g.battle.actors[id];
        assert_eq!(a.card_state.status.lifesteal, Some((u64::MAX, 0.25, 1.5)));
    }
    assert!(g.battle.actors[&other]
        .card_state
        .status
        .lifesteal
        .is_none());
    until(&mut g, 106);
    assert!(group.iter().any(|id| g.battle.actors[id].hp == 83));
    assert!(group.iter().all(|id| g.battle.actors[id].hp <= 83));
    assert_eq!(g.battle.actors[&other].hp, 55);
}

#[test]
fn nether_grasp_admitted_after_the_caster_dies_keeps_only_the_ground_zone() {
    for blocked in [false, true] {
        let (mut g, id) = deploy("malzahar", 0, 10);
        let pos = g.battle.actors[&id].pos + Point::new(0., -160.);
        let victim = g.battle.spawn(Team::Red, pos, target_dummy(1000)).unwrap();
        until(&mut g, 21);
        cast(&mut g).unwrap();
        while g.tick() < 46
            && !g.battle.shots.iter().any(|s| {
                s.owner == id
                    && s.on_hit
                        .ability
                        .is_some_and(|v| v["kind"] == "channeled_attack")
            })
        {
            g.step(&[]);
        }
        assert!(g.tick() < 46);
        let hp = g.battle.actors[&victim].hp;
        if blocked {
            g.battle
                .actors
                .get_mut(&victim)
                .unwrap()
                .effect_shield_until = 60;
        }
        g.battle.commit(vec![Change::delivered(victim, id, -9999)]);
        assert!(!g.battle.actors.contains_key(&id));
        until(&mut g, 50);
        let areas = g.battle.snapshot().areas;
        assert!(!g.battle.actors[&victim].has(Control::Stun));
        if blocked {
            assert!(areas.is_empty());
            assert_eq!(g.battle.actors[&victim].hp, hp);
            continue;
        }
        assert_eq!(areas.len(), 1);
        let z = &areas[0];
        assert_eq!((z.caster, z.team, z.position), (id, Team::Blue, pos));
        assert_eq!((z.source_kind, z.effect), ("malzahar", "channel"));
        until(&mut g, z.born + 100);
        assert_eq!(g.battle.actors[&victim].hp, hp - 60 - 10 * 30);
        assert!(g.battle.snapshot().areas.is_empty());
    }
}

#[test]
fn two_malzahar_waves_on_the_same_step_each_keep_their_three_births() {
    let (mut g, id) = deploy("malzahar", 1, 10);
    let due = g.battle.actors[&id].ready_tick + 40;
    until(&mut g, due - 6);
    cast(&mut g).unwrap();
    until(&mut g, due + 22);
    let births: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::Summoned { source, child } if source == id => Some((e.tick - due, child)),
            _ => None,
        })
        .collect();
    assert_eq!(
        births.iter().map(|b| b.0).collect::<Vec<_>>(),
        [0, 0, 10, 10, 20, 20]
    );
    for (t, child) in births {
        let a = &g.battle.actors[&child];
        assert_eq!(
            (a.def.key, a.def.layer, a.ready_tick),
            ("voidling", Layer::Ground, due + t)
        );
    }
}

#[test]
fn belveth_releases_eight_airborne_fish_with_individual_deployment_clocks() {
    let (mut g, id) = deploy("belveth", 0, 10);
    until(&mut g, 21);
    let killed = g.tick();
    g.battle.commit(vec![Change::delivered(id, id, -9999)]);
    until(&mut g, killed + 9);
    let fish: Vec<_> = g
        .battle
        .actors
        .values()
        .filter(|a| a.def.key == "voidfish")
        .collect();
    assert_eq!(fish.len(), 8);
    for a in fish {
        assert_eq!(a.def.layer, Layer::Air);
        assert!((killed + 1..=killed + 9).contains(&a.deploy_start));
        assert_eq!(a.ready_tick, a.deploy_start + 20);
        assert!(a.attack.is_none());
    }
}
