use super::*;
use crate::{vitals::Change, Fact, Motion, Resistance};

fn steps(w: &mut Workbench, n: u64) {
    for _ in 0..n {
        w.step();
    }
}

fn cues(w: &mut Workbench, id: Id) -> Vec<Resistance> {
    w.facts()
        .into_iter()
        .filter_map(|e| match e.fact {
            Fact::Resisted { target, resistance } if target == id => Some(resistance),
            _ => None,
        })
        .collect()
}

fn ready(card: &str, skill: &str) -> (Workbench, Id) {
    let mut w = Workbench::new();
    for a in w.game.battle.actors.values_mut() {
        a.def.action = Action::Idle;
    }
    let id = w
        .deploy(card, Some(skill), Team::Blue, Point::new(380., 900.))
        .unwrap()
        .unwrap();
    let start = w.game.battle.actors[&id].ready_tick;
    steps(&mut w, start);
    (w, id)
}

fn force_attempts(b: &mut Battle, id: Id) {
    let p = b.actors[&id].pos;
    let dir = Point::new(1., 0.);
    for m in [
        Motion::Knockback {
            distance: 40.,
            ticks: 4,
            mass_cap: 1.,
        },
        Motion::Pull {
            offset: 20.,
            search_radius: 60.,
            speed: 160.,
        },
    ] {
        assert_eq!(b.motion(id, p - dir * 100., dir, m), Err(Error::Controlled));
    }
    assert_eq!(b.displace(id, dir, 40., 100., 0.), Err(Error::Controlled));
    assert_eq!(b.actors[&id].pos, p);
}

#[test]
fn highlander_suppresses_old_slows_and_never_stores_rejected_applications() {
    let (mut w, id) = ready("masteryi", "masteryi.highlander");
    let b = &mut w.game.battle;
    b.apply_slow(id, 9, 800, 700, b.tick + 102);
    w.cast(id).unwrap();
    assert!(cues(&mut w, id).is_empty());
    w.apply_status(id, "moveSlow").unwrap();
    w.apply_status(id, "attackSlow").unwrap();
    let b = &mut w.game.battle;
    b.apply_slow(id, 9, 200, 200, b.tick + 200);
    assert_eq!(b.actors[&id].rates(), (1500, 1400, 1000));
    assert_eq!(cues(&mut w, id), [Resistance::SlowImmunity]);
    w.control(id, Control::Stun).unwrap();
    w.apply_status(id, "blind").unwrap();
    assert!(w.game.battle.actors[&id].has(Control::Stun));
    assert_eq!(w.game.battle.actors[&id].blind, 1);
    steps(&mut w, 100);
    assert_eq!(w.game.battle.actors[&id].effective_slows(), (800, 700));
    steps(&mut w, 2);
    assert_eq!(w.game.battle.actors[&id].effective_slows(), (1000, 1000));
}

#[test]
fn ragnarok_cast_cleanse_and_resistance_are_independent() {
    let (mut w, id) = ready("olaf", "olaf.ragnarok");
    let squad = w.batch(id).unwrap().to_vec();
    assert_eq!(squad.len(), 2);
    let other = squad[1];
    w.control(id, Control::Stasis).unwrap();
    assert_eq!(w.cast(id), Err(MatchError::Rule(Error::Controlled)));
    w.game
        .battle
        .remove_control(id, Control::Stasis, 0)
        .unwrap();
    w.control(id, Control::Freeze).unwrap();
    w.control(other, Control::Stun).unwrap();
    w.apply_status(id, "blind").unwrap();
    w.apply_status(other, "moveSlow").unwrap();
    w.game
        .battle
        .displace(other, Point::new(1., 0.), 40., 100., 0.)
        .unwrap();
    w.cast(id).unwrap();
    for &member in &squad {
        let a = &w.game.battle.actors[&member];
        assert_eq!(a.blind, 0);
        assert_eq!(a.slows.rates(), (1000, 1000));
        assert!(a.controls.types().is_empty() && a.flight.is_none() && a.frozen_pose.is_none());
        assert!(cues(&mut w, member).is_empty());
    }
    let b = &mut w.game.battle;
    let from = b
        .spawn(Team::Red, Point::new(380., 740.), UnitDef::melee())
        .unwrap();
    for kind in [
        Control::Stun,
        Control::Root,
        Control::Taunt,
        Control::Freeze,
        Control::Silence,
        Control::Stasis,
    ] {
        assert_eq!(b.control_from(id, kind, from, 160), Err(Error::Controlled));
    }
    assert_eq!(
        b.control_from(id, Control::Stasis, other, 160),
        Err(Error::Controlled)
    );
    force_attempts(b, id);
    b.apply_blind(id, 2);
    b.apply_slow(id, from, 200, 250, b.tick + 180);
    assert_eq!(cues(&mut w, id), [Resistance::ControlImmunity]);
    w.apply_status(other, "moveHaste").unwrap();
    assert!(w.game.battle.actors[&other].move_haste.is_some());
    w.kill(from).unwrap();
    steps(&mut w, 120);
    let a = &w.game.battle.actors[&id];
    assert_eq!(a.blind, 0);
    assert_eq!(a.slows.rates(), (1000, 1000));
    assert!(a.controls.types().is_empty());
    w.control(id, Control::Stun).unwrap();
    assert!(w.game.battle.actors[&id].has(Control::Stun));
}

#[test]
fn invalid_control_or_displacement_does_not_trigger_resistance() {
    let (mut w, id) = ready("olaf", "olaf.ragnarok");
    w.cast(id).unwrap();
    let b = &mut w.game.battle;
    assert_eq!(
        b.control(id, Control::Stun, 0),
        Err(Error::InvalidDefinition)
    );
    assert_eq!(
        b.displace(id, Point::default(), 40., 100., 0.),
        Err(Error::InvalidDirection)
    );
    assert_eq!(
        b.displace(id, Point::new(1., 0.), 0., 100., 0.),
        Err(Error::InvalidMotion)
    );
    b.actors
        .get_mut(&id)
        .unwrap()
        .card_state
        .status
        .untargetable = b.tick + 5;
    assert!(matches!(
        w.control(id, Control::Stun),
        Err(MatchError::Rule(Error::Controlled))
    ));
    assert!(cues(&mut w, id).is_empty());
}

#[test]
fn pillar_pulse_and_stellar_keep_damage_and_only_report_real_resistance() {
    let (mut w, id) = ready("olaf", "olaf.ragnarok");
    w.cast(id).unwrap();
    let a = &w.game.battle.actors[&id];
    let pos = a.pos;
    let hp = a.hp;
    for card in ["pillar_of_ice", "convergent_pulse", "stellar_convergence"] {
        w.deploy(card, None, Team::Red, pos + Point::new(-80., 0.))
            .unwrap();
    }
    steps(&mut w, 25);
    let a = &w.game.battle.actors[&id];
    assert!(a.hp < hp - 180);
    assert!(a.flight.is_none());
    assert_eq!(a.effective_slows(), (1000, 1000));
    assert!(w
        .game
        .spell_views(&w.game.view(Team::Blue).field)
        .all(|s| s.get("pulls").is_none()));
    assert_eq!(
        cues(&mut w, id),
        [Resistance::ControlImmunity, Resistance::ControlImmunity]
    );
}

fn rush_field() -> (Workbench, Id, Id) {
    let mut w = Workbench::new();
    for a in w.game.battle.actors.values_mut() {
        a.def.action = Action::Idle;
    }
    let building = w
        .deploy("training_dummy", None, Team::Red, Point::new(380., 740.))
        .unwrap()
        .unwrap();
    let id = w
        .deploy("rift_herald", None, Team::Blue, Point::new(380., 940.))
        .unwrap()
        .unwrap();
    (w, id, building)
}

#[test]
fn rush_resists_hard_control_only_in_flight_and_preserves_blind() {
    let (mut w, id, building) = rush_field();
    steps(&mut w, 70);
    w.control(id, Control::Stun).unwrap();
    assert!(w.game.battle.actors[&id].has(Control::Stun));
    assert!(cues(&mut w, id).is_empty());
    w.apply_status(id, "blind").unwrap();
    for _ in 0..100 {
        if w.game.battle.actors[&id].flight.is_some() {
            break;
        }
        w.step();
    }
    assert!(w.game.battle.actors[&id].flight.is_some());
    assert!(cues(&mut w, id).is_empty());
    let b = &mut w.game.battle;
    let from = building; // Only a building is an eligible taunt source for the Herald.
    for kind in [
        Control::Stun,
        Control::Root,
        Control::Freeze,
        Control::Stasis,
        Control::Taunt,
    ] {
        assert_eq!(b.control_from(id, kind, from, 100), Err(Error::Controlled));
    }
    force_attempts(b, id);
    b.control(id, Control::Silence, 100).unwrap();
    assert_eq!(cues(&mut w, id), [Resistance::Unstoppable]);
    steps(&mut w, 9);
    let a = &w.game.battle.actors[&id];
    assert!(a.flight.is_none());
    assert_eq!(a.blind, 1);
    assert_eq!(a.controls.types(), [Control::Silence]);
    assert_eq!(w.game.battle.actors[&building].hp, 999500);
    w.control(id, Control::Freeze).unwrap();
    assert!(w.game.battle.actors[&id].has(Control::Freeze));
    assert!(cues(&mut w, id).is_empty());
}

#[test]
fn rush_only_suspends_move_slow_and_field_pull_until_landing() {
    let (mut w, id, _) = rush_field();
    steps(&mut w, 109);
    let b = &mut w.game.battle;
    b.apply_slow(id, 1, 700, 800, b.tick + 25);
    assert_eq!(b.actors[&id].effective_slows(), (700, 800));
    w.step();
    let b = &mut w.game.battle;
    assert!(b.actors[&id].flight.is_some());
    assert_eq!(b.actors[&id].rates(), (1000, 800, 1000));
    b.apply_slow(id, 2, 400, 600, b.tick + 15);
    b.apply_slow(id, 3, 200, 500, b.tick + 3);
    assert_eq!(b.actors[&id].rates(), (1000, 500, 1000));
    let v = b.actors[&id].visual_state(b.tick);
    assert!(v.attack_slow && !v.move_slow);
    w.deploy(
        "stellar_convergence",
        None,
        Team::Red,
        Point::new(300., 860.),
    )
    .unwrap();
    let pulled = |w: &Workbench| {
        w.game.spell_views(&w.game.view(Team::Blue).field).any(|s| {
            s["pulls"]
                .as_array()
                .is_some_and(|xs| xs.iter().any(|x| x[0] == id))
        })
    };
    steps(&mut w, 4);
    assert!(!pulled(&w));
    assert_eq!(w.game.battle.actors[&id].rates(), (1000, 600, 1000));
    assert!(cues(&mut w, id).is_empty());
    steps(&mut w, 6);
    assert!(pulled(&w));
    assert_eq!(w.game.battle.actors[&id].rates(), (400, 600, 1000));
    steps(&mut w, 5);
    assert_eq!(w.game.battle.actors[&id].effective_slows(), (700, 800));
    steps(&mut w, 9);
    assert_eq!(w.game.battle.actors[&id].effective_slows(), (1000, 1000));
}

#[test]
fn dodge_precedes_shields_and_on_hit_effects_but_accepts_skill_strikes() {
    let (mut w, id) = ready("jax", "jax.counter-strike");
    let pos = w.game.battle.actors[&id].pos;
    let victim = w
        .deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            pos + Point::new(80., 0.),
        )
        .unwrap()
        .unwrap();
    let b = &mut w.game.battle;
    for a in b.actors.values_mut() {
        a.def.action = Action::Idle;
    }
    w.cast(id).unwrap();
    assert!(cues(&mut w, id).is_empty());
    let b = &mut w.game.battle;
    let hp = b.actors[&id].hp;
    b.actors
        .get_mut(&id)
        .unwrap()
        .shields
        .add(100, b.tick + 100);
    let mut hit = Attack {
        rules: Some(&roster::rules()["ashe"]),
        ..Default::default()
    };
    for i in 0..7 {
        if i == 1 {
            hit.ability = Some(&roster::rules()["blitzcrank"]["active_skills"][0]);
        }
        b.commit(vec![Change::attack(victim, id, 50, hit)]);
    }
    assert_eq!(b.actors[&id].hp, hp);
    assert_eq!(b.actors[&id].shields.total(), 100);
    assert_eq!(b.actors[&id].slows.rates(), (1000, 1000));
    assert_eq!(cues(&mut w, id), vec![Resistance::Dodge; 7]);
    let b = &mut w.game.battle;
    for (card, skill) in [
        ("apex_turret", "apex_turret.hextech-piercing-laser"),
        ("malzahar", "malzahar.nether-grasp"),
        ("teemo", "teemo.blinding-dart"),
        ("darius", "darius.noxian-guillotine"),
        ("xin", "xin.audacious-charge"),
    ] {
        let spec = roster::rules()[card]["active_skills"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == skill)
            .unwrap();
        let hit = Attack {
            ability: Some(spec),
            ..Default::default()
        };
        let a = b.actors.get_mut(&victim).unwrap();
        a.blind = 1;
        assert!(hit.blind_miss(a, id).is_none());
        assert_eq!(a.blind, 1);
        let before = b.actors[&id].hp + b.actors[&id].shields.total();
        b.commit(vec![Change::attack(victim, id, 35, hit)]);
        assert!(b.actors[&id].hp + b.actors[&id].shields.total() < before);
    }
    assert_eq!(b.actors[&id].blind, 2);
    assert!(cues(&mut w, id).is_empty());
    steps(&mut w, 40);
    let b = &mut w.game.battle;
    assert_eq!(b.actors[&victim].hp, 999700);
    assert!(b.actors[&victim].has(Control::Stun));
    let before = b.actors[&id].hp;
    b.commit(vec![Change::attack(victim, id, 40, Attack::default())]);
    assert_eq!(b.actors[&id].hp, before - 40);
}

#[test]
fn a_skill_classified_spin_ignores_blind_for_all_recipients() {
    let (mut w, id) = ready("hecarim", "hecarim.spirit-of-dread");
    let targets = [340., 420.].map(|x| {
        w.deploy("training_unit_dummy", None, Team::Red, Point::new(x, 840.))
            .unwrap()
            .unwrap()
    });
    w.apply_status(id, "blind").unwrap();
    for _ in 0..80 {
        w.step();
        if w.game.battle.actors[&id].blind == 0 {
            break;
        }
    }
    let facts = w.facts();
    let misses: Vec<_> = facts
        .iter()
        .filter_map(|e| match e.fact {
            Fact::Missed { source, target } if source == id => Some(target),
            _ => None,
        })
        .collect();
    assert!(misses.is_empty());
    assert!(w.game.battle.actors[&id].blind > 0);
    assert!(targets
        .iter()
        .all(|t| w.game.battle.actors[t].hp < 1_000_000));
}

#[test]
fn kick_stun_protection_is_not_immunity_and_dodge_prevents_both_controls() {
    for (blind, dodge) in [(false, false), (false, true), (true, true)] {
        let mut w = Workbench::new();
        let target = w
            .deploy(
                "training_unit_dummy",
                None,
                Team::Red,
                Point::new(380., 740.),
            )
            .unwrap()
            .unwrap();
        let id = w
            .deploy("hecarim", None, Team::Blue, Point::new(380., 1060.))
            .unwrap()
            .unwrap();
        for _ in 0..110 {
            if w.game.battle.actors[&id].flight.is_some() {
                break;
            }
            w.step();
        }
        assert!(w.game.battle.actors[&id].flight.is_some());
        w.control(id, Control::Stun).unwrap();
        let b = &mut w.game.battle;
        assert!(b.actors[&id].has(Control::Stun) && b.actors[&id].flight.is_some());
        if blind {
            b.apply_blind(id, 1);
        }
        if dodge {
            b.actors
                .get_mut(&target)
                .unwrap()
                .card_state
                .status
                .dodge_until = b.tick + 20;
        }
        steps(&mut w, 7);
        let t = &w.game.battle.actors[&target];
        assert_eq!(t.has(Control::Stun), !dodge);
        assert_eq!(t.flight.is_some(), !dodge);
        assert_eq!(t.hp, if dodge { 1000000 } else { 999920 });
        assert_eq!(w.game.battle.actors[&id].blind, 0);
        let facts = w.facts();
        assert_eq!(
            facts.iter().any(|e| matches!(e.fact,
                Fact::Missed {source, target: victim} if source == id && victim == target
            )),
            blind
        );
        let contacts: Vec<_> = facts
            .into_iter()
            .filter_map(|e| match e.fact {
                Fact::Resisted { target, resistance } => Some((target, resistance)),
                _ => None,
            })
            .collect();
        assert_eq!(
            contacts,
            if dodge && !blind {
                vec![(target, Resistance::Dodge)]
            } else {
                vec![]
            }
        );
    }
}

#[test]
fn egg_resists_only_hard_control_from_lethal_hit_until_hatch() {
    let (mut w, id) = ready("anivia", "anivia.glacial-storm");
    w.control(id, Control::Freeze).unwrap();
    assert!(w.game.battle.actors[&id].has(Control::Freeze));
    w.kill(id).unwrap();
    let b = &mut w.game.battle;
    let born = b.tick;
    let egg = &b.actors[&id];
    assert_eq!((egg.def.key, egg.hp), ("anivia_egg", 165));
    assert!(egg.reviving() && egg.frozen_pose.is_none());
    let enemy = b
        .spawn(Team::Red, egg.pos + Point::new(120., 0.), UnitDef::melee())
        .unwrap();
    b.actors.get_mut(&enemy).unwrap().def.action = Action::Idle;
    for kind in [
        Control::Stun,
        Control::Freeze,
        Control::Root,
        Control::Taunt,
        Control::Stasis,
    ] {
        assert_eq!(b.control_from(id, kind, enemy, 90), Err(Error::Controlled));
    }
    force_attempts(b, id);
    assert!(b.actors[&id].controls.types().is_empty());
    assert_eq!(cues(&mut w, id), [Resistance::Unstoppable]);
    let b = &mut w.game.battle;
    b.apply_slow(id, enemy, 600, 700, born + 20);
    b.apply_blind(id, 1);
    b.control(id, Control::Silence, 20).unwrap();
    b.commit(vec![Change::delivered(enemy, id, -164)]);
    let egg = &b.actors[&id];
    assert_eq!(
        (egg.hp, egg.blind, egg.effective_slows()),
        (1, 1, (600, 700))
    );
    assert!(egg.has(Control::Silence) && egg.accepts_attraction());
    assert!(cues(&mut w, id).is_empty());
    steps(&mut w, 59);
    w.control(id, Control::Stasis).unwrap();
    assert_eq!(cues(&mut w, id), [Resistance::Unstoppable]);
    let egg = &w.game.battle.actors[&id];
    assert!(egg
        .audio_states(born + 59)
        .iter()
        .any(|s| s.name == "revival" && s.serial == born));
    w.step();
    let bird = &w.game.battle.actors[&id];
    assert_eq!((bird.def.key, bird.hp, bird.lives), ("anivia", 620, 0));
    assert!(!bird.reviving() && bird.controls.types().is_empty());
    w.control(id, Control::Stun).unwrap();
    assert!(w.game.battle.actors[&id].has(Control::Stun));
    assert!(cues(&mut w, id).is_empty());
    w.kill(id).unwrap();
    assert!(!w.game.battle.actors.contains_key(&id));
}

#[test]
fn revival_protection_requires_both_a_pending_hatch_and_the_configured_flag() {
    let (mut w, id) = ready("anivia", "anivia.glacial-storm");
    let direct = w
        .deploy("anivia_egg", None, Team::Blue, Point::new(220., 900.))
        .unwrap()
        .unwrap();
    w.kill(id).unwrap();
    let egg = w.game.battle.actors.get_mut(&id).unwrap();
    let mut rules = egg.def.rules.unwrap().clone();
    rules["timed_revival_unstoppable"] = json!(false);
    egg.def.rules = Some(Box::leak(Box::new(rules)));
    assert!(egg.reviving());
    for target in [id, direct] {
        w.control(target, Control::Freeze).unwrap();
        let a = &w.game.battle.actors[&target];
        assert!(a.has(Control::Freeze));
        assert_eq!(
            a.audio_states(w.game.tick())
                .iter()
                .any(|s| s.name == "revival"),
            target == id
        );
    }
    w.kill(id).unwrap();
    steps(&mut w, 61);
    assert!(!w.game.battle.actors.contains_key(&id));
    assert_eq!(w.game.battle.actors[&direct].def.key, "anivia_egg");
}

#[test]
fn generic_unstoppable_does_not_suppress_any_soft_control() {
    let (mut w, id) = ready("masteryi", "masteryi.highlander");
    let b = &mut w.game.battle;
    let pos = b.actors[&id].pos;
    b.resolve_motion(
        id,
        pos,
        Point::new(0., -1.),
        Motion::Dash {
            distance: 80.,
            speed: 200.,
            extension: 0.,
        },
        b.tick,
        &json!({"motion":{"dash":{"unstoppable":true}}}),
    )
    .unwrap();
    b.apply_slow(id, 77, 600, 700, b.tick + 50);
    b.apply_blind(id, 2);
    b.control(id, Control::Silence, 20).unwrap();
    assert_eq!(b.actors[&id].rates(), (600, 700, 1000));
    assert_eq!(b.actors[&id].blind, 2);
    assert!(b.actors[&id].has(Control::Silence));
    w.deploy(
        "stellar_convergence",
        None,
        Team::Red,
        pos - Point::new(80., 0.),
    )
    .unwrap();
    steps(&mut w, 3);
    assert!(w.game.battle.actors[&id].pos.x < pos.x);
    assert!(cues(&mut w, id).is_empty());
    w.control(id, Control::Stun).unwrap();
    assert_eq!(cues(&mut w, id), [Resistance::Unstoppable]);
}

#[test]
fn permission_to_cast_is_independent_of_cleansing_and_immunity() {
    let (mut w, id) = ready("olaf", "olaf.ragnarok");
    let b = &mut w.game.battle;
    b.control(id, Control::Stun, 40).unwrap();
    for (can_cast, cleanse, immune) in [
        (false, true, true),
        (true, false, true),
        (true, true, false),
        (true, false, false),
    ] {
        let spec = Box::leak(Box::new(
            json!({"kind":"buff","duration":1,"cast_while_controlled":can_cast,
            "cleanse_controls":cleanse,"control_immunity":immune}),
        ));
        let skill = abilities::carried(spec);
        let a = &b.actors[&id];
        assert_eq!(
            crate::skills::activation_locked(a, &skill, b.tick),
            !can_cast
        );
        if can_cast {
            let mut field = Battle::new(b.map.clone()).unwrap();
            let mut def = UnitDef::melee();
            def.skill = Some(skill);
            let u = field
                .spawn(Team::Blue, Point::new(380., 900.), def)
                .unwrap();
            field.control(u, Control::Stun, 40).unwrap();
            field
                .cast(
                    Team::Blue,
                    crate::Cast {
                        caster: u,
                        aim: Aim::Instant,
                    },
                    &mut vec![],
                )
                .unwrap();
            assert_eq!(field.actors[&u].has(Control::Stun), !cleanse);
            assert_eq!(field.control(u, Control::Root, 10).is_err(), immune);
        }
    }
}

#[test]
fn continuous_attacks_damage_jax_without_triggering_dodge_or_counter_stacks() {
    for card in ["aurelionsol", "fiddlesticks", "scarecrow"] {
        let (mut w, id) = ready("jax", "jax.counter-strike");
        for a in w.game.battle.actors.values_mut() {
            a.def.action = Action::Idle;
        }
        let b = &mut w.game.battle;
        let hp = b.actors[&id].hp;
        let p = b.actors[&id].pos + Point::new(0., -80.);
        let attacker = b.spawn(Team::Red, p, units::unit(card)).unwrap();
        b.apply_blind(attacker, 2);
        assert_eq!(b.actors[&attacker].blind, 0);
        w.cast(id).unwrap();
        steps(&mut w, 20);
        let a = &w.game.battle.actors[&id];
        assert!(a.hp < hp, "{card}");
        assert_eq!(a.card_state.status.counter.unwrap().1, 0, "{card}");
        assert!(cues(&mut w, id).is_empty());
    }
}

#[test]
fn splash_checks_each_recipient_without_repeating_on_hit() {
    let (mut w, id) = ready("jax", "jax.counter-strike");
    w.cast(id).unwrap();
    let b = &mut w.game.battle;
    let p = b.actors[&id].pos;
    let hp = b.actors[&id].hp;
    let src = b
        .spawn(Team::Red, p + Point::new(0., -150.), units::unit("jinx"))
        .unwrap();
    let primary = b
        .spawn(Team::Blue, p + Point::new(0., -45.), UnitDef::melee())
        .unwrap();
    let hit = Attack::release(b.actors.get_mut(&src).unwrap(), 1);
    let before = b.actors[&primary].hp;
    b.commit(vec![Change::attack(src, primary, 50, hit)]);
    assert_eq!(b.actors[&primary].hp, before - 50);
    assert_eq!(b.actors[&id].hp, hp);
    assert_eq!(cues(&mut w, id), [Resistance::Dodge]);
}

#[test]
fn rush_ignores_blind_for_path_and_impact_then_next_swing_consumes_it() {
    let (mut w, id, building) = rush_field();
    let victim = w
        .deploy(
            "jax",
            Some("jax.counter-strike"),
            Team::Red,
            Point::new(380., 860.),
        )
        .unwrap()
        .unwrap();
    let a = w.game.battle.actors.get_mut(&victim).unwrap();
    a.def.action = Action::Idle;
    a.def.speed = 0.;
    let hp = a.hp;
    steps(&mut w, 100);
    w.cast(victim).unwrap();
    w.apply_status(id, "blind").unwrap();
    steps(&mut w, 10);
    assert!(w.game.battle.actors[&id].flight.is_some());
    steps(&mut w, 9);
    assert_eq!(w.game.battle.actors[&victim].hp, hp - 100);
    assert_eq!(
        w.game.battle.actors[&victim]
            .card_state
            .status
            .counter
            .unwrap()
            .1,
        0
    );
    assert_eq!(w.game.battle.actors[&building].hp, 999500);
    assert_eq!(w.game.battle.actors[&id].blind, 1);
    assert!(cues(&mut w, victim).is_empty());
    steps(&mut w, 60);
    assert!(w.facts().iter().any(
        |e| matches!(e.fact, Fact::Missed { source, target } if source == id && target == building)
    ));
    assert_eq!(w.game.battle.actors[&id].blind, 0);
}

#[test]
fn xin_charge_uses_attack_cycle_but_retains_blind_and_bypasses_dodge() {
    let (mut w, id) = ready("xin", "xin.audacious-charge");
    let b = &mut w.game.battle;
    let pos = b.actors[&id].pos;
    let mut def = units::unit("jax");
    def.action = Action::Idle;
    let hp = def.hp;
    let target = b
        .spawn(Team::Red, pos + Point::new(0., -140.), def)
        .unwrap();
    b.actors
        .get_mut(&target)
        .unwrap()
        .card_state
        .status
        .dodge_until = b.tick + 40;
    w.apply_status(id, "blind").unwrap();
    w.cast(id).unwrap();
    for _ in 0..12 {
        w.step();
        if w.game.battle.actors[&target].hp < hp {
            break;
        }
    }
    let b = &w.game.battle;
    assert_eq!(b.actors[&target].hp, hp - 68);
    assert_eq!(b.actors[&id].blind, 1);
    assert_eq!(b.actors[&id].card_state.attacks.swing, 1);
    assert!(cues(&mut w, target).is_empty());
}

#[test]
fn power_fist_spends_blind_before_dodge_while_guillotine_bypasses_both() {
    for (card, skill, blind, expected_damage, dodged) in [
        ("blitzcrank", "blitzcrank.power-fist", true, 0, false),
        ("blitzcrank", "blitzcrank.power-fist", false, 0, true),
        ("darius", "darius.noxian-guillotine", true, 180, false),
    ] {
        let (mut w, source) = ready(card, skill);
        let b = &mut w.game.battle;
        let p = b.actors[&source].pos;
        let mut def = units::unit("jax");
        def.action = Action::Idle;
        let hp = def.hp;
        let target = b.spawn(Team::Red, p + Point::new(0., -55.), def).unwrap();
        b.actors
            .get_mut(&target)
            .unwrap()
            .card_state
            .status
            .dodge_until = b.tick + 40;
        if blind {
            w.apply_status(source, "blind").unwrap();
        }
        w.cast(source).unwrap();
        for _ in 0..18 {
            w.step();
            // Inspect the execute before subsequent bleeding ticks.
            if w.game.battle.actors[&target].hp < hp {
                break;
            }
        }
        let b = &w.game.battle;
        assert_eq!(b.actors[&target].hp, hp - expected_damage, "{card}");
        assert!(!b.actors[&target].has(Control::Stun));
        assert_eq!(b.actors[&source].blind, u8::from(card == "darius"));
        let facts = w.facts();
        assert_eq!(
            facts
                .iter()
                .any(|e| matches!(e.fact, Fact::Missed { source: id, .. } if id == source)),
            blind && card == "blitzcrank"
        );
        let dodged_contact = facts.iter().any(|e| {
            matches!(
                e.fact, Fact::Resisted { target: id, resistance: Resistance::Dodge } if id == target
            )
        });
        assert_eq!(dodged_contact, dodged, "{card}, blind={blind}");
    }
}
