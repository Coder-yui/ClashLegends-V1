//! A traversal checks the strip actually crossed each tick. The finish effect
//! has a separate target set, so a slash and its following spin may both hit.
use super::units::{stat, unit};
use crate::time::ceil_ticks;
use crate::{
    targeting::Body, timeline::Origin, vitals::Change, Battle, Control, Id, Layer, Motion, Point,
    Role,
};
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Clone, Debug)]
pub(crate) struct Sweep {
    pub(super) interrupts: crate::control_rules::Blockers,
    resume_after_push: Option<crate::model::Flight>,
    distance: f64,
    traveled: f64,
    next_step: u8,
    start: Point,
    target: Option<Id>,
    hit: BTreeSet<Id>,
    rules: &'static Value,
    wall: Option<Point>,
    kind: Kind,
}
impl Sweep {
    pub(crate) fn on_knockback(&mut self, previous: Option<crate::model::Flight>) {
        if !self
            .interrupts
            .contains(crate::control_rules::Cause::Knockback)
        {
            if let Some(dash) = previous.filter(|f| f.kind == crate::motion::MotionKind::Dash) {
                self.resume_after_push = Some(dash);
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Kind {
    Slash,
    Terrain,
    Herald,
    Kick,
    Xin,
}

impl Battle {
    pub(super) fn context(&self, id: Id) -> Origin {
        let a = &self.actors[&id];
        Origin {
            caster: id,
            team: a.team,
            origin: a.pos,
            source_pos: a.pos,
            direction: a.facing,
        }
    }
    fn terrain_charge_path(&self, id: Id, dir: Point, length: f64) -> (f64, Option<Point>) {
        let a = &self.actors[&id];
        let blocks = crate::movement::blockers(&self.actors);
        let q = crate::movement::query(&self.map, &blocks, a);
        let reached = q.clip_travel(a.pos, a.pos + dir * length);
        let traveled = (reached - a.pos).length();
        (
            traveled,
            (traveled + 0.00001 < length).then_some(reached + dir * a.def.radius),
        )
    }
    pub(super) fn start_sweep(
        &mut self,
        ctx: Origin,
        s: &'static Value,
        kind: Kind,
        target: Option<Id>,
    ) {
        let a = &self.actors[&ctx.caster];
        if a.disabled() || a.has(Control::Root) {
            return;
        }
        let mut length = stat(s, "length", 0.);
        let mut speed = if kind == Kind::Terrain {
            stat(s, "fixed_speed", 280.)
        } else {
            length / stat(s, "dash_duration", 0.4) * a.def.speed
                / stat(s, "dash_reference_speed", a.def.speed)
        };
        let mut wall = None;
        if let Some(b) = target.and_then(|id| self.actors.get(&id)) {
            length = ((b.pos - a.pos).length() - a.def.radius - b.def.radius).max(1.);
            speed = stat(s, "charge_dash_speed", stat(s, "rush_speed", 420.));
        }
        if !crate::motion::TravelPolicy::from_rule(s, "dash").cross_obstacles {
            (length, wall) = self.terrain_charge_path(ctx.caster, ctx.direction, length);
        }
        if length > 0.01
            && self
                .resolve_motion(
                    ctx.caster,
                    ctx.origin,
                    ctx.direction,
                    Motion::Dash {
                        distance: length,
                        speed,
                        extension: 0.,
                    },
                    self.tick,
                    s,
                )
                .is_err()
        {
            return;
        }
        match kind {
            Kind::Herald => self.unit_phase(ctx.caster, "rush:start", None),
            Kind::Terrain => self.unit_phase(ctx.caster, "charge:step", None),
            Kind::Xin | Kind::Kick => self.unit_phase(ctx.caster, "charge:start", None),
            _ => (),
        }
        let a = self.actors.get_mut(&ctx.caster).unwrap();
        a.facing = ctx.direction;
        let action = match kind {
            Kind::Herald => Some("rush_dash"),
            Kind::Kick | Kind::Xin => Some("charge_strike"),
            _ => None,
        };
        if let Some(key) = action {
            a.card_state.presentation.visual_action = Some((
                key,
                self.tick,
                self.tick + u64::from(ceil_ticks(length / speed.max(1.)).max(1)),
            ));
        }
        a.card_state.cast.preparation = None;
        a.card_state.mobility.sweep = Some(Sweep {
            interrupts: crate::motion::TravelPolicy::from_rule(s, "dash").interrupts,
            resume_after_push: None,
            distance: length,
            traveled: 0.,
            next_step: 1,
            start: ctx.origin,
            target,
            hit: Default::default(),
            rules: s,
            wall,
            kind,
        });
    }
    pub(crate) fn advance_sweeps(&mut self) {
        let ids: Vec<_> = self
            .actors
            .values()
            .filter(|a| a.card_state.mobility.sweep.is_some())
            .map(|a| a.id)
            .collect();
        let mut changes = vec![];
        for id in ids {
            let a = self.actors.get_mut(&id).unwrap();
            let mut sweep = a.card_state.mobility.sweep.take().unwrap();
            let finished = a.flight.is_none();
            // An action cannot interrupt itself with its own dash.
            let blockers = if a
                .flight
                .is_some_and(|f| f.kind == crate::motion::MotionKind::Dash)
            {
                a.controls.action_blockers()
            } else {
                a.action_blockers()
            };
            if a.has(Control::Root) || sweep.interrupts.intersects(blockers) {
                continue;
            }
            let pos = a.contact.sweep_end.unwrap_or(a.pos);
            if let Some(dash) = sweep.resume_after_push {
                // Forced travel never deals damage along the knockback path.
                sweep.start = pos;
                if a.flight.is_some() {
                    a.card_state.mobility.sweep = Some(sweep);
                    continue;
                }
                sweep.resume_after_push = None;
                let delta = dash.end - pos;
                if let Some(dir) = delta.unit() {
                    let mut distance = delta.length();
                    if !dash.policy.cross_obstacles {
                        (distance, sweep.wall) = self.terrain_charge_path(id, dir, distance);
                    }
                    if distance > 0.01
                        && self
                            .start_flight(
                                id,
                                dir,
                                distance,
                                dash.step * crate::TICKS_PER_SECOND as f64,
                                0.,
                                self.tick + 1,
                                crate::motion::MotionKind::Dash,
                                dash.policy,
                            )
                            .is_ok()
                    {
                        self.actors.get_mut(&id).unwrap().card_state.mobility.sweep = Some(sweep);
                        continue;
                    }
                }
            }
            let a = &self.actors[&id];
            let team = a.team;
            let facing = a.facing;
            let radius = a.def.radius;
            let s = sweep.rules;
            let delta = pos - sweep.start;
            let len = delta.dot(delta);
            sweep.traveled += len.sqrt();
            if sweep.kind == Kind::Terrain {
                while sweep.next_step <= 2
                    && sweep.traveled >= sweep.distance * f64::from(sweep.next_step * 4) / 13.
                {
                    self.unit_phase(id, "charge:step", None);
                    sweep.next_step += 1;
                }
            }
            if matches!(sweep.kind, Kind::Slash | Kind::Terrain | Kind::Herald) {
                let width = stat(s, "width", radius * 2.) / 2.;
                let mut heal = false;
                let foes: Vec<_> = self
                    .actors
                    .values()
                    .filter(|b| {
                        let frac = if len > 0. {
                            ((b.pos - sweep.start).dot(delta) / len).clamp(0., 1.)
                        } else {
                            0.
                        };
                        b.team != team
                            && Body::from(*b).allows(team, sweep.start)
                            && ((sweep.start + delta * frac) - b.pos).length()
                                <= width + b.def.radius
                            && (sweep.kind == Kind::Slash && s["ground_only"] != true
                                || b.def.layer == Layer::Ground)
                            && (sweep.kind != Kind::Herald || b.def.role == Role::Troop)
                    })
                    .map(|b| b.id)
                    .collect();
                for other in foes {
                    if !sweep.hit.insert(other) || self.consume_effect_shield(other) {
                        continue;
                    }
                    let b = &self.actors[&other];
                    let extra = super::damage::on_hit(s, b);
                    let dmg = stat(
                        s,
                        "trail_damage",
                        stat(s, "rush_path_damage", stat(s, "damage", 0.)),
                    ) + extra;
                    let origin = self.actors[&id].action_origin();
                    let hit = Change::delivered(id, other, -(dmg.round() as i32));
                    changes.push(match sweep.kind {
                        Kind::Herald => hit.on_sound(origin, "rush:path_hit"),
                        Kind::Terrain => hit.on_sound(origin, "charge:trail_hit"),
                        Kind::Slash => hit.group_sound(origin, "@hit", false),
                        _ => hit,
                    });
                    heal = true;
                    if sweep.kind == Kind::Herald {
                        let _ = self.resolve_motion(
                            other,
                            pos,
                            facing,
                            Motion::Knockback {
                                distance: stat(s, "rush_push_distance", 48.),
                                ticks: 5,
                                mass_cap: 1.,
                            },
                            self.tick,
                            s,
                        );
                    }
                }
                if heal && s.get("hit_heal").is_some() && !sweep.hit.contains(&id) {
                    changes.push(Change::new(id, id, stat(s, "hit_heal", 0.) as i32));
                    sweep.hit.insert(id);
                }
            }
            if !finished {
                sweep.start = pos;
                self.actors.get_mut(&id).unwrap().card_state.mobility.sweep = Some(sweep);
                continue;
            }
            let ctx = self.context(id);
            match sweep.kind {
                Kind::Slash => {
                    if s.get("spin_delay").is_some() {
                        let due = self.tick
                            + u64::from(ceil_ticks(
                                (stat(s, "spin_delay", 0.) - stat(s, "dash_duration", 0.)).max(0.),
                            ));
                        self.classic.casts.push(super::cast_queue::Pending {
                            ctx,
                            spec: s,
                            due,
                            stage: super::cast_queue::Stage::Spin,
                        });
                    }
                }
                Kind::Terrain => {
                    let name = if sweep.wall.is_some() {
                        "ornn_charge_hit"
                    } else {
                        "ornn_charge_miss"
                    };
                    self.actors
                        .get_mut(&id)
                        .unwrap()
                        .card_state
                        .presentation
                        .visual_action = Some((name, self.tick, self.tick + 11));
                    if let Some(wall) = sweep.wall {
                        self.action_phase(
                            self.actors[&id].action_origin(),
                            "charge:impact",
                            wall,
                            None,
                        );
                        self.nova(
                            Origin {
                                origin: wall,
                                ..ctx
                            },
                            s,
                            &mut changes,
                        );
                    }
                }
                Kind::Herald => {
                    let Some(target) = sweep.target.filter(|i| self.actors.contains_key(i)) else {
                        continue;
                    };
                    changes.push(
                        Change::new(id, target, -(stat(s, "rush_building_damage", 0.) as i32))
                            .on_sound(self.actors[&id].action_origin(), "rush:hit"),
                    );
                    let a = self.actors.get_mut(&id).unwrap();
                    a.hp -=
                        (f64::from(a.hp) * stat(s, "rush_self_health_ratio", 0.)).round() as i32;
                    a.card_state.cast.recovery_until =
                        self.tick + u64::from(ceil_ticks(stat(s, "rush_recovery_time", 0.)));
                    a.card_state.presentation.visual_action =
                        Some(("rush_hit", self.tick, a.card_state.cast.recovery_until));
                    let count = stat(s, "rush_spawn_count", 0.) as u8;
                    for i in 0..count {
                        let angle = std::f64::consts::TAU * f64::from(i) / f64::from(count);
                        let point = pos
                            + Point::new(angle.cos(), angle.sin())
                                * stat(s, "rush_spawn_spread", 0.);
                        if let Ok(child) =
                            self.spawn_near(team, point, unit(s["rush_spawn_id"].as_str().unwrap()))
                        {
                            let minion = self.actors.get_mut(&child).unwrap();
                            minion.card_state.presentation.visual_action = Some((
                                "scatter_birth",
                                self.tick,
                                minion.ready_tick.max(self.tick + 1),
                            ));
                            self.summoned(id, child);
                        }
                    }
                }
                Kind::Kick | Kind::Xin => {
                    let Some(target) = sweep.target.filter(|i| self.actors.contains_key(i)) else {
                        continue;
                    };
                    let center = self.actors[&target].pos;
                    let a = self.actors.get_mut(&id).unwrap();
                    if sweep.kind == Kind::Kick {
                        a.card_state.presentation.visual_action =
                            Some(("charge_followthrough", self.tick, self.tick + 14));
                    }
                    let missed = a.blind > 0 && s["ignore_blind"] != true;
                    if missed {
                        a.blind -= 1;
                    } else {
                        let dmg = stat(a.def.rules.unwrap(), "damage", 0.) as i32;
                        let hit = super::Attack::release(a, a.card_state.attacks.swing + 1);
                        if sweep.kind == Kind::Xin {
                            a.empowerment = Some(crate::status::Empowerment {
                                attack: (1000. * stat(s, "attack_speed_multiplier", 1.)) as u16,
                                movement: 1000,
                                damage: 1000,
                                until: self.tick + u64::from(ceil_ticks(stat(s, "duration", 0.))),
                            });
                            let origin = a.action_origin();
                            for b in self.actors.values().filter(|b| {
                                b.team != team
                                    && b.def.layer == Layer::Ground
                                    && Body::from(*b).allows(team, pos)
                                    && (b.pos - center).length()
                                        <= stat(s, "charge_impact_radius", 70.) + b.def.radius
                            }) {
                                changes.push(if b.id == target {
                                    Change::attack(id, b.id, dmg, hit)
                                        .on_sound(origin, "charge:hit")
                                } else {
                                    Change::new(id, b.id, -dmg)
                                });
                            }
                        } else {
                            changes.push(
                                Change::attack(id, target, dmg, hit)
                                    .on_sound(a.action_origin(), "charge:hit"),
                            );
                            let _ = self.resolve_motion(
                                target,
                                pos,
                                facing,
                                Motion::Knockback {
                                    distance: stat(s, "charge_knockback", 40.),
                                    ticks: ceil_ticks(stat(s, "charge_knockback_duration", 0.5)),
                                    mass_cap: 1.,
                                },
                                self.tick,
                                s,
                            );
                            let _ = self.apply_control(
                                target,
                                Control::Stun,
                                id,
                                ceil_ticks(stat(s, "charge_stun_duration", 1.5)),
                                self.tick,
                            );
                        }
                    }
                    if sweep.kind == Kind::Kick {
                        let dist = stat(s, "charge_follow_distance", 48.);
                        let _ = self.start_flight(
                            id,
                            facing,
                            dist,
                            dist / stat(s, "charge_follow_duration", 0.67),
                            radius,
                            self.tick,
                            crate::motion::MotionKind::Forced,
                            crate::motion::TravelPolicy::from_rule(s, "dash"),
                        );
                    }
                }
            }
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
    }

    pub(super) fn landing_blast(&mut self, id: Id, s: &'static Value) {
        let ctx = self.context(id);
        let knockback = stat(s, "deploy_sweep_knockback", 0.);
        let mut changes = vec![];
        let targets: Vec<_> = self
            .actors
            .values()
            .filter(|a| {
                a.team != ctx.team
                    && a.def.layer == Layer::Ground
                    && Body::from(*a).allows(ctx.team, ctx.origin)
                    && (a.pos - ctx.origin).length()
                        <= stat(s, "deploy_sweep_radius", 0.) + a.def.radius
            })
            .map(|a| a.id)
            .collect();
        for other in targets {
            if self.consume_effect_shield(other) {
                continue;
            }
            changes.push(
                Change::delivered(id, other, -(stat(s, "deploy_sweep_damage", 0.) as i32))
                    .on_sound(self.actors[&id].action_origin(), "deploy:hit"),
            );
            if knockback > 0. {
                let _ = self.resolve_motion(
                    other,
                    ctx.origin,
                    ctx.direction,
                    Motion::Knockback {
                        distance: knockback,
                        ticks: ceil_ticks(stat(s, "deploy_sweep_duration", 0.2)),
                        mass_cap: stat(s, "deploy_sweep_mass_factor_max", 1.),
                    },
                    self.tick,
                    s,
                );
            }
        }
        self.commit(changes);
    }
}
