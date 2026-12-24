use super::*;
use clash_battle_core::{
    Action, Aim, AimKind, Arena, Battle, Cast, Effect, Point, Shape, Skill, Team, UnitDef,
};
use std::collections::BTreeSet;

fn step(b: &mut Battle, stream: &mut Stream, inputs: &[(Team, Cast)]) -> Vec<Value> {
    b.step(inputs);
    let facts: Vec<_> = b.drain_events().collect();
    let field = b.snapshot_for(Team::Blue);
    stream.advance(&field, &facts, &[]);
    stream.window()["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["tick"] == field.tick)
        .map(|e| e["fact"].clone())
        .collect()
}
#[test]
fn a_baseline_with_an_arrow_in_flight_preserves_its_hit_after_the_archer_dies() {
    check_in_flight_death(false);
}

#[test]
fn a_homing_arrow_losing_its_target_has_no_impact_sound() {
    check_in_flight_death(true);
}

#[test]
fn lethal_hit_uses_the_projectiles_attack_and_impact_point() {
    use clash_battle_core::AttackSound;
    let mut b = Battle::new(Arena::classic()).unwrap();
    let tower = b
        .spawn(
            Team::Blue,
            Point::new(200., 200.),
            UnitDef {
                key: "princess_tower",
                ..UnitDef::ranged()
            },
        )
        .unwrap();
    let target = b
        .spawn(Team::Red, Point::new(256., 200.), UnitDef::melee())
        .unwrap();
    let mut field = b.snapshot_for(Team::Blue);
    let mut stream = Stream::default();
    stream.advance(&field, &[], &[]);
    // Both the projectile and its moving victim are gone in the next snapshot.
    field.tick += 1;
    field.units.retain(|u| u.id != target);
    let position = Point::new(253., 200.);
    let facts = [
        Fact::Fired(tower, target, 99),
        Fact::ProjectileHit {
            projectile: 99,
            direction: Some(Point::new(0., 1.)),
            source_kind: "princess_tower",
            team: Team::Blue,
            attack: AttackSound {
                cycle: 4,
                ..Default::default()
            },
            target,
            position,
            splash: None,
            volley: false,
        },
        Fact::Died(target),
    ];
    let events = facts
        .into_iter()
        .enumerate()
        .map(|(i, fact)| Event {
            tick: field.tick,
            sequence: i as u64,
            fact,
        })
        .collect::<Vec<_>>();
    stream.advance(&field, &events, &[]);
    let window = stream.window();
    let hits = &window["events"][1]["sounds"];
    assert_eq!(hits.as_array().unwrap().len(), 1);
    assert_eq!(hits[0]["position"], json!(position));
    assert_eq!(hits[0]["cycle"], 4);
    assert_eq!(hits[0]["owner"], tower);
}

fn check_in_flight_death(kill_target: bool) {
    let mut b = Battle::new(Arena::classic()).unwrap();
    let from = Point::new(100., 200.);
    let to = Point::new(256., 200.);
    let finisher = Skill {
        aim: AimKind::Point,
        cast_range: 200.,
        shape: Shape::Circle { radius: 20. },
        effects: vec![Effect::Damage(500)],
        cooldown: 10,
    };
    let archer = b
        .spawn(
            Team::Blue,
            from,
            UnitDef {
                key: "ashe",
                skill: Some(finisher.clone()),
                ..UnitDef::ranged()
            },
        )
        .unwrap();
    let target = b
        .spawn(
            Team::Red,
            to,
            UnitDef {
                action: Action::Idle,
                speed: 0.,
                skill: Some(finisher),
                ..UnitDef::melee()
            },
        )
        .unwrap();
    while b.snapshot().projectiles.is_empty() && b.snapshot().tick < 30 {
        b.step(&[]);
    }
    let shot = b.snapshot().projectiles[0].id;
    b.drain_events().for_each(drop);
    let mut stream = Stream::default();
    stream.advance(&b.snapshot_for(Team::Red), &[], &[]);
    let baseline = stream.window()["cursor"].as_u64().unwrap();
    for i in 0..16 {
        let kill = [(
            if kill_target { Team::Blue } else { Team::Red },
            Cast {
                caster: if kill_target { archer } else { target },
                aim: Aim::Point(if kill_target { to } else { from }),
            },
        )];
        b.step(if i == 0 { &kill } else { &[] });
        let facts = b.drain_events().collect::<Vec<_>>();
        stream.advance(&b.snapshot_for(Team::Red), &facts, &[]);
    }
    let victim = if kill_target { target } else { archer };
    assert!(!b.snapshot().units.iter().any(|u| u.id == victim));
    assert!(!b.snapshot().projectiles.iter().any(|p| p.id == shot));
    let window = stream.window();
    let sounds: Vec<_> = window["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["seq"].as_u64().unwrap() > baseline)
        .filter_map(|e| e["sounds"].as_array())
        .flatten()
        .filter(|s| s["owner"] == archer)
        .collect();
    assert!(sounds.iter().all(|s| s["phase"] != "release"));
    let hits: Vec<_> = sounds.iter().filter(|s| s["phase"] == "hit").collect();
    let losses = window["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["fact"] == json!({"kind":"projectileLost", "data":shot}))
        .count();
    assert_eq!(losses, usize::from(kill_target));
    if kill_target {
        assert!(hits.is_empty());
        return;
    }
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["kind"], "ashe");
    assert_eq!(hits[0]["position"], json!(to));
    assert_eq!(hits[0]["key"], shot);
}

#[test]
fn melee_ranged_and_rebirth_have_observable_action_boundaries() {
    let mut b = Battle::new(Arena::classic()).unwrap();
    let mut stream = Stream::default();
    let melee = b
        .spawn(Team::Blue, Point::new(130., 220.), UnitDef::melee())
        .unwrap();
    let ranged = b
        .spawn(Team::Blue, Point::new(70., 220.), UnitDef::ranged())
        .unwrap();
    b.spawn(
        Team::Red,
        Point::new(166., 220.),
        UnitDef {
            hp: 20000,
            action: Action::Idle,
            speed: 0.,
            ..UnitDef::melee()
        },
    )
    .unwrap();
    let mut seen = BTreeSet::new();
    for _ in 0..100 {
        for fact in step(&mut b, &mut stream, &[]) {
            let d = &fact["data"];
            match fact["kind"].as_str() {
                Some("attackStarted") if d[0] == melee => {
                    seen.insert("melee");
                }
                Some("fired") if d[0] == ranged => {
                    seen.insert("ranged");
                }
                Some("projectileHit") => {
                    seen.insert("hit");
                }
                _ => (),
            }
        }
    }
    assert_eq!(seen, BTreeSet::from(["melee", "ranged", "hit"]));
    let bird = b
        .spawn(Team::Blue, Point::new(350., 380.), UnitDef::phoenix())
        .unwrap();
    let enemy = b
        .spawn(
            Team::Red,
            Point::new(500., 380.),
            UnitDef {
                skill: Some(Skill {
                    aim: AimKind::Point,
                    cast_range: 600.,
                    shape: Shape::Circle { radius: 35. },
                    effects: vec![Effect::Damage(5000)],
                    cooldown: 1,
                }),
                action: Action::Idle,
                ..UnitDef::melee()
            },
        )
        .unwrap();
    let mut events = step(
        &mut b,
        &mut stream,
        &[(
            Team::Red,
            Cast {
                caster: enemy,
                aim: Aim::Point(Point::new(350., 380.)),
            },
        )],
    );
    assert!(events.iter().any(|e| e["kind"] == "formChanged"
        && e["data"]["id"] == bird
        && e["data"]["to"] == "anivia_egg"));
    for _ in 0..60 {
        events.extend(step(&mut b, &mut stream, &[]));
    }
    assert!(events.iter().any(|e| e["kind"] == "formChanged"
        && e["data"]["id"] == bird
        && e["data"]["to"] == "anivia"));
}
