//! Automatic actions use the same target visibility, control and movement
//! queries as a player's command. A prepared rush reserves its action window.
use super::{
    cast_queue::{Pending, Stage},
    maneuvers::Kind,
    units::stat,
};
use crate::time::{ceil_ticks, flight_ticks};
use crate::{
    targeting::{gap, Body, TargetRange},
    timeline::Origin,
    vitals::Change,
    Battle, Control, Id, Layer, Motion, Point, Role,
};
use serde_json::Value;
pub(crate) struct Grant {
    origin: Point,
    sound: crate::ActionOrigin,
    target: Id,
    start: u64,
    due: u64,
    multiplier: f64,
}

impl Grant {
    pub(crate) fn flight(&self, battle: &Battle) -> Option<crate::model::EffectPath> {
        let recipient = battle.actors.get(&self.target)?;
        Some(crate::model::EffectPath {
            kind: "forge",
            source_kind: Some(self.sound.kind),
            owner: self.sound.owner,
            team: self.sound.team,
            target: Some(self.target),
            path: vec![self.origin, recipient.pos],
            start: self.start,
            impact: self.due,
            end: self.due,
            pose: None,
        })
    }
}

impl Battle {
    pub(crate) fn recheck_targeted_deliveries(
        &mut self,
        target: Id,
        allowed: impl Fn(crate::Team, Point) -> bool,
    ) {
        // The hook's origin is fixed on release. Its return after contact is
        // already committed, so remove the visual only for an outstanding pull.
        let mut lost_hooks = Vec::new();
        let keep = |job: &Pending| {
            if matches!(job.stage, Stage::ExtraHit(id, ..) if id == target) {
                return self
                    .actors
                    .get(&job.ctx.caster)
                    .is_some_and(|a| a.hp > 0 && allowed(a.team, a.pos));
            }
            if matches!(job.stage, Stage::Pull(id, _) if id == target)
                && !allowed(job.ctx.team, job.ctx.source_pos)
            {
                lost_hooks.push((job.ctx.caster, job.due));
                return false;
            }
            true
        };
        self.classic.casts.retain(keep);
        if !lost_hooks.is_empty() {
            self.effect_paths.retain(|p| {
                p.kind != "hook"
                    || p.target != Some(target)
                    || !lost_hooks.contains(&(p.owner, p.impact))
            });
            for (owner, _) in lost_hooks {
                if let Some(a) = self.actors.get_mut(&owner) {
                    let action = &mut a.card_state.presentation.visual_action;
                    if matches!(action, Some(("auto_pull", ..))) {
                        *action = None;
                    }
                }
            }
        }
        self.classic
            .grants
            .retain(|g| g.target != target || allowed(g.sound.team, g.origin));
    }

    fn entry_sweep(&mut self, id: Id, rule: &Value, start: u64) {
        let actor = &self.actors[&id];
        let team = actor.team;
        let dir = Point::new(0., crate::movement::forward(team));
        let distance = stat(rule, "pre_deploy_sweep_distance", 0.);
        let radius = stat(rule, "pre_deploy_sweep_radius", 0.);
        let speed = stat(rule, "pre_deploy_sweep_speed", 0.);
        let brake = stat(rule, "pre_deploy_sweep_deceleration", 0.);
        let delay = stat(rule, "pre_deploy_sweep_start", 0.);
        let hz = crate::time::TICKS_PER_SECOND as f64;
        // The first tick at or after impact covers the launch strip, including
        // when impact falls exactly on a tick and the wave has not moved yet.
        let age =
            ((self.tick - start) as f64 + f64::from(crate::time::ceil_ticks(delay))) / hz - delay;
        let duration = 2. * distance / (speed + (speed * speed - 2. * brake * distance).sqrt());
        if age - 1. / hz >= duration {
            return;
        }
        let at = |t: f64| {
            let left = if t >= duration {
                0.
            } else {
                distance - t * (speed - brake * t / 2.)
            };
            actor.pos - dir * left
        };
        let center = at(age);
        let rear = if self.tick == start {
            at(0.) - dir * stat(rule, "pre_deploy_sweep_flat_rear", 0.)
        } else {
            at(age - 1. / hz)
        };
        // Only this step's strip and leading semicircle are live. Test the
        // recipient disk against the flat back and corners as well as the arc.
        let strip = crate::Shape::Strip {
            length: (center - rear).length(),
            half_width: radius,
        };
        let front = crate::Shape::Circle { radius };
        let foes: Vec<_> = self
            .actors
            .values()
            .filter(|b| {
                if b.team == team
                    || b.def.layer != Layer::Ground
                    || !Body::from(*b).allows(team, center)
                {
                    return false;
                }
                if (b.pos - center).dot(dir) >= 0. {
                    front.hits(b.pos - center, dir, b.def.radius)
                } else {
                    strip.hits(b.pos - rear, dir, b.def.radius)
                }
            })
            .map(|b| b.id)
            .collect();

        let source = actor.action_origin();
        let amount = stat(rule, "pre_deploy_sweep_damage", 0.) as i32;
        let mut damage = vec![];
        for other in foes {
            let hits = &mut self
                .actors
                .get_mut(&id)
                .unwrap()
                .card_state
                .mobility
                .entry_hits;
            if hits.insert(other) && !self.consume_effect_shield(other, &mut damage) {
                damage.push(Change::delivered(id, other, -amount).on_sound(source, "deploy:hit"));
            }
        }
        self.commit(damage);
    }

    pub(crate) fn advance_specialists(&mut self) {
        let tick = self.tick;
        for g in std::mem::take(&mut self.classic.grants) {
            if g.due > tick {
                self.classic.grants.push(g);
            } else if let Some(a) = self.actors.get_mut(&g.target) {
                if a.effects_enabled() {
                    a.card_state.special.forged = g.multiplier;
                    let pos = a.pos;
                    self.action_phase(g.sound, "forge:arrive", pos, Some(g.target));
                }
            }
        }
        let ids: Vec<_> = self
            .actors
            .values()
            .filter(|a| {
                a.def.rules.is_some_and(|s| {
                    [
                        "charge_distance",
                        "rush_distance",
                        "auto_pull_range",
                        "team_attack_boost_interval",
                        "terrain_traversal",
                        "deploy_sweep_radius",
                        "pre_deploy_sweep_damage",
                    ]
                    .iter()
                    .any(|k| s.get(*k).is_some())
                }) || a.card_state.mobility.prepared_charge.is_some()
            })
            .map(|a| a.id)
            .collect();
        let blocks = crate::movement::blockers(&self.actors);
        for id in ids {
            let Some(a) = self.actors.get_mut(&id) else {
                continue;
            };
            let s = a.def.rules.unwrap();
            let pos = a.pos;
            let team = a.team;
            if a.card_state.mobility.landing_due == Some(tick) {
                a.card_state.mobility.landing_due = None;
                if s.get("deploy_sweep_radius").is_some() {
                    self.landing_blast(id, s);
                }
            }
            if !self.actors.contains_key(&id) {
                continue;
            }
            if let Some((start, end)) = self.actors[&id].card_state.mobility.entry {
                if tick >= start && tick <= end && s.get("pre_deploy_sweep_damage").is_some() {
                    self.entry_sweep(id, s, start);
                }
                if tick >= end {
                    if let Some(a) = self.actors.get_mut(&id) {
                        a.card_state.mobility.entry = None;
                        if a.contact.deferred {
                            a.card_state.mobility.entry_hits.clear();
                            // Resolve a newly occupied mark like a fresh troop placement.
                            a.placed();
                        }
                    }
                }
            }
            let Some(a) = self.actors.get_mut(&id) else {
                continue;
            };
            if a.ready_tick > tick {
                continue;
            }
            if s["terrain_traversal"] == true && a.effects_enabled() {
                let travel = crate::movement::query(&self.map, &blocks, a);
                let ordinary = travel.ordinary();
                // Stasis blocks both queries. It cannot grant a terrain entry
                // heal or be crossed when stepping out to attack.
                let inside = travel.legal(pos) && !ordinary.legal(pos);
                let previous_hp = a.hp;
                if inside && !a.card_state.mobility.in_terrain && !a.grievous_wounds {
                    a.hp = (a.hp + stat(s, "terrain_entry_heal", 0.) as i32).min(a.def.hp);
                }
                let restored = a.hp - previous_hp;
                a.card_state.mobility.in_terrain = inside;
                if inside
                    // The attack stance exits terrain once a target is in reach.
                    // Snapping to that point during Q would restart the same dash step forever.
                    && a.flight.is_none()
                    && a.target.and_then(|t| self.actors.get(&t)).is_some_and(|b| {
                        Body::from(b).attackable_by(&self.actors[&id])
                    })
                {
                    let a = self.actors.get_mut(&id).unwrap();
                    if let Some(p) = ordinary.nearest_if(pos, crate::movement::forward(team), |p| {
                        travel.clear(pos, p)
                    }) {
                        a.pos = p;
                        a.contact.rejoin = true;
                        a.card_state.mobility.in_terrain = false;
                        a.route_goal = None;
                    }
                }
                if restored > 0 {
                    self.emit(crate::Fact::Health {
                        source: id,
                        target: id,
                        change: restored,
                        heal_cast: None,
                    });
                }
            }
            let a = self.actors.get_mut(&id).unwrap();
            if s.get("charge_distance").is_some() {
                // This is the previous step's settled, self-propelled distance.
                // A blocked walk or an intervening attack breaks the run.
                if !a.disabled() && a.activity.walking() && a.contact.walked > 1e-8 {
                    a.card_state.mobility.marched += a.contact.walked;
                } else {
                    a.card_state.mobility.marched = 0.;
                }
            }
            // A root delays an armed strike. Don't spend the charge or
            // consume its one inherited target until movement is possible.
            if a.has(Control::Root)
                && (a.card_state.mobility.prepared_charge.is_some()
                    || s.get("charge_distance").is_some())
            {
                continue;
            }
            let inherited = a
                .card_state
                .mobility
                .prepared_charge
                .as_mut()
                .and_then(|charge| charge.inherited.take());
            if a.card_state.cast.attack_locked(tick) || a.card_state.mobility.sweep.is_some() {
                continue;
            }
            let forge_interval = s["team_attack_boost_interval"].as_f64();
            if forge_interval.is_some() {
                let first = a.ready_tick
                    + u64::from(ceil_ticks(stat(s, "team_attack_boost_first_delay", 4.)));
                a.card_state.special.forge.request(first);
                if !a.card_state.special.forge.ready(tick, a.action_blockers()) {
                    continue;
                }
            } else if a.disabled() {
                continue;
            }
            let ctx = self.context(id);
            let a = &self.actors[&id];
            if let Some(interval) = forge_interval {
                let target = self
                    .actors
                    .values()
                    .filter(|b| {
                        b.team == team
                            && b.def.role == Role::Troop
                            && !b.def.is_revival_form()
                            && b.card_state.special.forged <= 1.
                            && Body::from(*b).allows(team, pos)
                            && !self.classic.grants.iter().any(|g| g.target == b.id)
                            && !self
                                .classic
                                .casts
                                .iter()
                                .any(|j| matches!(j.stage,Stage::Forge(v) if v==b.id))
                    })
                    .min_by(|x, y| {
                        let cost =
                            |b: &crate::Actor| stat(&super::roster::rules()[b.def.key], "cost", 0.);
                        cost(y)
                            .total_cmp(&cost(x))
                            .then_with(|| (x.pos - pos).length().total_cmp(&(y.pos - pos).length()))
                            .then(x.id.cmp(&y.id))
                    })
                    .map(|b| b.id);
                if let Some(target) = target {
                    let a = self.actors.get_mut(&id).unwrap();
                    a.card_state
                        .special
                        .forge
                        .complete(Some(tick + u64::from(ceil_ticks(interval))));
                    let end = tick
                        + u64::from(ceil_ticks(stat(s, "team_attack_boost_forge_duration", 1.)));
                    a.card_state
                        .begin_preparation("ornn_forge", tick, end, end, false);
                    self.classic.casts.push(Pending {
                        ctx,
                        spec: s,
                        due: tick
                            + u64::from(ceil_ticks(stat(
                                s,
                                "team_attack_boost_release_time",
                                0.65,
                            ))),
                        stage: Stage::Forge(target),
                    });
                }
                continue;
            }
            let charge = a.card_state.mobility.prepared_charge.map(|p| p.skill);
            let reach = if let Some(sk) = charge {
                stat(sk, "charge_attack_range", 0.)
            } else if !a.card_state.mobility.rush_used && s.get("rush_distance").is_some() {
                stat(s, "rush_distance", 0.)
            } else if a.card_state.mobility.marched >= stat(s, "charge_distance", f64::INFINITY) {
                stat(s, "charge_attack_range", 0.)
            } else {
                stat(s, "auto_pull_range", 0.)
            };
            if reach == 0. {
                continue;
            }
            let range = TargetRange::new(reach);
            let bound = inherited
                .and_then(|id| self.actors.get(&id))
                .map(Body::from)
                .filter(|b| range.can_release(a, *b));
            let Some(b) = bound.or_else(|| {
                self.actors
                    .values()
                    .map(Body::from)
                    .filter(|b| b.eligible(a))
                    .map(|b| (b, gap(a, b)))
                    .filter(|(_, g)| range.can_start(*g))
                    .min_by(|(a, g), (b, h)| g.total_cmp(h).then(a.id.cmp(&b.id)))
                    .map(|(b, _)| b)
            }) else {
                continue;
            };
            let dir = (b.pos - pos).unit().unwrap_or(a.facing);
            let ctx = Origin {
                direction: dir,
                ..ctx
            };
            let target = b.id;
            if s.get("auto_pull_range").is_some() {
                if b.role != Role::Troop || gap(a, b) < stat(s, "auto_pull_min_range", 0.) {
                    continue;
                }
                let due = tick + u64::from(ceil_ticks(stat(s, "auto_pull_windup", 1.)));
                let a = self.actors.get_mut(&id).unwrap();
                a.facing = dir;
                let lock_until = due
                    + u64::from(ceil_ticks(
                        stat(s, "auto_pull_flight", 0.3) + stat(s, "auto_pull_duration", 0.3),
                    ));
                a.card_state
                    .begin_preparation("auto_pull", tick, due, lock_until, false);
                self.classic.casts.push(Pending {
                    ctx,
                    spec: s,
                    due,
                    stage: Stage::HookLaunch(target),
                });
            } else if s.get("rush_distance").is_some() {
                if !self.can_rush(id, b) {
                    continue;
                }
                let a = self.actors.get_mut(&id).unwrap();
                a.facing = dir;
                a.target = Some(target);
                a.cancel_attack();
                let due = tick + u64::from(ceil_ticks(stat(s, "rush_prepare_time", 2.5)));
                a.card_state
                    .begin_preparation("rush_prepare", tick, due, due, true);
                a.card_state.cast.end = due;
                self.classic.casts.push(Pending {
                    ctx,
                    spec: s,
                    due,
                    stage: Stage::Charge(Some(target), Kind::Herald),
                });
            } else {
                let a = self.actors.get_mut(&id).unwrap();
                a.card_state.mobility.marched = 0.;
                a.card_state.mobility.prepared_charge = None;
                self.start_sweep(
                    ctx,
                    charge.unwrap_or(s),
                    if charge.is_some() {
                        Kind::Xin
                    } else {
                        Kind::Kick
                    },
                    Some(target),
                );
            }
        }
    }
    pub(super) fn launch_hook(&mut self, ctx: Origin, s: &'static Value, target: Id) {
        let a = &self.actors[&ctx.caster];
        let range = TargetRange::new(stat(s, "auto_pull_range", 0.))
            .with_break_range(s["auto_pull_break_range"].as_f64());
        let Some(b) = self.actors.get(&target).filter(|b| {
            let body = Body::from(*b);
            !a.disabled()
                && body.role == Role::Troop
                && !body.in_attack_range(a)
                && range.can_release(a, body)
        }) else {
            // No hook left the hand, so there is no flight or return lock.
            let state = &mut self.actors.get_mut(&ctx.caster).unwrap().card_state;
            state.cast.preparation = None;
            state.presentation.visual_action = None;
            return;
        };
        let source = a.action_origin();
        let origin = a.pos;
        let impact = self.tick + u64::from(ceil_ticks(stat(s, "auto_pull_flight", 0.3)));
        self.effect_paths.push(crate::model::EffectPath {
            source_kind: None,
            owner: ctx.caster,
            team: ctx.team,
            kind: "hook",
            pose: None,
            target: Some(target),
            path: vec![a.pos, b.pos],
            start: self.tick,
            impact,
            end: impact + u64::from(ceil_ticks(stat(s, "auto_pull_duration", 0.3))),
        });
        self.classic.casts.push(Pending {
            ctx,
            spec: s,
            due: impact,
            stage: Stage::Pull(target, source),
        });
        self.action_phase(source, "pull:start", origin, None);
    }
    pub(super) fn finish_hook(
        &mut self,
        ctx: Origin,
        s: &'static Value,
        target: Id,
        source: crate::ActionOrigin,
        changes: &mut Vec<Change>,
    ) {
        let Some(b) = self.actors.get(&target) else {
            return;
        };
        if !Body::from(b).allows(ctx.team, ctx.origin) {
            return;
        }
        if let Some(path) = self.effect_paths.iter_mut().find(|p| {
            p.kind == "hook"
                && p.owner == ctx.caster
                && p.target == Some(target)
                && p.impact == self.tick
        }) {
            // The return is anchored at contact and has no outbound wake.
            path.path.truncate(2);
            path.path[1] = b.pos;
        }
        let contact = b.pos;
        let dist = (contact - ctx.origin).length();
        let offset = self
            .actors
            .get(&ctx.caster)
            .map_or_else(|| s["radius"].as_f64().unwrap(), |a| a.def.radius)
            + b.def.radius
            + 1.;
        let dir = (b.pos - ctx.origin).unit().unwrap_or(ctx.direction);
        if !self.consume_effect_shield(target, changes) {
            self.action_phase(source, "pull:hit", contact, Some(target));
            let _ = self.resolve_motion(
                target,
                ctx.origin,
                dir,
                Motion::Pull {
                    offset,
                    search_radius: offset + 10.,
                    speed: ((dist - offset) / stat(s, "auto_pull_duration", 0.3)).max(1.),
                },
                self.tick,
                s,
            );
        }
    }
    pub(super) fn release_forge(&mut self, ctx: Origin, s: &'static Value, target: Id) {
        let Some(b) = self.actors.get(&target) else {
            return;
        };
        if self.actors[&ctx.caster].disabled()
            || b.team != ctx.team
            || !Body::from(b).allows(ctx.team, ctx.source_pos)
        {
            return;
        }
        let sound = self.actors[&ctx.caster].action_origin();
        self.classic.grants.push(Grant {
            origin: ctx.source_pos,
            sound,
            target,
            start: self.tick,
            due: self.tick
                + flight_ticks(
                    (s["team_attack_boost_flight_delay"].as_f64().unwrap()
                        + (b.pos - ctx.origin).length()
                            / s["team_attack_boost_flight_speed"].as_f64().unwrap())
                    .min(s["team_attack_boost_flight_max_duration"].as_f64().unwrap()),
                ),
            multiplier: stat(s, "team_attack_boost_multiplier", 1.),
        });
        self.unit_phase(ctx.caster, "forge:strike", None);
    }
}
