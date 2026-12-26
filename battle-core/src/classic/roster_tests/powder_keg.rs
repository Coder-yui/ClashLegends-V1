use super::*;
use crate::{vitals::Change, Layer, Role};

const KEG: &str = "powder_keg";
const AT: Point = Point { x: 400., y: 800. };

fn ready_keg() -> (ClassicMatch, Id) {
    let mut g = game(KEG, 0);
    play(&mut g, KEG, AT).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    let a = &g.battle.actors[&id];
    assert_eq!(
        (
            g.players[0].gold,
            a.hp,
            a.def.radius,
            a.def.lifecycle.footprint
        ),
        (6, 750, 28., 2)
    );
    assert_eq!(a.pos, AT);
    let ready = a.ready_tick;
    assert_eq!(ready - a.deploy_start, 20);
    assert!(cast(&mut g).is_err());
    while g.tick() < ready {
        assert_eq!(g.battle.actors[&id].hp, 750);
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&id].hp, 748);
    (g, id)
}

#[test]
fn simultaneous_bursts_cannot_claim_the_same_kill() {
    let (mut g, first) = ready_keg();
    let b = &mut g.battle;
    let second = b
        .spawn(Team::Blue, AT + Point::new(120., 0.), units::unit(KEG))
        .unwrap();
    let victim = b
        .spawn(Team::Red, AT + Point::new(60., 0.), target_dummy(300))
        .unwrap();
    for id in [first, second] {
        b.actors.get_mut(&id).unwrap().hp = 1;
    }
    g.step(&[]);
    assert!(!g.battle.actors.contains_key(&victim));
    assert_eq!(g.players[0].gold, 7);
    let awards: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::GoldReward { source, amount, .. } => Some((source.owner, amount)),
            _ => None,
        })
        .collect();
    assert_eq!(awards, [(first, 1)]);
}

#[test]
fn active_burst_contacts_once_after_spell_shields_before_execution() {
    let (mut g, id) = ready_keg();
    let b = &mut g.battle;
    let mut add = |x, y, role, hp| {
        let mut d = target_dummy(1000);
        d.role = role;
        d.radius = 10.;
        let target = b.spawn(Team::Red, AT + Point::new(x, y), d).unwrap();
        b.actors.get_mut(&target).unwrap().hp = hp;
        target
    };
    let edge = add(150., 0., Role::Troop, 450);
    let diagonal = add(
        -90.,
        120. + crate::skills::RANGE_EPS / 2.,
        Role::Troop,
        1000,
    );
    let outside = add(-150.001, 0., Role::Troop, 1000);
    let execute = add(80., 80., Role::Troop, 449);
    let shield = add(0., -80., Role::Troop, 149);
    let blocked = add(70., 0., Role::Troop, 100);
    let refused = add(-70., 0., Role::Troop, 100);
    let frozen = add(0., 80., Role::Troop, 100);
    let building = add(-80., -80., Role::Building, 400);
    let tower = add(80., -80., Role::LaneTower, 400);
    let air = add(-45., -60., Role::Troop, 1000);
    b.actors.get_mut(&air).unwrap().def.layer = Layer::Air;
    b.actors.get_mut(&shield).unwrap().shields.add(500, 200);
    let protected = b.actors.get_mut(&blocked).unwrap();
    protected.effect_shield_until = 100;
    protected.card_state.status.on_block = Some(&roster::rules()["sivir"]["active_skills"][0]);
    b.actors
        .get_mut(&refused)
        .unwrap()
        .card_state
        .status
        .undying = 100;
    b.control(frozen, Control::Stasis, 10).unwrap();
    let ally = b
        .spawn(Team::Blue, AT + Point::new(-50., 60.), target_dummy(1000))
        .unwrap();
    cast(&mut g).unwrap();
    let a = &g.battle.actors;
    for gone in [id, execute, shield] {
        assert!(!a.contains_key(&gone));
    }
    assert_eq!(
        (a[&edge].hp, a[&diagonal].hp, a[&outside].hp),
        (150, 700, 1000)
    );
    assert_eq!(
        (a[&building].hp, a[&tower].hp, a[&refused].hp),
        (100, 100, 1)
    );
    assert_eq!(
        (
            a[&blocked].hp,
            a[&blocked].effect_shield_until,
            a[&frozen].hp
        ),
        (220, 0, 100)
    );
    assert_eq!((a[&ally].hp, a[&air].hp), (1000, 1000));
    let tick = g.tick();
    let contacts: Vec<_> = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::SpellContact {
                key: KEG, target, ..
            } => Some((e.tick, target)),
            _ => None,
        })
        .collect();
    assert_eq!(
        contacts,
        [edge, diagonal, execute, shield, refused, building, tower].map(|t| (tick, t))
    );
    assert_eq!(g.players[0].gold, 7);
    assert!(cast(&mut g).is_err());
}

#[test]
fn passive_burst_on_decay_or_kill_has_no_execute_or_skill_contacts() {
    for killed in [false, true] {
        let mut b = practice_field();
        let id = b.spawn(Team::Red, AT, units::unit(KEG)).unwrap();
        let enemy = b
            .spawn(Team::Blue, AT + Point::new(90., 0.), target_dummy(1000))
            .unwrap();
        b.actors.get_mut(&enemy).unwrap().hp = 400;
        if killed {
            b.commit(vec![Change::delivered(enemy, id, -750)]);
        } else {
            b.control(id, Control::Stasis, 4).unwrap();
            for _ in 0..4 {
                b.step(&[]);
            }
            assert_eq!(b.actors[&id].hp, 750);
            for step in 1..400 {
                b.step(&[]);
                let a = &b.actors[&id];
                assert_eq!(a.hp, 750 - (750 * step + 200) / 400);
                assert!(a.attack.is_none());
            }
            b.step(&[]);
        }
        assert_eq!(b.actors[&enemy].hp, 100);
        assert!(!b.actors.contains_key(&id));
        assert!(!b
            .drain_events()
            .any(|e| matches!(e.fact, Fact::SpellContact { key: KEG, .. })));
    }
}

#[test]
fn scheduled_active_burst_keeps_the_blast_even_on_empty_ground_or_at_gold_cap() {
    for with_enemy in [false, true] {
        let (mut g, id) = ready_keg();
        if with_enemy {
            g.players[0].gold = 10;
            g.battle
                .spawn(Team::Red, AT + Point::new(90., 0.), target_dummy(100))
                .unwrap();
        }
        let input = Input {
            team: Team::Blue,
            sequence: g.players[0].ack + 1,
            intent: Intent::Activate {
                slot: 0,
                aim: Aim::Instant,
            },
        };
        let due = g.step(&[input])[0].unwrap();
        while g.tick() < due {
            assert!(g.battle.actors.contains_key(&id));
            g.step(&[]);
        }
        assert!(!g.battle.actors.contains_key(&id));
        for team in [Team::Blue, Team::Red] {
            let field = g.view(team).field;
            let path = field.effect_paths.iter().find(|p| p.owner == id).unwrap();
            assert_eq!((path.start, path.end), (due, due + 40));
        }
        let facts = g.drain_events().map(|e| e.fact).collect::<Vec<_>>();
        assert_eq!(
            facts
                .iter()
                .filter(|f| matches!(f, Fact::SpellContact { key: KEG, .. }))
                .count(),
            usize::from(with_enemy)
        );
        assert!(!facts.iter().any(|f| matches!(f, Fact::GoldReward { .. })));
    }
}
