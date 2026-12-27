//! Only a rejected application produces a resistance fact. Action protection,
//! target eligibility, cleansing and spell shields have separate contracts.
use crate::{motion::MotionKind, Actor, Battle, Control, Fact, Id};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Resistance {
    SlowImmunity,
    ControlImmunity,
    Dodge,
    Unstoppable,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Incoming {
    Slow,
    Blind,
    Silence,
    Attraction,
    Hard,
}

impl From<Control> for Incoming {
    fn from(control: Control) -> Self {
        match control {
            Control::Silence => Self::Silence,
            Control::Root | Control::Stun | Control::Freeze | Control::Taunt | Control::Stasis => {
                Self::Hard
            }
        }
    }
}

impl Actor {
    pub(crate) fn control_immune(&self, tick: u64) -> bool {
        self.card_state.status.control_immunity_until > tick
    }

    fn resistance_to(&self, effect: Incoming, tick: u64) -> Option<Resistance> {
        let status = &self.card_state.status;
        if self.control_immune(tick) {
            return Some(Resistance::ControlImmunity);
        }
        if effect == Incoming::Hard {
            let dashing = self
                .flight
                .is_some_and(|f| f.kind == MotionKind::Dash && f.policy.unstoppable);
            if dashing
                || (self.reviving()
                    && self
                        .def
                        .rules
                        .is_some_and(|s| s["timed_revival_unstoppable"] == true))
            {
                return Some(Resistance::Unstoppable);
            }
        }
        if effect == Incoming::Slow && status.aura_until > tick && self.slow_immune() {
            return Some(Resistance::SlowImmunity);
        }
        None
    }

    // Forced trajectories take over movement. Autonomous dashes opt into
    // suspension independently of hard control immunity.
    pub(crate) fn accepts_attraction(&self) -> bool {
        self.effects_enabled()
            && self
                .flight
                .is_none_or(|f| f.kind == MotionKind::Dash && !f.policy.suppress_attraction)
    }

    pub(crate) fn slow_immune(&self) -> bool {
        self.card_state
            .status
            .buff_spec
            .is_some_and(|s| s["slow_immunity"] == true)
    }
}

impl Battle {
    pub(crate) fn resists(&mut self, target: Id, effect: Incoming) -> bool {
        let Some(a) = self.actors.get_mut(&target) else {
            return false;
        };
        let Some(resistance) = a.resistance_to(effect, self.tick) else {
            return false;
        };
        // A stun plus knockback is a single cue. Continuous aura/field refreshes
        // keep the contact alive without producing an event every simulation step.
        let last = &mut a.card_state.presentation.last_resistance;
        let repeated = last.is_some_and(|(kind, tick)| {
            kind == resistance
                && (tick == self.tick
                    || (matches!(effect, Incoming::Slow | Incoming::Attraction)
                        && tick + 1 == self.tick))
        });
        *last = Some((resistance, self.tick));
        if !repeated {
            self.emit(Fact::Resisted { target, resistance });
        }
        true
    }

    pub(crate) fn dodge_attack(&mut self, target: Id) -> bool {
        let Some(a) = self.actors.get_mut(&target) else {
            return false;
        };
        let status = &mut a.card_state.status;
        if a.hp <= 0 || status.dodge_until <= self.tick {
            return false;
        }
        // The counter caps the damage bonus only. Further attacks still miss.
        if let Some((until, count, spec)) = &mut status.counter {
            if *until > self.tick {
                *count = count
                    .saturating_add(1)
                    .min(spec["max_dodges"].as_u64().unwrap_or(5) as u8);
            }
        }
        self.emit(Fact::Resisted {
            target,
            resistance: Resistance::Dodge,
        });
        true
    }
}
