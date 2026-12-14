//! Rule-backed unit skills and their owner-local state.
use super::units::{stat, ticks};
use crate::{
    timeline::Origin, vitals::Change, Actor, Battle, Control, Effect, Id, Point, Role, Skill,
};
use serde_json::Value;

#[derive(Clone, Copy, Debug)]
pub struct CardAbility {
    pub(crate) kind: super::SkillKind,
    pub(crate) spec: &'static Value,
}
impl CardAbility {
    pub fn from_rule(spec: &'static Value) -> Result<Self, serde_json::Error> {
        Ok(Self {
            kind: serde_json::from_value(spec["kind"].clone())?,
            spec,
        })
    }
}

pub(crate) fn carried(s: &'static Value) -> Skill {
    Skill {
        aim: crate::AimKind::Instant,
        shape: crate::Shape::Circle { radius: 0. },
        cast_range: 0.,
        cooldown: ticks(stat(s, "cooldown", 0.)).max(1),
        effects: vec![Effect::CardAbility(
            CardAbility::from_rule(s).expect("validated card ability"),
        )],
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct DeathSpawn {
    pub start: u64,
    pub until: u64,
    pub key: &'static str,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct State {
    pub(crate) lifesteal_start: Option<u64>,
    pub(crate) persistent_audio_until: u64,
    pub(crate) burning_aura: bool,
    pub(crate) tower_disable_audio_until: u64,
    pub(crate) deployment_group: Id,
    pub(crate) equipped_skill: Option<&'static str>,
    pub(crate) conversion: Option<(u64, Id, crate::Team, &'static Value)>,
    pub(crate) channel: Option<super::casts::Channel>,
    pub(crate) rage_until: u64,
    pub(crate) free_execute: bool,
    pub(crate) bleed: std::collections::BTreeMap<Id, super::marks::Bleed>,
    pub(crate) sweep: Option<super::maneuvers::Sweep>,
    pub(crate) prepared_charge: Option<&'static Value>,
    pub(crate) anchor_cast: bool,
    pub(crate) marched: f64,
    pub(crate) rush_used: bool,
    pub(crate) landing_due: Option<u64>,
    pub(crate) in_terrain: bool,
    pub(crate) entry: Option<(u64, u64)>,
    pub(crate) entry_hits: std::collections::BTreeSet<Id>,
    pub(crate) forged: f64,
    pub(crate) forge: crate::control_rules::DeferredTrigger,
    pub(crate) cast_heading: Option<(u64, Point)>,
    // Expiry, temporary bonus health and temporary radius multiplier.
    growth: Option<(u64, i32, f64)>,
    pub(crate) aura_until: u64,
    buff_start: u64,
    pub(crate) death_spawn: Option<DeathSpawn>,
    reduction: Option<(u64, f64, &'static Value)>,
    pub(crate) on_block: Option<&'static Value>,
    pub(crate) dormant: bool,
    pub(crate) aura_attack: u16,
    pub(crate) first_targets: std::collections::BTreeSet<Id>,
    pub(crate) swing: u32,
    pub(crate) swing_playback: Option<Box<crate::model::SwingPlayback>>,
    pub(crate) held_passive_swings: u32,
    pub(crate) empowered: Option<(&'static Value, u8)>,
    pub(crate) lifesteal: Option<(u64, f64, f64)>,
    pub(crate) immunity: u64,
    pub(crate) cast_interrupts: crate::control_rules::Blockers,
    pub(super) preparation: Option<super::casts::Preparation>,
    pub(crate) cast_action: &'static str,
    pub(crate) cast_start: u64,
    pub(crate) impact_tick: u64,
    pub(crate) cast_end: u64,
    pub(crate) attack_lock: u64,
    pub(crate) move_lock: u64,
    pub(crate) ranged_base: Option<(u64, f64, crate::Action, crate::Weapon)>,
    pub(crate) last_stealth_break: u64,
    pub(crate) use_number: u32,
    pub(crate) burst: Option<(u64, u8, f64)>,
    pub(crate) resource: f64,
    pub(crate) cast_resource: f64,
    pub(crate) snip_heal: i32,
    pub(crate) resource_updated: u64,
    pub(super) history: Option<Box<super::resources::PositionHistory>>,
    pub(crate) repeat_hits: std::collections::BTreeMap<Id, u8>,
    pub(crate) untargetable: u64,
    pub(crate) undying: u64,
    pub(crate) counter: Option<(u64, u8, &'static Value)>,
    pub(crate) heal_cycle: Option<u64>,
    pub(crate) heal_pulse_start: Option<u64>,
    pub(crate) base_key: Option<&'static str>,
    pub(crate) changed_form: bool,
    pub(crate) visual_action: Option<(&'static str, u64, u64)>,
    pub(crate) form_transition: Option<super::forms::FormTransition>,
    pub(crate) form_hits: u32,
    pub(crate) hit_form: crate::control_rules::DeferredTrigger,
    pub(crate) timed_form: crate::control_rules::DeferredTrigger,
    pub(crate) form_haste: Option<super::forms::FormHaste>,
    pub(super) sword: Option<Box<super::aatrox::Sword>>,
    pub(crate) hit_haste: Option<(u64, u8, u16)>,
    pub(crate) structure_haste: Option<(u64, u64)>,
    pub(crate) structure_hits: std::collections::BTreeMap<Id, u64>,
    pub(crate) blast_ratio: f64,
    pub(crate) skip_reward: bool,
    pub(super) permanent_growth: Option<crate::forms::BodyGrowth>,
    pub(crate) void_empower_start: Option<u64>,
    pub(crate) void_birth_origin: Option<Point>,
    pub(crate) buff_spec: Option<&'static Value>,
}
impl State {
    pub(crate) fn body_growth(&self) -> crate::forms::BodyGrowth {
        let mut growth = self.permanent_growth.unwrap_or_default();
        if let Some((_, bonus_hp, scale)) = self.growth {
            growth.bonus_hp += bonus_hp;
            growth.radius_scale *= scale;
        }
        growth
    }

    pub(crate) fn for_rules(def: &crate::UnitDef) -> Self {
        use crate::control_rules::{Blockers, DeferredTrigger};
        let rule = def.rules;
        let mut state = Self {
            forge: DeferredTrigger::new(rule, "forge", Blockers::MOVEMENT_AND_HARD),
            timed_form: DeferredTrigger::new(rule, "timed_form", Blockers::MOVEMENT_AND_HARD),
            hit_form: DeferredTrigger::new(rule, "hit_form", Blockers::POSE),
            ..Self::default()
        };
        state.sync_specialists(def);
        state
    }
    pub(crate) fn sync_specialists(&mut self, def: &crate::UnitDef) {
        if def.key == "aatrox" {
            self.sword.get_or_insert_with(Box::default);
        } else {
            self.sword = None;
        }
        if def
            .rules
            .is_some_and(|s| s["position_history_duration"].is_number())
        {
            self.history.get_or_insert_with(Box::default);
        } else {
            self.history = None;
        }
    }
}
impl Actor {
    pub(crate) fn slow_field_radius(&self, tick: u64) -> Option<f64> {
        let rules = self.def.rules?;
        let base = rules.get("debuff_aura_radius")?.as_f64()?;
        Some(if self.card_state.aura_until > tick {
            stat(rules, "debuff_aura_active_radius", base)
        } else {
            base
        })
    }

    pub(crate) fn hyper_charge_until(&self, tick: u64) -> Option<u64> {
        self.card_state
            .burst
            .filter(|&(end, charges, _)| end > tick && charges > 0 && !self.has(Control::Stasis))
            .map(|(end, _, _)| end)
    }

    pub(super) fn skill_buff_start(&self, tick: u64) -> Option<u64> {
        let state = &self.card_state;
        if state.buff_spec.is_some() && tick < state.aura_until {
            return Some(state.buff_start);
        }
        let (end, _, spec) = state.reduction?;
        (tick < end).then(|| end.saturating_sub(u64::from(ticks(stat(spec, "duration", 0.)))))
    }

    pub(crate) fn active_skill_buff(&self, tick: u64) -> bool {
        let s = &self.card_state;
        s.buff_spec.is_some()
            || s.prepared_charge.is_some()
            || s.counter.is_some()
            || s.undying > tick
            || self.empowerment.is_some_and(|buff| buff.until > tick)
            || self.effect_shield_until > tick
            || s.lifesteal.is_some_and(|b| b.0 > tick)
            || s.reduction.is_some_and(|b| b.0 > tick)
            || self.hyper_charge_until(tick).is_some()
    }
    pub(crate) fn reduction(&self, tick: u64) -> f64 {
        self.card_state
            .reduction
            .filter(|r| tick < r.0)
            .map_or(0., |r| r.1)
            .max(if self.shields.has_deployment() {
                self.def
                    .rules
                    .map_or(0., |s| stat(s, "deployment_shield_reduction", 0.))
            } else {
                0.
            })
    }
}
impl Battle {
    pub(super) fn ability_impact(
        &mut self,
        ctx: Origin,
        ability: CardAbility,
        changes: &mut Vec<Change>,
    ) {
        use super::SkillKind;
        let s = ability.spec;
        let tick = self.tick;
        let Some(a) = self.actors.get_mut(&ctx.caster) else {
            return;
        };
        let duration = u64::from(ticks(stat(s, "duration", 0.)));
        match ability.kind {
            SkillKind::MovementStrike => {
                a.card_state.prepared_charge = Some(s);
                a.reset_attack();
            }
            SkillKind::TerrainCharge => {
                self.unit_phase(ctx.caster, "charge:start", None);
                self.card_queue.push(super::casts::Pending {
                    ctx,
                    spec: s,
                    due: tick + u64::from(ticks(stat(s, "charge_prepare_time", 0.35))),
                    stage: super::casts::Stage::Charge(None, super::maneuvers::Kind::Terrain),
                });
            }
            SkillKind::DashStrike => self.start_sweep(ctx, s, super::maneuvers::Kind::Slash, None),
            SkillKind::BleedingExecute | SkillKind::ChanneledAttack => {
                a.card_state.empowered = Some((s, 1));
                a.reset_attack();
            }
            SkillKind::UndyingRage => {
                a.card_state.undying = tick + duration;
                a.card_state.resource = a
                    .def
                    .rules
                    .map_or(0., |r| stat(r, "skill_resource_max", 0.));
                a.reset_attack();
            }
            SkillKind::CounterStrike => {
                a.card_state.counter = Some((tick + duration, 0, s));
            }
            SkillKind::PermanentGrowth => {
                self.grow_ally(ctx.caster, s);
            }
            SkillKind::Sanctuary => {
                a.sanctuary = Some(crate::status::Sanctuary {
                    center: a.pos,
                    radius: stat(s, "radius", 0.),
                    until: tick + duration,
                });
                self.recheck_projectiles_targeting(ctx.caster);
            }
            SkillKind::RewindNova => {
                let pos = a
                    .card_state
                    .history
                    .as_mut()
                    .and_then(|h| h.captured.take())
                    .unwrap_or(a.pos);
                let at = self
                    .blink_to(ctx.caster, pos, s)
                    .unwrap_or(self.actors[&ctx.caster].pos);
                let ctx = Origin {
                    origin: at,
                    source_pos: at,
                    ..ctx
                };
                self.unit_phase(ctx.caster, "active:land", None);
                self.nova(ctx, s, changes);
            }
            SkillKind::TimedForm | SkillKind::ToggleForm => {
                self.switch_card_form(ctx.caster, true);
            }
            SkillKind::AttackBurst => {
                if a.card_state.changed_form {
                    a.card_state.persistent_audio_until = tick + duration;
                    let period = ticks(stat(s, "tick_interval", 0.5));
                    self.card_queue.push(super::casts::Pending {
                        ctx,
                        spec: s,
                        due: tick + u64::from(period),
                        stage: super::casts::Stage::Pulse(duration as u32 / period),
                    });
                } else {
                    a.card_state.burst = Some((
                        tick + duration,
                        stat(s, "attack_count", 1.) as u8,
                        stat(s, "attack_speed_multiplier", 1.),
                    ));
                    a.reset_attack();
                }
            }
            SkillKind::BlinkNova => {
                let extension = stat(s, "landing_extension", 0.) + a.def.radius + 2.;
                if let Ok(pos) = self.resolve_motion(
                    ctx.caster,
                    ctx.origin,
                    ctx.direction,
                    crate::Motion::Blink {
                        distance: stat(s, "length", 0.),
                        extension,
                    },
                    tick,
                    s,
                ) {
                    self.unit_phase(ctx.caster, "active:land", None);
                    self.nova(
                        Origin {
                            origin: pos,
                            source_pos: pos,
                            ..ctx
                        },
                        s,
                        changes,
                    );
                }
            }
            SkillKind::SacrificeEmpower => {
                if !a.apply_permanent_growth(s) {
                    return;
                }
                a.card_state.void_empower_start = Some(tick);
                a.empowerment = Some(crate::status::Empowerment {
                    until: u64::MAX,
                    damage: (1000. * stat(s, "damage_multiplier", 1.)).round() as u16,
                    movement: (1000. * stat(s, "speed_multiplier", 1.)).round() as u16,
                    attack: 1000,
                });
            }
            SkillKind::SelfSacrifice | SkillKind::Detonate => {
                a.card_state.blast_ratio = stat(s, "execute_health_ratio", 0.);
                a.card_state.skip_reward = true;
                a.hp = 0;
            }
            SkillKind::ExplosiveShield => {
                a.shields.explosive(
                    stat(s, "shield", 0.) as i32,
                    tick + u64::from(ticks(stat(s, "shield_duration", 0.))),
                    s,
                );
            }
            SkillKind::Nova => {
                self.unit_phase(ctx.caster, "active:impact", None);
                self.nova(ctx, s, changes);
            }
            SkillKind::ContinuousArea => {
                if let Some(rate) = s["heal_ratio"].as_f64() {
                    a.card_state.lifesteal = Some((tick + duration, rate, 1.));
                }
                let period = ticks(stat(s, "tick_interval", 1.));
                self.card_queue.push(super::casts::Pending {
                    ctx,
                    spec: s,
                    due: tick + u64::from(period),
                    stage: super::casts::Stage::Pulse(duration as u32 / period),
                });
            }
            SkillKind::DualForm | SkillKind::Frontal => self.frontal(ctx, s, changes),
            SkillKind::Summon => {
                if s["transform_source"] == true {
                    self.switch_card_form(ctx.caster, true);
                }
                if s["sacrifice_source"] == true {
                    self.actors.get_mut(&ctx.caster).unwrap().hp = 0;
                }

                self.unit_phase(ctx.caster, "summon:start", None);
                let count = stat(s, "spawn_count", 1.) as u8;
                let period = ticks(stat(s, "spawn_sequence_interval", 0.));
                for i in 0..count {
                    if i == 0 || period == 0 {
                        self.summon_member(ctx, s, i);
                    } else {
                        self.card_queue.push(super::casts::Pending {
                            ctx,
                            spec: s,
                            due: tick + u64::from(i) * u64::from(period),
                            stage: super::casts::Stage::Spawn(i),
                        });
                    }
                }
            }
            SkillKind::Dash => {
                let length = stat(s, "length", 0.);
                let dir = ctx.direction * if s["dash_backward"] == true { -1. } else { 1. };
                let extension = stat(s, "landing_extension", 0.) + a.def.radius + 2.;
                a.rounds = a
                    .rounds
                    .saturating_add(stat(s, "ammo_restore", 0.) as u8)
                    .min(a.def.weapon.magazine);
                a.reload_left = 0;
                let _ = self.resolve_motion(
                    ctx.caster,
                    ctx.origin,
                    dir,
                    crate::Motion::Dash {
                        distance: length,
                        speed: length / stat(s, "cast_duration", 0.4),
                        extension,
                    },
                    tick,
                    s,
                );
            }
            SkillKind::AttackLifesteal => {
                a.card_state.lifesteal_start.get_or_insert(tick);
                a.card_state.lifesteal = Some((
                    u64::MAX,
                    stat(s, "heal_ratio", 0.),
                    stat(s, "max_health_ratio", 1.),
                ));
            }
            SkillKind::EmpoweredAttack => {
                a.card_state.empowered = Some((s, stat(s, "attack_count", 1.) as u8));
                a.reset_attack();
            }
            SkillKind::Buff => {
                let permanent = s["permanent"] == true;
                if permanent
                    && a.card_state.aura_until == u64::MAX
                    && a.card_state.buff_spec == Some(s)
                {
                    return;
                }
                let end = if permanent { u64::MAX } else { tick + duration };
                a.card_state.buff_start = tick;
                a.card_state.buff_spec = Some(s);
                if s["control_immunity"] == true {
                    a.card_state.immunity = tick + duration;
                    if s["cleanse_controls"] == true {
                        a.controls = Default::default();
                        a.finish_control_presentation(self.tick);
                        a.slows = Default::default();
                    }
                }
                if s.get("shield").is_some() {
                    let expires = if permanent {
                        end
                    } else {
                        tick + u64::from(ticks(stat(s, "shield_duration", 0.)))
                    };
                    a.shields.add(stat(s, "shield", 0.) as i32, expires);
                }
                if s.get("heal_ratio").is_some() {
                    a.card_state.lifesteal = Some((tick + duration, stat(s, "heal_ratio", 0.), 1.));
                }
                if s["piercing_attacks"] == true {
                    let (_, range, action, weapon) = a.card_state.ranged_base.unwrap_or((
                        0,
                        a.def.range,
                        a.def.action,
                        a.def.weapon,
                    ));
                    a.card_state.ranged_base = Some((tick + duration, range, action, weapon));
                    a.def.range = range + stat(s, "range_bonus", 0.);
                    if let crate::Action::Shot {
                        damage,
                        windup,
                        interval,
                        speed,
                    } = action
                    {
                        a.def.action = crate::Action::Shot {
                            damage,
                            windup,
                            interval,
                            speed: speed * stat(s, "projectile_speed_multiplier", 1.),
                        };
                        a.def.weapon.delivery = crate::Delivery::Line {
                            count: 1,
                            degrees: 0.,
                            distance: stat(s, "piercing_distance", range),
                            pierce: true,
                            returns: false,
                        };
                    }
                }
                if s.get("heal_amount").is_some() {
                    changes.push(Change::new(a.id, a.id, stat(s, "heal_amount", 0.) as i32));
                }
                if end > tick {
                    a.card_state.aura_until = end;
                    a.empowerment = Some(crate::status::Empowerment {
                        movement: (1000. * stat(s, "speed_multiplier", 1.)).round() as u16,
                        damage: (1000. * stat(s, "damage_multiplier", 1.)).round() as u16,
                        attack: (1000. * stat(s, "attack_speed_multiplier", 1.)).round() as u16,
                        until: end,
                    });
                    if s.get("body_scale_multiplier").is_some()
                        || s.get("health_bonus_ratio").is_some()
                    {
                        let (_, previous_hp_bonus, previous_scale) =
                            a.card_state.growth.unwrap_or((0, 0, 1.));
                        let base_hp = a.def.hp - previous_hp_bonus;
                        let hp_bonus =
                            (f64::from(base_hp) * stat(s, "health_bonus_ratio", 0.)).round() as i32;
                        let scale = stat(s, "body_scale_multiplier", 1.);
                        a.hp += (hp_bonus - previous_hp_bonus).max(0);
                        a.def.hp = base_hp + hp_bonus;
                        a.set_radius(a.nominal_radius() / previous_scale * scale);
                        a.card_state.growth = Some((end, hp_bonus, scale));
                    }
                }
                if s["untargetable"] == true && duration > 0 {
                    a.card_state.untargetable = tick + duration;
                    self.recheck_projectiles_targeting(ctx.caster);
                }
            }
            SkillKind::DeathSpawn => {
                a.card_state.death_spawn = Some(DeathSpawn {
                    start: tick,
                    until: tick + duration,
                    key: s["spawn_id"].as_str().unwrap(),
                });
            }
            SkillKind::RestorationShield => {
                a.shields.restoration(
                    stat(s, "shield", 0.) as i32,
                    tick + u64::from(ticks(stat(s, "shield_duration", 0.))),
                );
            }
            SkillKind::EffectShield => {
                a.card_state.visual_action = Some(("effect_shield:start", tick, tick + 10));
                a.effect_shield_until = tick + duration;
                a.card_state.on_block = Some(s);
            }
            SkillKind::SelfStasis => {
                let _ = self.apply_control(
                    ctx.caster,
                    Control::Stasis,
                    ctx.caster,
                    duration as u32,
                    tick,
                );
            }
            SkillKind::Aftershock => {
                a.card_state.reduction =
                    Some((tick + duration, stat(s, "damage_reduction", 0.), s));
            }
            SkillKind::AreaShield => {
                let radius = a.def.radius + stat(s, "radius", 0.);
                let solar = s["id"] == "sun_disc.solar-aegis";
                self.unit_phase(ctx.caster, "shield:cast", None);
                let ids: Vec<_> = self
                    .actors
                    .values()
                    .filter(|b| {
                        (!solar || (b.team == ctx.team && b.hp > 0 && b.def.role == Role::Troop))
                            && crate::targeting::Body::from(*b).allows(ctx.team, ctx.source_pos)
                            && (b.pos - ctx.origin).length() <= radius + b.def.radius
                    })
                    .map(|b| b.id)
                    .collect();
                for id in ids {
                    let b = &self.actors[&id];
                    if b.team == ctx.team {
                        let hp = stat(s, "shield", 0.) as i32;
                        let expires = tick + u64::from(ticks(stat(s, "shield_duration", 0.)));
                        let shields = &mut self.actors.get_mut(&id).unwrap().shields;
                        if solar {
                            shields.add_solar_aegis(hp, tick, expires, ctx.caster);
                        } else if id == ctx.caster && s["id"] == "demacian_standard.golden-aegis" {
                            shields.add_golden_aegis(hp, tick, expires);
                        } else {
                            shields.add(hp, expires);
                        }
                    } else if b.def.role == Role::Troop
                        && s.get("slow_duration").is_some()
                        && !self.consume_effect_shield(id)
                    {
                        self.actors.get_mut(&id).unwrap().apply_slow(
                            self.tick,
                            ctx.caster,
                            (stat(s, "slow_multiplier", 1.) * 1000.).round() as u16,
                            1000,
                            tick + u64::from(ticks(stat(s, "slow_duration", 0.))),
                        );
                    }
                }
            }
            SkillKind::ForwardArea => unreachable!("forward area is scheduled at release"),
        }
    }
    pub(crate) fn advance_card_states(&mut self) {
        let channels: Vec<_> = self
            .actors
            .values()
            .filter_map(|a| {
                a.card_state
                    .channel
                    .filter(|channel| {
                        channel.until <= self.tick
                            || channel.interrupts.intersects(a.action_blockers())
                            || a.flight
                                .is_some_and(|f| f.kind != crate::motion::MotionKind::Knockback)
                            || a.has(Control::Silence)
                            || a.has(Control::Taunt)
                            || !self.actors.contains_key(&channel.target)
                    })
                    .map(|channel| (a.id, channel.target))
            })
            .collect();
        for (source, target) in channels {
            let a = self.actors.get_mut(&source).unwrap();
            a.card_state.channel = None;
            a.card_state.attack_lock = 0;
            a.card_state.move_lock = 0;
            let _ = self.remove_control(target, Control::Stun, source);
        }
        let mut bursts = vec![];
        let mut counters = vec![];
        for a in self.actors.values_mut() {
            if a.card_state
                .burst
                .is_some_and(|(until, charges, _)| until <= self.tick || charges == 0)
            {
                a.card_state.burst = None;
            }
            if let Some(delay) = a.def.rules.and_then(|s| s["stealth_delay"].as_f64()) {
                if a.disabled()
                    || !a.controls.types().is_empty()
                    || a.slows.rates() != (1000, 1000)
                    || a.release_at.is_some()
                    || a.card_state.cast_end > self.tick
                {
                    a.card_state.last_stealth_break = self.tick;
                } else if self.tick.saturating_sub(
                    a.card_state
                        .last_stealth_break
                        .max(a.last_combat_tick.unwrap_or(0)),
                ) >= u64::from(ticks(delay))
                {
                    a.hidden_until = u64::MAX;
                }
            }
            if a.card_state.undying <= self.tick {
                a.card_state.undying = 0;
            }
            if a.card_state.untargetable <= self.tick {
                a.card_state.untargetable = 0;
            }
            if let Some((until, dodges, s)) = a.card_state.counter {
                if until <= self.tick {
                    a.card_state.counter = None;
                    if !a.has(Control::Stasis) {
                        counters.push((
                            Origin {
                                caster: a.id,
                                team: a.team,
                                origin: a.pos,
                                source_pos: a.pos,
                                direction: a.facing,
                            },
                            s,
                            dodges,
                        ));
                    }
                }
            }
            if a.card_state
                .lifesteal
                .is_some_and(|(until, _, _)| until <= self.tick)
            {
                a.card_state.lifesteal = None;
            }
            if a.card_state.aura_until <= self.tick {
                a.card_state.buff_spec = None;
            }
            if let Some((until, range, action, weapon)) = a.card_state.ranged_base {
                if until <= self.tick {
                    a.def.range = range;
                    a.def.action = action;
                    a.def.weapon = weapon;
                    a.card_state.ranged_base = None;
                }
            }
            if let Some((until, hp_bonus, scale)) = a.card_state.growth {
                if until <= self.tick {
                    a.def.hp -= hp_bonus;
                    a.hp = a.hp.min(a.def.hp);
                    a.set_radius(a.nominal_radius() / scale);
                    a.card_state.growth = None;
                }
            }
            if let Some((due, _, s)) = a.card_state.reduction {
                if due <= self.tick {
                    bursts.push((a.id, a.team, a.pos, s));
                    a.card_state.reduction = None;
                }
            }
        }
        let mut changes = vec![];
        for (ctx, s, count) in counters {
            self.unit_phase(ctx.caster, "counter_strike:explode", None);
            self.nova_scaled(
                ctx,
                s,
                1. + f64::from(count) * stat(s, "damage_per_dodge", 0.),
                &mut changes,
            );
        }
        for (id, team, pos, s) in bursts {
            self.unit_phase(id, "aftershock:explode", None);
            self.resolve_effects(
                Origin {
                    caster: id,
                    team,
                    origin: pos,
                    source_pos: pos,
                    direction: Point::new(0., 1.),
                },
                crate::Shape::Circle {
                    radius: stat(s, "radius", 0.),
                },
                &[Effect::Damage(stat(s, "damage", 0.) as i32)],
                &mut changes,
            );
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
        self.update_building_auras();
    }
    fn update_building_auras(&mut self) {
        let mut fields = vec![];
        let mut turrets = vec![];
        for a in self.actors.values_mut() {
            a.card_state.aura_attack = 1000;
            let Some(s) = a.def.rules else {
                continue;
            };
            if a.ready_tick > self.tick || a.has(Control::Stasis) {
                continue;
            }
            if s["dormant_without_targets"] == true {
                turrets.push(a.id);
            }
            if s.get("haste_aura_radius").is_some() || s.get("debuff_aura_radius").is_some() {
                fields.push((a.id, a.team, a.pos, s, a.slow_field_radius(self.tick)));
            }
        }
        for id in turrets {
            let a = &self.actors[&id];
            let dormant = !self.actors.values().any(|b| {
                b.id != id
                    && crate::targeting::Body::from(b).eligible(a)
                    && (a.pos - b.pos).length() <= a.def.range + a.def.radius + b.def.radius
            });
            self.actors.get_mut(&id).unwrap().card_state.dormant = dormant;
        }
        for (id, team, pos, s, slow_radius) in fields {
            let haste = s.get("haste_aura_radius").is_some();
            let radius = if haste {
                stat(s, "haste_aura_radius", 0.)
            } else {
                slow_radius.unwrap_or(0.)
            };
            for b in self.actors.values_mut() {
                if b.id == id
                    || (b.team == team) != haste
                    || !matches!(b.def.role, Role::Troop | Role::Building)
                    || !crate::targeting::Body::from(&*b).allows(team, pos)
                    || (b.pos - pos).length() > radius + b.def.radius
                {
                    continue;
                }
                if haste {
                    b.card_state.aura_attack = b
                        .card_state
                        .aura_attack
                        .max((1000. * stat(s, "haste_aura_multiplier", 1.)).round() as u16);
                } else {
                    b.apply_slow(
                        self.tick,
                        id,
                        (1000. * stat(s, "debuff_aura_move_multiplier", 1.)).round() as u16,
                        (1000. * stat(s, "debuff_aura_attack_multiplier", 1.)).round() as u16,
                        self.tick + 1,
                    );
                }
            }
        }
    }
}
