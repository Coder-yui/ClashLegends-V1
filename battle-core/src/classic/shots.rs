//! Freeze the delivery, attack and attached effects at release. No live
//! skill lookup should be needed to move a projectile or count its bounces.
use crate::{projectiles::spread, targeting::Body, Actor, Delivery, Fact, Projectile, Trajectory};

pub(super) fn fire(
    a: &Actor,
    target: Body,
    damage: i32,
    speed: f64,
    mut on_hit: super::Attack,
    out: &mut crate::combat::Effects,
) {
    let d = (target.pos - a.pos).unit().unwrap_or(a.facing);
    let spawn_offset = a.def.rules.map_or(0., |s| {
        s["projectile_spawn_offset"].as_f64().unwrap_or(0.)
            + if s["projectile_spawn_at_edge"] == true {
                a.def.radius
            } else {
                0.
            }
    });
    let muzzle = a.pos + d * spawn_offset;
    if let Some(s) = on_hit
        .rules
        .filter(|s| s.get("attack_wave_damage").is_some())
    {
        out.waves
            .push(super::zones::Wave::new(a, target, s, out.tick));
    }
    if out.tick < a.card_state.status.aura_until {
        on_hit.buff_splash_radius = a
            .card_state
            .status
            .buff_spec
            .and_then(|s| s["projectile_explosion_radius"].as_f64())
            .unwrap_or_default();
    }
    let beam = on_hit.ability.filter(|s| s["projectile_piercing"] == true);
    let target_id = if beam.is_some() { 0 } else { target.id };
    let mut launch = |trajectory| {
        let id = out.next_id;
        out.next_id += 1;
        out.shots.push(Projectile {
            release_radius: a.def.radius,
            release_facing: a.facing,
            release_ready_tick: a.ready_tick,
            attack_context: a.attack_context(out.tick),
            cast_action: "",
            born: out.tick,
            source_kind: a.base_kind(),
            id,
            owner: a.id,
            team: a.team,
            origin: a.pos,
            hits_air: a.def.hits_air,
            buildings_only: a.def.buildings_only,
            radius: beam.map_or(a.def.weapon.radius, |s| s["width"].as_f64().unwrap() / 2.),
            target: target_id,
            position: muzzle,
            damage,
            speed: beam.map_or(speed, |s| s["projectile_speed"].as_f64().unwrap()),
            trajectory,
            on_hit,
            volley: None,
        });
        out.facts.push(Fact::Fired(a.id, target_id, id));
    };
    let delivery = if let Some(s) = beam {
        Delivery::Line {
            count: 1,
            degrees: 0.,
            distance: s["length"].as_f64().unwrap(),
            pierce: true,
            returns: false,
        }
    } else if let Some(s) = on_hit.ability.filter(|s| s.get("bounce_count").is_some()) {
        Delivery::Ground {
            radius: s["radius"].as_f64().unwrap(),
            bounces: s["bounce_count"].as_u64().unwrap() as u8,
            hop_distance: s["bounce_distance"].as_f64().unwrap(),
        }
    } else {
        a.def.weapon.delivery
    };
    match delivery {
        Delivery::Scatter { .. } => unreachable!("scatter is resolved on release"),
        Delivery::Homing => launch(Trajectory::Homing),
        Delivery::Line {
            count,
            degrees,
            distance,
            pierce,
            returns,
        } => {
            for n in 0..count {
                launch(Trajectory::Line {
                    direction: spread(d, n, count, degrees),
                    left: distance,
                    pierce,
                    returns,
                    flat_front: beam.is_some(),
                    inbound: false,
                    hit: vec![],
                });
            }
        }
        Delivery::Ground {
            radius,
            bounces,
            hop_distance,
        } => launch(Trajectory::Ground {
            destination: target.pos,
            total: bounces,
            direction: d,
            radius,
            bounces,
            hop_distance,
        }),
    }
}
