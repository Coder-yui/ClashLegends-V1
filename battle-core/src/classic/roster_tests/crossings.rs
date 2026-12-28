//! Use actual teams, targeting and movement ticks, not just grid paths.
use super::*;
use crate::classic::workbench::Workbench;
use crate::{Activity, Arena, Control, Role};

fn side(team: Team, x: f64, y: f64) -> Point {
    if team == Team::Blue {
        Point::new(x, y)
    } else {
        Point::new(720. - x, 1280. - y)
    }
}
fn relative(team: Team, p: Point) -> Point {
    side(team, p.x, p.y)
}

fn summons(w: &mut Workbench, owner: Id) -> Vec<Id> {
    w.facts()
        .into_iter()
        .filter_map(|event| match event.fact {
            Fact::Summoned { source, child } if source == owner => Some(child),
            _ => None,
        })
        .collect()
}

fn tower(b: &mut Battle, team: Team, x: f64) -> Id {
    let mut def = UnitDef::tower();
    def.action = crate::Action::Idle;
    b.spawn(team.enemy(), side(team, x, 260.), def).unwrap()
}

#[test]
fn sealed_bridge_waits_in_march_or_chase_and_reopens_for_both_teams() {
    for team in [Team::Blue, Team::Red] {
        for chase in [false, true] {
            for stasis in [false, true] {
                let mut b = Battle::new(Arena::classic()).unwrap();
                let objective = tower(&mut b, team, 140.);
                tower(&mut b, team, 580.);
                let target = if chase {
                    b.spawn(team.enemy(), side(team, 140., 540.), target_dummy(5000))
                        .unwrap()
                } else {
                    objective
                };
                let mut imp = units::unit("imp");
                if chase {
                    imp.sight = 360.;
                }
                let id = b.spawn(team, side(team, 240., 880.), imp).unwrap();
                let mut blocker = target_dummy(5000);
                blocker.radius = 48.;
                if !stasis {
                    blocker.role = Role::Building;
                }
                let gate = b.spawn(team, side(team, 140., 640.), blocker).unwrap();
                if stasis {
                    b.control(gate, Control::Stasis, 130).unwrap();
                }
                let activity = if chase {
                    Activity::Chase
                } else {
                    Activity::March
                };
                for t in 1..130 {
                    b.step(&[]);
                    let a = &b.actors[&id];
                    let pos = relative(team, a.pos);
                    assert_eq!(
                        (a.target, a.activity),
                        (Some(target), activity),
                        "{team:?} {pos:?} {t}"
                    );
                    assert!(pos.y > 640. && pos.x < 360.);
                    if t >= 110 {
                        assert!(
                            (pos - Point::new(140., 640.)).length() < 65.,
                            "{team:?} {pos:?}"
                        );
                        assert!(
                            a.contact.walked < 1e-6,
                            "{team:?} {pos:?} {t} walked {}",
                            a.contact.walked
                        );
                    }
                }
                if !stasis {
                    b.actors.get_mut(&gate).unwrap().hp = 0;
                    b.remove_dead();
                }
                for _ in 0..60 {
                    b.step(&[]);
                }
                let pos = relative(team, b.actors[&id].pos);
                assert!(
                    pos.y < 630. && (pos.x - 140.).abs() < 60.,
                    "{team:?} {pos:?} {chase} {stasis}"
                );
            }
        }
    }
}

#[test]
fn chase_into_other_half_resumes_there_for_both_teams() {
    for team in [Team::Blue, Team::Red] {
        for left in [false, true] {
            let mut b = Battle::new(Arena::classic()).unwrap();
            let (start, goal) = if left { (140., 580.) } else { (580., 140.) };
            let old = tower(&mut b, team, start);
            let new = tower(&mut b, team, goal);
            let mut def = units::unit("imp");
            def.sight = 200.;
            let id = b
                .spawn(team, side(team, if left { 300. } else { 420. }, 860.), def)
                .unwrap();
            b.step(&[]);
            assert_eq!(b.actors[&id].target, Some(old));
            let lure = b
                .spawn(
                    team.enemy(),
                    side(team, if left { 460. } else { 260. }, 860.),
                    target_dummy(5000),
                )
                .unwrap();
            for _ in 0..30 {
                b.step(&[]);
            }
            let a = &b.actors[&id];
            assert_eq!(a.activity, Activity::Chase);
            assert_eq!(relative(team, a.pos).x > 360., left);
            b.actors.get_mut(&lure).unwrap().hp = 0;
            b.remove_dead();
            for _ in 0..150 {
                b.step(&[]);
                let a = &b.actors[&id];
                assert_eq!((a.target, a.activity), (Some(new), Activity::March));
                let pos = relative(team, a.pos);
                if pos.y < 640. {
                    assert!((pos.x - goal).abs() < 60.);
                    break;
                }
            }
            assert!(relative(team, b.actors[&id].pos).y < 640.);
        }
    }
}

#[test]
fn valid_enclosed_birth_waits_then_walks_out_without_teleporting() {
    let mut b = Battle::new(Arena::classic()).unwrap();
    let center = Point::new(140., 880.);
    let mut blocker = target_dummy(5000);
    blocker.role = Role::Building;
    blocker.radius = 44.;
    let enemy = b
        .spawn(Team::Red, Point::new(140., 730.), target_dummy(5000))
        .unwrap();
    for pos in [
        Point::new(68., 880.),
        Point::new(212., 880.),
        Point::new(140., 952.),
    ] {
        b.spawn(Team::Blue, pos, blocker.clone()).unwrap();
    }
    let door = b
        .spawn(Team::Blue, Point::new(140., 808.), blocker)
        .unwrap();
    let mut imp = units::unit("imp");
    imp.sight = 180.;
    let id = b.spawn_near(Team::Blue, center, imp).unwrap();
    assert_eq!(b.actors[&id].pos, center);
    for _ in 0..40 {
        b.step(&[]);
        let a = &b.actors[&id];
        assert_eq!((a.activity, a.target), (Activity::Chase, Some(enemy)));
        assert!((a.pos - center).length() < 30.);
    }
    b.actors.get_mut(&door).unwrap().hp = 0;
    b.remove_dead();
    for _ in 0..30 {
        b.step(&[]);
    }
    assert!(b.actors[&id].pos.y < 808.);
}

#[test]
fn riverbank_tombstone_only_the_enclosed_outer_walker_waits_for_expiry() {
    for team in [Team::Blue, Team::Red] {
        for column in 1..=16 {
            let mut w = Workbench::new();
            let pos = side(team, (column * 40 + 20) as f64, 740.);
            let wall = w
                .deploy("tombstone", Some("tombstone.gather-the-fallen"), team, pos)
                .unwrap()
                .unwrap();
            for _ in 0..55 {
                w.step();
            }
            assert_eq!(w.game().battle.actors[&wall].pos, pos);
            w.facts();
            w.cast(wall).unwrap();
            let children = summons(&mut w, wall);
            assert_eq!(children.len(), 4);
            let before = &w.game().battle.actors;
            let front = *children
                .iter()
                .min_by(|a, b| {
                    relative(team, before[a].pos)
                        .y
                        .total_cmp(&relative(team, before[b].pos).y)
                })
                .unwrap();
            let start = before[&front].pos;
            w.step();
            assert!(
                (w.game().battle.actors[&front].pos - start).length() > 1.,
                "{team:?} {pos:?}"
            );
            let mut remaining = children;
            for _ in 0..160 {
                let actors = &w.game().battle.actors;
                assert!(actors.contains_key(&wall));
                remaining.retain(|id| relative(team, actors[id].pos).y >= 640.);
                if remaining.is_empty() {
                    break;
                }
                w.step()
            }
            // At the outermost columns the map edge and river are both
            // 46 from the tombstone center after allowing for the walker.
            // The blocking radius is 55.5. The corner is genuinely sealed.
            let edge = column == 1 || column == 16;
            assert_eq!(remaining.len(), usize::from(edge), "{team:?} {pos:?}");
            if let Some(&id) = remaining.first() {
                assert_ne!(id, front);
                while w.game().battle.actors.contains_key(&wall) {
                    let a = &w.game().battle.actors[&id];
                    assert!((a.pos.x - 360.).abs() > 320.);
                    assert!(relative(team, a.pos).y >= 694.);
                    assert_eq!(a.activity, Activity::March);
                    assert!(w.game().tick() < 450);
                    w.step();
                }
                for _ in 0..80 {
                    if relative(team, w.game().battle.actors[&id].pos).y < 640. {
                        break;
                    }
                    w.step();
                }
                assert!(relative(team, w.game().battle.actors[&id].pos).y < 640.);
            }
        }
    }
}

#[test]
fn three_standards_at_legal_sites_seal_the_bridge_until_one_is_removed() {
    for team in [Team::Blue, Team::Red] {
        let mut w = Workbench::new();
        let mut flags = vec![];
        for x in [100., 140., 180.] {
            let pos = side(team, x, 700.);
            let flag = w
                .deploy("demacian_standard", None, team, pos)
                .unwrap()
                .unwrap();
            assert_eq!(w.game().battle.actors[&flag].pos, pos);
            flags.push(flag);
        }
        let id = w
            .deploy("imp", None, team, side(team, 140., 860.))
            .unwrap()
            .unwrap();
        for _ in 0..85 {
            w.step();
        }
        let a = &w.game().battle.actors[&id];
        let pos = relative(team, a.pos);
        assert!(
            pos.y > 730. && pos.y < 740. && (pos.x - 140.).abs() < 35.,
            "{team:?} {pos:?}"
        );
        assert_eq!(a.activity, Activity::March);
        assert!(a.contact.walked < 1e-6);
        w.kill(flags[1]).unwrap();
        w.step();
        assert!(w.game().battle.actors[&id].contact.walked > 0.);
        for _ in 0..45 {
            w.step();
        }
        let pos = relative(team, w.game().battle.actors[&id].pos);
        assert!(
            pos.y < 640. && (pos.x - 140.).abs() < 46.,
            "{team:?} {pos:?}"
        );
    }
}

#[test]
fn lateral_waves_and_reinforcements_follow_the_bridge_on_either_side() {
    for team in [Team::Blue, Team::Red] {
        for (x, sign) in [
            (60., 1.),
            (140., 1.),
            (260., -1.),
            (460., 1.),
            (580., -1.),
            (660., -1.),
        ] {
            for (key, delay, size) in [
                ("tombstone", 20, 2),
                ("void_gate", 34, 1),
                ("inhibitor", 30, 2),
            ] {
                let mut w = Workbench::new();
                let pos = side(team, x, 860.);
                let skill = (key == "inhibitor").then_some("inhibitor.super-reinforcements");
                let owner = w.deploy(key, skill, team, pos).unwrap().unwrap();
                let expect = |w: &mut Workbench, ticks: usize, count: usize| {
                    for _ in 0..ticks {
                        w.step();
                    }
                    let born = summons(w, owner);
                    assert_eq!(born.len(), count, "{key} {team:?} {x}");
                    for id in born {
                        let child = relative(team, w.game().battle.actors[&id].pos);
                        assert!((child.x - x) * sign > 0., "{key} {team:?} {x} {child:?}");
                    }
                };
                expect(&mut w, delay, size);
                if key == "inhibitor" {
                    w.cast(owner).unwrap();
                    expect(&mut w, 30, 1);
                    w.kill(owner).unwrap();
                    expect(&mut w, 1, 1);
                }
            }
        }
    }
}

#[test]
fn a_cross_river_chase_can_use_the_other_bridge_when_the_target_is_there() {
    for team in [Team::Blue, Team::Red] {
        let mut b = Battle::new(Arena::classic()).unwrap();
        let mut imp = units::unit("imp");
        imp.sight = 410.;
        let id = b.spawn(team, side(team, 340., 840.), imp).unwrap();
        let target = b
            .spawn(team.enemy(), side(team, 580., 540.), target_dummy(5000))
            .unwrap();
        for _ in 0..140 {
            b.step(&[]);
            let a = &b.actors[&id];
            assert_eq!((a.target, a.activity), (Some(target), Activity::Chase));
            let p = relative(team, a.pos);
            if p.y < 640. {
                assert!((p.x - 580.).abs() < 46.);
                break;
            }
        }
        assert!(relative(team, b.actors[&id].pos).y < 640.);
    }
}

#[test]
fn displacement_reassigns_both_the_bridge_and_the_objective() {
    for team in [Team::Blue, Team::Red] {
        let mut b = Battle::new(Arena::classic()).unwrap();
        let old = tower(&mut b, team, 140.);
        let new = tower(&mut b, team, 580.);
        let start = side(team, 300., 860.);
        let id = b.spawn(team, start, units::unit("imp")).unwrap();
        b.step(&[]);
        assert_eq!(b.actors[&id].target, Some(old));
        b.displace(id, side(team, 460., 860.) - start, 160., 800., 0.)
            .unwrap();
        for _ in 0..10 {
            b.step(&[]);
        }
        let a = &b.actors[&id];
        assert_eq!((a.activity, a.target), (Activity::March, Some(new)));
        assert_eq!(a.route_bridge.unwrap().center.x, side(team, 580., 640.).x);
    }
}

#[test]
fn a_unit_on_the_river_midline_can_leave_its_bridge_to_start_a_chase() {
    let mut b = Battle::new(Arena::classic()).unwrap();
    let mut def = units::unit("imp");
    def.sight = 430.;
    let start = Point::new(180., 640.);
    let id = b.spawn(Team::Blue, start, def).unwrap();
    let lure = b
        .spawn(Team::Red, Point::new(580., 600.), target_dummy(5000))
        .unwrap();
    for _ in 0..20 {
        b.step(&[]);
    }
    let a = &b.actors[&id];
    assert_eq!((a.activity, a.target), (Activity::Chase, Some(lure)));
    assert!((a.pos - start).length() > 50.);
}
