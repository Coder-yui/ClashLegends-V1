use super::*;
use crate::{contact, targeting::Body, vitals::Change, Layer, Role};

const AT: Point = Point { x: 300., y: 820. };

fn dummy(b: &mut Battle, pos: Point, layer: Layer) -> Id {
    let mut def = target_dummy(1000);
    def.radius = 10.;
    def.layer = layer;
    b.spawn(Team::Red, pos, def).unwrap()
}

#[test]
fn burrow_is_only_a_mark_until_the_blast_and_never_strikes_along_the_route() {
    let mut g = game("reksai", 0);
    let spot = Point::new(580., 340.);
    let victim = dummy(&mut g.battle, spot + Point::new(8., 0.), Layer::Ground);
    let trace = dummy(&mut g.battle, Point::new(580., 500.), Layer::Ground);
    let air = dummy(&mut g.battle, spot, Layer::Air);
    let edge = dummy(
        &mut g.battle,
        spot + Point::new(-90. - crate::skills::RANGE_EPS / 2., 0.),
        Layer::Ground,
    );
    let out = dummy(&mut g.battle, spot + Point::new(0., 90.001), Layer::Ground);
    play(&mut g, "reksai", spot).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    let path = g
        .battle
        .effect_paths
        .iter()
        .find(|p| p.owner == id)
        .unwrap()
        .clone();
    let length: f64 = path.path.windows(2).map(|p| (p[1] - p[0]).length()).sum();
    assert_eq!(path.path.last(), Some(&spot));
    assert_eq!(path.impact - path.start, (length / 16.).ceil() as u64);
    assert_eq!(g.players[0].gold, 7);
    assert!(cast(&mut g).is_err());
    while g.tick() < path.impact {
        let a = &g.battle.actors[&id];
        assert!(!contact::solid(a) && !Body::from(a).allows(Team::Red, spot));
        assert_eq!(a.pos, spot);
        assert_eq!(g.battle.actors[&victim].pos, spot + Point::new(8., 0.));
        assert_eq!(g.battle.actors[&victim].hp, 1000);
        g.step(&[]);
    }
    let all = &g.battle.actors;
    assert!(contact::solid(&all[&id]) && Body::from(&all[&id]).allows(Team::Red, spot));
    assert_eq!(all[&id].ready_tick, path.impact + 20);
    for hit in [edge, victim] {
        assert_eq!(all[&hit].hp, 920);
        assert!(all[&hit].flight.is_some());
    }
    for untouched in [air, out, trace] {
        assert_eq!(all[&untouched].hp, 1000);
    }
    for _ in 0..20 {
        assert!(g.battle.actors[&id].attack.is_none());
        g.step(&[]);
    }
    assert!(g.battle.actors[&edge].flight.is_none());
    assert_eq!(g.battle.actors[&edge].hp, 920);
}

#[test]
fn emergence_pushes_one_cell_over_ten_steps_while_still_deploying() {
    let mut g = game("reksai", 0);
    play(&mut g, "reksai", AT).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    let impact = g.battle.actors[&id].deploy_start;
    while g.tick() + 1 < impact {
        g.step(&[]);
    }
    let p = AT + Point::new(60., 0.);
    let victim = dummy(&mut g.battle, p, Layer::Ground);
    g.battle.actors.get_mut(&victim).unwrap().def.mass = 1.;
    for step in 1..=10 {
        g.step(&[]);
        let a = &g.battle.actors[&victim];
        assert_eq!(a.pos, p + Point::new(4. * step as f64, 0.));
        if step == 1 {
            let flight = a.flight.unwrap();
            assert_eq!(flight.end, p + Point::new(40., 0.));
            assert_eq!(flight.lock_until, impact + 9);
        }
        assert!(g.battle.actors[&id].attack.is_none());
    }
    g.step(&[]);
    assert!(g.battle.actors[&victim].flight.is_none());
    assert_eq!(g.battle.actors[&victim].pos, p + Point::new(40., 0.));
    // The idle pose after the W clip still belongs to deployment.
    while g.tick() < impact + 18 {
        g.step(&[]);
    }
    assert!(cast(&mut g).is_err());
    assert_eq!(g.tick(), impact + 19);
    cast(&mut g).unwrap();
    assert_eq!(g.tick(), impact + 20);
}

#[test]
fn burrow_curves_use_legal_ground_and_time_the_actual_distance() {
    let card = *battle_cards().iter().find(|c| c.key == "reksai").unwrap();
    for (team, spot) in [
        (Team::Blue, AT),
        (Team::Blue, Point::new(580., 340.)),
        (Team::Red, Point::new(300., 820.)),
        (Team::Blue, Point::new(60., 460.)), // Narrow bridge approach.
        (Team::Red, Point::new(660., 940.)), // Far bank near the map edge.
    ] {
        let mut g = game("reksai", 0);
        let (pos, ids) = g.deploy_formation(card, "reksai", team, spot).unwrap();
        let def = &g.battle.actors[&ids[0]].def;
        let blocks = g.battle.placement_blocks(None);
        let q = g.battle.placement_query(def, &blocks);
        let nexus = &g.battle.actors[&g.nexus[team.index()]];
        let raw: Vec<_> =
            crate::navigation::route(&q, pos, nexus.pos, nexus.def.radius + def.radius + 5.5)
                .into_iter()
                .rev()
                .chain([pos])
                .collect();
        let path = g
            .battle
            .effect_paths
            .iter()
            .find(|p| p.owner == ids[0])
            .unwrap();
        let length = |p: &[Point]| p.windows(2).map(|w| (w[1] - w[0]).length()).sum::<f64>();
        let (old, new) = (length(&raw), length(&path.path));
        assert_eq!(path.path.first(), raw.first());
        assert_eq!(path.path.last(), Some(&spot));
        assert!(path.path.windows(2).all(|w| q.clear(w[0], w[1])));
        assert!(new <= old + 1e-8, "{team:?} {pos:?} {old} -> {new}");
        if raw.len() == 2 {
            assert_eq!(path.path, raw);
        } else {
            // A rounded turn advances gradually, with no sharp grid corners.
            assert!(path.path.windows(3).all(|w| {
                let before = (w[1] - w[0]).unit().unwrap();
                let after = (w[2] - w[1]).unit().unwrap();
                before.dot(after) > 15f64.to_radians().cos()
            }));
            if team == Team::Blue {
                // Crossing the right bridge needs just one continuous turn.
                assert!(path.path.len() > 3);
                assert!(path.path.windows(3).all(|w| {
                    let a = w[1] - w[0];
                    let b = w[2] - w[1];
                    a.x * b.y - a.y * b.x <= 1e-8
                }));
            }
        }
        assert_eq!(path.impact - path.start, (new / 16.).ceil() as u64);
    }
}

#[test]
fn burrow_contact_survives_control_immunity_but_not_an_effect_shield() {
    let mut g = game("reksai", 0);
    let spot = Point::new(380., 460.);
    play(&mut g, "reksai", spot).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    let impact = g.battle.actors[&id].deploy_start;
    while g.tick() + 1 < impact {
        g.step(&[]);
    }
    let blocked = dummy(&mut g.battle, spot + Point::new(-60., 0.), Layer::Ground);
    let immune = dummy(&mut g.battle, spot + Point::new(60., 0.), Layer::Ground);
    let actors = &mut g.battle.actors;
    actors.get_mut(&blocked).unwrap().effect_shield_until = impact + 1;
    let status = &mut actors.get_mut(&immune).unwrap().card_state.status;
    status.control_immunity_until = impact + 1;
    g.step(&[]);
    let contacts: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ActionPhase {
                source,
                phase: "deploy:hit",
                target,
                ..
            } if source.owner == id => target,
            _ => None,
        })
        .collect();
    assert_eq!(contacts, [immune]);
    let units = &g.battle.actors;
    assert_eq!((units[&blocked].hp, units[&immune].hp), (1000, 920));
    assert!(units[&immune].flight.is_none());
    assert_eq!(units[&blocked].effect_shield_until, 0);
}

#[test]
fn occupied_burrow_mark_is_resolved_only_when_the_body_emerges() {
    let mut g = game("reksai", 0);
    play(&mut g, "reksai", AT).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    for actor in g
        .battle
        .actors
        .values_mut()
        .filter(|a| a.team == Team::Blue && a.id != id)
    {
        actor.def.action = crate::Action::Idle;
    }
    let mut building = target_dummy(1000);
    building.role = Role::Building;
    building.radius = 30.;
    let block = g.battle.spawn(Team::Red, AT, building).unwrap();
    let impact = g.battle.actors[&id].deploy_start;
    while g.tick() < impact {
        assert_eq!(g.battle.actors[&id].pos, AT);
        g.step(&[]);
    }
    assert_eq!(
        (g.battle.actors[&block].hp, g.battle.actors[&block].pos),
        (920, AT)
    );
    assert!((g.battle.actors[&id].pos - AT).length() >= 55.5);
    assert_eq!(
        g.battle
            .effect_paths
            .iter()
            .find(|p| p.owner == id)
            .unwrap()
            .path
            .last(),
        Some(&AT)
    );
}

#[test]
fn only_charged_claws_and_permanent_rage_splash_ground_targets() {
    for key in ["reksai", "nest_reksai", "enraged_reksai"] {
        let mut b = practice_field();
        let id = b.spawn(Team::Blue, AT, units::unit(key)).unwrap();
        if key == "reksai" {
            b.actors.get_mut(&id).unwrap().card_state.attacks.empowered =
                Some((&roster::rules()[key]["active_skills"][0], 3));
        }
        let pos = AT + Point::new(0., -60.);
        let main = dummy(&mut b, pos, Layer::Ground);
        // Behind the attacker, outside the primary's circle. Conversely the
        // enemy beyond the primary is near it but outside the attacker's area.
        let edge = dummy(
            &mut b,
            AT + Point::new(0., 90. + crate::skills::RANGE_EPS / 2.),
            Layer::Ground,
        );
        let out = dummy(&mut b, AT + Point::new(-90.001, 0.), Layer::Ground);
        let beyond = dummy(&mut b, pos + Point::new(0., -40.), Layer::Ground);
        let air = dummy(&mut b, pos, Layer::Air);
        let mut primary = 1000;
        let mut secondary = 1000;
        for i in 0..5 {
            let start = 1 + 24 * i;
            while b.tick < start {
                b.step(&[]);
            }
            let swing = b.actors[&id].attack.unwrap();
            let charged = key == "reksai" && i < 3;
            assert_eq!(
                (swing.start, swing.release, swing.empowered),
                (start, start + 4, charged)
            );
            assert_eq!(swing.segment, i as u32);
            while b.tick < swing.release {
                assert_eq!(b.actors[&main].hp, primary);
                b.step(&[]);
            }
            if charged || key == "enraged_reksai" {
                primary -= 90;
                secondary -= 90;
            } else {
                primary -= 60;
            }
            assert_eq!(
                (
                    b.actors[&main].hp,
                    b.actors[&edge].hp,
                    b.actors[&out].hp,
                    b.actors[&beyond].hp,
                    b.actors[&air].hp
                ),
                (primary, secondary, 1000, 1000, 1000),
                "{key} {i}"
            );
        }
    }
}

#[test]
fn queen_reach_tracks_charges_and_matches_the_swipe_boundary() {
    for key in ["reksai", "enraged_reksai", "nest_reksai"] {
        let mut b = practice_field();
        let id = b.spawn(Team::Blue, AT, units::unit(key)).unwrap();
        let a = b.actors.get_mut(&id).unwrap();
        a.def.speed = 0.;
        if key == "reksai" {
            assert_eq!(a.attack_range(), 40.);
            a.card_state.attacks.empowered = Some((&roster::rules()[key]["active_skills"][0], 3));
        }
        // The near edge of the target is 80 from the attacker, a body gap of 56.
        let target = dummy(&mut b, AT + Point::new(0., -90.), Layer::Ground);
        let mut hp = 1000;
        for tick in 0..=77 {
            if tick != 0 {
                b.step(&[]);
            }
            let enhanced = key == "enraged_reksai" || key == "reksai" && tick < 53;
            let a = &b.actors[&id];
            let range = b
                .snapshot()
                .units
                .into_iter()
                .find(|u| u.id == id)
                .unwrap()
                .range;
            assert_eq!(range, if enhanced { 56. } else { 40. }, "{key} {tick}");
            assert_eq!(Body::from(&b.actors[&target]).in_attack_range(a), enhanced);
            if matches!(tick, 5 | 29 | 53 | 77)
                && (key == "enraged_reksai" || key == "reksai" && tick <= 53)
            {
                hp -= 90;
            }
            assert_eq!(b.actors[&target].hp, hp, "{key} {tick}");
        }
    }
}

#[test]
fn queens_wrath_keeps_locked_target_outside_circle_and_hits_rear_body_once() {
    for key in ["reksai", "enraged_reksai"] {
        let mut b = practice_field();
        let id = b.spawn(Team::Blue, AT, units::unit(key)).unwrap();
        if key == "reksai" {
            b.actors.get_mut(&id).unwrap().card_state.attacks.empowered =
                Some((&roster::rules()[key]["active_skills"][0], 3));
        }
        let target = dummy(&mut b, AT + Point::new(0., -130.), Layer::Ground);
        while b.actors[&id].attack.is_none() && b.tick < 32 {
            b.step(&[]);
        }
        let pos = b.actors[&id].pos;
        let release = b.actors[&id].attack.unwrap().release;
        assert!(((pos - b.actors[&target].pos).length() - 90.).abs() <= crate::skills::RANGE_EPS);
        let behind = dummy(&mut b, pos + Point::new(0., 85.), Layer::Ground);
        // Still within windup tolerance, but no longer touching the damage circle.
        b.actors.get_mut(&target).unwrap().pos = pos + Point::new(0., -100.);
        while b.tick < release {
            b.step(&[]);
        }
        assert_eq!(
            (b.actors[&target].hp, b.actors[&behind].hp),
            (910, 910),
            "{key}"
        );
    }
}

#[test]
fn queens_wrath_refreshes_charges_and_only_spends_on_release() {
    let mut g = game("reksai", 0);
    play(&mut g, "reksai", AT).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    while g.tick() < g.battle.actors[&id].ready_tick {
        g.step(&[]);
    }
    g.battle.actors.get_mut(&id).unwrap().def.speed = 0.;
    let pos = g.battle.actors[&id].pos + Point::new(0., -60.);
    let target = dummy(&mut g.battle, pos, Layer::Ground);
    g.step(&[]);
    assert!(!g.battle.actors[&id].attack.unwrap().empowered);
    cast(&mut g).unwrap();
    let next = g.battle.actors[&id].next_skill;
    let left = |g: &ClassicMatch| g.battle.actors[&id].card_state.attacks.empowered.unwrap().1;
    assert_eq!(left(&g), 3);
    assert!(cast(&mut g).is_err());
    g.battle.control(id, Control::Stun, 6).unwrap();
    for _ in 0..7 {
        g.step(&[]);
    }
    assert_eq!(left(&g), 3);
    while g.battle.actors[&target].hp == 1000 && g.tick() < next {
        g.step(&[]);
    }
    assert_eq!((left(&g), g.battle.actors[&target].hp), (2, 910));
    g.battle.commit(vec![Change::new(id, target, -9999)]);
    while g.tick() < next + 10 {
        g.step(&[]);
    }
    assert_eq!(left(&g), 2);
    cast(&mut g).unwrap();
    assert_eq!(left(&g), 3);
    let new_target = dummy(&mut g.battle, pos, Layer::Ground);
    for _ in 0..6 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&id].attack.unwrap().segment, 0);
    assert_eq!(g.battle.actors[&new_target].hp, 910);
    assert!(cast(&mut g).is_err());
}

#[test]
fn destruction_and_expiry_spawn_one_full_queen_without_a_blast() {
    for expire in [true, false] {
        let mut g = game("queen_nest", 0);
        play(&mut g, "queen_nest", AT).unwrap();
        let id = g.players[0].active[0].unwrap().caster;
        // Add the witness just before the natural death, outside tower combat.
        if expire {
            while g.tick() < g.battle.actors[&id].ready_tick + 497 {
                g.step(&[]);
            }
        }
        let victim = dummy(&mut g.battle, AT + Point::new(0., -65.), Layer::Ground);
        if !expire {
            g.battle.commit(vec![Change::new(victim, id, -9999)]);
        }
        while g.battle.actors.contains_key(&id) && g.tick() < 550 {
            g.step(&[]);
        }
        g.step(&[]);
        let mut children = g
            .battle
            .actors
            .values()
            .filter(|a| a.def.key == "nest_reksai");
        let child = children.next().unwrap();
        let (born, ready) = (child.deploy_start, child.ready_tick);
        let cid = child.id;
        assert!(children.next().is_none());
        assert_eq!((child.hp, child.pos, ready - born), (900, AT, 0));
        assert!(!g.battle.effect_paths.iter().any(|p| p.owner == cid));
        assert!(child.def.skill.is_none());
        assert_eq!(g.battle.actors[&victim].hp, 1000);
        assert_eq!(g.battle.actors[&cid].attack.unwrap().start, ready);
    }
}

#[test]
fn active_queen_keeps_the_empty_nest_decay_and_never_summons_twice() {
    let mut g = game("queen_nest", 0);
    play(&mut g, "queen_nest", AT).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    for _ in 0..50 {
        g.step(&[]);
    }
    let before = g.battle.actors[&id].hp;
    cast(&mut g).unwrap();
    let a = &g.battle.actors[&id];
    assert!(a.card_state.forms.changed);
    assert!((1..=2).contains(&(before - a.hp)));
    assert_eq!(a.def.lifecycle.footprint, 3);
    let body = g
        .battle
        .actors
        .values()
        .find(|a| a.def.key == "enraged_reksai")
        .unwrap();
    assert_eq!(body.ready_tick, body.deploy_start);
    assert!(
        body.pos.y < AT.y && (body.pos.x - AT.x).abs() <= 3.01,
        "{:?}",
        body.pos
    );
    assert!(body.def.skill.is_none());
    assert!(cast(&mut g).is_err());
    g.battle.commit(vec![Change::new(id, id, -9999)]);
    for _ in 0..3 {
        g.step(&[]);
    }
    assert!(!g.battle.actors.values().any(|a| a.def.key == "nest_reksai"));
}

#[test]
fn blocked_forward_exit_uses_the_nearest_bridge_for_both_teams() {
    let spec = &roster::rules()["queen_nest"]["active_skills"][0];
    for team in [Team::Blue, Team::Red] {
        for (x, sign) in [(90., 1.), (220., -1.), (500., 1.), (630., -1.)] {
            let mut b = Battle::new(crate::Arena::classic()).unwrap();
            let at = Point::new(x, if team == Team::Blue { 880. } else { 400. });
            let nest = b.spawn(team, at, units::unit("queen_nest")).unwrap();
            let mut def = target_dummy(1000);
            def.role = Role::Building;
            def.radius = 35.;
            let obstacle = at + Point::new(0., crate::movement::forward(team) * 110.);
            b.spawn(team, obstacle, def).unwrap();
            b.summon_member(b.context(nest), spec, 0);
            let child = b
                .actors
                .values()
                .find(|a| a.def.key == "enraged_reksai")
                .unwrap();
            assert!(
                (child.pos.x - at.x) * sign > 0.,
                "{team:?} {at:?} {:?}",
                child.pos
            );
            assert!((child.pos - obstacle).length() >= 60.5);
        }
    }
}

#[test]
fn blind_cancels_one_whole_swipe_but_only_dodging_enemies_escape() {
    let spec = &roster::rules()["reksai"]["active_skills"][0];
    let counter = &roster::rules()["jax"]["active_skills"][0];
    for key in ["reksai", "enraged_reksai"] {
        for blind in [true, false] {
            for mask in 0..8 {
                let mut b = practice_field();
                let source = b.spawn(Team::Blue, AT, units::unit(key)).unwrap();
                if key == "reksai" {
                    b.actors
                        .get_mut(&source)
                        .unwrap()
                        .card_state
                        .attacks
                        .empowered = Some((spec, 3));
                }
                if blind {
                    b.apply_blind(source, 1);
                }
                let targets =
                    [0., -50., 50.].map(|x| dummy(&mut b, AT + Point::new(x, -60.), Layer::Ground));
                for (i, id) in targets.iter().enumerate() {
                    if mask & (1 << i) != 0 {
                        let status = &mut b.actors.get_mut(id).unwrap().card_state.status;
                        status.dodge_until = 40;
                        status.counter = Some((40, 0, counter));
                    }
                }
                for _ in 0..5 {
                    b.step(&[]);
                }
                let a = &b.actors[&source];
                assert_eq!(a.target, Some(targets[0]));
                assert_eq!(a.blind, 0);
                assert_eq!(
                    a.card_state.attacks.empowered.map(|x| x.1),
                    (key == "reksai").then_some(2)
                );
                let facts: Vec<_> = b.drain_events().map(|e| e.fact).collect();
                assert_eq!(
                    facts
                        .iter()
                        .filter(|f| matches!(f, Fact::Missed { .. }))
                        .count(),
                    usize::from(blind)
                );
                for (i, id) in targets.iter().enumerate() {
                    let dodged = !blind && mask & (1 << i) != 0;
                    let landed = !blind && !dodged;
                    let t = &b.actors[id];
                    assert_eq!(
                        t.hp,
                        if landed { 910 } else { 1000 },
                        "{key} blind={blind} dodge={mask:03b} victim={i}"
                    );
                    assert_eq!(
                        t.card_state.status.counter.map_or(0, |x| x.1),
                        u8::from(dodged)
                    );
                    let dodges = facts.iter().filter(|f| matches!(f,
                        Fact::Resisted { target, resistance: crate::Resistance::Dodge } if target == id
                    ));
                    let contacts: Vec<_> = facts
                        .iter()
                        .filter_map(|f| match f {
                            Fact::Damage {
                                target,
                                contact: Some(hit),
                                secondary,
                                ..
                            } if target == id => Some((*secondary, hit.empowered)),
                            _ => None,
                        })
                        .collect();
                    assert_eq!(dodges.count(), usize::from(dodged));
                    assert_eq!(contacts.len(), usize::from(landed));
                    if landed {
                        assert_eq!(contacts[0], (i != 0, key == "reksai"));
                    }
                }
            }
        }
    }
}
