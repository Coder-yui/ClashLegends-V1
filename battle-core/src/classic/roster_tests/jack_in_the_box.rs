use super::*;
use crate::{Layer, Role};

const BOX: &str = "jack_in_the_box";
const AT: Point = Point { x: 400., y: 400. };

fn trap_field() -> (Battle, Id) {
    let mut b = practice_field();
    let id = b.spawn(Team::Blue, AT, units::unit(BOX)).unwrap();
    (b, id)
}

#[test]
fn reveal_waits_for_control_to_end_and_only_fires_once() {
    for control in [Control::Stun, Control::Freeze, Control::Stasis] {
        let (mut b, id) = trap_field();
        let foe = b
            .spawn(Team::Red, Point::new(480., 400.), target_dummy(5000))
            .unwrap();
        b.control(id, control, 3).unwrap();
        for _ in 0..3 {
            b.step(&[]);
            assert!(b.actors[&id].hidden_until > 0, "{control:?}");
            assert!(!b.actors[&foe].has(Control::Stun));
        }
        assert_eq!(
            b.actors[&id].hp,
            if control == Control::Stasis { 800 } else { 796 }
        );
        for tick in 4..=25 {
            b.step(&[]);
            assert_eq!(b.actors[&id].hidden_until, 0);
            assert_eq!(b.actors[&foe].has(Control::Stun), tick < 24);
            if tick == 4 {
                assert_eq!(b.actors[&id].attack.unwrap().start, tick);
            }
        }
    }
}

#[test]
fn same_step_spawn_triggers_reveal_before_attacks() {
    let (mut b, id) = trap_field();
    b.begin_step();
    let mut air = target_dummy(500);
    air.layer = Layer::Air;
    let foe = b.spawn(Team::Red, Point::new(480., 400.), air).unwrap();
    b.finish_step();
    assert_eq!(b.actors[&id].attack.unwrap().start, b.tick);
    assert_eq!(b.actors[&id].hidden_until, 0);
    assert!(b.actors[&foe].has(Control::Stun));
}

#[test]
fn a_decaying_trap_cannot_stun_on_its_last_tick() {
    let (mut b, id) = trap_field();
    b.actors.get_mut(&id).unwrap().hp = 1;
    let foe = b
        .spawn(Team::Red, Point::new(480., 400.), target_dummy(500))
        .unwrap();
    b.step(&[]);
    assert!(!b.actors.contains_key(&id));
    assert!(!b.actors[&foe].has(Control::Stun));
}

#[test]
fn both_frights_share_the_surface_boundary_and_public_control_rules() {
    let (mut b, id) = trap_field();
    let mut spawn = |x, y, role| {
        let mut d = target_dummy(5000);
        d.role = role;
        d.radius = 10.;
        b.spawn(Team::Red, AT + Point::new(x, y), d).unwrap()
    };
    let edge = spawn(193. + crate::skills::RANGE_EPS / 2., 0., Role::Troop);
    let nexus = spawn(123., 80., Role::Nexus);
    let outside = spawn(-193.001, 0., Role::Troop);
    let building = spawn(0., 100., Role::Building);
    let tower = spawn(0., -150., Role::LaneTower);
    let hidden = spawn(-70., 90., Role::Troop);
    let isolated = spawn(70., -90., Role::Troop);
    let shield = spawn(-75., -75., Role::Troop);
    b.actors.get_mut(&hidden).unwrap().hidden_until = u64::MAX;
    b.actors.get_mut(&shield).unwrap().effect_shield_until = 100;
    b.control(isolated, Control::Stasis, 10).unwrap();
    b.step(&[]);
    let contacts = |b: &mut Battle| {
        b.drain_events()
            .filter_map(|e| match e.fact {
                Fact::ActionPhase {
                    source,
                    phase: "fright:hit",
                    target,
                    ..
                } if source.owner == id => target,
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(contacts(&mut b), [edge, building, tower, hidden]);
    let stunned = |b: &Battle, target| b.actors[&target].has(Control::Stun);
    for target in [edge, hidden, building, tower] {
        assert!(stunned(&b, target));
        b.remove_control(target, Control::Stun, id).unwrap();
    }
    for target in [outside, nexus, isolated, shield] {
        assert!(!stunned(&b, target));
    }
    assert_eq!(b.actors[&shield].effect_shield_until, 0);
    let mut changes = vec![];
    b.nova(
        b.context(id),
        &roster::rules()[BOX]["active_skills"][0],
        &mut changes,
    );
    assert!(changes.is_empty());
    assert_eq!(contacts(&mut b), [edge, building, tower, hidden, shield]);
    for target in [edge, hidden, building, tower, shield] {
        assert!(stunned(&b, target), "{target}");
    }
    for target in [outside, nexus, isolated] {
        assert!(!stunned(&b, target));
    }
    while b.tick < 6 {
        b.step(&[]);
    }
    let mut targets = b.shots.iter().map(|s| s.target).collect::<Vec<_>>();
    assert!(contacts(&mut b).is_empty());
    targets.sort_unstable();
    assert_eq!(targets, [edge, nexus, building, tower, shield]);
}

#[test]
fn resisted_fright_does_not_emit_a_hit() {
    let (mut b, id) = trap_field();
    let target = b
        .spawn(Team::Red, Point::new(480., 400.), target_dummy(5000))
        .unwrap();
    let status = &mut b.actors.get_mut(&target).unwrap().card_state.status;
    status.control_immunity_until = 10;
    b.step(&[]);
    assert_eq!(b.actors[&id].hidden_until, 0);
    assert!(!b.actors[&target].has(Control::Stun));
    assert!(!b.drain_events().any(|e| matches!(
        e.fact,
        Fact::ActionPhase {
            phase: "fright:hit",
            ..
        }
    )));
}

#[test]
fn opposing_traps_require_a_visible_trigger_and_both_apply_their_stun() {
    for reverse in [false, true] {
        let mut b = practice_field();
        let mut place = |team| {
            let p = if team == Team::Blue {
                AT
            } else {
                Point::new(560., 400.)
            };
            b.spawn(team, p, units::unit(BOX)).unwrap()
        };
        let traps = if reverse {
            [Team::Red, Team::Blue]
        } else {
            [Team::Blue, Team::Red]
        }
        .map(&mut place);
        let hidden = b
            .spawn(Team::Blue, Point::new(660., 400.), target_dummy(500))
            .unwrap();
        b.actors.get_mut(&hidden).unwrap().hidden_until = u64::MAX;
        b.step(&[]);
        assert!(traps.iter().all(|id| b.actors[id].hidden_until > 0));
        let trigger = b
            .spawn(Team::Red, Point::new(300., 400.), target_dummy(500))
            .unwrap();
        b.step(&[]);
        for id in traps {
            let a = &b.actors[&id];
            assert_eq!(a.hidden_until, 0);
            assert!(a.attack.is_none());
            assert!(a.has(Control::Stun));
        }
        assert!(b.actors[&trigger].has(Control::Stun));
        assert!(b.actors[&hidden].has(Control::Stun));
    }
}

#[test]
fn volley_counts_targets_at_release_then_tracks_after_owner_death() {
    for single in [false, true] {
        let (mut b, id) = trap_field();
        let near = b
            .spawn(Team::Red, Point::new(480., 400.), target_dummy(500))
            .unwrap();
        let mut air = target_dummy(500);
        air.layer = Layer::Air;
        let far = b
            .spawn(
                Team::Red,
                Point::new(400., if single { 240. } else { 140. }),
                air,
            )
            .unwrap();
        for _ in 0..5 {
            b.step(&[]);
        }
        b.actors.get_mut(&far).unwrap().pos.y = if single { 140. } else { 240. };
        b.step(&[]);
        let count = if single { 1 } else { 2 };
        let damage = if single { 100 } else { 50 };
        assert_eq!(b.shots.len(), count);
        for s in &b.shots {
            assert_eq!((s.owner, s.born, s.origin, s.damage), (id, 6, AT, damage));
            assert_eq!((s.position - AT).length(), 26.);
            assert_eq!(s.release_facing, Point::new(1., 0.));
        }
        b.actors.get_mut(&far).unwrap().pos.y = if single { 240. } else { 218. };
        b.actors.get_mut(&id).unwrap().hp = 0;
        b.remove_dead();
        for tick in 7..=12 {
            b.step(&[]);
            assert_eq!(
                b.actors[&near].hp,
                if tick >= 9 { 500 - damage } else { 500 }
            );
            assert_eq!(
                b.actors[&far].hp,
                if !single && tick >= 12 { 450 } else { 500 }
            );
        }
        assert!(b.shots.is_empty());
    }
}

#[test]
fn damage_does_not_reveal_and_windup_grace_does_not_extend_the_volley() {
    let (mut b, id) = trap_field();
    let foe = b
        .spawn(Team::Red, Point::new(650., 400.), target_dummy(500))
        .unwrap();
    b.commit(vec![crate::vitals::Change::new(foe, id, -50)]);
    assert_eq!(b.actors[&id].hp, 750);
    assert!(b.actors[&id].hidden_until > 0);
    assert!(b.control_from(id, Control::Taunt, foe, 10).is_err());
    let edge = AT.x + 183. + b.actors[&foe].def.radius;
    b.actors.get_mut(&foe).unwrap().pos.x = edge;
    for _ in 0..5 {
        b.step(&[]);
    }
    b.actors.get_mut(&foe).unwrap().pos.x = edge + 20.;
    b.step(&[]);
    assert!(b.actors[&id].attack.unwrap().released);
    assert!(b.shots.is_empty());
    b.actors.get_mut(&foe).unwrap().pos.x = edge;
    for _ in 7..26 {
        b.step(&[]);
        assert!(b.shots.is_empty());
    }
    b.step(&[]);
    assert_eq!(b.shots.len(), 1);
    assert_eq!((b.shots[0].born, b.shots[0].damage), (26, 100));
}

#[test]
fn blind_spends_one_charge_for_the_entire_volley() {
    let (mut b, id) = trap_field();
    let targets = [320., 480.].map(|x| {
        b.spawn(Team::Red, Point::new(x, 400.), target_dummy(500))
            .unwrap()
    });
    b.actors.get_mut(&id).unwrap().blind = 1;
    for _ in 0..25 {
        b.step(&[]);
        assert!(b.shots.is_empty());
    }
    assert_eq!(b.actors[&id].blind, 0);
    assert_eq!(
        b.drain_events()
            .filter(|e| matches!(e.fact, Fact::Missed {source,..} if source==id))
            .count(),
        1
    );
    b.step(&[]);
    assert_eq!(b.shots.len(), 2);
    for _ in 0..3 {
        b.step(&[]);
    }
    for t in targets {
        assert_eq!(b.actors[&t].hp, 450);
    }
}

#[test]
fn fright_is_instant_during_stealth_and_on_the_release_tick() {
    let mut g = game(BOX, 0);
    play(&mut g, BOX, Point::new(360., 880.)).unwrap();
    g.laboratory = true; // Disable lane waves after the normal hand and skill admission.
    let id = g.players[0].active[0].unwrap().caster;
    let a = &g.battle.actors[&id];
    let ready = a.ready_tick;
    let pos = a.pos;
    assert_eq!(
        (g.players[0].gold, a.def.radius, a.def.lifecycle.footprint),
        (5, 23., 2)
    );
    assert_eq!(ready - a.deploy_start, 20);
    assert!(cast(&mut g).is_err());
    while g.tick() < ready {
        assert_eq!(g.battle.actors[&id].hp, 800);
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&id].hp, 799);
    cast(&mut g).unwrap();
    let first = g.tick();
    assert_eq!(g.players[0].gold, 4);
    assert_eq!(g.players[0].active[0].unwrap().uses, 1);
    assert_eq!(g.battle.actors[&id].hidden_until, 0);
    while g.tick() < first + 194 {
        g.step(&[]);
    }
    let foe = g
        .battle
        .spawn(Team::Red, pos + Point::new(0., -100.), target_dummy(1000))
        .unwrap();
    for _ in 0..4 {
        g.step(&[]);
    }
    assert!(cast(&mut g).is_err());
    assert!(!g.battle.actors[&foe].has(Control::Stun));
    assert_eq!(g.battle.actors[&id].attack.unwrap().release, first + 200);
    cast(&mut g).unwrap();
    let now = g.tick();
    assert_eq!(now, first + 200);
    let a = &g.battle.actors[&id];
    assert_eq!(
        (
            a.card_state.cast.start,
            a.card_state.cast.impact_tick,
            a.card_state.cast.end
        ),
        (now, now, now)
    );
    assert_eq!(g.players[0].active[0].unwrap().uses, 0);
    assert_eq!(g.battle.shots.len(), 1);
    assert_eq!(g.battle.shots[0].born, now);
    assert_eq!(g.battle.actors[&foe].hp, 1000);
    assert!(cast(&mut g).is_err());
    while g.tick() < now + 20 {
        assert!(g.battle.actors[&foe].has(Control::Stun));
        g.step(&[]);
    }
    assert!(!g.battle.actors[&foe].has(Control::Stun));
    assert_eq!(g.battle.actors[&foe].hp, 900);
    while g.tick() < ready + 598 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&id].hp, 1);
    g.step(&[]);
    assert!(!g.battle.actors.contains_key(&id));
}
