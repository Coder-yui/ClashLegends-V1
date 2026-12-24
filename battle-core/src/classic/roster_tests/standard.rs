use super::*;

const STANDARD: &str = "demacian_standard";

#[test]
fn standard_occupies_one_cell_on_either_side_including_unblocked_ruins() {
    let card = *battle_cards().iter().find(|c| c.key == STANDARD).unwrap();
    let map = "rift";
    let deck = representative_deck();
    let mut g = ClassicMatch::on_map(51, [deck, deck], MatchMap::named(map).unwrap()).unwrap();
    for &id in g.towers.iter().flatten() {
        let tower = g.battle.actors[&id].pos;
        let tile = g.map.tile_size;
        for intact in [true, false] {
            if !intact {
                g.battle.actors.remove(&id);
            }
            for team in [Team::Blue, Team::Red] {
                for x in -2i32..=2 {
                    for y in -2i32..=2 {
                        let at = tower + Point::new(x as f64, y as f64) * tile;
                        for phase in [PlacementPhase::Admission, PlacementPhase::Release] {
                            let plan = g.formation_placements(card, STANDARD, team, at, phase);
                            if intact && x.abs().max(y.abs()) <= 1 {
                                if phase == PlacementPhase::Admission {
                                    assert!(plan.is_err(), "{map} {team:?} {at:?}");
                                } else {
                                    // Only a previously admitted order can be relocated.
                                    let shift = plan.unwrap().center - tower;
                                    assert!(shift.x.abs().max(shift.y.abs()) >= 2. * tile);
                                }
                            } else {
                                let plan =
                                    plan.unwrap_or_else(|e| panic!("{map} {team:?} {at:?} {e:?}"));
                                assert_eq!((plan.center, plan.members[0].0), (at, at));
                                assert_eq!(plan.members[0].1.lifecycle.decay_ticks, 240);
                            }
                        }
                    }
                }
            }
        }
    }
}

fn standard_game() -> (ClassicMatch, Id, Point) {
    let mut g = game(STANDARD, 0);
    let at = Point::new(380., 820.);
    play(&mut g, STANDARD, at).unwrap();
    assert_eq!(g.players[0].gold, 8);
    let id = g.players[0].active[0].unwrap().caster;
    let flag = &g.battle.actors[&id];
    assert_eq!(flag.ready_tick - flag.deploy_start, 20);
    assert_eq!((flag.pos, flag.hp, flag.def.radius), (at, 360, 18.));
    (g, id, at)
}

#[test]
fn standard_aura_ready_control_overlap_exit_and_decay() {
    let (mut g, flag, at) = standard_game();
    let mut d = target_dummy(900);
    d.radius = 10.;
    let friend = g
        .battle
        .spawn(Team::Blue, at + Point::new(170., 0.), d)
        .unwrap();
    let ready = g.battle.actors[&flag].ready_tick;
    assert!(cast(&mut g).is_err());
    while g.tick() < ready {
        assert_eq!(g.battle.actors[&friend].rates().1, 1000);
        assert_eq!(g.battle.actors[&flag].hp, 360);
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&friend].rates().1, 1250);
    let second = g
        .battle
        .spawn(Team::Blue, at + Point::new(100., 0.), units::unit(STANDARD))
        .unwrap();
    g.step(&[]);
    assert_eq!(g.battle.actors[&friend].rates().1, 1250);
    g.battle.actors.remove(&second);
    g.battle.actors.get_mut(&friend).unwrap().pos.x += 0.01;
    g.step(&[]);
    assert_eq!(g.battle.actors[&friend].rates().1, 1000);
    g.battle.actors.get_mut(&friend).unwrap().pos.x -= 1.;
    for c in [Control::Stun, Control::Freeze, Control::Stasis] {
        g.battle.control(flag, c, 4).unwrap();
        let hp = g.battle.actors[&flag].hp;
        g.step(&[]);
        let frozen = c == Control::Stasis;
        assert_eq!(
            g.battle.actors[&friend].rates().1,
            if frozen { 1000 } else { 1250 }
        );
        assert_eq!(hp == g.battle.actors[&flag].hp, frozen);
        for _ in 0..4 {
            g.step(&[]);
        }
        assert_eq!(g.battle.actors[&friend].rates().1, 1250);
    }
    g.battle.actors.get_mut(&flag).unwrap().hp = 0;
    g.battle.remove_dead();
    g.step(&[]);
    assert_eq!(g.battle.actors[&friend].rates().1, 1000);
}

#[test]
fn standard_aegis_ownership_and_inclusive_body_edges() {
    use crate::{vitals::Change, Layer, Role};
    let (mut g, flag, at) = standard_game();
    let mut spawn = |team, x, y, role, layer| {
        let mut d = target_dummy(2200);
        d.role = role;
        d.layer = layer;
        d.radius = 10.;
        g.battle.spawn(team, at + Point::new(x, y), d).unwrap()
    };
    let edge = spawn(Team::Blue, 170., 0., Role::Troop, Layer::Air);
    let outside = spawn(Team::Blue, -170.01, 0., Role::Troop, Layer::Air);
    let ally = spawn(Team::Blue, 90., 0., Role::Troop, Layer::Ground);
    let troop = spawn(Team::Red, -90., 0., Role::Troop, Layer::Ground);
    let air = spawn(Team::Red, 0., 170., Role::Troop, Layer::Air);
    let other = spawn(Team::Blue, 0., 90., Role::Building, Layer::Ground);
    let tower = spawn(Team::Blue, 0., -90., Role::LaneTower, Layer::Ground);
    let nexus = spawn(Team::Blue, 0., 125., Role::Nexus, Layer::Ground);
    let enemy_building = spawn(Team::Red, -60., 60., Role::Building, Layer::Ground);
    let protected = spawn(Team::Red, -60., -60., Role::Troop, Layer::Ground);
    let stasis = spawn(Team::Blue, 60., -60., Role::Troop, Layer::Ground);
    let peer = g
        .battle
        .spawn(Team::Blue, at + Point::new(60., 60.), units::unit(STANDARD))
        .unwrap();
    while g.tick() < g.battle.actors[&flag].ready_tick {
        g.step(&[]);
    }
    g.battle.control(stasis, Control::Stasis, 5).unwrap();
    g.battle
        .actors
        .get_mut(&protected)
        .unwrap()
        .effect_shield_until = 100;
    let gold = g.players[0].gold;
    cast(&mut g).unwrap();
    let start = g.tick();
    assert_eq!(g.players[0].gold, gold - 1);
    for id in [
        flag,
        ally,
        edge,
        peer,
        other,
        tower,
        nexus,
        troop,
        air,
        outside,
        enemy_building,
        protected,
        stasis,
    ] {
        let a = &g.battle.actors[&id];
        let granted = [ally, edge].contains(&id);
        assert_eq!(
            a.shields.total(),
            if granted || id == flag { 120 } else { 0 },
            "shield {id}"
        );
        assert_eq!(
            a.shields.golden_aegis_start(),
            (id == flag || granted).then_some(start)
        );
        assert_eq!(
            a.audio_states(start)
                .iter()
                .filter(|s| s.name == "golden_aegis" && s.looping && s.serial == start)
                .count(),
            usize::from(id == flag)
        );
        assert_eq!(
            a.rates().1,
            if [ally, edge, other, peer, flag].contains(&id) {
                1250
            } else {
                1000
            },
            "aura {id}"
        );
        assert_eq!(
            a.rates().0,
            if [troop, air].contains(&id) {
                650
            } else {
                1000
            },
            "slow {id}"
        );
    }
    assert_eq!(g.battle.actors[&protected].effect_shield_until, 0);
    for id in [flag, ally] {
        g.battle
            .actors
            .get_mut(&id)
            .unwrap()
            .shields
            .add(30, start + 100);
        g.battle.commit(vec![Change::delivered(troop, id, -120)]);
        let a = &g.battle.actors[&id];
        assert_eq!(a.shields.total(), 30);
        assert_eq!(a.shields.golden_aegis_start(), None);
        assert!(!a
            .audio_states(start)
            .iter()
            .any(|s| s.name == "golden_aegis"));
    }
    while g.tick() < start + 60 {
        assert_eq!(
            g.battle.actors[&air].rates().0,
            if g.tick() < start + 40 { 650 } else { 1000 }
        );
        assert_eq!(g.battle.actors[&edge].shields.total(), 120);
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&edge].shields.total(), 0);
    assert_eq!(g.battle.actors[&edge].shields.golden_aegis_start(), None);
}

#[test]
fn standard_two_instant_casts_do_not_delay_natural_death() {
    let (mut g, id, _) = standard_game();
    let ready = g.battle.actors[&id].ready_tick;
    while g.tick() < ready {
        g.step(&[]);
    }
    cast(&mut g).unwrap();
    let first = g.tick();
    while g.tick() < first + 98 {
        let a = &g.battle.actors[&id];
        assert_eq!(
            a.shields.total(),
            if g.tick() < first + 60 { 120 } else { 0 }
        );
        assert!(a.attack.is_none());
        g.step(&[]);
    }
    assert!(cast(&mut g).is_err());
    cast(&mut g).unwrap();
    assert_eq!(g.tick(), first + 100);
    assert!(cast(&mut g).is_err());
    while g.tick() < ready + 238 {
        g.step(&[]);
    }
    assert_eq!(g.battle.actors[&id].hp, 1);
    g.step(&[]);
    assert!(!g.battle.actors.contains_key(&id));
}
