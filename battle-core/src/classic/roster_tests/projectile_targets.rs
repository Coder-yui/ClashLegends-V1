use super::*;
use crate::{Delivery, Trajectory};

const LINE: Delivery = Delivery::Line {
    count: 1,
    degrees: 0.,
    distance: 275.,
    pierce: false,
    returns: false,
};
const GROUND: Delivery = Delivery::Ground {
    radius: 52.,
    bounces: 1,
    hop_distance: 0.,
};

fn release(field: &mut Battle, owner: Id, target: Id, delivery: Delivery) -> Id {
    field.actors.get_mut(&owner).unwrap().def.weapon.delivery = delivery;
    let mut out = crate::combat::Effects::new(field.next_id, field.tick);
    shots::fire(
        &field.actors[&owner],
        (&field.actors[&target]).into(),
        30,
        200.,
        Attack {
            rules: field.actors[&owner].def.rules,
            ..Default::default()
        },
        &mut out,
    );
    field.next_id = out.next_id;
    let id = out.shots[0].id;
    field.shots.extend(out.shots);
    id
}

#[test]
fn cannon_can_fire_at_edge_of_range_and_hits_only_at_target_center() {
    let mut field = practice_field();
    let origin = Point::new(220., 300.);
    let mut cannon = units::unit("siege_minion");
    cannon.speed = 0.;
    let mut tower = target_dummy(500);
    tower.radius = 50.;
    let aim = origin + Point::new(cannon.radius + cannon.range + tower.radius, 0.);
    let owner = field.spawn(Team::Blue, origin, cannon).unwrap();
    let target = field
        .spawn(Team::Red, aim + Point::new(1., 0.), tower)
        .unwrap();
    for _ in 0..20 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&owner].card_state.attacks.swing, 0);
    field.actors.get_mut(&target).unwrap().pos = aim;
    let mut crossed_edge = false;
    for _ in 0..60 {
        field.step(&[]);
        if let Some(shot) = field.shots.iter().find(|s| s.owner == owner) {
            crossed_edge |= (shot.position - aim).length() < 50.;
            assert_eq!(field.actors[&target].hp, 500);
        }
        let hit = field.drain_events().find_map(|e| match e.fact {
            Fact::ProjectileHit {
                target: id,
                position,
                ..
            } if id == target => Some(position),
            _ => None,
        });
        if let Some(position) = hit {
            assert!(crossed_edge);
            assert_eq!(position, aim);
            assert_eq!(field.actors[&target].hp, 442);
            return;
        }
    }
    panic!("cannon did not hit from the edge of its range");
}

#[test]
fn impacts_distinguish_receiver_facing_from_final_projectile_travel() {
    let mut field = practice_field();
    let aim = Point::new(440., 300.);
    let owner = field
        .spawn(Team::Blue, Point::new(300., 300.), target_dummy(500))
        .unwrap();
    let target = field.spawn(Team::Red, aim, target_dummy(500)).unwrap();
    let receiver = Point::new(-1., 0.);
    let travel = Point::new(0., 1.);
    field.actors.get_mut(&target).unwrap().facing = receiver;
    for (kind, baron, first, expected) in [
        ("ranged_minion", false, false, None),
        ("ranged_minion", true, false, Some(receiver)),
        ("sun_disc", false, false, Some(receiver)),
        ("princess_tower", false, false, Some(receiver)),
        ("siege_minion", false, false, None),
        ("siege_minion", true, false, Some(travel)),
        ("jayce", false, true, None),
    ] {
        let id = release(&mut field, owner, target, Delivery::Homing);
        let shot = field.shots.last_mut().unwrap();
        shot.source_kind = kind;
        shot.attack_context.baron = baron;
        shot.attack_context.first = first;
        shot.position = aim - travel * 5.;
        field.projectile_step();
        let hit = field.drain_events().find_map(|event| match event.fact {
            Fact::ProjectileHit {
                projectile,
                direction,
                ..
            } if projectile == id => Some(direction),
            _ => None,
        });
        assert_eq!(hit, Some(expected), "{kind}");
    }
}

#[test]
fn only_homing_follows_a_moving_target_and_only_it_loses_lock() {
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let aim = Point::new(440., 300.);
    let owner = field.spawn(Team::Blue, pos, target_dummy(500)).unwrap();
    let target = field.spawn(Team::Red, aim, target_dummy(500)).unwrap();
    let other = field
        .spawn(Team::Red, aim + Point::new(32., 0.), target_dummy(500))
        .unwrap();
    let homing = release(&mut field, owner, target, Delivery::Homing);
    let line = release(&mut field, owner, target, LINE);
    let ground = release(&mut field, owner, target, GROUND);
    field.actors.get_mut(&target).unwrap().pos.y += 65.;
    field.step(&[]);
    let shot = |id| field.shots.iter().find(|p| p.id == id).unwrap();
    assert!(shot(homing).position.y > pos.y);
    assert_eq!(shot(line).position.y, pos.y);
    assert!(
        matches!(shot(ground).trajectory, Trajectory::Ground { destination, .. } if destination == aim)
    );
    field.control(target, Control::Stasis, 1).unwrap();
    assert_eq!(
        field.shots.iter().map(|p| p.id).collect::<Vec<_>>(),
        [line, ground]
    );
    field.remove_control(target, Control::Stasis, 0).unwrap();
    for _ in 0..32 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&other].hp, 440);
    assert_eq!(field.actors[&target].hp, 500);
    let facts: Vec<_> = field.drain_events().map(|e| e.fact).collect();
    assert_eq!(
        facts
            .iter()
            .filter(|f| **f == Fact::ProjectileLost(homing))
            .count(),
        1
    );
    assert!(!facts
        .iter()
        .any(|f| matches!(f, Fact::ProjectileHit { projectile, .. } if *projectile == homing)));
}

#[test]
fn untargetability_and_same_id_rebirth_drop_existing_locks() {
    let mut field = practice_field();
    let owner = field
        .spawn(Team::Blue, Point::new(300., 300.), target_dummy(500))
        .unwrap();
    let target = field
        .spawn(Team::Red, Point::new(440., 300.), UnitDef::phoenix())
        .unwrap();
    let line = release(&mut field, owner, target, LINE);
    let first = release(&mut field, owner, target, Delivery::Homing);
    let skill = Box::leak(Box::new(
        serde_json::json!({"kind":"buff","duration":0.1,"untargetable":true}),
    ));
    field.card_ability(field.context(target), skill, &mut vec![]);
    assert_eq!(field.shots.iter().map(|p| p.id).collect::<Vec<_>>(), [line]);
    for _ in 0..2 {
        field.step(&[]);
    }
    let second = release(&mut field, owner, target, Delivery::Homing);
    field.actors.get_mut(&target).unwrap().hp = 0;
    field.remove_dead();
    assert_eq!(field.actors[&target].def.key, "anivia_egg");
    assert_eq!(field.shots.iter().map(|p| p.id).collect::<Vec<_>>(), [line]);
    let lost: Vec<_> = field
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ProjectileLost(id) => Some(id),
            _ => None,
        })
        .collect();
    assert_eq!(lost, [first, second]);
}

#[test]
fn sanctuary_drops_only_hostile_outside_locks_and_stealth_preserves_a_released_shot() {
    let mut field = practice_field();
    let target = field
        .spawn(Team::Red, Point::new(440., 300.), target_dummy(500))
        .unwrap();
    let inside = field
        .spawn(Team::Blue, Point::new(400., 300.), target_dummy(500))
        .unwrap();
    let outside = field
        .spawn(Team::Blue, Point::new(300., 300.), target_dummy(500))
        .unwrap();
    let valid = release(&mut field, inside, target, Delivery::Homing);
    let invalid = release(&mut field, outside, target, Delivery::Homing);
    let line = release(&mut field, outside, target, LINE);
    let sk = Box::leak(Box::new(
        serde_json::json!({"kind":"sanctuary","duration":3,"radius":70}),
    ));
    field.card_ability(field.context(target), sk, &mut vec![]);
    assert_eq!(
        field.shots.iter().map(|p| p.id).collect::<Vec<_>>(),
        [valid, line]
    );
    // A private entrance still redacts references, even on an independent shot.
    field.actors.get_mut(&target).unwrap().deploy_start = 60;
    let private = field.snapshot_for(Team::Blue);
    assert!(!private.projectiles.iter().any(|p| p.id == valid));
    assert!(private
        .projectiles
        .iter()
        .any(|p| p.id == line && p.target == 0));
    let actor = field.actors.get_mut(&target).unwrap();
    actor.deploy_start = 0;
    actor.hidden_until = 60;
    for team in [Team::Blue, Team::Red] {
        let visible = field.snapshot_for(team);
        assert!(visible.units.iter().any(|u| u.id == target && u.hidden));
        for shot in [valid, line] {
            assert!(visible
                .projectiles
                .iter()
                .any(|p| p.id == shot && p.target == target));
        }
    }
    for _ in 0..20 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&target].hp, 470);
    assert!(field
        .drain_events()
        .any(|e| e.fact == Fact::ProjectileLost(invalid)));
}

#[test]
fn a_brief_stasis_cancels_a_released_hook_and_an_in_flight_forge_grant() {
    let mut field = practice_field();
    let target = field
        .spawn(Team::Red, Point::new(440., 300.), target_dummy(500))
        .unwrap();
    let ally = field
        .spawn(Team::Red, Point::new(490., 300.), target_dummy(500))
        .unwrap();
    let enemy = field
        .spawn(Team::Blue, Point::new(300., 300.), target_dummy(500))
        .unwrap();
    let spec = &super::super::roster::rules()["blitzcrank"];
    field.launch_hook(field.context(enemy), spec, target);
    field.release_forge(
        field.context(ally),
        &super::super::roster::rules()["ornn"],
        target,
    );
    field.actors.get_mut(&target).unwrap().pos.y += 34.;
    field.step(&[]);
    let hook = field
        .effect_paths
        .iter()
        .find(|p| p.kind == "hook")
        .unwrap();
    assert_eq!(hook.path.len(), 3);
    assert_eq!(hook.path[1], Point::new(440., 300.));
    assert_eq!(hook.path.last(), Some(&field.actors[&target].pos));
    assert_eq!(field.classic.grants.len(), 1);
    let flights = |world: &Battle, team| {
        world
            .snapshot_for(team)
            .effect_paths
            .into_iter()
            .filter(|p| p.kind == "forge")
            .collect::<Vec<_>>()
    };
    for team in [Team::Blue, Team::Red] {
        let paths = flights(&field, team);
        assert_eq!(paths.len(), 1);
        assert_eq!(paths[0].owner, ally);
        assert_eq!(paths[0].target, Some(target));
        assert_eq!(
            paths[0].path,
            [Point::new(490., 300.), Point::new(440., 334.)]
        );
    }
    field.actors.get_mut(&target).unwrap().deploy_start = 50;
    assert!(flights(&field, Team::Blue).is_empty());
    assert_eq!(flights(&field, Team::Red).len(), 1);
    field.actors.get_mut(&target).unwrap().deploy_start = 0;
    field.control(target, Control::Stasis, 1).unwrap();
    field.remove_control(target, Control::Stasis, 0).unwrap();
    assert!(field.effect_paths.iter().all(|p| p.kind != "hook") && field.classic.grants.is_empty());
    assert!(flights(&field, Team::Red).is_empty());
    for _ in 0..30 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&target].pos, Point::new(440., 334.));
    assert!(field.actors[&target].card_state.special.forged <= 1.);
}

#[test]
fn an_isolated_target_cannot_intercept_a_line_or_cancel_a_ground_explosion() {
    let mut field = practice_field();
    let owner = field
        .spawn(Team::Blue, Point::new(300., 300.), target_dummy(500))
        .unwrap();
    let aim = Point::new(420., 300.);
    let target = field.spawn(Team::Red, aim, target_dummy(500)).unwrap();
    let behind = field
        .spawn(Team::Red, aim + Point::new(38., 0.), target_dummy(500))
        .unwrap();
    let line = release(&mut field, owner, target, LINE);
    let bomb = release(&mut field, owner, target, GROUND);
    field.control(target, Control::Stasis, 40).unwrap();
    for _ in 0..30 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&target].hp, 500);
    assert_eq!(field.actors[&behind].hp, 440);
    let hits: Vec<_> = field
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::ProjectileHit {
                projectile, target, ..
            } => Some((projectile, target)),
            _ => None,
        })
        .collect();
    assert_eq!(hits, [(bomb, behind), (line, behind)]);
}

#[test]
fn simultaneous_projectiles_publish_only_their_own_result_and_blast() {
    use crate::Defense;
    for dodge in [false, true] {
        let mut b = practice_field();
        let aim = Point::new(440., 300.);
        let owner = b
            .spawn(
                Team::Blue,
                Point::new(300., 300.),
                units::unit("apex_turret"),
            )
            .unwrap();
        let target = b.spawn(Team::Red, aim, target_dummy(500)).unwrap();
        let other = b
            .spawn(Team::Red, aim + Point::new(42., 0.), target_dummy(500))
            .unwrap();
        let a = b.actors.get_mut(&target).unwrap();
        a.effect_shield_until = 100;
        if dodge {
            a.card_state.status.dodge_until = 100;
        }
        a.shields.add(100, 100);
        let first = release(&mut b, owner, target, Delivery::Homing);
        let second = release(&mut b, owner, target, Delivery::Homing);
        for shot in &mut b.shots {
            shot.position = aim - Point::new(4., 0.);
        }
        b.projectile_step();
        let facts: Vec<_> = b.drain_events().map(|e| e.fact).collect();
        let defended: Vec<_> = facts
            .iter()
            .filter_map(|f| match f {
                Fact::ProjectileDefended {
                    projectile,
                    defense,
                    path: crate::ContactPath::Homing,
                    ..
                } => Some((*projectile, *defense)),
                _ => None,
            })
            .collect();
        let hits: Vec<_> = facts
            .iter()
            .filter_map(|f| match f {
                Fact::ProjectileHit { projectile, .. } => Some(*projectile),
                _ => None,
            })
            .collect();
        let blasts: Vec<_> = b
            .effect_paths
            .iter()
            .filter(|p| p.kind == "apex_blast")
            .map(|p| p.owner)
            .collect();
        assert_eq!(hits, blasts);
        assert_eq!(b.actors[&other].hp, if dodge { 500 } else { 470 });
        assert_eq!(b.actors[&target].hp, 500);
        if dodge {
            assert_eq!(
                defended,
                [(first, Defense::Dodge), (second, Defense::Dodge)]
            );
            assert!(hits.is_empty());
            assert!(b.actors[&target].effect_shield_until > b.tick);
        } else {
            assert_eq!(defended, [(first, Defense::Shield)]);
            assert_eq!(hits, [second]);
            assert!(facts.iter().any(|f| matches!(
                f,
                Fact::Damage {
                    lost: 0,
                    absorbed: 30,
                    ..
                }
            )));
        }
    }
}

#[test]
fn ground_burst_is_independent_of_recipients_and_line_stops_only_on_first_collision() {
    use crate::ContactPath;
    for delivery in [
        GROUND,
        LINE,
        Delivery::Line {
            count: 1,
            degrees: 0.,
            distance: 275.,
            pierce: true,
            returns: false,
        },
    ] {
        let mut b = practice_field();
        let aim = Point::new(400., 300.);
        let owner = b
            .spawn(Team::Blue, Point::new(260., 300.), target_dummy(500))
            .unwrap();
        let front = b.spawn(Team::Red, aim, target_dummy(500)).unwrap();
        let back = b
            .spawn(Team::Red, aim + Point::new(90., 0.), target_dummy(500))
            .unwrap();
        b.actors
            .get_mut(&front)
            .unwrap()
            .card_state
            .status
            .dodge_until = 100;
        let id = release(&mut b, owner, front, delivery);
        let path = match delivery {
            Delivery::Ground { .. } => {
                b.shots[0].source_kind = "ziggs";
                ContactPath::Ground
            }
            Delivery::Line { pierce: true, .. } => ContactPath::Pierce,
            _ => ContactPath::First,
        };
        for _ in 0..60 {
            b.projectile_step();
        }
        let facts: Vec<_> = b.drain_events().map(|e| e.fact).collect();
        assert_eq!(facts.iter().filter(|f|matches!(f,Fact::ProjectileDefended{projectile,target,path:p,..}if *projectile==id&&*target==front&&*p==path)).count(),1,"{path:?}");
        let hits: Vec<_> = facts
            .iter()
            .filter_map(|f| match f {
                Fact::ProjectileHit { target, .. } => Some(*target),
                _ => None,
            })
            .collect();
        if path == ContactPath::Pierce {
            assert_eq!(hits, [back]);
        } else {
            assert!(hits.is_empty());
        }
        assert_eq!(
            facts
                .iter()
                .filter(|f| matches!(
                    f,
                    Fact::ActionPhase {
                        phase: "bomb:basic_impact",
                        ..
                    }
                ))
                .count(),
            usize::from(path == ContactPath::Ground)
        );
    }
}

#[test]
fn a_splash_and_its_primary_use_the_same_source_for_sanctuary_after_death() {
    for survives in [true, false] {
        let mut field = practice_field();
        let point = Point::new(440., 300.);
        let mut gun = units::unit("jinx");
        gun.action = crate::Action::Idle;
        gun.speed = 0.;
        let owner = field
            .spawn(Team::Blue, Point::new(300., 300.), gun)
            .unwrap();
        let target = field.spawn(Team::Red, point, target_dummy(500)).unwrap();
        let protected = field
            .spawn(Team::Red, point + Point::new(0., 40.), target_dummy(500))
            .unwrap();
        let exposed = field
            .spawn(Team::Red, point - Point::new(0., 40.), target_dummy(500))
            .unwrap();
        field.actors.get_mut(&protected).unwrap().sanctuary = Some(crate::status::Sanctuary {
            center: point,
            radius: 70.,
            until: 60,
        });
        release(&mut field, owner, target, Delivery::Homing);
        if !survives {
            field.commit(vec![crate::vitals::Change::new(target, owner, -10000)]);
        }
        for _ in 0..20 {
            field.step(&[]);
        }
        assert_eq!(field.actors[&target].hp, 470);
        assert_eq!(field.actors[&exposed].hp, 470);
        assert_eq!(field.actors[&protected].hp, 500, "survives={survives}");
    }
}

#[test]
fn a_rocket_splash_uses_release_damage_even_if_the_primary_shield_absorbs_everything() {
    let mut field = practice_field();
    let point = Point::new(440., 300.);
    let mut gun = units::unit("jinx");
    gun.action = crate::Action::Idle;
    gun.speed = 0.;
    let owner = field
        .spawn(Team::Blue, Point::new(300., 300.), gun)
        .unwrap();
    let target = field.spawn(Team::Red, point, target_dummy(500)).unwrap();
    let side = field
        .spawn(Team::Red, point + Point::new(0., 40.), target_dummy(500))
        .unwrap();
    let other = field
        .spawn(Team::Red, point - Point::new(0., 40.), target_dummy(500))
        .unwrap();
    let origin = field.actors[&owner].action_origin();
    for (id, bonus, reduction) in [(target, 50, 0.75), (side, 18, 0.25)] {
        let a = field.actors.get_mut(&id).unwrap();
        a.sunlight = Some((origin, 100, bonus));
        a.card_state.status.reduction = Some((100, reduction, &serde_json::Value::Null));
    }
    field.actors.get_mut(&target).unwrap().shields.add(100, 100);
    release(&mut field, owner, target, Delivery::Homing);
    for _ in 0..20 {
        field.step(&[]);
    }
    let damage = field
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::Damage {
                source,
                target,
                requested,
                absorbed,
                lost,
                ..
            } if source == owner => Some((target, requested, absorbed, lost)),
            _ => None,
        })
        .collect::<Vec<_>>();
    // The projectile carries 30. The primary receives (30+50)/4, the
    // first neighbor receives (30+18)*3/4, and the unmarked one receives 30.
    assert_eq!(
        damage,
        [(target, 20, 20, 0), (side, 36, 0, 36), (other, 30, 0, 30)]
    );
}
