use crate::{
    model::Flight, movement, Activity, Battle, Control, Error, Fact, Id, Point, Team,
    TICKS_PER_SECOND,
};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MotionKind {
    Forced,
    Knockback,
    Dash,
}
#[derive(Clone, Copy, Debug)]
pub(crate) struct TravelPolicy {
    explicit_interrupts: bool,
    // A self-initiated follow-through also uses Forced travel, but is not a control.
    external_force: bool,
    pub cross_obstacles: bool,
    pub unstoppable: bool,
    pub suppress_movement_slow: bool,
    pub suppress_attraction: bool,
    pub interrupts: crate::control_rules::Blockers,
}
impl Flight {
    /// A timed follow-through and an external pull both use Forced travel.
    /// Only the former belongs to the running unit's own action.
    pub(crate) fn autonomous(self) -> bool {
        self.kind == MotionKind::Dash
            || (self.kind == MotionKind::Forced && !self.policy.external_force)
    }
}

impl TravelPolicy {
    pub fn from_rule(rule: &serde_json::Value, kind: &str) -> Self {
        use crate::control_rules::{Blockers, Cause, SkillPhase};
        let settings = &rule["motion"][kind];
        let mut interrupts = if let Some(list) = settings.get("interrupt_on") {
            Blockers::parse(list, false).expect("validated motion interrupt policy")
        } else if kind == "dash" {
            Blockers::cast_interrupts(rule, SkillPhase::Traversal)
                .expect("validated traversal policy")
        } else {
            Blockers::default()
        };
        interrupts.insert(Cause::Stasis);
        Self {
            unstoppable: kind == "dash" && settings["unstoppable"] == true,
            suppress_movement_slow: settings["suppress_movement_slow"] == true,
            suppress_attraction: settings["suppress_attraction"] == true,
            external_force: matches!(kind, "forced" | "pull"),
            explicit_interrupts: settings.get("interrupt_on").is_some(),
            cross_obstacles: settings["cross_obstacles"]
                .as_bool()
                .unwrap_or(kind != "knockback"),
            interrupts,
        }
    }
    fn rejects_replacement(self, cause: crate::control_rules::Cause) -> bool {
        self.explicit_interrupts && !self.interrupts.contains(cause)
    }
    fn landing(
        self,
        q: &crate::space::Query,
        start: Point,
        dir: Point,
        distance: f64,
        extension: f64,
    ) -> Option<Point> {
        if self.cross_obstacles {
            q.landing(start, dir, distance, extension)
        } else {
            let end = q.clip_travel(start, start + dir * distance);
            q.legal(end).then_some(end)
        }
    }
}

impl Battle {
    /// External forced motion. Direction, distance and speed come from a resolved
    /// server effect. Invalid replacements preserve the active trajectory.
    pub fn displace(
        &mut self,
        id: Id,
        direction: Point,
        distance: f64,
        speed: f64,
        extension: f64,
    ) -> Result<Point, Error> {
        self.begin_displacement(
            id,
            direction,
            distance,
            speed,
            extension,
            self.tick + 1,
            &serde_json::Value::Null,
        )
    }
    pub(crate) fn begin_displacement(
        &mut self,
        id: Id,
        direction: Point,
        distance: f64,
        speed: f64,
        extension: f64,
        first_tick: u64,
        rule: &serde_json::Value,
    ) -> Result<Point, Error> {
        let end = self.start_flight(
            id,
            direction,
            distance,
            speed,
            extension,
            first_tick,
            MotionKind::Forced,
            TravelPolicy::from_rule(rule, "forced"),
        )?;
        self.actors.get_mut(&id).unwrap().last_combat_tick = Some(self.tick);
        Ok(end)
    }
    pub(crate) fn start_flight(
        &mut self,
        id: Id,
        direction: Point,
        distance: f64,
        speed: f64,
        extension: f64,
        first_tick: u64,
        kind: MotionKind,
        policy: TravelPolicy,
    ) -> Result<Point, Error> {
        let dir = direction.unit().ok_or(Error::InvalidDirection)?;
        if ![
            distance,
            speed,
            extension,
            distance + extension,
            distance / speed,
        ]
        .iter()
        .all(|v| v.is_finite())
            || distance <= 0.
            || speed <= 0.
            || extension < 0.
        {
            return Err(Error::InvalidMotion);
        }
        let a = self.actors.get(&id).ok_or(Error::NoTarget)?;
        if a.has(Control::Stasis) || a.def.role.structure() {
            return Err(Error::Controlled);
        }
        if policy.external_force && self.resists(id, crate::resistance::Incoming::Hard) {
            return Err(Error::Controlled);
        }
        let a = &self.actors[&id];
        if kind == MotionKind::Forced
            && a.flight.is_some_and(|f| {
                f.policy
                    .rejects_replacement(crate::control_rules::Cause::OtherMotion)
            })
        {
            return Err(Error::Controlled);
        }
        let blocks = movement::blockers(&self.actors);
        let q = movement::query(&self.map, &blocks, a);
        let end = policy
            .landing(&q, a.pos, dir, distance, extension)
            .ok_or(Error::InvalidPoint)?;
        let duration = (distance / speed * TICKS_PER_SECOND as f64).ceil() as u64;
        let lock_until = first_tick.saturating_add(duration.saturating_sub(1));
        let a = self.actors.get_mut(&id).unwrap();
        a.contact.rejoin |= kind != MotionKind::Knockback;
        a.flight = Some(Flight {
            policy,
            kind,
            end,
            step: crate::time::per_tick(speed),
            lock_until: if kind == MotionKind::Dash {
                first_tick
            } else {
                lock_until
            },
        });
        a.cancel_attack();
        a.route_goal = None;
        a.march_x = None;
        a.activity = Activity::Displaced;
        self.emit(Fact::Displaced(id, end));
        Ok(end)
    }
}
#[derive(Clone, Copy, Debug)]
pub enum Motion {
    Dash {
        distance: f64,
        speed: f64,
        extension: f64,
    },
    Blink {
        distance: f64,
        extension: f64,
    },
    Knockback {
        distance: f64,
        ticks: u32,
        mass_cap: f64,
    },
    Pull {
        offset: f64,
        search_radius: f64,
        speed: f64,
    },
}
impl Motion {
    pub(crate) fn valid(self) -> bool {
        let pos = |v: f64| v.is_finite() && v > 0.;
        let nonneg = |v: f64| v.is_finite() && v >= 0.;
        match self {
            Self::Dash {
                distance,
                speed,
                extension,
            } => pos(distance) && pos(speed) && nonneg(extension),
            Self::Blink {
                distance,
                extension,
            } => pos(distance) && nonneg(extension),
            Self::Knockback {
                distance,
                ticks,
                mass_cap,
            } => pos(distance) && ticks > 0 && pos(mass_cap),
            Self::Pull {
                offset,
                search_radius,
                speed,
            } => nonneg(offset) && pos(search_radius) && pos(speed),
        }
    }
    pub(crate) fn autonomous(self) -> bool {
        matches!(self, Self::Dash { .. } | Self::Blink { .. })
    }
}
impl Battle {
    pub(crate) fn blink_to(
        &mut self,
        id: Id,
        desired: Point,
        rule: &serde_json::Value,
    ) -> Result<Point, Error> {
        let a = self.actors.get(&id).ok_or(Error::NoTarget)?;
        let blocks = movement::blockers(&self.actors);
        let q = movement::query(&self.map, &blocks, a);
        let policy = TravelPolicy::from_rule(rule, "blink");
        let preferred = if policy.cross_obstacles {
            desired
        } else {
            q.clip_travel(a.pos, desired)
        };
        let end = q
            .nearest(preferred, if a.team == Team::Blue { -1. } else { 1. })
            .ok_or(Error::InvalidPoint)?;
        let a = self.actors.get_mut(&id).unwrap();
        a.pos = end;
        a.contact.rejoin = true;
        a.flight = None;
        a.route_goal = None;
        a.march_x = None;
        a.cancel_attack();
        self.emit(Fact::Blinked(id, end));
        Ok(end)
    }
    /// Resolve an authoritative effect. Origin is the cast point. Facing is
    /// the released aim, independent of the direction a pulled target faces.
    pub fn motion(
        &mut self,
        id: Id,
        origin: Point,
        facing: Point,
        spec: Motion,
    ) -> Result<Point, Error> {
        self.resolve_motion(
            id,
            origin,
            facing,
            spec,
            self.tick + 1,
            &serde_json::Value::Null,
        )
    }
    pub(crate) fn resolve_motion(
        &mut self,
        id: Id,
        origin: Point,
        facing: Point,
        spec: Motion,
        first: u64,
        rule: &serde_json::Value,
    ) -> Result<Point, Error> {
        if !spec.valid() || !origin.finite() {
            return Err(Error::InvalidMotion);
        }
        let dir = facing.unit().ok_or(Error::InvalidDirection)?;
        let a = self.actors.get(&id).ok_or(Error::NoTarget)?;
        if a.def.role.structure()
            || a.has(Control::Stasis)
            || (spec.autonomous() && (a.has(Control::Root) || a.disabled()))
        {
            return Err(Error::Controlled);
        }
        if matches!(spec, Motion::Knockback { .. })
            && self.resists(id, crate::resistance::Incoming::Hard)
        {
            return Err(Error::Controlled);
        }
        let a = &self.actors[&id];
        let blocks = movement::blockers(&self.actors);
        let q = movement::query(&self.map, &blocks, a);
        let forward = if a.team == Team::Blue { -1. } else { 1. };
        match spec {
            Motion::Blink {
                distance,
                extension,
            } => {
                let end = TravelPolicy::from_rule(rule, "blink")
                    .landing(&q, a.pos, dir, distance, extension)
                    .ok_or(Error::InvalidPoint)?;
                self.blink_to(id, end, rule)
            }
            Motion::Dash {
                distance,
                speed,
                extension,
            } => self.start_flight(
                id,
                dir,
                distance,
                speed,
                extension,
                first,
                MotionKind::Dash,
                TravelPolicy::from_rule(rule, "dash"),
            ),
            Motion::Pull {
                offset,
                search_radius,
                speed,
            } => {
                let preferred = origin + dir * offset;
                let end = if offset <= search_radius && q.legal(preferred) {
                    Some(preferred)
                } else {
                    q.nearest(origin, forward)
                        .filter(|p| (*p - origin).length() <= search_radius)
                };
                let delta = end.unwrap_or(preferred) - a.pos;
                let heading = delta.unit().ok_or(Error::InvalidMotion)?;
                let end = self.start_flight(
                    id,
                    heading,
                    delta.length(),
                    speed,
                    if end.is_none() {
                        search_radius + a.def.radius + 2.
                    } else {
                        0.
                    },
                    first,
                    MotionKind::Forced,
                    TravelPolicy::from_rule(rule, "pull"),
                )?;
                self.actors.get_mut(&id).unwrap().last_combat_tick = Some(self.tick);
                Ok(end)
            }
            Motion::Knockback {
                distance,
                ticks,
                mass_cap,
            } => {
                if a.card_state.mobility.sweep.is_none()
                    && a.flight.is_some_and(|f| {
                        f.policy
                            .rejects_replacement(crate::control_rules::Cause::Knockback)
                    })
                {
                    return Err(Error::Controlled);
                }
                let pos = q.nearest(a.pos, forward).ok_or(Error::InvalidPoint)?;
                let direction = (pos - origin).unit().unwrap_or(Point::new(0., -forward));
                let length = distance * (4. / a.def.mass.max(1.)).clamp(0.35, mass_cap.max(0.35));
                let policy = TravelPolicy::from_rule(rule, "knockback");
                let end = if policy.cross_obstacles {
                    policy
                        .landing(&q, pos, direction, length, 0.)
                        .ok_or(Error::InvalidPoint)?
                } else {
                    pos + direction * length
                };
                if !end.finite() {
                    return Err(Error::InvalidMotion);
                }
                let a = self.actors.get_mut(&id).unwrap();
                a.last_combat_tick = Some(self.tick);
                a.pos = pos;
                a.route_goal = None;
                a.march_x = None;
                a.activity = Activity::Displaced;
                let stage = a.current_action_stage(self.tick);
                if let Some(sweep) = &mut a.card_state.mobility.sweep {
                    sweep.on_knockback(a.flight);
                }
                a.flight = Some(Flight {
                    policy,
                    kind: MotionKind::Knockback,
                    end,
                    step: length / f64::from(ticks),
                    lock_until: first + u64::from(ticks) - 1,
                });
                self.interrupt_actions(id, crate::control_rules::Cause::Knockback, stage);
                self.emit(Fact::Displaced(id, end));
                Ok(end)
            }
        }
    }
}
