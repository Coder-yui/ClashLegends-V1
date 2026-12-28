use super::{
    roster::rules,
    units::{stat, unit},
};
use crate::time::ceil_ticks;
use crate::{targeting::Body, vitals::Change, Actor, Battle, Id, Point, Role, Team};
mod config;
pub(crate) use config::Production;
use config::Side;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Birth {
    pub key: &'static str,
    pub due: u64,
    pub offset: Point,
    pub delay: u32,
}
#[derive(Clone, Copy)]
pub(crate) struct Death {
    pub owner_seat: usize,
    pub killed_by: Option<usize>,
    lethal_source: Option<Id>,
    pub sound: crate::ActionOrigin,
    pub key: &'static str,
    pub role: Role,
    pub team: Team,
    pub pos: Point,
    pub suppress_enemy: bool,
    pub burst_reward: u8,
}

pub(crate) struct DeathBurst {
    death: usize,
    targets: Vec<Id>,
    execute: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SummonFlight {
    pub source_airborne: bool,
    pub airborne: bool,
    pub source_scale: f64,
    pub source: Id,
    pub origin: Point,
    pub destination: Point,
    pub start: u64,
    pub arrival: u64,
}
pub(crate) struct ReleasedSummon {
    pub view: SummonFlight,
    team: Team,
    birth: Birth,
}

#[derive(Clone, Copy)]
struct Site {
    pos: Point,
    team: Team,
    radius: f64,
}
impl From<&Actor> for Site {
    fn from(a: &Actor) -> Self {
        Self {
            pos: a.pos,
            team: a.team,
            radius: a.def.radius,
        }
    }
}
fn offset(
    a: Site,
    child_radius: f64,
    i: usize,
    count: usize,
    side: Side,
    distance: f64,
    crossings: &crate::bridges::Crossings,
) -> Point {
    let gap = a.radius + child_radius + 3.;

    match side {
        Side::MapSide => Point::new(
            crossings.spawn_side(a.pos.x, a.team) * gap,
            (i as f64 - (count - 1) as f64 / 2.) * (child_radius * 2. + 3.),
        ),
        Side::Bilateral => Point::new(if i % 2 == 0 { -distance } else { distance }, 0.),
        Side::Below => Point::new(0., if a.team == Team::Blue { gap } else { -gap }),
        Side::Center => Point::default(),
        Side::Ring => {
            let angle = std::f64::consts::TAU * i as f64 / count as f64;
            Point::new(angle.cos(), angle.sin()) * gap
        }
    }
}
impl Battle {
    pub(super) fn summon_offset(
        &self,
        ctx: crate::timeline::Origin,
        spec: &serde_json::Value,
        index: u8,
        radius: f64,
    ) -> Point {
        if let Some(forward) = spec["spawn_forward_distance"].as_f64() {
            return ctx.direction * forward;
        }
        offset(
            Site {
                pos: ctx.origin,
                team: ctx.team,
                radius: self.actors.get(&ctx.caster).map_or(0., |a| a.def.radius),
            },
            radius,
            index as usize,
            stat(spec, "spawn_count", 1.) as usize,
            Side::from_rule(spec["spawn_side"].as_str().unwrap_or("ring")),
            stat(spec, "spawn_distance", 0.),
            &self.crossings,
        )
    }
    fn born(&mut self, owner: Id, team: Team, pos: Point, b: Birth) {
        if let Ok(id) = self.spawn_near(team, pos + b.offset, unit(b.key)) {
            self.actors.get_mut(&id).unwrap().ready_tick = self.tick + u64::from(b.delay);
            if matches!(b.key, "voidfish" | "voidmite") {
                self.actors
                    .get_mut(&id)
                    .unwrap()
                    .card_state
                    .presentation
                    .visual_action = Some((
                    "scatter_birth",
                    self.tick,
                    self.tick + u64::from(b.delay.max(1)),
                ));
            }
            self.summoned(owner, id);
        }
    }
    pub(crate) fn advance_production(&mut self) {
        let mut sequences = vec![];
        let mut born = vec![];
        for entry in std::mem::take(&mut self.classic.pending_births) {
            if entry.3.due <= self.tick {
                born.push(entry);
            } else {
                self.classic.pending_births.push(entry);
            }
        }
        self.classic.summon_flights.retain(|f| {
            if f.view.arrival > self.tick {
                return true;
            }
            born.push((f.view.source, f.team, f.view.destination, f.birth));
            false
        });
        let mut launches = Vec::new();
        for a in self.actors.values_mut() {
            if a.production.is_none() || a.ready_tick > self.tick || a.hp <= 0 {
                continue;
            }
            let active = a.action_blockers();
            let site = Site::from(&*a);
            let Some(s) = a.production.as_mut().and_then(|p| p.summons.as_mut()) else {
                continue;
            };
            if s.clock.trigger.blocked_by.intersects(active) {
                for member in &mut s.waiting {
                    member.due += 1;
                }
                continue;
            }
            if s.clock.take_due(self.tick, a.ready_tick, active) {
                sequences.push(a.id);
                let wave = &s.waves[s.wave];
                s.wave = (s.wave + 1) % s.waves.len();
                for (i, member) in wave.iter().enumerate() {
                    s.waiting.push(Birth {
                        key: member.key,
                        delay: member.deploy,
                        offset: offset(
                            site,
                            member.radius,
                            i,
                            wave.len(),
                            s.side,
                            s.distance,
                            &self.crossings,
                        ),
                        due: self.tick + i as u64 * s.stagger,
                    });
                }
            }
            s.waiting.retain(|b| {
                if b.due > self.tick {
                    return true;
                }
                if s.flight > 0 {
                    launches.push((a.id, a.team, a.pos, *b, s.flight));
                } else {
                    born.push((a.id, a.team, a.pos, *b));
                }
                false
            });
        }
        for (source, team, origin, mut birth, duration) in launches {
            let child = unit(birth.key);
            let actor = &self.actors[&source];
            if let Ok(destination) = self.spawn_point(team, origin + birth.offset, &child) {
                birth.offset = Point::default();
                self.classic.summon_flights.push(ReleasedSummon {
                    view: SummonFlight {
                        source,
                        origin,
                        destination,
                        start: self.tick,
                        arrival: self.tick + duration,
                        source_airborne: actor.def.layer == crate::Layer::Air,
                        airborne: child.layer == crate::Layer::Air,
                        source_scale: actor.def.rules.map_or(1., |s| {
                            actor.def.radius / stat(s, "radius", actor.def.radius)
                        }),
                    },
                    team,
                    birth,
                });
            }
        }
        for id in sequences {
            self.unit_phase(id, "summon:start", None);
        }
        for (id, team, pos, b) in born {
            self.born(id, team, pos, b);
        }
    }
    pub(crate) fn card_death(&mut self, a: &Actor, blasts: &mut Vec<DeathBurst>) {
        if let Some(channel) = a.card_state.cast.channel {
            let _ = self.remove_control(channel.target, crate::Control::Stun, a.id);
        }
        let death = self.classic.deaths.len();
        self.classic.deaths.push(Death {
            owner_seat: self.owners.get(&a.id).copied().unwrap_or(a.team.index()),
            killed_by: a.killed_by,
            lethal_source: a.lethal_source,
            sound: a.action_origin(),
            key: a.def.key,
            role: a.def.role,
            team: a.team,
            pos: a.pos,
            suppress_enemy: a.card_state.lifecycle.skip_reward,
            burst_reward: 0,
        });
        if let Some((until, source, team, r)) = a.card_state.lifecycle.conversion {
            if self.tick <= until && a.def.role != Role::Nexus {
                let key = r[if a.def.role.structure() {
                    "assist_conversion_building_id"
                } else {
                    "assist_conversion_unit_id"
                }]
                .as_str()
                .unwrap();
                self.born(
                    source,
                    team,
                    a.pos,
                    Birth {
                        key,
                        due: self.tick,
                        offset: Point::default(),
                        delay: ceil_ticks(stat(&rules()[key], "deploy_time", 1.)),
                    },
                );
            }
        }
        let Some(s) = a.def.rules else {
            return;
        };
        if let Some(key) = s["death_spawn_id"].as_str() {
            let count = stat(s, "death_spawn_count", 1.) as usize;
            for i in 0..count {
                let mut displacement = offset(
                    Site::from(a),
                    stat(&rules()[key], "radius", 14.),
                    i,
                    count,
                    Side::from_rule(s["death_spawn_side"].as_str().unwrap_or("ring")),
                    0.,
                    &self.crossings,
                );
                if let Some(spread) = s["death_spawn_spread"].as_f64() {
                    let angle = std::f64::consts::TAU * i as f64 / count as f64;
                    displacement = Point::new(angle.cos(), angle.sin()) * spread;
                }
                self.classic.pending_births.push((
                    a.id,
                    a.team,
                    a.pos,
                    Birth {
                        key,
                        due: self.tick
                            + (u64::from(ceil_ticks(stat(s, "death_spawn_duration", 0.)))
                                * i as u64)
                                / (count.saturating_sub(1).max(1) as u64),
                        offset: displacement,
                        delay: ceil_ticks(stat(
                            s,
                            "death_spawn_deploy_time",
                            stat(&rules()[key], "deploy_time", 1.),
                        )),
                    },
                ));
            }
        }
        if let Some(radius) = s["death_burst_radius"].as_f64() {
            let area = crate::Shape::Circle { radius };
            let targets = self
                .actors
                .values()
                .filter(|b| {
                    b.hp > 0
                        && b.team != a.team
                        && b.def.layer == crate::Layer::Ground
                        && Body::from(*b).allows(a.team, a.pos)
                        && area.hits(b.pos - a.pos, a.facing, b.def.radius)
                })
                .map(|b| b.id)
                .collect();
            blasts.push(DeathBurst {
                death,
                targets,
                execute: a.card_state.lifecycle.blast_ratio,
            });
        }
    }

    pub(crate) fn resolve_death_burst(&mut self, burst: DeathBurst) {
        // The footprint is locked at death. An earlier burst in this batch may
        // already have removed a victim. Only this burst's hits can earn gold.
        let death = self.classic.deaths[burst.death];
        let s = &rules()[death.key];
        let source = death.sound.owner;
        let mut changes = Vec::new();
        let damage = stat(s, "death_burst_damage", 0.) as i32;
        for target in burst.targets {
            let Some(b) = self.actors.get(&target) else {
                continue;
            };
            let (position, radius, role) = (b.pos, b.def.radius, b.def.role);
            if self.consume_effect_shield(target, &mut changes) {
                continue;
            }
            changes.push(Change::delivered(source, target, -damage));
            if let Some(ratio) = burst.execute {
                self.emit(crate::Fact::SpellContact {
                    key: death.key,
                    direction: (position - death.pos).unit(),
                    radius: Some(radius),
                    target,
                    position,
                });
                if role == Role::Troop {
                    changes.push(Change::execute(source, target, ratio));
                }
            }
        }
        let start = self.classic.deaths.len();
        self.commit(changes);
        if self.classic.deaths[start..]
            .iter()
            .any(|d| d.lethal_source == Some(source) && d.team != death.team)
        {
            self.classic.deaths[burst.death].burst_reward = stat(s, "death_burst_reward", 0.) as u8;
        }
    }
}

impl Actor {
    pub(super) fn income_bar(&self, now: u64) -> Option<(f64, f64)> {
        let (period, _) = self.production.as_ref()?.income.as_ref()?;
        (now >= self.ready_tick).then(|| period.progress(now, self.ready_tick))
    }

    pub(crate) fn basic_production(&mut self, tick: u64) -> Option<crate::SpawnBatch> {
        self.production.as_ref()?.basic.as_ref()?;
        let active = self.action_blockers();
        let (period, batch) = self.production.as_mut()?.basic.as_mut()?;
        period
            .take_due(tick, self.ready_tick, active)
            .then_some(*batch)
    }
}
impl super::ClassicMatch {
    pub(super) fn grant_building_gold(
        &mut self,
        seat: usize,
        source: crate::ActionOrigin,
        position: Point,
        amount: u8,
    ) {
        let player = &mut self.players[seat];
        let before = player.gold;
        player.gold = before.saturating_add(amount).min(10);
        // The workbench previews each reward even after passive regen caps its dummy wallet.
        let gained = if self.laboratory {
            amount
        } else {
            player.gold - before
        };
        if gained > 0 {
            self.battle.emit(crate::Fact::GoldReward {
                source,
                position,
                amount: gained,
            });
        }
    }

    pub(super) fn collect_income(&mut self) {
        let now = self.tick();
        let mut payouts = Vec::new();
        for a in self.battle.actors.values_mut() {
            if a.production.is_none() || a.ready_tick > now {
                continue;
            }
            let active = a.action_blockers();
            if let Some((period, amount)) = a.production.as_mut().and_then(|p| p.income.as_mut()) {
                if period.take_due(now, a.ready_tick, active) {
                    let amount = *amount;
                    payouts.push((a.action_origin(), a.pos, amount));
                }
            }
        }
        for (source, position, amount) in payouts {
            let seat = self
                .battle
                .owners
                .get(&source.owner)
                .copied()
                .unwrap_or(source.team.index());
            self.grant_building_gold(seat, source, position, amount);
        }
    }
}
