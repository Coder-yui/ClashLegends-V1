//! Card-specific branches. Generic placement, resistance and contact are tested separately.
use super::*;
use crate::{vitals::Change, Control, Layer, Role};

const CENTER: Point = Point { x: 300., y: 820. };

fn ready(key: &'static str) -> (ClassicMatch, Id) {
    let mut g = game(key, 0);
    for actor in g.battle.actors.values_mut() {
        actor.def.action = crate::Action::Idle;
    }
    play(&mut g, key, CENTER).unwrap();
    let id = g.players[0].active[0].unwrap().caster;
    let tick = g.battle.actors[&id].ready_tick;
    assert!(cast(&mut g).is_err());
    while g.tick() < tick {
        g.step(&[]);
    }
    (g, id)
}

fn wait(g: &mut ClassicMatch, end: u64) {
    while g.tick() < end {
        g.step(&[]);
    }
}

fn victim(b: &mut Battle, origin: Point, x: f64, y: f64, layer: Layer, role: Role) -> Id {
    let mut def = target_dummy(2500);
    def.radius = 10.;
    def.layer = layer;
    def.role = role;
    b.spawn(Team::Red, origin + Point::new(x, y), def).unwrap()
}

#[test]
fn effigy_becomes_a_mobile_drain_once_without_redeploying_or_refilling() {
    let (mut g, id) = ready("scarecrow");
    let before = &g.battle.actors[&id];
    assert_eq!(
        (
            before.def.role,
            before.def.lifecycle.footprint,
            before.ready_tick - before.deploy_start
        ),
        (Role::Building, 3, 40)
    );
    let t = victim(&mut g.battle, CENTER, 120., 0., Layer::Ground, Role::Troop);
    g.battle.commit(vec![Change::new(0, id, -250)]);
    g.step(&[]);
    let a = &g.battle.actors[&id];
    assert_eq!(a.drain.targets, [t]);
    let hp = a.hp;
    let gold = g.players[0].gold;
    cast(&mut g).unwrap();
    let at = g.tick();
    let a = &g.battle.actors[&id];
    assert_eq!(g.players[0].gold, gold - 1);
    assert_eq!(
        (
            a.def.key,
            a.def.role,
            a.def.speed,
            a.def.lifecycle.decay_ticks,
            a.hp
        ),
        ("fiddlesticks", Role::Troop, 44., 0, hp)
    );
    assert!(a.drain.targets.is_empty());
    assert_eq!(a.card_state.forms.transition.unwrap().end(), at + 6);
    assert!(cast(&mut g).is_err());
    wait(&mut g, at + 5);
    assert_eq!(g.battle.actors[&id].hp, hp);
    g.step(&[]);
    assert_eq!(g.battle.actors[&id].drain.targets, [t]);
    g.battle.commit(vec![Change::new(0, t, -9999)]);
    let hp = g.battle.actors[&id].hp;
    wait(&mut g, at + 35);
    let mobile = &g.battle.actors[&id];
    assert_eq!(mobile.hp, hp);
    assert_ne!(mobile.pos, CENTER);
    assert!(mobile.activity.walking());
}

#[test]
fn workbench_cannot_turn_a_fiddlesticks_back_into_a_building() {
    let mut w = workbench::Workbench::new();
    let id = w
        .deploy(
            "scarecrow",
            Some("scarecrow.dread-effigy"),
            Team::Blue,
            CENTER,
        )
        .unwrap()
        .unwrap();
    for _ in 0..45 {
        w.step();
    }
    w.cast(id).unwrap();
    for _ in 0..10 {
        w.step();
    }
    assert!(w.cast(id).is_err());
    assert_eq!(w.equipped(id), None);
    assert_eq!(w.game().battle.actors[&id].def.key, "fiddlesticks");
}

#[test]
fn aftershock_covers_both_layers_and_only_stasis_or_death_cancels_expiry() {
    for control in [
        None,
        Some(Control::Stun),
        Some(Control::Freeze),
        Some(Control::Stasis),
    ] {
        let (mut g, id) = ready("target_dummy");
        let pos = g.battle.actors[&id].pos;
        let b = &mut g.battle;
        // Radius 120 reaches the near edge of a radius-10 victim at distance 130.
        let ground = victim(b, pos, 130., 0., Layer::Ground, Role::Troop);
        let air = victim(b, pos, 0., -130., Layer::Air, Role::Troop);
        let tower = victim(b, pos, 0., 125., Layer::Ground, Role::LaneTower);
        let outside = victim(b, pos, -130.1, 0., Layer::Ground, Role::Troop);
        let blocked = victim(b, pos, 65., 0., Layer::Ground, Role::Troop);
        b.actors.get_mut(&blocked).unwrap().effect_shield_until = b.tick + 80;
        // A numeric shield absorbs the damage but still receives the visual.
        let shielded = victim(b, pos, 0., 65., Layer::Ground, Role::Troop);
        b.actors
            .get_mut(&shielded)
            .unwrap()
            .shields
            .add(80, b.tick + 80);
        let ally = b
            .spawn(Team::Blue, pos + Point::new(-65., 0.), target_dummy(2500))
            .unwrap();
        let gold = g.players[0].gold;
        cast(&mut g).unwrap();
        assert_eq!(g.players[0].gold, gold - 2);
        let start = g.tick();
        let before = g.battle.actors[&id].hp;
        g.battle
            .actors
            .get_mut(&id)
            .unwrap()
            .shields
            .add(15, start + 80);
        g.battle.commit(vec![Change::delivered(ground, id, -100)]);
        assert_eq!(g.battle.actors[&id].hp, before - 25);
        assert_eq!(g.battle.actors[&id].shields.total(), 0);
        wait(&mut g, start + 40);
        assert_eq!(g.battle.actors[&id].hp, before - 125);
        if let Some(kind) = control {
            g.battle.control(id, kind, 18).unwrap();
        }
        wait(&mut g, start + 49);
        assert_eq!(g.battle.actors[&ground].hp, 2500);
        g.step(&[]);
        let expected = if control == Some(Control::Stasis) {
            2500
        } else {
            2420
        };
        for target in [ground, air, tower] {
            assert_eq!(
                g.battle.actors[&target].hp, expected,
                "{control:?} {target}"
            );
        }
        assert_eq!(g.battle.actors[&outside].hp, 2500);
        assert_eq!(g.battle.actors[&blocked].hp, 2500);
        assert_eq!(g.battle.actors[&shielded].hp, 2500);
        assert_eq!(
            g.battle.actors[&shielded].shields.total(),
            if control == Some(Control::Stasis) {
                80
            } else {
                0
            }
        );
        assert_eq!(g.battle.actors[&ally].hp, 2500);
        wait(&mut g, start + 70);
        assert_eq!(g.battle.actors[&ground].hp, expected);
        let phases: Vec<_> = g
            .drain_events()
            .filter_map(|e| match e.fact {
                Fact::ActionPhase {
                    source,
                    phase,
                    target,
                    ..
                } if source.owner == id && phase.starts_with("aftershock:") => {
                    Some((e.tick - start, phase, target))
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            phases,
            if control == Some(Control::Stasis) {
                vec![]
            } else {
                vec![
                    (50, "aftershock:explode", None),
                    (50, "aftershock:hit", Some(ground)),
                    (50, "aftershock:hit", Some(air)),
                    (50, "aftershock:hit", Some(tower)),
                    (50, "aftershock:hit", Some(shielded)),
                ]
            }
        );
    }
    let (mut g, id) = ready("target_dummy");
    let pos = g.battle.actors[&id].pos;
    let t = victim(&mut g.battle, pos, 80., 0., Layer::Ground, Role::Troop);
    cast(&mut g).unwrap();
    let at = g.tick();
    wait(&mut g, at + 49);
    g.battle.commit(vec![Change::new(0, id, -9999)]);
    wait(&mut g, at + 55);
    assert_eq!(g.battle.actors[&t].hp, 2500);
    assert!(!g.drain_events().any(|e| matches!(
        e.fact,
        Fact::ActionPhase {
            phase: "aftershock:explode" | "aftershock:hit",
            ..
        }
    )));
}

#[test]
fn aftershock_obeys_the_configured_radius_duration_damage_and_layer() {
    let mut s = roster::rules()["target_dummy"]["active_skills"][0].clone();
    s["ground_only"] = true.into();
    s["radius"] = 80.into();
    s["duration"] = 0.5.into();
    s["damage"] = 91.into();
    let mut d = units::unit("target_dummy");
    d.skill = Some(abilities::carried(Box::leak(Box::new(s))));
    let mut b = practice_field();
    let id = b.spawn(Team::Blue, CENTER, d).unwrap();
    let edge = victim(&mut b, CENTER, 90., 0., Layer::Ground, Role::Troop);
    let air = victim(&mut b, CENTER, 0., -70., Layer::Air, Role::Troop);
    let out = victim(&mut b, CENTER, -90.01, 0., Layer::Ground, Role::Troop);
    b.step(&[(
        Team::Blue,
        crate::Cast {
            caster: id,
            aim: Aim::Instant,
        },
    )]);
    for _ in 0..9 {
        b.step(&[]);
    }
    assert_eq!(b.actors[&edge].hp, 2500);
    b.step(&[]);
    assert_eq!(b.actors[&edge].hp, 2409);
    assert_eq!(b.actors[&air].hp, 2500);
    assert_eq!(b.actors[&out].hp, 2500);
}

fn births(g: &mut ClassicMatch, id: Id) -> Vec<(u64, Id)> {
    g.drain_events()
        .filter_map(|e| match e.fact {
            Fact::Summoned { source, child } if source == id => Some((e.tick, child)),
            _ => None,
        })
        .collect()
}

#[test]
fn producers_use_ready_as_first_wave_and_do_not_pay_a_periodic_wave_on_death() {
    for (key, child, first, period, count, delay, cycles, death) in [
        ("tombstone", "imp", 20, 100, 2, 0, 4, 2),
        ("void_gate", "void_spawn_single", 34, 120, 1, 20, 10, 0),
    ] {
        let (mut g, id) = ready(key);
        g.laboratory = true;
        let start = g.tick();
        let owner = &g.battle.actors[&id];
        let origin = owner.pos;
        assert_eq!(owner.def.lifecycle.footprint, 3);
        assert_eq!(start - owner.deploy_start, first);
        for cycle in 0..cycles {
            let due = start + cycle * period;
            wait(&mut g, due);
            let group = births(&mut g, id);
            assert_eq!(group.len(), count, "{key} cycle {cycle}");
            for (when, kid) in group {
                let a = &g.battle.actors[&kid];
                assert_eq!(
                    (a.def.key, a.team, when, a.ready_tick),
                    (child, Team::Blue, due, due + delay)
                );
                assert!(a.def.skill.is_none() && a.card_state.equipped_skill.is_none());
                assert!(a.pos.x < CENTER.x);
                assert_eq!(
                    a.card_state.lifecycle.void_gate_origin,
                    (key == "void_gate").then_some(origin)
                );
                assert_eq!(g.battle.owners[&kid], g.battle.owners[&id]);
            }
        }
        let expiry = start + cycles * period - 1;
        wait(&mut g, expiry - 1);
        assert_eq!(g.battle.actors[&id].hp, 1);
        g.step(&[]);
        assert!(!g.battle.actors.contains_key(&id));
        wait(&mut g, expiry + 2);
        let last = births(&mut g, id);
        assert_eq!(last.len(), death);
        assert!(last
            .iter()
            .all(|(t, kid)| *t == expiry && g.battle.actors[kid].def.key == child));
    }
}

#[test]
fn an_overdue_producer_releases_one_wave_then_starts_a_full_interval() {
    for (key, period, count) in [("tombstone", 100, 2), ("void_gate", 120, 1)] {
        for c in [Control::Freeze, Control::Stun, Control::Stasis] {
            let (mut g, id) = ready(key);
            g.laboratory = true;
            assert_eq!(births(&mut g, id).len(), count);
            let start = g.tick();
            let health = g.battle.actors[&id].hp;
            g.battle.control(id, c, 300).unwrap();
            wait(&mut g, start + period * 2 + 1);
            assert!(births(&mut g, id).is_empty());
            assert_eq!(g.battle.actors[&id].hp == health, c == Control::Stasis);
            g.battle.remove_control(id, c, 0).unwrap();
            g.step(&[]);
            assert_eq!(births(&mut g, id).len(), count);
            let due = g.tick() + period;
            wait(&mut g, due - 1);
            assert!(births(&mut g, id).is_empty());
            g.step(&[]);
            assert_eq!(births(&mut g, id).len(), count);
        }
    }
}

#[test]
fn gather_adds_four_and_void_burst_replaces_the_gate_with_two_unskilled_beasts() {
    for (key, ready_count, extra, fee, child, delay) in [
        ("tombstone", 2, 4, 3, "imp", 0),
        ("void_gate", 1, 2, 6, "void_spawn_single", 20),
    ] {
        let (mut g, id) = ready(key);
        assert_eq!(g.players[0].gold, 10 - fee);
        assert_eq!(births(&mut g, id).len(), ready_count);
        let origin = g.battle.actors[&id].pos;
        let before = g.players[0].gold;
        cast(&mut g).unwrap();
        let at = g.tick();
        assert_eq!(g.players[0].gold, before - 1);
        let wave = births(&mut g, id);
        assert_eq!(wave.len(), extra);
        for (when, kid) in wave {
            let a = &g.battle.actors[&kid];
            assert_eq!((when, a.def.key, a.ready_tick), (at, child, at + delay));
            assert_eq!(
                a.card_state.lifecycle.void_gate_origin,
                (key == "void_gate").then_some(origin)
            );
            assert!(a.card_state.equipped_skill.is_none() && a.def.skill.is_none());
            assert_eq!(g.battle.owners[&kid], 0);
        }
        assert_eq!(g.battle.actors.contains_key(&id), key == "tombstone");
        assert!(cast(&mut g).is_err());
        if key == "tombstone" {
            let due = g.battle.actors[&id].ready_tick + 100;
            wait(&mut g, due);
            assert_eq!(births(&mut g, id).len(), 2);
            g.battle.control(id, Control::Freeze, 120).unwrap();
            wait(&mut g, due + 101);
            assert!(births(&mut g, id).is_empty());
            g.battle.commit(vec![Change::new(0, id, -9999)]);
            g.step(&[]);
            assert_eq!(births(&mut g, id).len(), 2);
        }
        let end = g.tick() + 125;
        wait(&mut g, end);
        assert!(births(&mut g, id).is_empty());
    }
}

#[test]
fn faith_changes_speed_mid_windup_and_pauses_decay_for_exactly_eight_seconds() {
    let (mut g, id) = ready("soul_tentacle");
    g.laboratory = true;
    let ground = victim(&mut g.battle, CENTER, 150., 0., Layer::Ground, Role::Troop);
    let air = victim(&mut g.battle, CENTER, 80., 0., Layer::Air, Role::Troop);
    let far = victim(
        &mut g.battle,
        CENTER,
        370.,
        0.,
        Layer::Ground,
        Role::Building,
    );
    let side = victim(
        &mut g.battle,
        CENTER,
        270.,
        50.01,
        Layer::Ground,
        Role::Troop,
    );
    let edge = victim(&mut g.battle, CENTER, 240., 50., Layer::Ground, Role::Troop);
    g.step(&[]);
    let attack = g.battle.actors[&id].attack.unwrap();
    assert_eq!(attack.release - attack.start, 10);
    wait(&mut g, attack.start + 2);
    let before = g.battle.actors[&id].hp;
    let gold = g.players[0].gold;
    cast(&mut g).unwrap();
    let t = g.tick();
    assert_eq!(g.players[0].gold, gold - 3);
    let a = &g.battle.actors[&id];
    assert_eq!(a.hp, before);
    assert_eq!(a.untargetable_until(), t + 160);
    let faster = a.attack.unwrap();
    assert_eq!(faster.start, attack.start);
    assert!(faster.release < attack.release);
    wait(&mut g, faster.release);
    for hit in [ground, far, edge] {
        assert_eq!(g.battle.actors[&hit].hp, 2320);
    }
    for miss in [air, side] {
        assert_eq!(g.battle.actors[&miss].hp, 2500);
    }
    wait(&mut g, t + 159);
    assert_eq!(g.battle.actors[&id].hp, before);
    let hits: Vec<_> = g
        .drain_events()
        .filter_map(|e| {
            matches!(e.fact,Fact::AttackReleased{source,..} if source==id).then_some(e.tick)
        })
        .collect();
    assert_eq!(hits.len(), 5);
    assert!(hits.windows(2).all(|w| (35..=36).contains(&(w[1] - w[0]))));
    g.step(&[]);
    assert_eq!(g.battle.actors[&id].hp, before - 2);
    assert!(g.battle.actors[&id].untargetable_until() <= g.tick());
    let expiry = g.battle.actors[&id].ready_tick + 659;
    wait(&mut g, expiry - 1);
    assert_eq!(g.battle.actors[&id].hp, 2);
    g.step(&[]);
    assert!(!g.battle.actors.contains_key(&id));
}

#[test]
fn plants_enlarge_once_keep_footprint_and_decay_at_the_current_maximum() {
    for (key, hp, period, bonus) in [
        ("thorn_spitter", 800, 500, 400),
        ("vine_lasher", 720, 480, 360),
    ] {
        let (mut g, id) = ready(key);
        let first = g.battle.actors[&id].ready_tick;
        wait(&mut g, first + 9);
        let before = g.battle.actors[&id].hp;
        assert_eq!(g.players[0].active[0].unwrap().uses, 2);
        cast(&mut g).unwrap();
        let start = g.tick();
        let a = &g.battle.actors[&id];
        assert_eq!(a.next_skill, start + 280);
        assert_eq!(
            (a.def.hp, a.def.radius, a.def.lifecycle.footprint),
            (hp + bonus, 30., 2)
        );
        assert_eq!(a.hp, before + bonus - 2);
        assert!(cast(&mut g).is_err());
        wait(&mut g, start + 119);
        let remaining = hp + bonus - (hp * 10 + (hp + bonus) * 120 + period / 2) / period;
        assert_eq!(g.battle.actors[&id].hp, remaining);
        g.step(&[]);
        let a = &g.battle.actors[&id];
        assert_eq!(
            (a.def.hp, a.def.radius, a.def.lifecycle.footprint),
            (hp, 24., 2)
        );
        assert!((hp - 2..hp).contains(&a.hp));
        wait(&mut g, start + 279);
        cast(&mut g).unwrap();
        assert_eq!(g.battle.actors[&id].def.hp, hp + bonus);
        assert!(cast(&mut g).is_err());
        // The lab waives cooldowns. Refreshing an active buff must not heal again.
        let mut w = workbench::Workbench::new();
        let skill = roster::rules()[key]["active_skills"][0]["id"].as_str();
        let plant = w.deploy(key, skill, Team::Blue, CENTER).unwrap().unwrap();
        for _ in 0..30 {
            w.step();
        }
        w.cast(plant).unwrap();
        for _ in 0..61 {
            w.step();
        }
        let injured = w.game().battle.actors[&plant].hp;
        w.cast(plant).unwrap();
        let a = &w.game().battle.actors[&plant];
        assert_eq!((a.hp, a.def.hp, a.def.radius), (injured, hp + bonus, 30.));
        for _ in 0..65 {
            w.step();
        }
        assert_eq!(w.game().battle.actors[&plant].def.hp, hp + bonus);
    }
}

#[test]
fn thorns_fix_damage_at_launch_and_vines_refresh_only_on_a_connected_hit() {
    let (mut g, id) = ready("thorn_spitter");
    let pos = g.battle.actors[&id].pos;
    let target = victim(&mut g.battle, pos, 230., 0., Layer::Air, Role::Troop);
    g.step(&[]);
    let first = g.battle.actors[&id].attack.unwrap();
    assert_eq!(first.release - first.start, 5);
    wait(&mut g, first.release + 6);
    assert_eq!(g.battle.actors[&target].hp, 2500);
    cast(&mut g).unwrap();
    let start = g.tick();
    wait(&mut g, first.release + 15);
    assert_eq!(g.battle.actors[&target].hp, 2400);
    wait(&mut g, start + 119);
    assert_eq!(g.battle.actors[&target].hp, 1800);
    // An empowered bolt still in flight on expiry retains 150 damage.
    wait(&mut g, start + 136);
    assert_eq!(g.battle.actors[&target].hp, 1650);
    let (mut g, id) = ready("vine_lasher");
    let pos = g.battle.actors[&id].pos;
    let air = victim(&mut g.battle, pos, 65., 0., Layer::Air, Role::Troop);
    let ground = victim(&mut g.battle, pos, 110., 0., Layer::Ground, Role::Troop);
    g.step(&[]);
    let first = g.battle.actors[&id].attack.unwrap();
    assert_eq!(first.release - first.start, 4);
    g.battle.apply_blind(id, 1);
    wait(&mut g, first.release);
    assert_eq!(g.battle.actors[&ground].effective_slows(), (1000, 1000));
    assert_eq!(g.battle.actors[&ground].hp, 2500);
    cast(&mut g).unwrap();
    let start = g.tick();
    wait(&mut g, start + 50);
    assert_eq!(g.battle.actors[&air].hp, 2500);
    assert_eq!(g.battle.actors[&ground].hp, 2200);
    assert_eq!(g.battle.actors[&ground].effective_slows(), (700, 1000));
    let last = g
        .drain_events()
        .filter_map(|e| {
            matches!(e.fact,Fact::AttackReleased{source,..} if source==id).then_some(e.tick)
        })
        .last()
        .unwrap();
    g.battle.commit(vec![Change::new(0, id, -9999)]);
    wait(&mut g, last + 39);
    assert_eq!(g.battle.actors[&ground].effective_slows(), (700, 1000));
    g.step(&[]);
    assert_eq!(g.battle.actors[&ground].effective_slows(), (1000, 1000));
}

#[test]
fn sacrifice_empowerment_and_wild_growth_have_independent_one_time_grants() {
    let wild = &roster::rules()["lulu"]["active_skills"][0];
    for key in ["void_spawn", "void_spawn_single"] {
        for wild_first in [true, false] {
            let mut b = practice_field();
            let mut def = units::unit(key);
            def.skill = Some(abilities::carried(
                &roster::rules()[key]["active_skills"][0],
            ));
            let id = b.spawn(Team::Blue, CENTER, def).unwrap();
            let lulu = b
                .spawn(
                    Team::Blue,
                    CENTER + Point::new(-95., 0.),
                    units::unit("lulu"),
                )
                .unwrap();
            b.actors
                .get_mut(&lulu)
                .unwrap()
                .apply_permanent_growth(wild);
            b.actors.get_mut(&id).unwrap().hp -= 20;
            if wild_first {
                assert!(b.grow_ally(lulu, wild, &mut vec![]));
            }
            b.step(&[(
                Team::Blue,
                crate::Cast {
                    caster: id,
                    aim: Aim::Instant,
                },
            )]);
            assert_eq!(
                b.actors[&id]
                    .card_state
                    .forms
                    .void_empowerment
                    .map(|(tick, _)| tick),
                Some(1)
            );
            if !wild_first {
                assert!(b.grow_ally(lulu, wild, &mut vec![]));
            }
            let a = &b.actors[&id];
            assert_eq!((a.def.hp, a.hp, a.def.radius), (259, 239, 24.375));
            let buff = a.empowerment.unwrap();
            assert_eq!((buff.damage, buff.movement), (1500, 1200));
            assert!(!b.actors.get_mut(&id).unwrap().apply_permanent_growth(wild));
            b.step(&[(
                Team::Blue,
                crate::Cast {
                    caster: id,
                    aim: Aim::Instant,
                },
            )]);
            let a = &b.actors[&id];
            assert_eq!((a.def.hp, a.hp, a.def.radius), (259, 239, 24.375));
            assert_eq!(
                a.card_state.forms.void_empowerment.map(|(tick, _)| tick),
                Some(1)
            );
        }
    }
}

#[test]
fn void_jump_locks_the_building_and_resolves_at_its_near_edge_sixteen_ticks_later() {
    for key in ["void_spawn", "void_spawn_single"] {
        for invalid in ["none", "stasis", "dead", "shield", "killed_before_jump"] {
            let mut b = practice_field();
            let id = b.spawn(Team::Blue, CENTER, units::unit(key)).unwrap();
            let bridge = victim(&mut b, CENTER, 0., -44., Layer::Ground, Role::Troop);
            let building = victim(&mut b, CENTER, 57., 0., Layer::Ground, Role::Building);
            let other = victim(&mut b, CENTER, 58., 32., Layer::Ground, Role::Building);
            if invalid == "killed_before_jump" {
                b.commit(vec![Change::new(0, id, -1000)]);
            } else {
                b.apply_blind(id, 1);
            }
            b.step(&[]);
            assert!(!b.actors.contains_key(&id));
            if invalid == "killed_before_jump" {
                assert!(!b.effect_paths.iter().any(|p| p.kind == "sacrifice"));
            } else {
                let flight = b
                    .effect_paths
                    .iter()
                    .find(|p| p.kind == "sacrifice")
                    .unwrap();
                assert_eq!(
                    (flight.target, flight.start, flight.impact),
                    (Some(building), 1, 17)
                );
                assert_eq!(flight.path, [CENTER, CENTER + Point::new(47., 0.)]);
            }
            match invalid {
                "stasis" => b.control(building, Control::Stasis, 30).unwrap(),
                "dead" => b.commit(vec![Change::new(0, building, -9999)]),
                "shield" => b.actors.get_mut(&building).unwrap().effect_shield_until = 75,
                _ => {}
            }
            for _ in 0..15 {
                b.step(&[]);
            }
            if invalid != "dead" {
                assert_eq!(b.actors[&building].hp, 2500);
            }
            b.step(&[]);
            if invalid != "dead" {
                assert_eq!(
                    b.actors[&building].hp,
                    if invalid == "none" { 2260 } else { 2500 }
                );
            }
            if invalid == "shield" {
                assert_eq!(b.actors[&building].effect_shield_until, 0);
            }
            for retained in [bridge, other] {
                assert_eq!(b.actors[&retained].hp, 2500);
            }
            let impacts: Vec<_> = b
                .drain_events()
                .filter_map(|e| match e.fact {
                    Fact::ActionPhase {
                        source,
                        phase: "sacrifice:impact",
                        target,
                        position,
                    } => Some((source.owner, target, position)),
                    _ => None,
                })
                .collect();
            if invalid == "killed_before_jump" {
                assert!(impacts.is_empty());
            } else {
                assert_eq!(
                    impacts,
                    [(
                        id,
                        (invalid == "none").then_some(building),
                        CENTER + Point::new(47., 0.)
                    )]
                );
            }
        }
    }
}

#[test]
fn void_empowerment_passes_to_the_second_member_but_cannot_upgrade_the_first_jump() {
    let mut g = game("void_spawn", 0);
    for tower in g.battle.actors.values_mut() {
        tower.def.action = crate::Action::Idle;
    }
    play(&mut g, "void_spawn", CENTER).unwrap();
    let first = g.players[0].active[0].unwrap().caster;
    let second = g.players[0].groups[0][1];
    let left = g.battle.actors[&first].pos;
    assert_eq!(g.battle.actors[&second].pos - left, Point::new(48., 0.));
    let target = victim(&mut g.battle, left, -54., 0., Layer::Ground, Role::Building);
    let ready = g.battle.actors[&first].ready_tick;
    wait(&mut g, ready);
    assert!(!g.battle.actors.contains_key(&first));
    assert_eq!(g.players[0].active[0].unwrap().caster, second);
    g.battle.commit(vec![Change::new(0, second, -115)]);
    cast(&mut g).unwrap();
    let a = &g.battle.actors[&second];
    assert_eq!((a.def.hp, a.hp, a.def.radius), (199, 84, 18.75));
    assert!(!g.battle.actors.contains_key(&first));
    wait(&mut g, ready + 16);
    assert_eq!(g.battle.actors[&target].hp, 2260);
    assert!(!g.battle.actors.contains_key(&second));
    wait(&mut g, ready + 32);
    assert_eq!(g.battle.actors[&target].hp, 1900);
    assert!(g.players[0].active[0].is_none());
}

#[test]
fn drain_anchors_the_effigy_and_keeps_the_mobile_heading_through_recovery() {
    for key in ["scarecrow", "fiddlesticks"] {
        let mut b = practice_field();
        let id = b.spawn(Team::Blue, CENTER, units::unit(key)).unwrap();
        let ground = victim(&mut b, CENTER, 80., 0., Layer::Ground, Role::Troop);
        let air = victim(&mut b, CENTER, 0., -120., Layer::Air, Role::Troop);
        let house = victim(&mut b, CENTER, 0., 121., Layer::Ground, Role::Building);
        b.actors.get_mut(&id).unwrap().hp = 600;
        b.actors.get_mut(&air).unwrap().shields.add(30, 60);
        let fixed = key == "scarecrow";
        let expected = if fixed {
            Point::new(0., -1.)
        } else {
            Point::new(1., 0.)
        };
        for t in 1..=55 {
            if t == 9 {
                b.actors.get_mut(&ground).unwrap().pos = CENTER + Point::new(-80., 0.);
            }
            b.step(&[]);
            let a = &b.actors[&id];
            assert_eq!(a.facing, expected, "{key} at {t}");
            if t == 40 {
                assert_eq!(b.actors[&ground].hp, 2380);
                assert_eq!(b.actors[&air].hp, 2410);
                assert_eq!(b.actors[&house].hp, 2380);
                assert_eq!(a.hp, 600 + 105 - if fixed { 48 } else { 0 });
            }
            if t > 40 {
                assert_eq!(a.activity, crate::Activity::Recover);
            }
        }
        b.step(&[]);
        assert_eq!(
            b.actors[&id].facing,
            if fixed { expected } else { Point::new(-1., 0.) }
        );
        assert_eq!(b.actors[&id].activity, crate::Activity::Channeling);
    }
}

#[test]
fn mist_walker_attacks_ground_only_every_fourteen_steps_with_no_spawn_lock() {
    let mut b = practice_field();
    let id = b.spawn(Team::Blue, CENTER, units::unit("imp")).unwrap();
    let ground = victim(&mut b, CENTER, 56., 0., Layer::Ground, Role::Troop);
    let air = victim(&mut b, CENTER, 30., 0., Layer::Air, Role::Troop);
    let a = &b.actors[&id];
    assert_eq!(
        (a.hp, a.def.speed, a.def.radius, a.def.range),
        (55, 68., 14., 32.)
    );
    for _ in 0..32 {
        b.step(&[]);
    }
    let releases: Vec<_> = b
        .drain_events()
        .filter_map(|e| {
            matches!(e.fact,Fact::AttackReleased{source,target,..} if source==id && target==ground)
                .then_some(e.tick)
        })
        .collect();
    assert_eq!(releases, [4, 18, 32]);
    assert_eq!((b.actors[&ground].hp, b.actors[&air].hp), (2335, 2500));
}

#[test]
fn same_step_growth_is_visible_to_the_detached_leap_for_both_seats() {
    let mut b = practice_field();
    let mut def = units::unit("void_spawn_single");
    def.skill = Some(abilities::carried(
        &roster::rules()["void_spawn_single"]["active_skills"][0],
    ));
    let id = b.spawn(Team::Blue, CENTER, def).unwrap();
    let target = victim(&mut b, CENTER, 60., 0., Layer::Ground, Role::Building);
    b.step(&[(
        Team::Blue,
        crate::Cast {
            caster: id,
            aim: Aim::Instant,
        },
    )]);
    for team in [Team::Blue, Team::Red] {
        let frame = b.snapshot_for(team);
        assert!(frame.units.iter().all(|u| u.id != id));
        let path = frame
            .effect_paths
            .iter()
            .find(|p| p.kind == "sacrifice")
            .unwrap();
        assert_eq!(path.owner, id);
        assert_eq!(path.source_kind, Some("void_spawn_single"));
        let pose = path.pose.as_ref().unwrap();
        assert_eq!(
            (pose.radius, pose.facing, pose.cast_end),
            (18.75, Point::new(1., 0.), path.impact)
        );
    }
    for _ in 0..16 {
        b.step(&[]);
    }
    assert_eq!(b.actors[&target].hp, 2140);
}
