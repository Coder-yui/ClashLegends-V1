use super::*;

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
        assert!(
            roster::rules()[key]["defer_during"]["summon"].is_null(),
            "{key}"
        );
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
                if key == "void_gate" {
                    assert_eq!((a.hp, a.def.radius), (166, 15.));
                    assert!(a.card_state.forms.void_empowerment.is_none());
                }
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

// Shared producer policy. The fixture loses exactly one HP per active tick.
#[test]
fn shared_production_defers_one_wave_but_only_stasis_pauses_decay() {
    const PERIOD: u64 = 100;
    for control in [Control::Freeze, Control::Stun, Control::Stasis] {
        let (mut g, id) = ready("tombstone");
        g.laboratory = true;
        assert_eq!(births(&mut g, id).len(), 2);
        let start = g.tick();
        let health = g.battle.actors[&id].hp;
        g.battle.control(id, control, 300).unwrap();
        let elapsed = PERIOD * 2 + 1;
        wait(&mut g, start + elapsed);
        assert!(births(&mut g, id).is_empty());
        let after = g.battle.actors[&id].hp;
        let loss = if control == Control::Stasis {
            0
        } else {
            elapsed as i32
        };
        assert_eq!(health - after, loss, "{control:?}");

        g.battle.remove_control(id, control, 0).unwrap();
        g.step(&[]);
        assert_eq!(births(&mut g, id).len(), 2);
        let due = g.tick() + PERIOD;
        wait(&mut g, due - 1);
        assert!(births(&mut g, id).is_empty());
        assert_eq!(
            after - g.battle.actors[&id].hp,
            PERIOD as i32,
            "{control:?}"
        );
        g.step(&[]);
        assert_eq!(births(&mut g, id).len(), 2);
    }
}

#[test]
fn gather_adds_four_and_void_burst_replaces_the_gate_with_two_empowered_beasts() {
    for (key, ready_count, extra, fee, child, delay) in [
        ("tombstone", 2, 4, 3, "imp", 0),
        ("void_gate", 1, 2, 6, "void_spawn_single", 20),
    ] {
        let (mut g, id) = ready(key);
        assert_eq!(g.players[0].gold, 10 - fee);
        let first = births(&mut g, id);
        assert_eq!(first.len(), ready_count);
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
            if key == "void_gate" {
                assert_eq!((a.hp, a.def.hp, a.def.radius), (199, 199, 18.75));
                let buff = a.empowerment.unwrap();
                assert_eq!((buff.damage, buff.movement), (1500, 1200));
                assert_eq!(a.card_state.forms.void_empowerment.unwrap().0, at);
                let landing = a.card_state.lifecycle.void_birth_origin.unwrap();
                assert_eq!((landing - origin).length(), 30. + 18.75 + 3.);
                let earlier = &g.battle.actors[&first[0].1];
                assert_eq!((earlier.hp, earlier.def.radius), (166, 15.));
                assert!(earlier.empowerment.is_none());
            }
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
fn void_burst_only_upgrades_its_two_explosions() {
    let (mut g, gate) = ready("void_gate");
    let center = g.battle.actors[&gate].pos;
    let normal = births(&mut g, gate)[0].1;
    let target = victim(
        &mut g.battle,
        center,
        0.,
        -80.,
        Layer::Ground,
        Role::Building,
    );
    cast(&mut g).unwrap();
    let born = g.tick();
    let pair = births(&mut g, gate);
    assert_eq!(pair.len(), 2);
    wait(&mut g, born + 80);
    let mut hits = g
        .drain_events()
        .filter_map(|e| match e.fact {
            Fact::Damage {
                source,
                target: id,
                lost,
                ..
            } if id == target => Some((source, lost)),
            _ => None,
        })
        .collect::<Vec<_>>();
    hits.sort_unstable();
    assert_eq!(hits, [(normal, 240), (pair[0].1, 360), (pair[1].1, 360)]);
    assert_eq!(g.battle.actors[&target].hp, 2500 - 240 - 360 * 2);
}
