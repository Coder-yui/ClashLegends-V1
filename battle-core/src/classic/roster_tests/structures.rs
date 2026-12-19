use super::*;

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
