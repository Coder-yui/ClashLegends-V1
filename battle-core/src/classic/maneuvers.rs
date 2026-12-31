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

impl Motion {
    /// Standard hit, spell and growth knockbacks share timing and mass rules.
    pub(super) fn knockback_from(s: &Value) -> Self {
        Self::Knockback {
            distance: s["knockback"].as_f64().unwrap(),
            ticks: ceil_ticks(stat(s, "knockback_duration", 0.2)),
            mass_cap: stat(s, "knockback_mass_factor_max", 1.4),
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Sweep {
    pub(super) interrupts: crate::control_rules::Blockers,
    resume_after_push: Option<crate::model::Flight>,
    pub(super) traveled: f64,
    next_step: u8,
    start: Point,
    aim: Point,
    target: Option<Id>,
    hit: BTreeSet<Id>,
    pub(super) rules: &'static Value,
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
    fn queue_spin(&mut self, ctx: Origin, spec: &'static Value) {
        self.classic.casts.push(super::cast_queue::Pending {
            due: self.actors[&ctx.caster].card_state.cast.impact_tick,
            ctx,
            spec,
            stage: super::cast_queue::Stage::Spin,
        });
    }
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
    // Query the same inflated terrain and solid circles as ground travel.
    // At an exact tie an impassable contact wins, then the lower body ID.
    fn rush_stop(&self, id: Id, dir: Point, length: f64) -> Option<(f64, Option<Id>)> {
        let a = &self.actors[&id];
        let q = crate::movement::query(&self.map, &[], a);
        let fraction = q.travel_fraction(a.pos, a.pos + dir * length);
        let mut first = (fraction < 1.).then_some((fraction * length, None));
        for block in crate::movement::blockers(&self.actors) {
            if block.id == id || block.layer != a.def.layer {
                continue;
            }
            let b = &self.actors[&block.id];
            let radius = block.radius + a.def.radius;
            let delta = block.center - a.pos;
            if delta.dot(dir) <= 0. && delta.length() >= radius - 1e-6 {
                continue;
            }
            let Some(t) = crate::projectiles::first_hit(a.pos, dir, length, b.pos, radius, 0.)
            else {
                continue;
            };
            let building = (b.hp > 0
                && b.def.role.structure()
                && b.team != a.team
                && Body::from(b).allows(a.team, a.pos))
            .then_some(b.id);
            if first.is_none_or(|prior| (t, building) < prior) {
                first = Some((t, building));
            }
        }
        first
    }

    pub(super) fn can_rush(&self, id: Id, b: Body) -> bool {
        let a = &self.actors[&id];
        let dir = (b.pos - a.pos).unit().unwrap_or(a.facing);
        !a.has(Control::Root)
            && !matches!(
                self.rush_stop(id, dir, crate::targeting::gap(a, b)),
                Some((_, None))
            )
    }

    pub(super) fn cancel_rush(&mut self, id: Id) {
        let a = self.actors.get_mut(&id).unwrap();
        let state = &mut a.card_state;
        state.cast.preparation = None;
        state.cast.end = self.tick;
        state.mobility.rush_used = false;
        if let Some(("rush_prepare", start, _)) = state.presentation.visual_action.take() {
            self.emit(crate::Fact::CastInterrupted {
                id,
                start,
                action: "rush_prepare",
            });
        }
    }

    // Trim this step before movement can land on the far side of a new
    // obstacle. A vanished obstacle never shortens later steps in advance.
    pub(crate) fn clip_rushes(&mut self) {
        let flying: Vec<_> = self
            .actors
            .values()
            .filter_map(|a| {
                let f = a.flight?;
                let sweep = a.card_state.mobility.sweep.as_ref()?;
                (sweep.kind == Kind::Herald).then_some((a.id, f))
            })
            .collect();
        for (id, flight) in flying {
            let a = &self.actors[&id];
            let delta = flight.end - a.pos;
            let dir = delta.unit().unwrap_or(a.facing);
            if let Some((travel, victim)) = self.rush_stop(id, dir, delta.length().min(flight.step))
            {
                let a = self.actors.get_mut(&id).unwrap();
                a.flight.as_mut().unwrap().end = a.pos + dir * (travel - 1e-6).max(0.);
                a.card_state.mobility.sweep.as_mut().unwrap().target = victim;
            }
        }
    }

    pub(super) fn start_sweep(
        &mut self,
        mut ctx: Origin,
        s: &'static Value,
        kind: Kind,
        target: Option<Id>,
    ) {
        let a = &self.actors[&ctx.caster];
        if a.disabled() || a.has(Control::Root) {
            if kind == Kind::Herald {
                self.cancel_rush(ctx.caster);
            } else if kind == Kind::Terrain {
                // A stun can span the end of charge preparation. If the
                // dash cannot start it has no hit or miss recovery.
                self.end_current_cast(ctx.caster);
            }
            return;
        }
        // A prepared rush still depends on its locked building. Directional
        // casts do not acquire a target, and a dash in flight never rechecks
        // its launch distance.
        if kind == Kind::Herald {
            let range = crate::targeting::TargetRange::new(stat(s, "rush_distance", 0.));
            let Some(body) = target
                .and_then(|id| self.actors.get(&id))
                .map(Body::from)
                .filter(|b| range.can_release(a, *b) && self.can_rush(ctx.caster, *b))
            else {
                return self.cancel_rush(ctx.caster);
            };
            ctx.direction = (body.pos - a.pos).unit().unwrap_or(ctx.direction);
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
            if kind == Kind::Herald {
                self.cancel_rush(ctx.caster);
            }
            return;
        }
        match kind {
            Kind::Herald => self.unit_phase(ctx.caster, "rush:start", None),
            Kind::Terrain => self.unit_phase(ctx.caster, "charge:step", None),
            Kind::Xin | Kind::Kick => self.unit_phase(ctx.caster, "charge:start", None),
            _ => (),
        }
        let aim = target
            .and_then(|id| self.actors.get(&id))
            .map_or(ctx.origin, |b| b.pos);
        let a = self.actors.get_mut(&ctx.caster).unwrap();
        a.facing = ctx.direction;
        if kind == Kind::Slash && s.get("spin_delay").is_some() {
            a.start_slash_clock(s);
            if a.flight.is_none() {
                // Facing out of bounds at the edge starts the stop phase
                // immediately. No path was crossed and no hit was earned.
                self.queue_spin(ctx, s);
                return;
            }
        }
        if kind == Kind::Herald {
            a.card_state.mobility.rush_used = true;
            // The ordinary dash landing solver may select a different point.
            // Preserve the launch limit, even if a potential interceptor dies.
            if let Some(f) = &mut a.flight {
                f.end = ctx.origin + ctx.direction * length;
            }
        }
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
            traveled: 0.,
            next_step: 1,
            start: ctx.origin,
            aim,
            target: if kind == Kind::Herald { None } else { target },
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
            if sweep.kind == Kind::Terrain {
                // Spell3_Dash spans F0..13 at full distance. Test F4 and
                // F8 at stride entry. An early wall cuts the clip short,
                // without squeezing the remaining steps into the last stride.
                let length = stat(s, "length", 0.);
                let source = a.action_origin();
                while sweep.next_step <= 2
                    && sweep.traveled >= length * f64::from(sweep.next_step * 4) / 13.
                {
                    self.action_phase(source, "charge:step", sweep.start, None);
                    sweep.next_step += 1;
                }
                sweep.traveled += len.sqrt();
            }
            let spinning = sweep.kind == Kind::Slash && s.get("spin_delay").is_some();
            if spinning {
                sweep.traveled += len.sqrt();
            }
            if matches!(sweep.kind, Kind::Slash | Kind::Terrain | Kind::Herald)
                && (!spinning || len > 1e-12)
            {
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
                    if !sweep.hit.insert(other) || self.consume_effect_shield(other, &mut changes) {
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
                    let hit = Change::skill_hit(id, other, dmg.round() as i32, 0.);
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
                                ticks: ceil_ticks(s["rush_push_duration"].as_f64().unwrap()),
                                mass_cap: s["rush_push_mass_factor_max"].as_f64().unwrap(),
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
                        self.queue_spin(ctx, s);
                    }
                }
                Kind::Terrain => {
                    let name = if sweep.wall.is_some() {
                        "ornn_charge_hit"
                    } else {
                        "ornn_charge_miss"
                    };
                    // The cast lock always ends on cast_duration. A wall hit and
                    // a miss differ only in which finishing clip is presented.
                    let end = self.tick
                        + u64::from(ceil_ticks(
                            s["charge_end_animation_duration"].as_f64().unwrap(),
                        ));
                    self.actors
                        .get_mut(&id)
                        .unwrap()
                        .card_state
                        .presentation
                        .visual_action = Some((name, self.tick, end));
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
                    let state = &mut self.actors.get_mut(&id).unwrap().card_state;
                    state.cast.recovery_until =
                        self.tick + u64::from(ceil_ticks(stat(s, "rush_recovery_time", 0.)));
                    state.presentation.visual_action = None;
                    // Only a physical building collision triggers the crash.
                    // Its damage can be blocked independently of the cost and summons.
                    let Some(target) = sweep.target.filter(|i| self.actors.contains_key(i)) else {
                        continue;
                    };
                    self.action_phase(
                        self.actors[&id].action_origin(),
                        "rush:hit",
                        self.actors[&target].pos,
                        Some(target),
                    );
                    changes.push(Change::strike(
                        id,
                        target,
                        stat(s, "rush_building_damage", 0.) as i32,
                        crate::combat::StrikeType::Skill,
                    ));
                    let a = self.actors.get_mut(&id).unwrap();
                    a.hp -=
                        (f64::from(a.hp) * stat(s, "rush_self_health_ratio", 0.)).round() as i32;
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
                    let Some(target) = sweep.target else { continue };
                    // Xin hits the site chosen at launch. Hecarim releases a
                    // targeted attack at contact, even though his own motion
                    // was committed earlier. Neither can retarget mid-run.
                    let center = sweep.aim;
                    let valid = sweep.kind == Kind::Xin
                        || self.actors.get(&target).is_some_and(|b| {
                            let reach = stat(s, "charge_attack_range", 0.);
                            let range = crate::targeting::TargetRange::new(reach);
                            b.hp > 0 && range.can_release(&self.actors[&id], Body::from(b))
                        });
                    let a = self.actors.get_mut(&id).unwrap();
                    if sweep.kind == Kind::Kick {
                        a.card_state.presentation.visual_action = Some((
                            "charge_followthrough",
                            self.tick,
                            self.tick
                                + u64::from(ceil_ticks(
                                    s["charge_follow_duration"].as_f64().unwrap(),
                                )),
                        ));
                    }
                    let mut hit = super::Attack::release(a, a.card_state.attacks.swing + 1);
                    if sweep.kind == Kind::Xin {
                        hit.ability = Some(s);
                    } else {
                        hit.kick = true;
                    }
                    if let Some(miss) = hit.blind_miss(a, if valid { target } else { 0 }) {
                        self.emit(miss);
                    } else {
                        let dmg = stat(a.def.rules.unwrap(), "damage", 0.) as i32;
                        if sweep.kind == Kind::Xin {
                            let until = self.tick + u64::from(ceil_ticks(stat(s, "duration", 0.)));
                            a.card_state.status.buff_spec = Some(s);
                            a.card_state.status.buff_start = self.tick;
                            a.card_state.status.aura_until = until;
                            a.empowerment = Some(crate::status::Empowerment {
                                attack: (1000. * stat(s, "attack_speed_multiplier", 1.)) as u16,
                                movement: 1000,
                                damage: 1000,
                                until,
                            });
                            let origin = a.action_origin();
                            for b in self.actors.values().filter(|b| {
                                b.team != team
                                    && b.def.layer == Layer::Ground
                                    && Body::from(*b).allows(team, pos)
                                    && (b.pos - center).length()
                                        <= stat(s, "charge_impact_radius", 70.) + b.def.radius
                            }) {
                                let change = if b.id == target {
                                    Change::attack(id, b.id, dmg, hit)
                                } else {
                                    Change::strike(id, b.id, dmg, hit.strike_type())
                                };
                                changes.push(change.group_at(origin, "charge:hit", center));
                            }
                        } else if valid {
                            changes.push(
                                Change::attack(id, target, dmg, hit)
                                    .on_sound(a.action_origin(), "charge:hit"),
                            );
                        }
                    }
                    if sweep.kind == Kind::Kick {
                        let dist = stat(s, "charge_follow_distance", 48.);
                        let _ = self.start_flight(
                            id,
                            facing,
                            dist,
                            dist / s["charge_follow_duration"].as_f64().unwrap(),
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
        let area = crate::Shape::Circle {
            radius: stat(s, "deploy_sweep_radius", 0.),
        };
        let mut changes = vec![];
        let targets: Vec<_> = self
            .actors
            .values()
            .filter(|a| {
                a.team != ctx.team
                    && a.def.layer == Layer::Ground
                    && Body::from(*a).allows(ctx.team, ctx.origin)
                    && area.hits(a.pos - ctx.origin, ctx.direction, a.def.radius)
            })
            .map(|a| a.id)
            .collect();
        for other in targets {
            if self.consume_effect_shield(other, &mut changes) {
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
