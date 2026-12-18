//! Deferred skill impacts. New jobs created while resolving a step are
//! queued for the next pass. Committed jobs outlive cast interruption.
use super::units::stat;
use crate::{
    control_rules::{ActionStage, Blockers, SkillPhase},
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
    Pull(Id),
    Forge(Id),
    Release(bool, u32),
    Pulse(u32),
    Snip(i32, &'static str),
    Spawn(u8),
    ExtraHit(Id, i32),
    Sacrifice(Id, i32, crate::ActionOrigin),
}

impl Pending {
    pub(super) fn action_stage(&self) -> ActionStage {
        match self.stage {
            Stage::ExtraHit(..) | Stage::Sacrifice(..) | Stage::Pull(..) => ActionStage::Committed,
            Stage::HookLaunch(..)
            | Stage::Forge(..)
            | Stage::Charge(_, super::maneuvers::Kind::Herald) => ActionStage::Preparation,
            _ => ActionStage::Skill(
                Blockers::cast_interrupts(self.spec, SkillPhase::Cast)
                    .expect("validated cast policy"),
            ),
        }
    }
}

impl Battle {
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
                self.card_queue.push(Pending {
                    ctx,
                    spec: s,
                    due: self.tick + u64::from(ceil_ticks(when)),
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
            self.card_queue.push(Pending {
                ctx,
                spec: s,
                due: self.tick + u64::from(creation),
                stage: Stage::Release(full, delay.saturating_sub(creation)),
            });
            return;
        }
        if delay > 0 {
            self.card_queue.push(Pending {
                ctx,
                spec: s,
                due: self.tick + u64::from(delay),
                stage: Stage::Impact(ability),
            });
        } else {
            self.ability_impact(ctx, ability, changes);
        }
    }
    /// Called only after the host accepts a status or commits a knockback.
    pub(crate) fn advance_casts(&mut self) {
        std::mem::swap(&mut self.resolving_casts, &mut self.card_queue);
        self.resolving_casts.reverse();
        let mut changes = vec![];
        while let Some(mut job) = self.resolving_casts.pop() {
            if let Stage::Pull(target) = job.stage {
                if job.due > self.tick {
                    self.card_queue.push(job);
                } else {
                    self.finish_hook(job.ctx, job.spec, target);
                }
                continue;
            }
            if let Stage::Sacrifice(id, damage, mut origin) = job.stage {
                if job.due > self.tick {
                    self.card_queue.push(job);
                } else if self.actors.get(&id).is_some_and(|b| {
                    b.def.role.structure() && Body::from(b).allows(job.ctx.team, job.ctx.source_pos)
                }) {
                    origin.owner = id;
                    let position = self
                        .effect_paths
                        .iter()
                        .find(|p| {
                            p.owner == job.ctx.caster
                                && p.kind == "sacrifice"
                                && p.impact == self.tick
                        })
                        .and_then(|p| p.path.last())
                        .copied()
                        .unwrap_or(self.actors[&id].pos);
                    self.action_phase(origin, "sacrifice:impact", position, Some(id));
                    changes.push(Change::new(job.ctx.caster, id, -damage));
                }
                continue;
            }
            let Some(a) = self.actors.get_mut(&job.ctx.caster) else {
                continue;
            };
            if a.pose_locked() && !matches!(job.action_stage(), ActionStage::Committed) {
                continue;
            }
            if job.due > self.tick {
                self.card_queue.push(job);
                continue;
            }
            job.ctx.origin = a.pos;
            job.ctx.source_pos = a.pos;
            match job.stage {
                Stage::Sacrifice(..) => unreachable!(),
                Stage::Snip(n, phase) => {
                    self.frontal_amount(job.ctx, job.spec, f64::from(n), phase, &mut changes)
                }
                Stage::Release(full, delay) => self.forward_release(job.ctx, job.spec, full, delay),
                Stage::Spin => {
                    self.unit_phase(job.ctx.caster, "active:spin", None);
                    self.nova(job.ctx, job.spec, &mut changes)
                }
                Stage::Charge(target, kind) => self.start_sweep(job.ctx, job.spec, kind, target),
                Stage::HookLaunch(target) => self.launch_hook(job.ctx, job.spec, target),
                Stage::Pull(_) => unreachable!(),
                Stage::Forge(target) => self.release_forge(job.ctx, job.spec, target),
                Stage::Impact(ability) => self.ability_impact(job.ctx, ability, &mut changes),
                Stage::Spawn(i) => self.summon_member(job.ctx, job.spec, i),
                Stage::ExtraHit(id, n) => {
                    if self
                        .actors
                        .get(&id)
                        .is_some_and(|b| Body::from(b).allows(job.ctx.team, job.ctx.origin))
                    {
                        changes.push(Change::new(job.ctx.caster, id, -n));
                    }
                }
                Stage::Pulse(left) => {
                    self.nova(job.ctx, job.spec, &mut changes);
                    if left > 1 {
                        job.stage = Stage::Pulse(left - 1);
                        job.due += u64::from(ceil_ticks(stat(job.spec, "tick_interval", 1.)));
                        self.card_queue.push(job);
                    }
                }
            }
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
    }
}
