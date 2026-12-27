use super::*;
use crate::Control;

const NEST: &str = "queen_nest";
const AT: Point = Point { x: 300., y: 820. };

#[test]
fn wake_preserves_the_decay_clock_and_empty_nest_cannot_release_another_queen() {
    let mut g = game(NEST, 0);
    play(&mut g, NEST, AT).unwrap();
    let active = g.players[0].active[0].unwrap();
    let id = active.caster;
    let a = &g.battle.actors[&id];
    let ready = a.ready_tick;
    assert_eq!(
        (
            g.players[0].gold,
            active.uses,
            a.hp,
            a.def.radius,
            a.def.lifecycle.footprint
        ),
        (6, 1, 600, 40., 3)
    );
    assert_eq!(
        (a.pos, ready - a.deploy_start, a.def.lifecycle.decay_ticks),
        (AT, 20, 500)
    );
    assert!(cast(&mut g).is_err());
    while g.tick() < ready {
        assert_eq!(g.battle.actors[&id].hp, 600);
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&id].hp, 599);
    for _ in 0..6 {
        g.step(&[]);
    }
    let balance = g.players[0].gold;
    cast(&mut g).unwrap();
    let a = &g.battle.actors[&id];
    assert!(a.card_state.forms.changed);
    assert_eq!(g.players[0].gold, balance - 1);
    assert_eq!(g.players[0].active[0].map_or(0, |s| s.uses), 0);
    assert_eq!(a.next_skill, a.card_state.cast.start + 300);
    assert_eq!(
        (a.pos, a.def.radius, a.def.lifecycle.footprint),
        (AT, 40., 3)
    );
    assert!(cast(&mut g).is_err());
    g.laboratory = true; // Isolate natural decay from incoming minion waves.
    while g.tick() < ready + 499 {
        let a = &g.battle.actors[&id];
        assert_eq!(a.hp, 600 - (((g.tick() - ready + 1) * 6 + 2) / 5) as i32);
        assert!(a.target.is_none() && a.attack.is_none());
        assert_eq!(a.pos, AT);
        g.step(&[]);
    }
    assert!(!g.battle.actors.contains_key(&id));
    g.step(&[]);
    assert!(!g.battle.actors.values().any(|a| a.def.key == "nest_reksai"));
}

#[test]
fn workbench_cannot_wake_an_empty_nest_again() {
    let mut w = workbench::Workbench::new();
    let id = w
        .deploy(NEST, Some("queen_nest.queen-s-wrath"), Team::Blue, AT)
        .unwrap()
        .unwrap();
    for _ in 0..25 {
        w.step();
    }
    w.cast(id).unwrap();
    w.step();
    assert!(w.cast(id).is_err());
    assert_eq!(w.equipped(id), None);
    assert_eq!(
        w.game()
            .battle
            .actors
            .values()
            .filter(|a| a.def.key == "enraged_reksai")
            .count(),
        1
    );
}

#[test]
fn only_stasis_pauses_a_nests_health_decay() {
    for control in [Control::Stasis, Control::Freeze, Control::Stun] {
        let mut g = game(NEST, 0);
        play(&mut g, NEST, AT).unwrap();
        let id = g.players[0].active[0].unwrap().caster;
        while g.tick() < g.battle.actors[&id].ready_tick {
            g.step(&[]);
        }
        let before = g.battle.actors[&id].hp;
        g.battle.control(id, control, 20).unwrap();
        for _ in 0..20 {
            g.step(&[]);
        }
        let decay = if control == Control::Stasis { 0 } else { 24 };
        assert_eq!(before - g.battle.actors[&id].hp, decay, "{control:?}");
        for _ in 0..20 {
            g.step(&[]);
        }
        assert_eq!(before - g.battle.actors[&id].hp, decay + 24);
    }
}
