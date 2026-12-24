//! Timers and child creation shared by cards, summoned structures and waves.
use crate::{classic::units, Activity, Actor, Battle, Control, Fact, Id, Point, Team, UnitDef};

impl Actor {
    // Only count quiet time after combat has resolved a lost windup or recovery.
    pub(crate) fn check_sleep_delay(&mut self, view: &crate::targeting::Perception, tick: u64) {
        let Some(cycle) = self.def.lifecycle.sleep else {
            return;
        };
        if self.activity != Activity::Idle
            || self.disabled()
            || view
                .bodies
                .values()
                .any(|&b| b.alerts(self, cycle.alert_range))
        {
            self.card_state.lifecycle.alert_lost_at = None;
            return;
        }
        let quiet = self.card_state.lifecycle.alert_lost_at.get_or_insert(tick);
        if tick - *quiet >= u64::from(cycle.delay) {
            self.card_state.lifecycle.alert_lost_at = None;
            self.target = None;
            self.activity = Activity::Folding;
        }
    }

    pub(crate) fn begin_deployment(&mut self, ticks: u32) {
        self.ready_tick = self.deploy_start + u64::from(ticks);
        self.activity = Activity::Deploying;
    }
}

#[derive(Clone, Copy, Debug)]
pub struct SpawnBatch {
    pub unit: fn() -> UnitDef,
    pub count: u8,
}
#[derive(Clone, Copy, Debug)]
pub struct SleepCycle {
    pub alert_range: f64,
    pub delay: u32,
    pub fold: u32,
    pub wake: u32,
    /// Per mille of normal health decay during stable sleep.
    pub decay_rate: i64,
}
#[derive(Clone, Copy, Debug, Default)]
pub struct Lifecycle {
    pub sleep: Option<SleepCycle>,
    pub footprint: u8,
    /// A decaying building loses its nominal maximum health over this period.
    pub decay_ticks: u32,
    pub production: Option<(u32, SpawnBatch)>,
    pub on_death: Option<SpawnBatch>,
    pub death_area: Option<crate::TimedArea>,
    pub rebirth: Option<crate::Rebirth>,
}
#[derive(Clone, Copy)]
pub(crate) struct Generation {
    source: Id,
    team: Team,
    pos: Point,
    radius: f64,
    batch: SpawnBatch,
}
impl Generation {
    pub fn from(a: &Actor, batch: SpawnBatch) -> Self {
        Self {
            source: a.id,
            team: a.team,
            pos: a.pos,
            radius: a.def.radius,
            batch,
        }
    }
}
impl Battle {
    pub(crate) fn summon(&mut self, g: Generation) {
        let def = (g.batch.unit)();
        let separation = 3.;
        let side = if g.pos.x < self.map.width * 0.5 {
            -1.
        } else {
            1.
        };
        for i in 0..g.batch.count {
            let offset = (f64::from(i) - (f64::from(g.batch.count) - 1.) / 2.)
                * (2. * def.radius + separation);
            let desired = g.pos + Point::new(side * (g.radius + def.radius + separation), -offset);
            if let Ok(child) = self.spawn_near(g.team, desired, def.clone()) {
                self.actors.get_mut(&child).unwrap().ready_tick = self.tick + 1;
                self.summoned(g.source, child);
            }
        }
    }
    pub fn spawn_near(&mut self, team: Team, pos: Point, def: UnitDef) -> Result<Id, crate::Error> {
        let point = self.spawn_point(team, pos, &def)?;
        self.spawn(team, point, def)
    }
    pub(crate) fn spawn_point(
        &self,
        team: Team,
        pos: Point,
        def: &UnitDef,
    ) -> Result<Point, crate::Error> {
        if !pos.finite() || !def.valid() {
            return Err(crate::Error::InvalidPoint);
        }
        let blocks = crate::movement::blockers(&self.actors);
        let q = self.placement_query(def, &blocks);
        q.nearest(pos, if team == Team::Blue { -1. } else { 1. })
            .ok_or(crate::Error::InvalidPoint)
    }
    // Resolve deadlines before spells can select targets on the boundary tick.
    pub(crate) fn finish_turret_transitions(&mut self) {
        let mut folded = Vec::new();
        for a in self.actors.values_mut() {
            let Some(cycle) = a.def.lifecycle.sleep else {
                continue;
            };
            let (ticks, next) = match a.activity {
                Activity::Folding => (cycle.fold, Activity::Dormant),
                Activity::Waking => (cycle.wake, Activity::Idle),
                _ => continue,
            };
            if self.tick >= a.since + u64::from(ticks) {
                a.activity = next;
                if next == Activity::Dormant {
                    folded.push(a.id);
                }
            }
        }
        for id in folded {
            self.recheck_projectiles_targeting(id);
        }
    }

    pub(crate) fn wake_turrets(&mut self) {
        use crate::targeting::Body;
        let mut wake = Vec::new();
        for a in self
            .actors
            .values()
            .filter(|a| a.activity == Activity::Dormant)
        {
            let Some(cycle) = a.def.lifecycle.sleep else {
                continue;
            };
            if self
                .actors
                .values()
                .any(|b| Body::from(b).alerts(a, cycle.alert_range))
            {
                wake.push(a.id);
            }
        }
        for id in wake {
            self.actors.get_mut(&id).unwrap().activity = Activity::Waking;
        }
    }

    pub(crate) fn lifecycle_step(&mut self) {
        let mut batches = vec![];
        for a in self.actors.values_mut() {
            if a.ready_tick > self.tick {
                continue;
            }
            let spec = a.def.lifecycle;
            if spec.decay_ticks > 0
                && !a.has(Control::Stasis)
                && !(a.card_state.status.aura_until > self.tick
                    && a.card_state
                        .status
                        .buff_spec
                        .is_some_and(|s| s["pause_lifespan"] == true))
            {
                // Preserve the same fractional remainder across sleep and wake.
                let rate = match spec.sleep {
                    Some(cycle) if a.activity == Activity::Dormant => cycle.decay_rate,
                    _ => 1000,
                };
                let period = i64::from(spec.decay_ticks) * 1000;
                a.decay_carry += i64::from(a.def.hp) * rate;
                let decay = (a.decay_carry + period / 2) / period;
                a.decay_carry -= decay * period;
                a.hp = (a.hp - decay as i32).max(0);
            }
            if a.hp == 0 {
                continue;
            }
            if let Some(batch) = a.basic_production(self.tick) {
                batches.push(Generation::from(a, batch));
            }
        }
        self.remove_dead();
        for g in batches {
            self.summon(g)
        }
    }
    pub(crate) fn remove_dead(&mut self) {
        let ids: Vec<_> = self
            .actors
            .values()
            .filter(|a| a.hp == 0)
            .map(|a| a.id)
            .collect();
        let mut batches = vec![];
        let mut blasts = vec![];
        for id in ids {
            if !self.actors.contains_key(&id) {
                continue;
            }
            self.recheck_projectiles_targeting(id);
            if self.native_death_form(id) || self.rebirth(id) {
                self.actors.get_mut(&id).unwrap().lethal_source = None;
                continue;
            }
            let a = self.actors.remove(&id).unwrap();
            if a.def.role.structure() || a.has(Control::Stasis) {
                for other in self.actors.values_mut() {
                    other.route_goal = None;
                }
            }
            // These death animations or map particles outlast the combat actor.
            // Record the final facing and origin so seeking into their tails works.
            let death_window = match a.def.key {
                "voidmite" => Some((27, 50)),
                // Last ember at 55/60 s. The omitted smoke column used to last 2.75 s.
                "apex_turret" => Some((16, 19)),
                "gold_ward" => Some((16, 16)),
                // Death and debris share a 2.5x clock. Keep the debris path after the rig exits.
                "sun_disc" => Some((16, 24)),
                "inhibitor" => Some((20, 114)),
                "princess_tower" => Some((16, 227)),
                "nexus" => Some((160, 1100)),
                _ => None,
            };
            if let Some((clip, tail)) = death_window {
                self.effect_paths.push(crate::model::EffectPath {
                    source_kind: None,
                    owner: id,
                    team: a.team,
                    kind: a.def.key,
                    target: None,
                    path: vec![a.pos],
                    start: self.tick,
                    impact: self.tick,
                    end: self.tick + tail,
                    pose: Some(crate::model::ReleasedPose {
                        facing: a.facing,
                        radius: a.def.radius,
                        cast_end: self.tick + clip,
                    }),
                });
            }
            if let Some(killer) = a.lethal_source {
                self.extend_form_on_kill(killer, &a);
            }
            self.card_death(&a, &mut blasts);
            if let Some(spawn) = a
                .card_state
                .lifecycle
                .death_spawn
                .filter(|s| self.tick < s.until)
            {
                // Deploy a fresh, unskilled unit at the death site. Only the seat carries over.
                if let Ok(child) = self.spawn_near(a.team, a.pos, units::unit(spawn.key)) {
                    self.actors
                        .get_mut(&child)
                        .unwrap()
                        .begin_deployment(units::deploy_ticks(spawn.key));
                    self.summoned(a.id, child);
                }
            }
            self.cancel_owned_areas(id);
            if let Some(spec) = a.def.lifecycle.death_area {
                if let Some(rules) = a.def.rules {
                    let mut sound = a.action_origin();
                    sound.owner = self.next_id;
                    for (field, phase) in [
                        ("death_transition_delay", "shrine:leap"),
                        ("death_shrine_delay", "shrine:start"),
                    ] {
                        if let Some(delay) = rules[field].as_f64() {
                            self.scheduled_phases.push((
                                self.tick + crate::time::nearest_ticks(delay),
                                sound,
                                phase,
                                a.pos,
                            ));
                        }
                    }
                }
                self.schedule_area(
                    crate::timeline::Origin {
                        caster: id,
                        team: a.team,
                        source_pos: a.pos,
                        origin: a.pos,
                        direction: a.facing,
                    },
                    spec,
                    a.def.key,
                );
            }

            if let Some(batch) = a.def.lifecycle.on_death {
                batches.push(Generation::from(&a, batch))
            }
            for other in self.actors.values_mut() {
                other.beam_remainders.remove(&id);
            }
            self.emit(Fact::Died(id));
        }
        for (sound, seat, position, reward, ids, changes) in blasts {
            self.commit(changes);
            if ids.iter().any(|id| !self.actors.contains_key(id)) {
                if reward > 0 {
                    self.action_phase(sound, "bounty:gain", position, None);
                }
                self.classic.gold_rewards[seat] =
                    self.classic.gold_rewards[seat].saturating_add(reward);
            }
        }
        for g in batches {
            self.summon(g)
        }
    }
}
