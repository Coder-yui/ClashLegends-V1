use crate::Id;
use std::collections::BTreeMap;
/// Rates are thousandths of the base value. Separate sources expire independently.
pub(crate) const NORMAL: u16 = 1000;
#[derive(Clone, Copy, Debug)]
struct Slow {
    movement: u16,
    attack: u16,
    until: u64,
}
#[derive(Clone, Debug, Default)]
pub(crate) struct Slows(BTreeMap<Id, Slow>);
impl Slows {
    pub fn apply(&mut self, source: Id, movement: u16, attack: u16, until: u64) {
        let until = self
            .0
            .get(&source)
            .filter(|s| s.movement == movement && s.attack == attack)
            .map_or(until, |s| s.until.max(until));
        self.0.insert(
            source,
            Slow {
                movement,
                attack,
                until,
            },
        );
    }
    pub fn expire(&mut self, tick: u64) {
        self.0.retain(|_, s| s.until > tick);
    }
    pub fn rates(&self) -> (u16, u16) {
        self.0
            .values()
            .fold((NORMAL, NORMAL), |(movement, attack), s| {
                (movement.min(s.movement), attack.min(s.attack))
            })
    }
}

#[derive(Clone, Debug)]
struct ControlSources {
    start: u64,
    expiry: BTreeMap<Id, u64>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Controls(BTreeMap<crate::Control, ControlSources>);
impl Controls {
    pub fn has(&self, kind: crate::Control) -> bool {
        self.0.contains_key(&kind)
    }
    pub fn apply(&mut self, kind: crate::Control, source: Id, start: u64, until: u64) {
        let state = self.0.entry(kind).or_insert_with(|| ControlSources {
            start,
            expiry: BTreeMap::new(),
        });
        if kind == crate::Control::Taunt && !state.expiry.contains_key(&source) {
            state.expiry.clear()
        }
        let expiry = state.expiry.entry(source).or_default();
        *expiry = (*expiry).max(until);
    }
    pub fn remove(&mut self, kind: crate::Control, source: Id) {
        if let Some(state) = self.0.get_mut(&kind) {
            state.expiry.remove(&source);
            if state.expiry.is_empty() {
                self.0.remove(&kind);
            }
        }
    }
    pub fn source(&self, kind: crate::Control) -> Option<Id> {
        self.0.get(&kind)?.expiry.keys().next().copied()
    }
    pub fn until(&self, kind: crate::Control) -> Option<u64> {
        self.0.get(&kind)?.expiry.values().copied().max()
    }
    pub(crate) fn action_blockers(&self) -> crate::control_rules::Blockers {
        let mut active = crate::control_rules::Blockers::default();
        for cause in self
            .0
            .keys()
            .copied()
            .filter_map(crate::control_rules::Cause::from_control)
        {
            active.insert(cause);
        }
        active
    }
    pub fn types(&self) -> Vec<crate::Control> {
        self.0.keys().copied().collect()
    }
    pub fn starts(&self) -> BTreeMap<crate::Control, u64> {
        self.0
            .iter()
            .map(|(&kind, state)| (kind, state.start))
            .collect()
    }
    pub fn expire(&mut self, tick: u64) {
        self.0.retain(|_, state| {
            state.expiry.retain(|_, until| *until > tick);
            !state.expiry.is_empty()
        });
    }
}
#[derive(Clone, Copy, Debug)]
pub(crate) struct Sanctuary {
    pub center: crate::Point,
    pub radius: f64,
    pub until: u64,
}
impl Sanctuary {
    pub fn contains(self, p: crate::Point) -> bool {
        (self.center - p).length() <= self.radius
    }
}

/// An active self-empowerment refreshes its own duration. Enemy slows stay
/// independently sourced and expire on their original clocks.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Empowerment {
    pub movement: u16,
    pub attack: u16,
    pub damage: u16,
    pub until: u64,
}
impl crate::Battle {
    pub(crate) fn apply_slow(
        &mut self,
        target: Id,
        source: Id,
        movement: u16,
        attack: u16,
        until: u64,
    ) {
        if until <= self.tick
            || (movement >= NORMAL && attack >= NORMAL)
            || !self.actors[&target].effects_enabled()
            || self.resists(target, crate::resistance::Incoming::Slow)
        {
            return;
        }
        let a = self.actors.get_mut(&target).unwrap();
        a.last_combat_tick = Some(self.tick);
        a.slows.apply(source, movement, attack, until);
    }

    pub(crate) fn apply_blind(&mut self, target: Id, charges: u8) {
        if charges == 0
            || !self.actors[&target].effects_enabled()
            || matches!(
                self.actors[&target].def.action,
                crate::Action::Beam { .. } | crate::Action::Drain { .. }
            )
            || self.resists(target, crate::resistance::Incoming::Blind)
        {
            return;
        }
        let a = self.actors.get_mut(&target).unwrap();
        a.last_combat_tick = Some(self.tick);
        a.blind = a.blind.max(charges);
    }
}

impl crate::Actor {
    pub(crate) fn effective_slows(&self) -> (u16, u16) {
        // Existing slows keep their own clocks. Rejected new ones never enter Slows.
        if !self.effects_enabled() || self.slow_immune() {
            (NORMAL, NORMAL)
        } else {
            let (movement, attack) = self.slows.rates();
            let suspended = self.flight.is_some_and(|f| {
                f.kind == crate::motion::MotionKind::Dash && f.policy.suppress_movement_slow
            });
            (if suspended { NORMAL } else { movement }, attack)
        }
    }

    pub fn rates(&self) -> (u16, u16, u16) {
        self.rates_in_terrain(self.card_state.mobility.in_terrain)
    }
    pub(crate) fn rates_in_terrain(&self, in_terrain: bool) -> (u16, u16, u16) {
        if !self.effects_enabled() {
            return (NORMAL, NORMAL, NORMAL);
        }
        let (mut movement, mut attack) = self.effective_slows();
        if let Some((_, _, haste)) = self.card_state.attacks.hit_haste {
            attack = (u32::from(attack) * u32::from(haste) / 1000) as u16;
        }
        if let Some((_, _, rate)) = self.card_state.attacks.burst {
            attack = (f64::from(attack) * rate).round() as u16;
        }
        if let Some((s, _)) = self.card_state.attacks.empowered {
            movement = (f64::from(movement)
                * s["empowered_speed_multiplier"].as_f64().unwrap_or(1.))
            .round() as u16;
        }
        let attack = (u32::from(attack) * u32::from(self.card_state.status.aura_attack.max(1000))
            / 1000) as u16;
        let movement = if let Some(s) = self.def.rules {
            let m = if in_terrain {
                s["terrain_entry_speed_multiplier"].as_f64().unwrap_or(1.)
            } else if s["charge_distance"]
                .as_f64()
                .is_some_and(|d| self.card_state.mobility.marched >= d)
            {
                s["charge_speed_multiplier"].as_f64().unwrap_or(1.)
            } else {
                1.
            };
            (f64::from(movement) * m).round() as u16
        } else {
            movement
        };
        let movement = if let Some(s) = self
            .def
            .rules
            .filter(|s| s.get("skill_resource_move_per_stack").is_some())
        {
            let bonus = if self.card_state.meter.value >= s["skill_resource_max"].as_f64().unwrap()
            {
                s["skill_resource_full_move_bonus"].as_f64().unwrap()
            } else {
                self.card_state.meter.value * s["skill_resource_move_per_stack"].as_f64().unwrap()
            };
            (f64::from(movement) * (1. + bonus)).round() as u16
        } else {
            movement
        };
        let haste = self
            .move_haste
            .map(|haste| haste.rate)
            .max(self.card_state.forms.haste.map(|h| h.rate));
        let movement = haste.map_or(movement, |rate| {
            (u32::from(movement) * u32::from(rate) / 1000) as u16
        });
        let Some(b) = self.empowerment else {
            return (movement, attack, NORMAL);
        };
        let combine = |a: u16, b: u16| ((u32::from(a) * u32::from(b)) / u32::from(NORMAL)) as u16;
        (
            combine(movement, b.movement),
            combine(attack, b.attack),
            b.damage,
        )
    }
}

impl crate::control_rules::Cause {
    pub(crate) fn from_control(control: crate::Control) -> Option<Self> {
        match control {
            crate::Control::Freeze => Some(Self::Freeze),
            crate::Control::Stasis => Some(Self::Stasis),
            crate::Control::Stun => Some(Self::Stun),
            _ => None,
        }
    }
}
