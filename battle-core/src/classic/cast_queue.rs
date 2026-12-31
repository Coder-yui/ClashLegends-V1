//! Deferred skill impacts. New jobs created while resolving a step are
//! queued for the next pass. Scheduling and caster lifetime are independent.
use super::units::stat;
use crate::{
    control_rules::{ActionStage, Blockers, Cause, SkillPhase},
    rule_schema::PulseOwner,
    targeting::Body,
    time::ceil_ticks,
    timeline::Origin,
    vitals::Change,
    Battle, Id,
};
use serde_json::Value;

#[derive(Clone, Copy)]
pub(crate) struct Pending {
    pub ctx: Origin,
    pub spec: &'static Value,
    pub due: u64,
    pub stage: Stage,
}
#[derive(Clone, Copy)]
pub(crate) enum Stage {
    Impact(super::CardAbility),
    Spin,
    Charge(Option<Id>, super::maneuvers::Kind),
    HookLaunch(Id),
    Pull(Id, crate::ActionOrigin),
    Forge(Id),
    Release(bool, u32),
    Pulse {
        owner: PulseOwner,
        until: u64,
        period: u64,
    },
    Snip(i32, &'static str),
    Spawn(u8),
    ExtraHit(Id, i32, crate::combat::StrikeType, crate::AttackContext),
    Sacrifice(Id, i32, crate::ActionOrigin),
}

/// A job may enqueue another job or interrupt a later job in this same step.
/// Keep both lists accessible to cancellation, but only drain the original batch.
#[derive(Default)]
pub(crate) struct CastQueue {
    pending: Vec<Pending>,
    resolving: Vec<Pending>,
}

impl CastQueue {
    pub(crate) fn push(&mut self, job: Pending) {
        self.pending.push(job);
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &Pending> {
        self.pending.iter()
    }

    pub(super) fn retain(&mut self, mut keep: impl FnMut(&Pending) -> bool) {
        self.pending.retain(&mut keep);
        self.resolving.retain(keep);
    }

    /// Rebirth preserves the entity ID but ends the old body's cast. Released
    /// areas, projectiles and other independent results have their own clock.
    pub(crate) fn cancel_unreleased(&mut self, id: Id) {
        self.retain(|job| {
            job.ctx.caster != id || job.stage.caster_requirement() != CasterRequirement::Casting
        });
    }

    fn begin_step(&mut self) {
        debug_assert!(self.resolving.is_empty());
        std::mem::swap(&mut self.resolving, &mut self.pending);
        self.resolving.reverse();
    }

    fn next_job(&mut self) -> Option<Pending> {
        self.resolving.pop()
    }
}

/// Whether an already scheduled segment still needs the caster. The
/// decision to schedule it (release or previous hit) belongs to its producer.
#[derive(Clone, Copy, PartialEq, Eq)]
enum CasterRequirement {
    Detached,
    Alive,
    Attached,
    Casting,
}

impl Stage {
    fn caster_requirement(self) -> CasterRequirement {
        match self {
            Self::Pull(..) | Self::Sacrifice(..) => CasterRequirement::Detached,
            Self::ExtraHit(..) => CasterRequirement::Alive,
            Self::Pulse {
                owner: PulseOwner::Status,
                ..
            } => CasterRequirement::Attached,
            Self::Impact(..)
            | Self::Spin
            | Self::Charge(..)
            | Self::HookLaunch(..)
            | Self::Forge(..)
            | Self::Release(..)
            | Self::Pulse {
                owner: PulseOwner::Cast,
                ..
            }
            | Self::Snip(..)
            | Self::Spawn(..) => CasterRequirement::Casting,
        }
    }
}

impl Pending {
    pub(super) fn interrupted_by(&self, cause: Cause) -> bool {
        if self.stage.caster_requirement() != CasterRequirement::Casting {
            return false;
        }
        let action = match self.stage {
            Stage::HookLaunch(..)
            | Stage::Forge(..)
            | Stage::Charge(_, super::maneuvers::Kind::Herald) => ActionStage::Preparation,
            _ => ActionStage::Skill(
                Blockers::cast_interrupts(self.spec, SkillPhase::Cast)
                    .expect("validated cast policy"),
            ),
        };
        action.interrupts(cause)
    }
}

impl Battle {
    // A committed contact outlives its caster. Record the endpoint before death.
    pub(crate) fn queue_sacrifice(&mut self, source: Id, target: Id, damage: i32) {
        self.unit_phase(source, "sacrifice:start", None);
        let to = &self.actors[&target];
        let from = &self.actors[&source];
        let dir = (to.pos - from.pos).unit().unwrap_or(from.facing);
        let landing = to.pos - dir * to.def.radius;
        let impact = self.tick
            + u64::from(ceil_ticks(
                from.def.rules.unwrap()["sacrifice_delay"].as_f64().unwrap(),
            ));
        self.effect_paths.push(crate::model::EffectPath {
            source_kind: Some(from.def.key),
            owner: source,
            team: from.team,
            kind: "sacrifice",
            // The jumper can grow and leave the field in the same step.
            // Its preceding body snapshot need not have the launch radius.
            pose: Some(crate::model::ReleasedPose {
                facing: dir,
                radius: from.def.radius,
                cast_end: impact,
            }),
            target: Some(target),
            path: vec![from.pos, landing],
            start: self.tick,
            impact,
            end: impact + 1,
        });
        let a = self.actors.get_mut(&source).unwrap();
        let s = a.def.rules.unwrap();
        self.classic.casts.push(Pending {
            ctx: Origin {
                caster: source,
                team: a.team,
                origin: landing,
                source_pos: a.pos,
                direction: dir,
            },
            spec: s,
            due: impact,
            stage: Stage::Sacrifice(target, damage, a.action_origin()),
        });
        a.hp = 0;
    }

    pub(super) fn schedule_ability(
        &mut self,
        ctx: Origin,
        ability: super::CardAbility,
        full: bool,
        stacks: usize,
        changes: &mut Vec<Change>,
    ) {
        let s = ability.spec;
        let window = ability.cast.windows[usize::from(full)];
        let delay = window.impact;
        if let Some(seq) = s["resource_hit_damage_sequences"]
            .get(stacks)
            .and_then(Value::as_array)
        {
            for (i, n) in seq.iter().enumerate() {
                let when = s["resource_hit_delay_sequences"][stacks][i]
                    .as_f64()
                    .unwrap();
                let due = self.tick + u64::from(ceil_ticks(when));
                if i == 0 {
                    self.actors
                        .get_mut(&ctx.caster)
                        .unwrap()
                        .card_state
                        .cast
                        .impact_tick = due;
                }
                self.classic.casts.push(Pending {
                    ctx,
                    spec: s,
                    due,
                    stage: Stage::Snip(
                        n.as_f64().unwrap() as i32,
                        if i + 1 == seq.len() {
                            "@hit_last"
                        } else if i == 0 {
                            "@hit_first"
                        } else {
                            "@hit_middle"
                        },
                    ),
                });
            }
            let a = self.actors.get_mut(&ctx.caster).unwrap();
            a.card_state.special.snip_heal = if full {
                stat(s, "full_resource_first_hit_heal", 0.) as i32
            } else {
                0
            };
            return;
        }
        if ability.kind == super::SkillKind::ForwardArea {
            let creation = window.creation;
            // Commands run after this tick's deferred jobs and zones. An
            // instant release must be independent before the next command.
            if creation == 0 {
                self.forward_release(ctx, s, full, delay, changes);
                return;
            }
            self.classic.casts.push(Pending {
                ctx,
                spec: s,
                due: self.tick + u64::from(creation),
                stage: Stage::Release(full, delay.saturating_sub(creation)),
            });
            return;
        }
        if delay > 0 {
            self.classic.casts.push(Pending {
                ctx,
                spec: s,
                due: self.tick + u64::from(delay),
                stage: Stage::Impact(ability),
            });
        } else {
            self.ability_impact(ctx, ability, changes);
        }
    }
    pub(crate) fn advance_casts(&mut self) {
        self.classic.casts.begin_step();
        let mut changes = vec![];
        while let Some(mut job) = self.classic.casts.next_job() {
            if let Stage::Charge(Some(target), super::maneuvers::Kind::Herald) = job.stage {
                let Some(a) = self.actors.get(&job.ctx.caster) else {
                    continue;
                };
                if !self
                    .actors
                    .get(&target)
                    .is_some_and(|b| b.hp > 0 && Body::from(b).eligible(a))
                {
                    self.cancel_rush(job.ctx.caster);
                    continue;
                }
            }
            let requirement = job.stage.caster_requirement();
            if requirement != CasterRequirement::Detached {
                let Some(a) = self.actors.get(&job.ctx.caster) else {
                    continue;
                };
                if a.hp <= 0 || (requirement == CasterRequirement::Casting && a.pose_locked()) {
                    continue;
                }
                if job.due <= self.tick {
                    job.ctx.origin = a.pos;
                    job.ctx.source_pos = a.pos;
                }
            }
            if job.due > self.tick {
                self.classic.casts.push(job);
                continue;
            }
            match job.stage {
                Stage::Sacrifice(id, damage, origin) => {
                    // A committed jump lands at its original point even if the
                    // building is gone or protected. Only a hit has a receiver.
                    let hit = self.actors.get(&id).is_some_and(|b| {
                        b.def.role.structure()
                            && Body::from(b).allows(job.ctx.team, job.ctx.source_pos)
                    }) && !self.consume_effect_shield(id, &mut changes);
                    self.action_phase(
                        origin,
                        "sacrifice:impact",
                        job.ctx.origin,
                        hit.then_some(id),
                    );
                    if hit {
                        changes.push(Change::delivered(job.ctx.caster, id, -damage));
                    }
                }
                Stage::Snip(n, phase) => {
                    self.frontal_amount(job.ctx, job.spec, f64::from(n), phase, &mut changes)
                }
                Stage::Release(full, delay) => {
                    self.forward_release(job.ctx, job.spec, full, delay, &mut changes)
                }
                Stage::Spin => {
                    self.unit_phase(job.ctx.caster, "active:spin", None);
                    self.nova(job.ctx, job.spec, &mut changes)
                }
                Stage::Charge(target, kind) => self.start_sweep(job.ctx, job.spec, kind, target),
                Stage::HookLaunch(target) => self.launch_hook(job.ctx, job.spec, target),
                Stage::Pull(target, source) => {
                    self.finish_hook(job.ctx, job.spec, target, source, &mut changes)
                }
                Stage::Forge(target) => self.release_forge(job.ctx, job.spec, target),
                Stage::Impact(ability) => self.ability_impact(job.ctx, ability, &mut changes),
                Stage::Spawn(i) => self.summon_member(job.ctx, job.spec, i),
                Stage::ExtraHit(id, n, kind, attack) => {
                    if self.actors.get(&id).is_some_and(|b| {
                        b.hp > 0 && Body::from(b).can_be_hit_by(&self.actors[&job.ctx.caster])
                    }) {
                        changes.push(Change::strike(job.ctx.caster, id, n, kind).contact(attack));
                    }
                }
                Stage::Pulse {
                    owner,
                    until,
                    period,
                } => {
                    let caster = &self.actors[&job.ctx.caster];
                    if owner == PulseOwner::Status
                        && !caster
                            .card_state
                            .status
                            .field
                            .is_some_and(|(_, end)| end == until)
                    {
                        continue; // superseded by a new instance
                    }
                    // Consume even a suppressed pulse. The last scheduled hit
                    // belongs to the field, including on its exact deadline.
                    if caster.effects_enabled() {
                        self.nova(job.ctx, job.spec, &mut changes);
                    }
                    job.due += period;
                    if job.due <= until {
                        self.classic.casts.push(job);
                    }
                }
            }
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Point, Team};

    #[test]
    fn interruption_reaches_both_batches_and_new_casts_wait_until_next_step() {
        let job = |caster| Pending {
            ctx: Origin {
                caster,
                team: Team::Blue,
                origin: Point::default(),
                source_pos: Point::default(),
                direction: Point::new(1., 0.),
            },
            spec: &Value::Null,
            due: 1,
            stage: Stage::Spin,
        };
        let mut queue = CastQueue::default();
        for caster in [1, 2, 3] {
            queue.push(job(caster));
        }
        queue.begin_step();
        assert_eq!(queue.next_job().unwrap().ctx.caster, 1);
        queue.push(job(2));
        queue.push(job(4));
        queue.retain(|pending| pending.ctx.caster != 2);
        assert_eq!(queue.next_job().unwrap().ctx.caster, 3);
        assert!(queue.next_job().is_none());
        queue.begin_step();
        assert_eq!(queue.next_job().unwrap().ctx.caster, 4);
        assert!(queue.next_job().is_none());
    }
}
