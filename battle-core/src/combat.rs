use crate::targeting::Perception;
use crate::{Action, Activity, Actor, Fact, Id, Projectile, TICKS_PER_SECOND};

// A swing, projectile or charge is a delivery mechanism. Only the resolved
// strike type determines whether blind and dodge apply.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StrikeType {
    Basic,
    Skill,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct DrainState {
    pub(crate) targets: Vec<Id>,
    beam_target: Option<Id>,
    active_left: u32,
    pause_left: u32,
}
pub(crate) struct Effects {
    pub facts: Vec<Fact>,
    pub impacts: crate::vitals::Impacts,
    pub shots: Vec<Projectile>,
    pub traces: Vec<crate::model::EffectPath>,
    pub waves: Vec<crate::classic::zones::Wave>,
    pub delayed: Vec<crate::classic::cast_queue::Pending>,
    pub next_id: Id,
    pub tick: u64,
    pub sacrifices: Vec<(Id, Id, i32)>,
}
impl Effects {
    pub fn new(next_id: Id, tick: u64) -> Self {
        Self {
            facts: vec![],
            impacts: Default::default(),
            shots: vec![],
            traces: vec![],
            waves: vec![],
            delayed: vec![],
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
    crate::projectiles::reload_tick(a, &mut out.facts);
    let (movement, attack, damage_rate) = a.rates();
    let rate = u64::from(attack);
    a.attack_clock += rate;
    if matches!(
        a.activity,
        Activity::Folding | Activity::Dormant | Activity::Waking
    ) {
        return;
    }
    if a.disabled() || a.def.action == Action::Idle {
        a.activity = if a.flight.is_some() {
            Activity::Displaced
        } else {
            Activity::Idle
        };
        return;
    }
    // A direction fixed at windup is already independent of the reference
    // unit. Losing it must neither cancel the swing nor swivel it to a new one.
    if let Some(direction) = a
        .attack
        .filter(|t| !t.released)
        .and_then(|t| t.locked_direction)
    {
        a.facing = direction;
        a.target = a
            .target
            .filter(|id| view.bodies.get(id).is_some_and(|b| b.eligible(a)));
        return advance_attack(a, view, rate, damage_rate, out);
    }
    let Some(plan) = view.track(a, mid, out.tick, movement) else {
        crate::projectiles::start_reload(a, &mut out.facts);
        a.activity = Activity::Idle;
        lose_contact(a);
        return;
    };
    let b = plan.body;
    a.reconcile_swing(b, out.tick, classic_nodes);
    if !plan.in_range && !a.holds_windup_on(b) {
        crate::projectiles::start_reload(a, &mut out.facts);
        a.activity = plan.approach.unwrap_or(Activity::Idle);
        lose_contact(a);
        return;
    }
    a.route_goal = None;
    // The specialist pass runs before commands. A newly armed charge must
    // not start a melee windup in the gap, even without an inherited target.
    if a.card_state.mobility.prepared_charge.is_some() {
        a.activity = Activity::WaitingToAttack;
        return;
    }
    if a.def.weapon.magazine > 0 {
        if a.rounds == 0 {
            a.activity = Activity::Recover;
            return;
        }
        a.reload_left = 0;
    }
    // An effigy never turns to a recipient. Its mobile form faces the
    // initial target until the next round, unless movement takes over.
    let fixed_drain = a.def.role.structure() && matches!(a.def.action, Action::Drain { .. });
    // A single-target breath follows its receiver even in mid-segment.
    // Only the multi-target drain holds its aim for an entire round.
    if matches!(a.def.action, Action::Beam { .. })
        || (!fixed_drain && a.drain.active_left == 0 && a.drain.pause_left == 0)
    {
        a.facing = (b.pos - a.pos).unit().unwrap_or(a.facing);
    }
    match a.def.action {
        Action::Idle => {}
        Action::Beam { per_second } => {
            // One real second per segment, independent of DPS and haste.
            let start = a.drain.beam_target != Some(b.id) || a.drain.active_left == 0;
            if start {
                a.drain.beam_target = Some(b.id);
                a.drain.targets.clear();
                a.drain.targets.push(b.id);
                a.drain.active_left = TICKS_PER_SECOND as u32;
            }
            a.drain.active_left -= 1;
            if a.drain.targets.is_empty() {
                a.activity = Activity::Recover;
            } else {
                a.activity = Activity::Channeling;
                pulse(a, b.id, per_second, rate, 0, start, out);
            }
        }
        Action::Drain {
            per_second,
            active,
            pause,
            steal,
        } => {
            let mut state = std::mem::take(&mut a.drain);
            let eligible = |b: crate::targeting::Body| b.attackable_by(a);
            if state.active_left > 0 {
                state
                    .targets
                    .retain(|id| view.bodies.get(id).is_some_and(|b| eligible(*b)));
            }
            if state.pause_left > 0 {
                state.pause_left -= 1;
                a.activity = Activity::Recover;
                a.drain = state;
                return;
            }
            let start = state.active_left == 0;
            if start {
                state.targets.clear();
                view.nearby(a.pos, a.def.radius + a.def.range, |b| {
                    if eligible(b) {
                        state.targets.push(b.id)
                    }
                });
                state.targets.sort_unstable();
                state.active_left = active;
            }
            if state.targets.is_empty() {
                a.activity = Activity::Recover;
            } else {
                if !state.targets.contains(&b.id) {
                    a.target = state.targets.first().copied();
                }
                a.activity = Activity::Channeling;
            }
            for &id in &state.targets {
                pulse(a, id, per_second, rate, steal, start, out)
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
                out.impacts
                    .push(crate::vitals::Change::new(a.id, a.id, amount as i32))
            }
        }
        Action::Strike { .. } | Action::Shot { .. } => {
            a.start_swing(b, classic_nodes, rate, out);
            advance_attack(a, view, rate, damage_rate, out);
        }
    }
}

// A drain chooses its recipients once per round. Losing even the last
// recipient must not let a new arrival start a round early. A beam, on the
// other hand, always checks defense again after a break in contact.
fn lose_contact(a: &mut Actor) {
    let mut previous = std::mem::take(&mut a.drain);
    a.cancel_attack();
    a.heal_remainder = 0;
    if let Action::Drain { pause, .. } = a.def.action {
        previous.targets.clear();
        if previous.active_left > 0 {
            previous.active_left -= 1;
            if previous.active_left == 0 {
                previous.pause_left = pause;
            }
        } else {
            previous.pause_left = previous.pause_left.saturating_sub(1);
        }
        a.drain = previous;
    }
}

fn advance_attack(
    a: &mut Actor,
    view: &Perception,
    rate: u64,
    damage_rate: u16,
    out: &mut Effects,
) {
    let Some(swing) = a.advance_swing(rate, out) else {
        return;
    };
    // A detached attack may have lost its reference unit. Keep the actual
    // release public without disclosing or requiring a vanished target.
    let reference = a.target.unwrap_or(0);
    let damage = match a.def.action {
        Action::Strike { damage, .. } | Action::Shot { damage, .. } => damage,
        _ => unreachable!("only discrete attacks have a swing clock"),
    };
    crate::projectiles::spent(a, &mut out.facts);
    let (attack, damage) = crate::classic::Attack::release_swing(a, swing, out.tick, damage);
    let missed = attack.blind_miss(a, reference);
    out.facts.push(Fact::AttackReleased {
        source: a.id,
        target: reference,
        start: swing.start,
        skill: attack.skill_id(),
        attack: a.attack_context(out.tick),
        missed: missed.is_some(),
    });
    if let Some(miss) = missed {
        out.facts.push(miss);
        return;
    }
    let damage = (f64::from(damage) * a.blood_rage_multiplier(out.tick)).round() as i32;
    let damage =
        ((i64::from(damage) * i64::from(damage_rate) + 500) / 1000).min(i64::from(i32::MAX)) as i32;
    attack.deliver(a, swing, damage, view, out);
}

fn pulse(
    a: &mut Actor,
    target: Id,
    dps: u32,
    rate: u64,
    steal: u16,
    start: bool,
    out: &mut Effects,
) {
    let damage_rate = u128::from(a.rates().2);
    let carry = a.beam_remainders.get(&target).copied().unwrap_or(0);
    let total = u128::from(carry) + u128::from(dps) * u128::from(rate) * damage_rate;
    let base = u128::from(TICKS_PER_SECOND) * u128::from(crate::status::NORMAL).pow(2);
    let remainder = (total % base) as u64;
    // A shielded connection must not lend its fractional damage to the
    // first successful sample of the next segment.
    if !start {
        a.beam_remainders.insert(target, remainder);
    }
    let damage = (total / base).min(i32::MAX as u128) as i32;
    if start || damage > 0 {
        out.impacts.push(crate::vitals::Change::drain(
            a.id,
            target,
            damage,
            steal,
            start.then_some(remainder),
        ))
    }
}
