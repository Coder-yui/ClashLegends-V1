use super::*;
use crate::{Activity, Cast};

const START: Point = Point { x: 380., y: 600. };

#[test]
fn kayn_both_slashes_ignore_air_and_slayer_heals_once_per_connected_phase() {
    for kind in ["kayn", "kayn_assassin", "kayn_slayer"] {
        for (ground, shield, interrupt, contacts) in [
            (0, false, false, 0),
            (1, true, false, 1),
            (2, false, false, 2),
            (2, false, true, 1),
        ] {
            let mut field = practice_field();
            let mut def = units::unit(kind);
            def.action = crate::Action::Idle;
            let caster = field.spawn(Team::Blue, START, def).unwrap();
            field.actors.get_mut(&caster).unwrap().hp -= 200;
            let before = field.actors[&caster].hp;
            let mut flying = target_dummy(1000);
            flying.layer = crate::Layer::Air;
            let air = field
                .spawn(Team::Red, START + Point::new(100., 0.), flying)
                .unwrap();
            let mut targets = vec![];
            for x in [75., 130.].into_iter().take(ground) {
                let id = field
                    .spawn(Team::Red, START + Point::new(x, 0.), target_dummy(1000))
                    .unwrap();
                if shield {
                    field.actors.get_mut(&id).unwrap().effect_shield_until = 100;
                }
                targets.push(id);
            }
            let mut ctx = field.context(caster);
            ctx.direction = Point::new(1., 0.);
            field.card_ability(ctx, &roster::rules()[kind]["active_skills"][0], &mut vec![]);
            let spin = if kind == "kayn_assassin" { 13 } else { 15 };
            assert_eq!(field.actors[&caster].card_state.cast.impact_tick, spin);
            for step in 0..20 {
                if interrupt && step == 10 {
                    field.control(caster, Control::Stasis, 20).unwrap();
                }
                field.step(&[]);
            }
            assert_eq!(field.actors[&air].hp, 1000, "{kind} air");
            if !interrupt {
                assert_eq!(field.actors[&caster].card_state.cast.impact_tick, spin);
            }
            let slayer = kind == "kayn_slayer";
            for id in targets {
                let damage = if slayer { 120 } else { 90 };
                assert_eq!(
                    field.actors[&id].hp,
                    1000 - damage * contacts,
                    "{kind} ground {id}"
                );
            }
            let heal = if slayer { 50 * contacts } else { 0 };
            assert_eq!(
                field.actors[&caster].hp,
                before + heal,
                "{kind} {contacts} contacts"
            );
        }
    }
}

#[test]
fn stasis_on_a_building_already_occupied_by_kayn_restores_clearance() {
    let mut field = practice_field();
    let id = field.spawn(Team::Blue, START, units::unit("kayn")).unwrap();
    let site = START + Point::new(60., 0.);
    let ward = field
        .spawn(Team::Blue, site, units::unit("gold_ward"))
        .unwrap();
    field.actors.get_mut(&id).unwrap().field_shift = Point::new(50., 0.);
    field.step(&[]);
    assert!((field.actors[&id].pos.x - site.x + 10.).abs() < 1e-6);
    field.control(ward, Control::Stasis, 20).unwrap();
    field.step(&[]);
    let a = &field.actors[&id];
    assert_eq!(field.actors[&ward].pos, site);
    assert!(a.pos.x <= site.x - a.def.radius - field.actors[&ward].def.radius - 1.5);
    assert!(!a.card_state.mobility.in_terrain);
}

#[test]
fn kayn_forms_cross_terrain_and_buildings_but_stop_at_same_layer_stasis() {
    for kind in ["kayn", "kayn_assassin", "kayn_slayer"] {
        for (role, layer, stasis_at) in [
            (Role::Building, crate::Layer::Ground, None),
            (Role::Building, crate::Layer::Ground, Some(0)),
            (Role::Troop, crate::Layer::Air, Some(0)),
            (Role::Troop, crate::Layer::Ground, Some(0)),
            (Role::Troop, crate::Layer::Ground, Some(2)),
        ] {
            let mut field = practice_field();
            let dir = Point::new(1., 0.);
            let caster = field.spawn(Team::Blue, START, units::unit(kind)).unwrap();
            let site = START + dir * 75.;
            let mut obstacle = target_dummy(500);
            obstacle.role = role;
            obstacle.layer = layer;
            let gap = obstacle.radius
                + field.actors[&caster].def.radius
                + if role.structure() { 1.5 } else { 0. };
            let id = field.spawn(Team::Blue, site, obstacle).unwrap();
            let end = START + dir * 120.;
            let blocked = stasis_at.is_some() && layer == crate::Layer::Ground;
            let mut ctx = field.context(caster);
            ctx.direction = dir;
            for step in 0..14 {
                if stasis_at == Some(step) {
                    field.control(id, Control::Stasis, 50).unwrap();
                    assert!(!field.actors[&caster].card_state.mobility.in_terrain);
                }
                let blocks = crate::movement::blockers(&field.actors);
                let q = crate::movement::query(&field.map, &blocks, &field.actors[&caster]);
                let solid = blocked && stasis_at.is_some_and(|when| step >= when);
                assert_eq!(q.clear(START, end), !solid, "{kind} {role:?} {step}");
                if step == 0 {
                    field.card_ability(
                        ctx,
                        &roster::rules()[kind]["active_skills"][0],
                        &mut Vec::new(),
                    );
                }
                field.step(&[]);
                if solid {
                    assert!(field.actors[&caster].pos.x <= site.x - gap + 1e-6);
                    assert!(!field.actors[&caster].card_state.mobility.in_terrain);
                }
            }
            let expected = if blocked { site.x - gap } else { end.x };
            let a = &field.actors[&caster];
            assert!(a.flight.is_none());
            assert!(
                (a.pos.x - expected).abs() < 1e-5,
                "{kind} {role:?} {:?} vs {expected}",
                a.pos
            );
            if blocked {
                field.remove_control(id, Control::Stasis, 0).unwrap();
                let blocks = crate::movement::blockers(&field.actors);
                assert!(
                    crate::movement::query(&field.map, &blocks, &field.actors[&caster])
                        .clear(START, end)
                );
            }
        }
    }
}

#[test]
fn mobile_attack_locks_stop_at_reach_and_resume_combat_without_a_walk_tick() {
    // Exercise real cast windows, including the transformation path. A skill
    // with a forced heading is a different movement owner.
    for (kind, skill) in [
        ("aatrox", "aatrox.world-ender"),
        ("garen", "garen.judgment"),
        ("gwen", "gwen.hallowed-mist"),
        ("malzahar", "malzahar.void-swarm"),
    ] {
        for extra in [0., 6.] {
            let mut field = practice_field();
            let mut def = units::unit(kind);
            let spec = roster::rules()[kind]["active_skills"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["id"] == skill)
                .unwrap();
            def.skill = Some(abilities::carried(spec));
            let mut dummy = target_dummy(100_000);
            if def.buildings_only {
                dummy.role = Role::Building;
            }
            let reach = def.radius + def.range + dummy.radius;
            let id = field.spawn(Team::Blue, START, def).unwrap();
            let target = field
                .spawn(Team::Red, START + Point::new(reach + extra, 0.), dummy)
                .unwrap();
            field.step(&[(
                Team::Blue,
                Cast {
                    caster: id,
                    aim: Aim::Instant,
                },
            )]);
            let end = field.actors[&id].skill_ready_tick();
            assert!(end > 2, "{kind} cast not started");
            assert_eq!(field.actors[&id].activity.walking(), extra > 0., "{kind}");
            while field.tick < end {
                let a = &field.actors[&id];
                assert!(a.attack.is_none(), "{kind} premature attack");
                let gap = (a.pos - field.actors[&target].pos).length() - reach;
                let before = a.pos;
                field.step(&[]);
                let a = &field.actors[&id];
                if gap <= crate::skills::RANGE_EPS {
                    assert!(!a.activity.walking(), "{kind} tick {}", field.tick);
                    assert_eq!(a.pos, before);
                    assert_eq!(a.contact.walked, 0.);
                }
            }
            let a = &field.actors[&id];
            assert_eq!(a.target, Some(target), "{kind}");
            assert_eq!(a.attack.map(|s| s.start), Some(end), "{kind}");
        }
    }
}

#[test]
fn contact_and_fields_cannot_start_a_gait_or_shorten_an_attack_interval() {
    let mut field = practice_field();
    let id = field.spawn(Team::Blue, START, UnitDef::melee()).unwrap();
    let pusher = field
        .spawn(Team::Blue, START - Point::new(24., 0.), target_dummy(3000))
        .unwrap();
    let enemy = field
        .spawn(Team::Red, START + Point::new(52., 0.), target_dummy(3000))
        .unwrap();
    field.step(&[]);
    let swing = field.actors[&id].attack.unwrap();
    field.actors.get_mut(&pusher).unwrap().field_shift = Point::new(6., 0.);
    field.step(&[]);
    let a = &field.actors[&id];
    assert!(a.pos.x > START.x);
    assert_eq!(a.contact.walked, 0.);
    assert_eq!(a.activity, Activity::Windup);
    assert_eq!(a.attack.unwrap().start, swing.start);
    while field.tick < swing.release {
        field.step(&[]);
    }
    let due = field.actors[&id].next_attack;
    field.actors.get_mut(&id).unwrap().field_shift = Point::new(0., -60.);
    field.step(&[]);
    let a = &field.actors[&id];
    assert!(a.pos.y < START.y);
    assert!(!a.activity.walking());
    assert_eq!(a.contact.walked, 0.);
    field.step(&[]);
    let a = &field.actors[&id];
    assert_eq!(a.target, Some(enemy));
    assert_eq!(a.activity, Activity::Chase);
    assert!(a.contact.walked > 0.);
    assert_eq!(a.next_attack, due);
    field.actors.get_mut(&enemy).unwrap().pos = a.pos + Point::new(48., 0.);
    field.step(&[]);
    let a = &field.actors[&id];
    assert_eq!(a.activity, Activity::WaitingToAttack);
    assert!(a.attack.is_none());
    assert_eq!(a.contact.walked, 0.);
    assert_eq!(a.next_attack, due);
}

#[test]
fn movement_inhibition_does_not_prevent_in_range_attacks() {
    for rooted in [true, false] {
        let mut field = practice_field();
        let mut def = UnitDef::melee();
        if !rooted {
            def.speed = 0.;
        }
        let id = field.spawn(Team::Blue, START, def).unwrap();
        let other = field
            .spawn(Team::Red, START + Point::new(130., 0.), target_dummy(1000))
            .unwrap();
        if rooted {
            field.step(&[]);
            assert_eq!(field.actors[&id].activity, Activity::Chase);
            field.control(id, Control::Root, 50).unwrap();
            assert!(!field.actors[&id].activity.walking());
        }
        let pos = field.actors[&id].pos;
        field.step(&[]);
        let a = &field.actors[&id];
        assert_eq!(a.pos, pos);
        assert!(!a.activity.walking() && a.attack.is_none());
        field.actors.get_mut(&other).unwrap().pos = pos + Point::new(48., 0.);
        field.step(&[]);
        let a = &field.actors[&id];
        assert_eq!(a.activity, Activity::Windup);
        assert_eq!(a.pos, pos);
    }
}

#[test]
fn pursuit_hysteresis_and_expired_windups_do_not_hide_a_reachable_enemy() {
    for missed_release in [false, true] {
        let mut field = practice_field();
        let def = UnitDef::melee();
        let dummy = target_dummy(5000);
        let reach = def.range + def.radius + dummy.radius;
        let id = field.spawn(Team::Blue, START, def).unwrap();
        let old = field
            .spawn(Team::Red, START + Point::new(reach, 0.), dummy.clone())
            .unwrap();
        if missed_release {
            field.step(&[]);
            let release = field.actors[&id].attack.unwrap().release;
            while field.tick + 1 < release {
                field.step(&[]);
            }
        } else {
            let a = field.actors.get_mut(&id).unwrap();
            a.activity = Activity::Chase;
            a.target = Some(old);
        }
        field.actors.get_mut(&old).unwrap().pos.x += if missed_release { 20.01 } else { 0.003 };
        let replacement = field
            .spawn(Team::Red, START + Point::new(0., reach), dummy)
            .unwrap();
        field.step(&[]);
        let a = &field.actors[&id];
        assert_eq!(a.target, Some(replacement));
        assert_eq!(a.pos, START);
        assert_eq!(a.attack.unwrap().released, missed_release);
        assert_eq!(field.actors[&old].hp, 5000);
        assert_eq!(field.actors[&replacement].hp < 5000, missed_release);
    }
}

#[test]
fn skill_driven_travel_keeps_the_cast_instead_of_chasing() {
    let mut field = practice_field();
    let mut def = units::unit("samira");
    def.skill = Some(abilities::carried(
        &roster::rules()["samira"]["active_skills"][0],
    ));
    let id = field.spawn(Team::Blue, START, def).unwrap();
    field.actors.get_mut(&id).unwrap().card_state.meter.value = 5.;
    field
        .spawn(Team::Red, START + Point::new(215., 0.), target_dummy(5000))
        .unwrap();
    field.step(&[(
        Team::Blue,
        Cast {
            caster: id,
            aim: Aim::Instant,
        },
    )]);
    let a = &field.actors[&id];
    assert!(a.card_state.cast.heading.is_some());
    assert_ne!(a.pos, START);
    assert_eq!(a.activity, Activity::Channeling);
    assert_eq!(a.contact.walked, 0.);
}

#[test]
fn world_ender_returns_to_an_in_range_target_on_the_first_ground_tick() {
    use workbench::Workbench;
    fn wait_for_hits(w: &mut Workbench, id: crate::Id, mut hits: usize) {
        for _ in 0..180 {
            w.step();
            if w.game().battle.actors[&id]
                .attack
                .is_some_and(|s| s.released && s.release == w.game().tick())
            {
                hits -= 1;
                if hits == 0 {
                    return;
                }
            }
        }
        panic!("missing {hits} expected strikes");
    }
    for dummy in ["training_unit_dummy", "training_dummy"] {
        for exit in ["cast", "transform", "expiry"] {
            let mut w = Workbench::new();
            let origin = Point::new(380., 820.);
            let target = w
                .deploy(dummy, None, Team::Red, origin + Point::new(80., 0.))
                .unwrap()
                .unwrap();
            let id = w
                .deploy("aatrox", Some("aatrox.world-ender"), Team::Blue, origin)
                .unwrap()
                .unwrap();
            wait_for_hits(&mut w, id, 1);
            w.cast(id).unwrap();
            wait_for_hits(&mut w, id, 3);
            match exit {
                "cast" => w.cast(id).unwrap(),
                "transform" => w.transform(id).unwrap(),
                _ => {
                    let due = w.game().battle.actors[&id]
                        .card_state
                        .forms
                        .timed_form
                        .due
                        .unwrap();
                    while w.game().tick() < due {
                        w.step();
                    }
                }
            }
            let state = &w.game().battle.actors[&id].card_state;
            let landing = state.forms.transition.unwrap().end();
            assert_eq!(landing, w.game().tick() + 15);
            if exit == "cast" {
                assert_eq!(state.cast.end, landing);
            }
            while w.game().tick() < landing {
                w.step();
                let a = &w.game().battle.actors[&id];
                assert_eq!(a.pos, origin);
                assert_eq!(a.contact.walked, 0.);
                if w.game().tick() < landing {
                    assert_eq!(a.activity, Activity::Transforming);
                    assert!(a.attack.is_none());
                } else {
                    assert_eq!(a.activity, Activity::Windup, "{exit} {dummy}");
                    assert_eq!(a.attack.unwrap().start, landing);
                    assert_eq!(a.target, Some(target));
                }
            }
        }
    }
}

#[test]
fn reveal_uses_the_same_inclusive_edge_as_attacks() {
    let kind = "jack_in_the_box";
    let mut field = practice_field();
    let def = units::unit(kind);
    let dummy = target_dummy(5000);
    let reach = def.range + def.radius + dummy.radius;
    let id = field.spawn(Team::Blue, START, def).unwrap();
    let foe = field
        .spawn(Team::Red, START + Point::new(reach + 0.001, 0.), dummy)
        .unwrap();
    field.step(&[]);
    let a = &field.actors[&id];
    assert!(!a.activity.walking() && a.attack.is_none());
    assert!(a.hidden_until > 0);
    field.actors.get_mut(&foe).unwrap().pos.x = START.x + reach + crate::skills::RANGE_EPS / 2.;
    field.step(&[]);
    let a = &field.actors[&id];
    assert!(a.hidden_until == 0);
    assert_eq!(a.attack.unwrap().start, field.tick);
    assert!(field.actors[&foe].has(Control::Stun));
}
