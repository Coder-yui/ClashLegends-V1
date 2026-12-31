//! Unit ability definitions and impact dispatch.
use super::units::stat;
use crate::time::ceil_ticks;
use crate::{timeline::Origin, vitals::Change, Battle, Control, Effect, Role, Skill};
use serde_json::Value;

#[derive(Clone, Copy, Debug)]
pub struct CardAbility {
    pub(crate) kind: super::SkillKind,
    pub(super) alternate_kind: Option<super::SkillKind>,
    pub(crate) cast: crate::rule_schema::CastDefinition,
    pub(crate) spec: &'static Value,
}
impl CardAbility {
    pub fn from_rule(spec: &'static Value) -> Result<Self, serde_json::Error> {
        Ok(Self {
            cast: crate::rule_schema::CastDefinition::parse(spec)?,
            alternate_kind: spec
                .get("alternate_kind")
                .map(serde::Deserialize::deserialize)
                .transpose()?,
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
        cooldown: ceil_ticks(stat(s, "cooldown", 0.)).max(1),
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
        if s["cleanse_controls"] == true {
            self.cleanse_controls(ctx.caster);
        }
        let Some(a) = self.actors.get_mut(&ctx.caster) else {
            return;
        };
        let duration = u64::from(ceil_ticks(stat(s, "duration", 0.)));
        if s["dodge"] == true {
            a.card_state.status.dodge_until = tick + duration;
        }
        match ability.kind {
            SkillKind::MovementStrike => {
                a.card_state.mobility.prepared_charge = Some(super::state::PreparedCharge {
                    skill: s,
                    inherited: a.replacement_target.take(),
                });
            }
            SkillKind::TerrainCharge => {
                self.unit_phase(ctx.caster, "charge:start", None);
                self.classic.casts.push(super::cast_queue::Pending {
                    ctx,
                    spec: s,
                    due: tick + u64::from(ceil_ticks(stat(s, "charge_prepare_time", 0.35))),
                    stage: super::cast_queue::Stage::Charge(None, super::maneuvers::Kind::Terrain),
                });
            }
            SkillKind::DashStrike => self.start_sweep(ctx, s, super::maneuvers::Kind::Slash, None),
            SkillKind::BleedingExecute | SkillKind::ChanneledAttack => {
                a.card_state.attacks.empowered = Some((s, 1));
            }
            SkillKind::UndyingRage => {
                a.card_state.status.undying = tick + duration;
                a.card_state.meter.value = a
                    .def
                    .rules
                    .map_or(0., |r| stat(r, "skill_resource_max", 0.));
            }
            SkillKind::CounterStrike => {
                a.card_state.status.counter = Some((tick + duration, 0, s));
            }
            SkillKind::PermanentGrowth => {
                let payment = a.card_state.cast.growth_payment.take();
                if !self.grow_ally(ctx.caster, s, changes) {
                    let caster = self.actors.get_mut(&ctx.caster).unwrap();
                    caster.card_state.cast.uses = caster.card_state.cast.uses.saturating_sub(1);
                    caster.next_skill = payment.as_ref().map_or(0, |p| p.previous_ready);
                    if let Some(paid) = payment {
                        self.classic.growth_refunds.push(*paid);
                    }
                    self.end_current_cast(ctx.caster);
                }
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
                    .special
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
                // Recasting a timed form in the workbench closes the current
                // form. Its exit owns this cast's deadline, just as on expiry.
                let closing = ability.kind == SkillKind::TimedForm && a.card_state.forms.changed;
                if self.change_card_form(ctx.caster, true, Some(ability.cast.windows[0].duration)) {
                    let actor = self.actors.get_mut(&ctx.caster).unwrap();
                    if closing {
                        let state = &mut actor.card_state;
                        if let Some(exit) = state.forms.transition {
                            state.cast.end = exit.end();
                        }
                    } else if ability.kind == SkillKind::ToggleForm && s["max_uses"] == 1 {
                        // One-way transformations retire the old form's action.
                        // Repeatable toggles such as Switcheroo keep theirs.
                        actor.def.skill = None;
                        actor.card_state.equipped_skill = None;
                    }
                }
            }
            SkillKind::AttackBurst => {
                a.card_state.attacks.burst = Some((
                    tick + duration,
                    stat(s, "attack_count", 1.) as u8,
                    stat(s, "attack_speed_multiplier", 1.),
                ));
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
                if a.card_state.forms.void_empowerment.is_some() {
                    return;
                }
                let growth = a.grant_growth(s);
                a.record_void_empowerment(tick, s, growth);
            }
            SkillKind::SelfSacrifice | SkillKind::Detonate => {
                a.card_state.lifecycle.blast_ratio = s["execute_health_ratio"].as_f64();
                a.card_state.lifecycle.skip_reward = true;
                a.hp = 0;
            }
            SkillKind::ExplosiveShield => {
                a.shields.explosive(
                    stat(s, "shield", 0.) as i32,
                    tick + u64::from(ceil_ticks(stat(s, "shield_duration", 0.))),
                    s,
                );
            }
            SkillKind::Nova => {
                if s["radius_from_attack_range"] == true {
                    // The active fright is also a reveal, with one presentation.
                    a.hidden_until = 0;
                }
                self.unit_phase(ctx.caster, "active:impact", None);
                self.nova(ctx, s, changes);
            }
            SkillKind::ContinuousArea => {
                let owner = ability.cast.pulse_owner.expect("validated pulse owner");
                let until = tick + duration;
                if owner == crate::rule_schema::PulseOwner::Status {
                    a.card_state.status.field = Some((tick, until));
                    if let Some(rate) = s["heal_ratio"].as_f64() {
                        a.card_state.status.lifesteal = Some((until, rate, 1.));
                    }
                }
                let period = u64::from(ceil_ticks(stat(s, "tick_interval", 1.)));
                self.classic.casts.push(super::cast_queue::Pending {
                    ctx,
                    spec: s,
                    due: tick + period,
                    stage: super::cast_queue::Stage::Pulse {
                        owner,
                        until,
                        period,
                    },
                });
            }
            SkillKind::DualForm | SkillKind::Frontal => self.frontal(ctx, s, changes),
            SkillKind::Summon => {
                if s["transform_source"] == true && self.switch_card_form(ctx.caster, true) {
                    // The queen has left. An empty nest cannot summon again,
                    // even in the workbench where cooldowns are waived.
                    let nest = self.actors.get_mut(&ctx.caster).unwrap();
                    nest.def.skill = None;
                    nest.card_state.equipped_skill = None;
                }
                if s["sacrifice_source"] == true {
                    self.actors.get_mut(&ctx.caster).unwrap().hp = 0;
                }

                self.unit_phase(ctx.caster, "summon:start", None);
                let count = stat(s, "spawn_count", 1.) as u8;
                let period = ceil_ticks(stat(s, "spawn_sequence_interval", 0.));
                for i in 0..count {
                    if i == 0 || period == 0 {
                        self.summon_member(ctx, s, i);
                    } else {
                        self.classic.casts.push(super::cast_queue::Pending {
                            ctx,
                            spec: s,
                            due: tick + u64::from(i) * u64::from(period),
                            stage: super::cast_queue::Stage::Spawn(i),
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
                a.card_state.status.lifesteal_start.get_or_insert(tick);
                a.card_state.status.lifesteal = Some((
                    u64::MAX,
                    stat(s, "heal_ratio", 0.),
                    stat(s, "max_health_ratio", 1.),
                ));
            }
            SkillKind::EmpoweredAttack => {
                a.card_state.attacks.empowered = Some((s, stat(s, "attack_count", 1.) as u8));
            }
            SkillKind::Buff => {
                let permanent = s["permanent"] == true;
                if permanent
                    && a.card_state.status.aura_until == u64::MAX
                    && a.card_state.status.buff_spec == Some(s)
                {
                    return;
                }
                let end = if permanent { u64::MAX } else { tick + duration };
                a.card_state.status.buff_start = tick;
                a.card_state.status.buff_spec = Some(s);
                if s["control_immunity"] == true {
                    a.card_state.status.control_immunity_until = end;
                }
                if s.get("shield").is_some() {
                    let expires = if permanent {
                        end
                    } else {
                        tick + u64::from(ceil_ticks(stat(s, "shield_duration", 0.)))
                    };
                    a.shields.add(stat(s, "shield", 0.) as i32, expires);
                }
                if s.get("heal_ratio").is_some() {
                    a.card_state.status.lifesteal =
                        Some((tick + duration, stat(s, "heal_ratio", 0.), 1.));
                }
                if s["piercing_attacks"] == true {
                    let (_, range, action, weapon) = a.card_state.attacks.ranged_base.unwrap_or((
                        0,
                        a.def.range,
                        a.def.action,
                        a.def.weapon,
                    ));
                    a.card_state.attacks.ranged_base =
                        Some((tick + duration, range, action, weapon));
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
                    a.card_state.status.aura_until = end;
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
                            a.card_state.forms.growth.unwrap_or((0, 0, 1.));
                        let base_hp = a.def.hp - previous_hp_bonus;
                        let hp_bonus =
                            (f64::from(base_hp) * stat(s, "health_bonus_ratio", 0.)).round() as i32;
                        let scale = stat(s, "body_scale_multiplier", 1.);
                        a.hp += (hp_bonus - previous_hp_bonus).max(0);
                        a.def.hp = base_hp + hp_bonus;
                        a.set_radius(a.nominal_radius() / previous_scale * scale);
                        a.card_state.forms.growth = Some((end, hp_bonus, scale));
                    }
                }
                if s["untargetable"] == true && duration > 0 {
                    a.card_state.status.untargetable = tick + duration;
                    self.recheck_projectiles_targeting(ctx.caster);
                }
            }
            SkillKind::DeathSpawn => {
                a.card_state.lifecycle.death_spawn = Some(DeathSpawn {
                    start: tick,
                    until: tick + duration,
                    key: s["spawn_id"].as_str().unwrap(),
                });
            }
            SkillKind::RestorationShield => {
                a.shields.restoration(
                    stat(s, "shield", 0.) as i32,
                    tick + u64::from(ceil_ticks(stat(s, "shield_duration", 0.))),
                );
            }
            SkillKind::EffectShield => {
                // Sivir has no shield gesture. Keep the catch when her
                // instant shield is cast on the returning weapon's last leg.
                if a.def.key != "sivir" {
                    a.card_state.presentation.visual_action =
                        Some(("effect_shield:start", tick, tick + 10));
                }
                a.effect_shield_until = tick + duration;
                a.card_state.status.on_block = Some(s);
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
                a.card_state.status.reduction =
                    Some((tick + duration, stat(s, "damage_reduction", 0.), s));
            }
            SkillKind::AreaShield => {
                let radius = a.def.radius + stat(s, "radius", 0.);
                let solar = s["id"] == "sun_disc.solar-aegis";
                let golden = s["id"] == "demacian_standard.golden-aegis";
                self.unit_phase(ctx.caster, "shield:cast", None);
                let ids: Vec<_> = self
                    .actors
                    .values()
                    .filter(|b| {
                        (!solar || (b.team == ctx.team && b.hp > 0 && b.def.role == Role::Troop))
                            && (!golden || b.id == ctx.caster || b.def.role == Role::Troop)
                            && crate::targeting::Body::from(*b).allows(ctx.team, ctx.source_pos)
                            && (b.pos - ctx.origin).length() <= radius + b.def.radius
                    })
                    .map(|b| b.id)
                    .collect();
                for id in ids {
                    let b = &self.actors[&id];
                    if b.team == ctx.team {
                        let hp = stat(s, "shield", 0.) as i32;
                        let expires = tick + u64::from(ceil_ticks(stat(s, "shield_duration", 0.)));
                        let shields = &mut self.actors.get_mut(&id).unwrap().shields;
                        if solar {
                            shields.add_solar_aegis(hp, tick, expires, ctx.caster);
                        } else if golden {
                            shields.add_golden_aegis(hp, tick, expires);
                        } else {
                            shields.add(hp, expires);
                        }
                    } else if b.def.role == Role::Troop
                        && s.get("slow_duration").is_some()
                        && !self.consume_effect_shield(id, changes)
                    {
                        self.apply_slow(
                            id,
                            ctx.caster,
                            (stat(s, "slow_multiplier", 1.) * 1000.).round() as u16,
                            1000,
                            tick + u64::from(ceil_ticks(stat(s, "slow_duration", 0.))),
                        );
                    }
                }
            }
            SkillKind::ForwardArea => unreachable!("forward area is scheduled at release"),
        }
    }
}
