use super::*;
use crate::control_rules::{Blockers, Cause, DeferredTrigger, SkillPhase};
use serde_json::json;

#[test]
fn trigger_policy_is_per_trigger_and_retains_only_one_deadline() {
    let rules = json!({"defer_during":{"summon":["stun","knockback"],"income":[]}});
    let mut summon = DeferredTrigger::new(Some(&rules), "summon", Blockers::POSE);
    let mut income = DeferredTrigger::new(Some(&rules), "income", Blockers::POSE);
    let mut active = Blockers::default();
    active.insert(Cause::Stun);
    for due in [20, 40, 60] {
        summon.request(due);
        income.request(due);
        assert!(!summon.ready(due, active));
        assert!(income.ready(due, active));
        income.complete(Some(due + 20));
    }
    assert_eq!(summon.due, Some(20));
    assert!(summon.ready(61, Blockers::default()));
    summon.complete(Some(81));
    assert!(!summon.ready(80, Blockers::default()));
    assert!(summon.ready(81, Blockers::default()));
}

#[test]
fn the_same_cast_obeys_its_configured_protection_and_preserves_committed_hits() {
    use crate::classic::cast_queue::{Pending, Stage};
    for (protection, cause, protected) in [
        (json!(["stun"]), Cause::Stun, true),
        (json!(["stun"]), Cause::Knockback, false),
        (json!(["knockback"]), Cause::Knockback, true),
        (json!(["knockback"]), Cause::Stun, false),
        (json!(["stun", "knockback"]), Cause::Freeze, false),
        (json!(["stun", "knockback"]), Cause::Stasis, false),
    ] {
        let mut field = practice_field();
        let pos = Point::new(320., 320.);
        let owner = field.spawn(Team::Blue, pos, target_dummy(500)).unwrap();
        let victim = field
            .spawn(Team::Red, pos + Point::new(75., 0.), target_dummy(500))
            .unwrap();
        let spec = Box::leak(Box::new(json!({"kind":"nova","damage":73,"radius":180,
            "cast_duration":1,"impact_delay":0.3,"uninterruptible_by":protection})));
        let ctx = field.context(owner);
        field.card_ability(ctx, spec, &mut vec![]);
        field.classic.casts.push(Pending {
            ctx,
            spec,
            due: 4,
            stage: Stage::ExtraHit(
                victim,
                11,
                crate::combat::StrikeType::Basic,
                Default::default(),
            ),
        });
        match cause {
            Cause::Knockback => {
                field
                    .motion(
                        owner,
                        pos - Point::new(20., 0.),
                        Point::new(1., 0.),
                        crate::Motion::Knockback {
                            distance: 10.,
                            ticks: 3,
                            mass_cap: 1.,
                        },
                    )
                    .unwrap();
            }
            Cause::Freeze => field.control(owner, Control::Freeze, 10).unwrap(),
            Cause::Stasis => field.control(owner, Control::Stasis, 10).unwrap(),
            Cause::Stun => field.control(owner, Control::Stun, 10).unwrap(),
            Cause::OtherMotion => unreachable!(),
        }
        for _ in 0..7 {
            field.step(&[]);
        }
        assert_eq!(
            field.actors[&victim].hp,
            489 - if protected { 73 } else { 0 },
            "{cause:?}"
        );
        let cuts = field
            .drain_events()
            .filter(|e| matches!(e.fact, Fact::CastInterrupted { id, .. } if id == owner))
            .count();
        assert_eq!(cuts, usize::from(!protected));
    }
}

#[test]
fn traversal_overrides_the_cast_and_pose_lock_cannot_be_exempted() {
    let mut skill =
        json!({"uninterruptible_by":["stun"], "traversal_uninterruptible_by":["knockback"]});
    let cast = Blockers::cast_interrupts(&skill, SkillPhase::Cast).unwrap();
    let traversal = Blockers::cast_interrupts(&skill, SkillPhase::Traversal).unwrap();
    assert!(cast.contains(Cause::Knockback) && !cast.contains(Cause::Stun));
    assert!(traversal.contains(Cause::Stun) && !traversal.contains(Cause::Knockback));
    for invalid in [
        json!(["freeze"]),
        json!(["stasis"]),
        json!(["stnu"]),
        json!(["stun", "stun"]),
        json!("stun"),
    ] {
        skill["uninterruptible_by"] = invalid;
        assert!(Blockers::cast_interrupts(&skill, SkillPhase::Cast).is_err());
    }
}

#[test]
fn hard_control_cancels_a_basic_windup_but_keeps_the_released_shot() {
    for cause in [Cause::Stun, Cause::Knockback, Cause::Freeze, Cause::Stasis] {
        for released in [false, true] {
            let mut field = practice_field();
            let pos = Point::new(320., 320.);
            let owner = field.spawn(Team::Blue, pos, UnitDef::ranged()).unwrap();
            let target = field
                .spawn(Team::Red, pos + Point::new(120., 0.), target_dummy(500))
                .unwrap();
            for _ in 0..30 {
                field.step(&[]);
                if released && !field.shots.is_empty()
                    || !released && field.actors[&owner].pending_release().is_some()
                {
                    break;
                }
            }
            assert_eq!(!field.shots.is_empty(), released);
            if !released {
                assert!(field.actors[&owner].pending_release().is_some());
            }
            match cause {
                Cause::Stun => field.control(owner, Control::Stun, 30).unwrap(),
                Cause::Freeze => field.control(owner, Control::Freeze, 30).unwrap(),
                Cause::Stasis => field.control(owner, Control::Stasis, 30).unwrap(),
                Cause::Knockback => {
                    field
                        .motion(
                            owner,
                            pos - Point::new(20., 0.),
                            Point::new(1., 0.),
                            crate::Motion::Knockback {
                                distance: 12.,
                                ticks: 30,
                                mass_cap: 1.,
                            },
                        )
                        .unwrap();
                }
                Cause::OtherMotion => unreachable!(),
            }
            assert!(field.actors[&owner].pending_release().is_none());
            for _ in 0..14 {
                field.step(&[]);
            }
            assert_eq!(
                field.actors[&target].hp,
                if released { 468 } else { 500 },
                "{cause:?}"
            );
        }
    }
}

#[test]
fn channel_obeys_its_own_protection_on_contact_and_subsequent_ticks() {
    let mut field = practice_field();
    let owner = field
        .spawn(Team::Blue, Point::new(320., 320.), target_dummy(500))
        .unwrap();
    let target = field
        .spawn(Team::Red, Point::new(380., 320.), target_dummy(500))
        .unwrap();
    let sk = Box::leak(Box::new(json!({"kind":"channeled_attack","duration":2,
        "uninterruptible_by":[], "channel_uninterruptible_by":["stun"]})));
    field.commit(vec![crate::vitals::Change::attack(
        owner,
        target,
        1,
        Attack {
            ability: Some(sk),
            ..Default::default()
        },
    )]);
    field.control(owner, Control::Stun, 20).unwrap();
    field.step(&[]);
    assert!(field.actors[&owner].card_state.cast.channel.is_some());
    assert!(field.actors[&target].has(Control::Stun));
    field.control(owner, Control::Freeze, 10).unwrap();
    assert!(field.actors[&owner].card_state.cast.channel.is_none());
    assert!(!field.actors[&target].has(Control::Stun));
}

#[test]
fn protected_sweep_continues_after_knockback_without_attacking_along_the_push() {
    let mut field = practice_field();
    let pos = Point::new(320., 320.);
    let mut unit = target_dummy(500);
    unit.speed = 60.;
    let owner = field.spawn(Team::Blue, pos, unit).unwrap();
    let target = field
        .spawn(Team::Red, pos + Point::new(110., 0.), target_dummy(500))
        .unwrap();
    let bystander = field
        .spawn(Team::Red, pos + Point::new(2., 38.), target_dummy(500))
        .unwrap();
    let spec = Box::leak(Box::new(
        json!({"kind":"dash_strike","length":120,"damage":40,"width":6,
        "dash_duration":1.0,"cast_duration":1.0,"uninterruptible_by":[],
        "traversal_uninterruptible_by":["stun","knockback"]}),
    ));
    let mut ctx = field.context(owner);
    ctx.direction = Point::new(1., 0.);
    field.card_ability(ctx, spec, &mut vec![]);
    field.control(owner, Control::Stun, 50).unwrap();
    field.step(&[]);
    let here = field.actors[&owner].pos;
    assert!(here.x > pos.x);
    field
        .motion(
            owner,
            here - Point::new(0., 20.),
            Point::new(0., 1.),
            crate::Motion::Knockback {
                distance: 85.,
                ticks: 4,
                mass_cap: 1.,
            },
        )
        .unwrap();
    for _ in 0..35 {
        field.step(&[]);
    }
    assert_eq!(field.actors[&bystander].hp, 500);
    assert_eq!(field.actors[&target].hp, 460);
    assert!(field.actors[&owner].card_state.mobility.sweep.is_none());
}
