//! Primary-hit effects run after the damage batch. A splash never recursively
//! issues another primary receipt. Independent areas live in segments.rs.
use super::{attack::per_hit, units::stat};
use crate::{
    targeting::{AttackFilter, Body},
    vitals::{Change, HitOutcome, HitReceipt},
    Battle, Control, Id, Role, Shape,
};
use serde_json::Value;

impl Battle {
    pub(crate) fn record_structure_attack(&mut self, source: Id, target: Id) {
        if !self
            .actors
            .get(&target)
            .is_some_and(|a| a.def.role.structure())
        {
            return;
        }
        if let Some(a) = self.actors.get_mut(&source) {
            let base = super::roster::rules()
                .get(a.card_state.forms.base_key.unwrap_or(a.def.key))
                .unwrap_or(&Value::Null);
            if base.get("structure_assist_window").is_some() {
                a.card_state.attacks.structure_hits.insert(
                    target,
                    self.tick
                        + u64::from(crate::time::ceil_ticks(stat(
                            base,
                            "structure_assist_window",
                            0.,
                        ))),
                );
            }
        }
    }

    pub(crate) fn attack_landed(&mut self, receipt: HitReceipt, extras: &mut Vec<Change>) {
        let HitReceipt {
            source,
            target,
            hit,
            outcome,
        } = receipt;
        let Some(b) = self.actors.get(&target) else {
            return;
        };
        let pos = b.pos;
        let team = b.team;
        let role = b.def.role;
        let mass = b.def.mass;
        let s = hit.rules.unwrap_or(&Value::Null);
        let sk = hit.ability.unwrap_or(&Value::Null);
        // Both blocked and applied hits count for the attacker. Damage,
        // control, flat healing, marks and dependent splash require application.
        if s.get("growth_melee_hits").is_some() && role == Role::Troop {
            let ranged = b.def.range > s["growth_ranged_threshold"].as_f64().unwrap();
            self.classic.kayn_forms[self
                .owners
                .get(&source)
                .copied()
                .unwrap_or(team.enemy().index())]
            .record(ranged, s, self.tick);
        }
        if let Some(released) = hit.rules {
            self.hit_form_progress(source, released);
        }
        self.landed_resource(source, target, hit);
        let HitOutcome::Applied {
            base_damage,
            projectile,
        } = outcome
        else {
            return;
        };

        if let Some(a) = self.actors.get_mut(&source) {
            if s["heal_every_hits"]
                .as_u64()
                .is_some_and(|n| u64::from(hit.cycle).is_multiple_of(n))
            {
                extras.push(
                    Change::new(source, source, stat(s, "heal_amount", 0.) as i32)
                        .on_sound(a.action_origin(), "passive_heal"),
                );
            }
            if s.get("attack_knockback_max_mass").is_some()
                && role == Role::Troop
                && mass < stat(s, "attack_knockback_max_mass", 0.)
            {
                let origin = a.pos;
                let facing = a.facing;
                let _ = self.resolve_motion(
                    target,
                    origin,
                    facing,
                    crate::Motion::knockback_from(s),
                    self.tick,
                    s,
                );
            }
        }
        if s.get("bleed_max_stacks").is_some() {
            self.apply_bleed(source, target, s, sk["kind"] == "bleeding_execute");
        }
        if role.structure() && s.get("structure_execute_ratio").is_some() {
            let fraction = stat(
                s,
                if role == Role::Building {
                    "structure_execute_ratio"
                } else {
                    "tower_execute_ratio"
                },
                0.,
            );
            if self.actors[&target].hp > 0
                && f64::from(self.actors[&target].hp)
                    < fraction * f64::from(self.actors[&target].def.hp)
            {
                extras.push(Change::execute(source, target, fraction));
            }
        }
        if let Some(window) = s["assist_conversion_window"].as_f64() {
            self.actors
                .get_mut(&target)
                .unwrap()
                .card_state
                .lifecycle
                .conversion = Some((
                self.tick + u64::from(crate::time::ceil_ticks(window)),
                source,
                team.enemy(),
                s,
            ));
        }
        if sk["kind"] == "channeled_attack" {
            if let Some(a) = self.actors.get_mut(&source) {
                let duration = crate::time::ceil_ticks(stat(sk, "duration", 0.));
                let interrupts = crate::control_rules::Blockers::cast_interrupts(
                    sk,
                    crate::control_rules::SkillPhase::Channel,
                )
                .expect("validated channel policy");
                let channel = super::casts::Channel {
                    until: self.tick + u64::from(duration),
                    target,
                    interrupts,
                };
                if a.can_channel(channel) {
                    a.card_state.presentation.visual_action =
                        Some(("channel", self.tick, channel.until));
                    a.card_state.cast.channel = Some(channel);
                    let _ = self.apply_control(target, Control::Stun, source, duration, self.tick);
                }
            }
            // The admitted strike owns the zone even when there is no
            // caster left to maintain the channel and its stun.
            let caster = self.actors.get(&source);
            if let Some(shot) =
                projectile.or_else(|| caster.map(crate::projectiles::ContactSource::from))
            {
                let ctx = crate::timeline::Origin {
                    caster: source,
                    team: shot.filter.team,
                    source_pos: shot.filter.source,
                    origin: pos,
                    direction: caster
                        .map(|a| a.facing)
                        .or_else(|| (pos - shot.filter.source).unit())
                        .unwrap_or(crate::Point::new(0., 1.)),
                };
                let sound = crate::ActionOrigin {
                    owner: source,
                    kind: shot.kind,
                    team: shot.filter.team,
                    form: shot.form,
                    action: "channel",
                    spell: false,
                };
                self.ground_pulses(ctx, sound, sk);
            }
        }
        if self.actors[&target].hp > 0 {
            // Kick control is part of the attack receipt. A dodge or effect
            // shield cancels it along with the hit, without cancelling the run.
            if hit.kick {
                if let Some(a) = self.actors.get(&source) {
                    let _ = self.resolve_motion(
                        target,
                        a.pos,
                        a.facing,
                        crate::Motion::Knockback {
                            distance: stat(s, "charge_knockback", 40.),
                            ticks: crate::time::ceil_ticks(stat(
                                s,
                                "charge_knockback_duration",
                                0.5,
                            )),
                            mass_cap: 1.,
                        },
                        self.tick,
                        s,
                    );
                }
                let _ = self.apply_control(
                    target,
                    Control::Stun,
                    source,
                    crate::time::ceil_ticks(stat(s, "charge_stun_duration", 1.5)),
                    self.tick,
                );
            }
            if role == Role::Troop {
                self.apply_blind(target, stat(sk, "blind_charges", 0.) as u8);
                if let Some(slow) = s["on_hit_slow_multiplier"].as_f64() {
                    self.apply_slow(
                        target,
                        source,
                        (slow * 1000.).round() as u16,
                        1000,
                        self.tick
                            + u64::from(crate::time::ceil_ticks(stat(
                                s,
                                "on_hit_slow_duration",
                                0.,
                            ))),
                    );
                }
            }
            let stun = stat(
                sk,
                "stun_duration",
                per_hit(s, "attack_stun_durations", hit.cycle, 0.),
            );
            if stun > 0. {
                let _ = self.apply_control(
                    target,
                    Control::Stun,
                    source,
                    crate::time::ceil_ticks(stun),
                    self.tick,
                );
            }
        }
        if let Some(radius) = hit.splash_after_primary() {
            let Some(filter) = projectile
                .map(|shot| shot.filter)
                .or_else(|| self.actors.get(&source).map(AttackFilter::from))
            else {
                return;
            };
            let circle = Shape::Circle { radius };
            for a in self.actors.values().filter(|a| {
                a.id != target
                    && a.hp > 0
                    && filter.accepts(Body::from(*a))
                    && circle.hits(a.pos - pos, a.facing, a.def.radius)
            }) {
                extras.push(Change::strike(source, a.id, base_damage, hit.strike_type()));
            }
        }
    }
}
