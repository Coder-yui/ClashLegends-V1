use crate::skills::RANGE_EPS;
use crate::targeting::{gap, Perception};
use crate::{Action, Activity, Actor, Fact, Id, Projectile, TICKS_PER_SECOND};
#[derive(Clone, Debug, Default)]
pub(crate) struct DrainState {
    pub(crate) targets: Vec<Id>,
    active_left: u32,
    pause_left: u32,
}
pub(crate) struct Effects {
    pub facts: Vec<Fact>,
    pub health: Vec<crate::vitals::Change>,
    pub shots: Vec<Projectile>,
    pub waves: Vec<crate::classic::zones::Wave>,
    pub next_id: Id,
    pub tick: u64,
    pub sacrifices: Vec<(Id, Id, i32)>,
}
impl Effects {
    pub fn new(next_id: Id, tick: u64) -> Self {
        Self {
            facts: vec![],
            health: vec![],
            shots: vec![],
            waves: vec![],
            next_id,
            tick,
            sacrifices: vec![],
        }
    }
}
pub(crate) fn decide(
    a: &mut Actor,
    view: &Perception,
    mid: f64,
    classic_nodes: bool,
    out: &mut Effects,
) {
    crate::projectiles::reload_tick(a);
    let (_, attack, damage_rate) = a.rates();
    let rate = u64::from(attack);
    a.attack_clock += rate;
    if a.disabled() || a.def.action == Action::Idle {
        a.activity = if a.flight.is_some() {
            Activity::Displaced
        } else {
            Activity::Idle
        };
        return;
    }
    let Some((b, march)) = view.choose(a, mid) else {
        crate::projectiles::start_reload(a);
        a.target = None;
        a.activity = Activity::Idle;
        a.cancel_attack();
        a.route_goal = None;
        a.heal_remainder = 0;
        return;
    };
    if a.target != Some(b.id) {
        a.route_goal = None;
        a.target = Some(b.id)
    }
    a.reconcile_swing(b, out.tick, classic_nodes);
    let distance = gap(a, b);
    let pending = a.pending_release();
    let winding = pending.is_some();
    let fixed = a
        .def
        .rules
        .is_some_and(|s| s.get("fixed_attack_length").is_some());
    if distance > a.def.range + RANGE_EPS
        && !(fixed && winding)
        && (!winding
            || (pending.is_some_and(|t| a.attack_clock >= t)
                && distance > a.def.range + 20. + RANGE_EPS))
    {
        crate::projectiles::start_reload(a);
        a.activity = if march {
            Activity::March
        } else {
            Activity::Chase
        };
        a.cancel_attack();
        a.heal_remainder = 0;
        return;
    }
    a.route_goal = None;
    if a.def.weapon.magazine > 0 {
        if a.rounds == 0 {
            a.activity = Activity::Recover;
            return;
        }
        a.reload_left = 0;
    }
    if a.drain.active_left == 0 && !(fixed && winding) {
        a.facing = (b.pos - a.pos).unit().unwrap_or(a.facing);
    }
    match a.def.action {
        Action::Idle => {}
        Action::Beam { per_second } => {
            a.activity = Activity::Channeling;
            pulse(a, b.id, per_second, rate, 0, out);
        }
        Action::Drain {
            per_second,
            active,
            pause,
            steal,
        } => {
            let mut state = std::mem::take(&mut a.drain);
            let eligible =
                |b: crate::targeting::Body| b.eligible(a) && gap(a, b) <= a.def.range + RANGE_EPS;
            if state.active_left > 0 {
                state
                    .targets
                    .retain(|id| view.bodies.get(id).is_some_and(|b| eligible(*b)));
                if state.targets.is_empty() {
                    state.active_left = 0;
                    state.pause_left = pause;
                }
            }
            if state.pause_left > 0 {
                state.pause_left -= 1;
                a.activity = Activity::Recover;
                a.drain = state;
                return;
            }
            if state.active_left == 0 {
                state.targets.clear();
                view.nearby(a.pos, a.def.radius + a.def.range, |b| {
                    if eligible(b) {
                        state.targets.push(b.id)
                    }
                });
                state.targets.sort_unstable();
                state.active_left = active;
            }
            if !state.targets.contains(&b.id) {
                a.target = state.targets.first().copied()
            }
            a.activity = Activity::Channeling;
            for &id in &state.targets {
                pulse(a, id, per_second, rate, steal, out)
            }
            state.active_left = state.active_left.saturating_sub(1);
            if state.active_left == 0 {
                state.pause_left = pause
            }
            a.drain = state;
        }
        Action::Mend { per_second } => {
            a.activity = Activity::Mending;
            let total = u64::from(a.heal_remainder) + u64::from(per_second);
            let amount = total / TICKS_PER_SECOND;
            a.heal_remainder = (total % TICKS_PER_SECOND) as u32;
            if amount > 0 && a.hp < a.def.hp {
                out.health
                    .push(crate::vitals::Change::new(a.id, a.id, amount as i32))
            }
        }
        Action::Strike { damage, .. } | Action::Shot { damage, .. } => {
            let Some(swing) = a.advance_swing(b, classic_nodes, rate, out) else {
                return;
            };
            crate::projectiles::spent(a);
            let attack = crate::classic::Attack {
                close: swing.close,
                ..crate::classic::Attack::release(a, swing.cycle)
            };
            if let Some(s) = a.def.rules {
                a.gain_resource(
                    s["skill_resource_attack_gain"].as_f64().unwrap_or(0.),
                    out.tick,
                );
            }
            if a.blind > 0 && attack.ability.is_none_or(|s| s["strike_type"] != "skill") {
                a.blind -= 1;
                out.facts.push(Fact::Missed {
                    source: a.id,
                    target: b.id,
                });
                return;
            }
            let damage = attack.damage(a, b.id, damage);
            let damage = if a.card_state.status.rage_until > out.tick {
                damage * 2
            } else {
                damage
            };
            let damage = ((i64::from(damage) * i64::from(damage_rate) + 500) / 1000)
                .min(i64::from(i32::MAX)) as i32;
            let s = a.def.rules.unwrap_or(&serde_json::Value::Null);
            if fixed || s.get("attack_self_radius").is_some() {
                let reach = s["fixed_attack_length"]
                    .as_f64()
                    .or(s["attack_self_radius"].as_f64())
                    .unwrap();
                view.nearby(a.pos, reach + a.def.radius, |body| {
                    let delta = body.pos - a.pos;
                    let inside = if fixed {
                        crate::Shape::Strip {
                            length: reach,
                            half_width: s["fixed_attack_width"].as_f64().unwrap() / 2.,
                        }
                        .hits(delta, a.facing, body.radius)
                    } else {
                        delta.length() <= reach + body.radius + RANGE_EPS
                    };
                    if body.eligible(a) && inside {
                        out.health.push(
                            crate::vitals::Change::attack(a.id, body.id, damage, attack)
                                .contact(a.attack_sound(out.tick)),
                        );
                    }
                });
                return;
            }
            if s["attack_all_in_range"] == true {
                let mut targets = vec![];
                view.nearby(a.pos, a.def.radius + a.def.range, |body| {
                    if body.eligible(a) && gap(a, body) <= a.def.range + RANGE_EPS {
                        targets.push(body)
                    }
                });
                let damage = if targets.len() == 1 {
                    damage * s["isolated_attack_multiplier"].as_f64().unwrap_or(1.) as i32
                } else {
                    damage
                };
                if let Action::Shot { speed, .. } = a.def.action {
                    for body in targets {
                        crate::projectiles::fire(a, body, damage, speed, attack, out);
                    }
                }
                return;
            }
            if a.def
                .rules
                .is_some_and(|s| s.get("sacrifice_damage").is_some())
            {
                out.sacrifices.push((a.id, b.id, damage));
            } else if matches!(a.def.action, Action::Shot { .. }) && !attack.close {
                let Action::Shot { speed, .. } = a.def.action else {
                    unreachable!()
                };
                crate::projectiles::fire(a, b, damage, speed, attack, out);
            } else {
                out.health.push(
                    crate::vitals::Change::attack(a.id, b.id, damage, attack)
                        .contact(a.attack_sound(out.tick)),
                )
            }
        }
    }
}
fn pulse(a: &mut Actor, target: Id, dps: u32, rate: u64, steal: u16, out: &mut Effects) {
    let damage_rate = u128::from(a.rates().2);
    let carry = a.beam_remainders.entry(target).or_default();
    let total = u128::from(*carry) + u128::from(dps) * u128::from(rate) * damage_rate;
    let base = u128::from(TICKS_PER_SECOND) * u128::from(crate::status::NORMAL).pow(2);
    *carry = (total % base) as u64;
    let damage = (total / base).min(i32::MAX as u128) as i32;
    if damage > 0 {
        out.health
            .push(crate::vitals::Change::drain(a.id, target, damage, steal))
    }
}
