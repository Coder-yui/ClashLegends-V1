//! Area queries, damage and summons at a committed impact.
use super::units::{stat, unit};
use crate::time::ceil_ticks;
use crate::{
    classic::Attack, targeting::Body, timeline::Origin, vitals::Change, Battle, Control, Fact,
    Motion, Point, Projectile, Role, Shape, Trajectory,
};
use serde_json::Value;

impl Battle {
    pub(crate) fn nova(&mut self, ctx: Origin, s: &'static Value, changes: &mut Vec<Change>) {
        self.nova_scaled(ctx, s, 1., changes);
    }
    pub(super) fn nova_scaled(
        &mut self,
        ctx: Origin,
        s: &'static Value,
        multiplier: f64,
        changes: &mut Vec<Change>,
    ) {
        let a = &self.actors[&ctx.caster];
        if s["radius_from_attack_range"] == true {
            return self.fright(
                ctx.caster,
                ceil_ticks(stat(s, "stun_duration", 0.)),
                changes,
            );
        }
        let radius = stat(s, "radius", 0.);
        if s["id"] == "malphite.ground-slam" {
            self.effect_paths.push(crate::model::EffectPath {
                source_kind: None,
                owner: ctx.caster,
                team: ctx.team,
                kind: "malphite",
                target: None,
                path: vec![a.pos],
                start: a.card_state.cast.start,
                impact: self.tick,
                // The detached Skin0 Spell3 particle has a four-second published track.
                end: a.card_state.cast.end + 80,
                pose: Some(crate::model::ReleasedPose {
                    facing: a.facing,
                    radius: a.def.radius,
                    cast_end: a.card_state.cast.end,
                }),
            });
        }
        let ids: Vec<_> = self
            .actors
            .values()
            .filter(|b| {
                let body = Body::from(*b);
                b.team != ctx.team
                    && body.allows(ctx.team, ctx.source_pos)
                    && (s["ground_only"] != true || b.def.layer == crate::Layer::Ground)
                    && (b.pos - ctx.origin).length() <= radius + b.def.radius
            })
            .map(|b| b.id)
            .collect();
        for id in ids {
            if self.consume_effect_shield(id, changes) {
                continue;
            }
            let uses = self.actors[&ctx.caster]
                .card_state
                .cast
                .uses
                .saturating_sub(1) as usize;
            let base = s["damage_by_use"]
                .as_array()
                .and_then(|v| v.get(uses.min(v.len().saturating_sub(1))))
                .and_then(Value::as_f64)
                .unwrap_or(stat(s, "damage", 0.));
            let amount = base * multiplier + super::damage::on_hit(s, &self.actors[&id]);
            if amount > 0. {
                if matches!(
                    s["id"].as_str(),
                    Some("jayce.hyper-charge-lightning-field" | "ekko.chronobreak")
                ) {
                    self.emit(crate::Fact::SpellContact {
                        direction: None,
                        radius: None,
                        key: if s["kind"] == "rewind_nova" {
                            "rewind_hit"
                        } else {
                            "field_hit"
                        },
                        target: id,
                        position: self.actors[&id].pos,
                    });
                }
                let hit = Change::skill_hit(
                    ctx.caster,
                    id,
                    amount.round() as i32,
                    stat(s, "heal_ratio", 0.),
                );
                let source = self.actors[&ctx.caster].action_origin();
                changes.push(if s["kind"] == "counter_strike" {
                    hit.on_sound(source, "counter_strike:hit")
                } else if s["kind"] == "terrain_charge" && self.actors[&id].def.role == Role::Troop
                {
                    hit.on_sound(source, "charge:knockup")
                } else {
                    hit.group_sound(source, "@hit", false)
                });
            }
            let b = &self.actors[&id];
            if !matches!(b.def.role, Role::Troop | Role::Building) {
                continue;
            }
            if let Some(duration) = s["slow_duration"].as_f64() {
                self.apply_slow(
                    id,
                    ctx.caster,
                    (1000. * stat(s, "slow_multiplier", 1.)).round() as u16,
                    if b.def.role == Role::Troop {
                        (1000. * stat(s, "attack_slow_multiplier", 1.)).round() as u16
                    } else {
                        1000
                    },
                    self.tick + u64::from(ceil_ticks(duration)),
                );
            }
            if let Some(duration) = s["stun_duration"].as_f64() {
                if duration > 0. {
                    let _ = self.apply_control(
                        id,
                        Control::Stun,
                        ctx.caster,
                        ceil_ticks(duration),
                        self.tick,
                    );
                }
            }
            if let Some(distance) = s["knockback"].as_f64() {
                let _ = self.resolve_motion(
                    id,
                    ctx.origin,
                    ctx.direction,
                    Motion::Knockback {
                        distance,
                        ticks: ceil_ticks(stat(s, "knockback_duration", 0.2)),
                        mass_cap: stat(s, "knockback_mass_factor_max", 1.4),
                    },
                    self.tick,
                    s,
                );
            }
        }
    }
    pub(super) fn summon_member(&mut self, ctx: Origin, s: &'static Value, i: u8) {
        let def = unit(s["spawn_id"].as_str().unwrap());
        let count = stat(s, "spawn_count", 1.);
        let radius = self.actors.get(&ctx.caster).map_or(0., |a| a.def.radius) + def.radius + 3.;
        let angle = std::f64::consts::TAU * f64::from(i) / count;
        let offset = if let Some(forward) = s["spawn_forward_distance"].as_f64() {
            ctx.direction * forward
        } else if s["spawn_side"] == "map_side" {
            Point::new(
                if ctx.origin.x < self.map.width / 2. {
                    -radius
                } else {
                    radius
                },
                (f64::from(i) - (count - 1.) / 2.) * (2. * def.radius + 3.),
            )
        } else if s["spawn_side"] == "below" {
            Point::new(
                0.,
                if ctx.team == crate::Team::Blue {
                    radius
                } else {
                    -radius
                },
            )
        } else {
            Point::new(angle.cos(), angle.sin()) * radius
        };
        let delay = stat(
            s,
            "spawn_deploy_time",
            stat(def.rules.unwrap(), "deploy_time", 1.),
        );
        let desired = ctx.origin + offset;
        let outward = ctx.origin.x - self.map.width / 2.;
        let spawn = if def
            .rules
            .is_some_and(|r| r["summon_prefer_outward"] == true)
            && outward.abs() > crate::skills::RANGE_EPS
        {
            // Preserve a legal exit. If blocked, prefer the outside of this
            // nest, independent of the side the player sees on screen.
            let blocks = crate::movement::blockers(&self.actors);
            let query = self.placement_query(&def, &blocks);
            let forward = crate::movement::forward(ctx.team);
            query
                .nearest_if(desired, forward, |p| {
                    p == desired || (p.x - ctx.origin.x) * outward >= 0.
                })
                .or_else(|| query.nearest(desired, forward))
                .ok_or(crate::Error::InvalidPoint)
                .and_then(|p| self.spawn(ctx.team, p, def))
        } else {
            self.spawn_near(ctx.team, desired, def)
        };
        if let Ok(child) = spawn {
            self.actors.get_mut(&child).unwrap().ready_tick =
                self.tick + u64::from(ceil_ticks(delay));
            self.summoned(ctx.caster, child);
            if i == 0 && s["id"] == "inhibitor.super-reinforcements" {
                let caster = &self.actors[&ctx.caster];
                // Keep the original 4.603 s sound clock after a successful release.
                self.effect_paths
                    .push(caster.reinforcement_flash(caster.card_state.cast.start + 93));
            }
        }
    }
    pub(super) fn frontal(&mut self, ctx: Origin, s: &'static Value, changes: &mut Vec<Change>) {
        let a = &self.actors[&ctx.caster];
        let index = a.card_state.cast.uses.saturating_sub(1) as usize;
        let damage = s["damage_by_use"]
            .get(index)
            .and_then(Value::as_f64)
            .unwrap_or(stat(s, "damage", 0.));
        let ratio = a.card_state.cast.resource;
        let damage = damage
            * if ratio >= 0.999 {
                stat(s, "resource_full_damage_multiplier", 1.)
            } else {
                1.
            }
            * (1. + ratio * (stat(s, "resource_damage_scale_max", 1.) - 1.));
        self.frontal_amount(ctx, s, damage, "@hit", changes);
    }
    pub(super) fn frontal_amount(
        &mut self,
        ctx: Origin,
        s: &'static Value,
        damage: f64,
        phase: &'static str,
        changes: &mut Vec<Change>,
    ) {
        let a = &self.actors[&ctx.caster];
        let radius = a.def.radius;
        let release_ready_tick = a.ready_tick;
        let source_kind = a.base_kind();
        let attack_context = a.attack_context(self.tick);
        let cast_action = a.card_state.cast.action;
        let length = stat(s, "length", 0.);
        if s["projectile_stop_on_hit"] == true || s["projectile_piercing"] == true {
            let group = self.next_id;
            let count = stat(s, "projectile_count", 1.) as usize;
            let rules = if s["applies_on_hit_slow"] == true {
                a.def.rules
            } else {
                None
            };
            let body = if s["shape"] == "trapezoid" {
                stat(s, "near_width", 6.) / 2.
            } else {
                3.
            };
            for i in 0..count {
                let part = if count == 1 {
                    0.
                } else {
                    i as f64 / (count - 1) as f64 - 0.5
                };
                let (sin, cos) = (stat(s, "arc_degrees", 0.).to_radians() * 0.92 * part).sin_cos();
                let d = ctx.direction;
                let dir = Point::new(d.x * cos - d.y * sin, d.x * sin + d.y * cos);
                let offset = s["projectile_spawn_offset"]
                    .as_f64()
                    .map_or(dir * radius, |x| d * x);
                let id = self.next_id;
                self.next_id += 1;
                self.shots.push(Projectile {
                    release_radius: radius,
                    release_facing: ctx.direction,
                    release_ready_tick,
                    attack_context,
                    cast_action,
                    born: self.tick,
                    source_kind,
                    id,
                    team: ctx.team,
                    owner: ctx.caster,
                    target: 0,
                    origin: ctx.origin,
                    position: ctx.origin + offset,
                    hits_air: s["ground_only"] != true,
                    buildings_only: false,
                    radius: body,
                    damage: damage.round() as i32,
                    speed: length / stat(s, "projectile_flight_duration", 0.5),
                    trajectory: Trajectory::Line {
                        direction: dir,
                        left: length,
                        pierce: s["projectile_piercing"] == true,
                        returns: false,
                        flat_front: false,
                        inbound: false,
                        hit: vec![],
                    },
                    volley: Some(group),
                    on_hit: Attack {
                        rules,
                        ability: Some(s),
                        ..Default::default()
                    },
                });
                self.emit(Fact::Fired(ctx.caster, 0, id));
            }
            return;
        }
        // Publish the same origin used to test the strip, even on a miss.
        let origin = if s["from_center"] == true {
            ctx.origin
        } else {
            ctx.origin + ctx.direction * radius
        };
        if let Some(skill @ ("sett.haymaker" | "gnar.rage-burst" | "pantheon.comet-spear")) =
            s["id"].as_str()
        {
            self.emit(Fact::SkillImpact {
                caster: ctx.caster,
                skill,
                enhanced: a.card_state.cast.resource >= 0.999,
                position: origin,
                direction: ctx.direction,
            });
        }
        let near = stat(s, "near_width", stat(s, "width", 0.));
        let far = stat(s, "far_width", near);
        let shape = if s["shape"] == "fan" {
            Shape::Fan {
                radius: length,
                half_angle: stat(s, "arc_degrees", 0.).to_radians() / 2.,
            }
        } else if near != far && length > 0. {
            Shape::Trapezoid {
                length,
                near_half: near / 2.,
                far_half: far / 2.,
            }
        } else {
            Shape::Strip {
                length,
                half_width: near / 2.,
            }
        };
        let center_width = s["center_width"]
            .as_f64()
            .unwrap_or(near * stat(s, "center_ratio", 0.));
        let candidates: Vec<_> = self
            .actors
            .values()
            .filter_map(|b| {
                if b.team == ctx.team
                    || !Body::from(b).allows(ctx.team, ctx.source_pos)
                    || (s["ground_only"] == true && b.def.layer == crate::Layer::Air)
                {
                    return None;
                }
                let delta = b.pos - origin;
                if !shape.hits(delta, ctx.direction, b.def.radius) {
                    return None;
                }
                let center = center_width > 0.
                    && shape.hits_center(delta, ctx.direction, b.def.radius, center_width / 2.);
                let amount = if s.get("center_width").is_some() && center {
                    damage * stat(s, "center_damage_multiplier", 1.)
                } else {
                    damage
                };
                Some((b.id, amount.round() as i32, center))
            })
            .collect();
        for (id, amount, center) in candidates {
            if self.consume_effect_shield(id, changes) {
                continue;
            }
            if s["id"] == "gnar.rage-burst" {
                self.emit(crate::Fact::SpellContact {
                    key: "gnar_wallop_hit",
                    direction: None,
                    radius: None,
                    target: id,
                    position: self.actors[&id].pos,
                });
            }
            let bonus = if s["applies_on_hit_passive"] == true {
                Attack {
                    rules: self.actors[&ctx.caster].def.rules,
                    ..Default::default()
                }
                .bonus(&self.actors[&id])
            } else {
                0
            };
            let hit = Change::delivered(ctx.caster, id, -(amount + bonus));
            let source = self.actors[&ctx.caster].action_origin();
            changes.push(if s["id"] == "pantheon.comet-spear" {
                // Each Q_Tap_Hit has its own creation sound at the recipient.
                hit.on_sound(source, phase)
            } else {
                hit.group_sound(source, phase, center)
            });
            let heal = std::mem::take(
                &mut self
                    .actors
                    .get_mut(&ctx.caster)
                    .unwrap()
                    .card_state
                    .special
                    .snip_heal,
            );
            if heal > 0 {
                changes.push(Change::new(ctx.caster, ctx.caster, heal));
            }
            if let Some(n) = s["stun_duration"].as_f64() {
                let _ = self.apply_control(id, Control::Stun, ctx.caster, ceil_ticks(n), self.tick);
            }
        }
    }
}
