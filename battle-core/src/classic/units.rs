//! Translate evaluated stat blocks to the same attack and physics primitives
//! used by the lane waves. Card-specific passives are attached by their owner.
use super::roster::rules;
use crate::time::ceil_ticks;
use crate::{Action, Delivery, Layer, Lifecycle, Role, UnitDef, Weapon};
use serde_json::Value;

pub(super) fn stat(v: &Value, k: &str, default: f64) -> f64 {
    v[k].as_f64().unwrap_or(default)
}
pub(crate) fn deploy_ticks(key: &str) -> u32 {
    ceil_ticks(stat(&rules()[key], "deploy_time", 1.))
}
pub(crate) fn unit(key: &'static str) -> UnitDef {
    from_stats(key, &rules()[key], false)
}
pub(crate) fn from_stats(key: &'static str, s: &'static Value, alternate: bool) -> UnitDef {
    let body = crate::rule_schema::BodyFields::parse(s)
        .unwrap_or_else(|e| panic!("invalid body {key}: {e}"));
    let damage = body.damage.round() as i32;
    let speed = body.projectile_speed;
    let interval = ceil_ticks(body.interval).max(1);
    let basic_ticks = || crate::attack_nodes::basic_ticks(key, alternate, interval);
    let action = if let Some(amount) = s["sacrifice_damage"].as_f64() {
        Action::Strike {
            damage: amount as i32,
            windup: 1,
            interval: 1,
        }
    } else if stat(s, "structure_mend_per_second", 0.) > 0. {
        Action::Mend {
            per_second: stat(s, "structure_mend_per_second", 0.) as u32,
        }
    } else if s["is_continuous_attack"] == true {
        if let Some(duration) = s["drain_duration"].as_f64() {
            Action::Drain {
                per_second: damage as u32,
                active: ceil_ticks(duration),
                pause: ceil_ticks(stat(s, "drain_pause", 0.)),
                steal: (stat(s, "innate_lifesteal_ratio", 0.) * 1000.).round() as u16,
            }
        } else {
            Action::Beam {
                per_second: damage as u32,
            }
        }
    } else if damage == 0 || s["can_attack"] == false {
        Action::Idle
    } else if speed > 0. {
        Action::Shot {
            damage,
            windup: basic_ticks(),
            interval,
            speed,
        }
    } else {
        Action::Strike {
            damage,
            windup: basic_ticks(),
            interval,
        }
    };
    let role = if s["is_building"] == true || s["type"] == "building" {
        Role::Building
    } else {
        Role::Troop
    };
    let delivery = if let Some(distance) = s["returning_attack_distance"].as_f64() {
        Delivery::Line {
            count: 1,
            degrees: 0.,
            distance,
            pierce: true,
            returns: true,
        }
    } else if let Some(count) = s["attack_pellets"].as_u64() {
        Delivery::Line {
            count: count as u8,
            degrees: stat(s, "attack_pellet_arc", 0.),
            distance: stat(s, "attack_pellet_distance", 0.),
            pierce: false,
            returns: false,
        }
    } else if s["ballistic_attack"] == true {
        Delivery::Ground {
            radius: stat(s, "splash_radius", 0.),
            bounces: 1,
            hop_distance: 0.,
        }
    } else {
        Delivery::Homing
    };
    let range = body.range;
    UnitDef {
        key,
        rules: Some(s),
        role,
        layer: if body.is_air {
            Layer::Air
        } else {
            Layer::Ground
        },
        radius: body.radius,
        mass: body.mass.unwrap_or(3.),
        hp: body.hp,
        sight: body.sight.unwrap_or(range),
        range,
        speed: body.speed,
        buildings_only: body.building_only,
        hits_air: body.can_attack_air,
        action,
        skill: None,
        weapon: Weapon {
            delivery,
            radius: stat(s, "projectile_collision_radius", 4.),
            magazine: stat(s, "magazine_size", 0.) as u8,
            reload: ceil_ticks(stat(s, "reload_duration", 0.)),
        },
        lifecycle: Lifecycle {
            sleep: s["alert_range"]
                .as_f64()
                .map(|alert_range| crate::SleepCycle {
                    alert_range,
                    delay: ceil_ticks(stat(s, "sleep_delay", 0.)),
                    fold: ceil_ticks(stat(s, "fold_duration", 0.)),
                    wake: ceil_ticks(stat(s, "wake_duration", 0.)),
                    decay_rate: (stat(s, "dormant_decay_multiplier", 1.) * 1000.).round() as i64,
                }),
            rebirth: if key == "anivia" {
                UnitDef::phoenix().lifecycle.rebirth
            } else {
                None
            },
            footprint: s["footprint_tiles"]
                .get(0)
                .and_then(Value::as_u64)
                .unwrap_or(1) as u8,
            decay_ticks: if s["lifespan_hp_decay"] == true {
                ceil_ticks(stat(s, "lifespan", 0.))
            } else {
                0
            },
            death_area: s["death_heal_per_second"]
                .as_f64()
                .map(|rate| crate::TimedArea {
                    anchor: crate::AreaAnchor::Independent,
                    delay: ceil_ticks(stat(s, "death_heal_delay", 0.)) + 1,
                    period: 1,
                    pulses: ceil_ticks(stat(s, "death_heal_duration", 0.)),
                    shape: crate::Shape::Circle {
                        radius: stat(s, "death_heal_radius", 0.),
                    },
                    pulse: crate::AreaPulse::RegenTroops { per_second: rate },
                }),
            ..Default::default()
        },
    }
}
