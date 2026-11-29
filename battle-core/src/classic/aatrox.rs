use crate::{
    model::{SwordDraw, SwordFold},
    targeting, Activity, Actor, Control, Role,
};

const SHEATHE_DELAY: u64 = 3 * crate::TICKS_PER_SECOND;

/// Ground presentation only. The attack clock and passive cycle belong to combat.
#[derive(Clone, Debug, Default)]
pub(super) struct Sword {
    pub(super) held_until: u64,
    pub(super) fold: Option<(SwordFold, u64)>,
    pub(super) draw: Option<(SwordDraw, u64, u64)>,
    pub(super) swing: u8,
    reverse_next: bool,
}

impl Sword {
    pub(super) fn change_form(&mut self, landing: Option<u64>) {
        self.held_until = landing.map_or(0, |tick| tick + SHEATHE_DELAY);
        self.draw = None;
        self.fold = None;
        self.swing = 0;
    }
}

impl Actor {
    pub(crate) fn update_sword_pose(
        &mut self,
        tick: u64,
        starting_attack: bool,
        view: &targeting::Perception,
    ) {
        if self.card_state.changed_form
            || self
                .card_state
                .form_transition
                .is_some_and(|form| tick < form.end())
        {
            return;
        }
        let ready = self.next_swing(true) != self.next_swing(false);
        let sword = &self.card_state.sword;
        let in_hand = sword.held_until > 0 && sword.fold.is_none_or(|(_, end)| tick < end);
        let chasing = self.activity == Activity::Chase;
        let target = self.target.and_then(|id| view.bodies.get(&id)).copied();

        // The march objective can remain the locked target when a different
        // enemy comes into view. Pose selection must not retarget the attack.
        let draw_target = if chasing {
            let candidate = |body: targeting::Body| {
                let gap = targeting::gap(self, body);
                !matches!(body.role, Role::LaneTower | Role::Nexus)
                    && body.eligible(self)
                    && gap > self.def.range + 1e-8
                    && gap <= self.def.sight
            };
            target.filter(|body| candidate(*body)).or_else(|| {
                let mut nearest: Option<(f64, targeting::Body)> = None;
                view.nearby(self.pos, self.def.radius + self.def.sight, |body| {
                    if candidate(body) {
                        let gap = targeting::gap(self, body);
                        if nearest.is_none_or(|(best, prev)| (gap, body.id) < (best, prev.id)) {
                            nearest = Some((gap, body));
                        }
                    }
                });
                nearest.map(|(_, body)| body)
            })
        } else {
            None
        };
        let engaged = draw_target.is_some()
            || starting_attack
            || (in_hand && matches!(self.activity, Activity::Windup | Activity::Recover));

        if let Some((_, _, end)) = self.card_state.sword.draw {
            let stopped = self.published_activity == Activity::Chase && !chasing;
            if tick >= end || !engaged || (!starting_attack && stopped) {
                self.card_state.sword.draw = None;
            }
        }
        if starting_attack {
            let ordinary = self.attack.is_some_and(|swing| swing.segment % 4 < 3);
            self.card_state.sword.swing = if !ordinary {
                0
            } else if !in_hand || self.card_state.sword.draw.is_some() {
                1
            } else {
                let swing = if self.card_state.sword.reverse_next {
                    3
                } else {
                    2
                };
                self.card_state.sword.reverse_next = !self.card_state.sword.reverse_next;
                swing
            };
            self.card_state.sword.draw = None;
        } else if self.attack.is_none() {
            if let Some(body) = draw_target.filter(|_| !in_hand) {
                let (pose, steps) = if ready && !body.role.structure() {
                    (SwordDraw::Passive, 17)
                } else {
                    (SwordDraw::Ordinary, 15) // 26 frames at this node's 35 Hz
                };
                self.card_state.sword.draw = Some((pose, tick, tick + steps));
            }
        }
        if engaged {
            let sword = &mut self.card_state.sword;
            // First draw, or an attack interrupting a fold, starts a fresh held pose.
            // Pursuit and recovery can hold the sword but are not combat contacts.
            if !in_hand || sword.fold.is_some() {
                sword.held_until = tick + SHEATHE_DELAY;
            } else {
                sword.held_until = sword.held_until.max(tick + 1);
            }
            sword.fold = None;
        }
    }

    /// Resolve folding after this tick's melee hits, missiles and control effects.
    pub(crate) fn finish_sword_pose(&mut self, tick: u64) {
        let sword = &self.card_state.sword;
        if sword.held_until == 0 || sword.fold.is_some() {
            return;
        }
        let held_until = sword
            .held_until
            .max(self.last_combat_tick.map_or(0, |last| last + SHEATHE_DELAY));
        self.card_state.sword.held_until = held_until;
        if tick < held_until {
            return;
        }
        let moving =
            matches!(self.activity, Activity::March | Activity::Chase) && !self.has(Control::Root);
        let (pose, frames) = if moving {
            (SwordFold::Moving, 29)
        } else if self.next_swing(true) != self.next_swing(false) {
            (SwordFold::PassiveStanding, 29)
        } else {
            (SwordFold::Standing, 34)
        };
        self.card_state.sword.fold =
            Some((pose, tick + (frames * crate::TICKS_PER_SECOND).div_ceil(30)));
    }
}
