//! Sound cues consume the same committed action as the model.
use crate::{ActionOrigin, Actor, Battle, Fact, Id, Point};
impl ActionOrigin {
    pub fn audio_cue(self, phase: &str) -> Option<&'static str> {
        crate::audio_layers::cue(self, phase)
    }
}
impl Battle {
    pub(crate) fn action_phase(
        &mut self,
        source: ActionOrigin,
        phase: &'static str,
        point: Point,
        target: Option<Id>,
    ) {
        self.emit(Fact::ActionPhase {
            source,
            phase,
            position: point,
            target,
        });
    }
    pub(crate) fn unit_phase(&mut self, id: Id, phase: &'static str, target: Option<Id>) {
        if let Some(a) = self.actors.get(&id) {
            let pos = target
                .and_then(|t| self.actors.get(&t))
                .map_or(a.pos, |t| t.pos);
            self.action_phase(a.action_origin(), phase, pos, target);
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
pub struct AttackSound {
    pub segment: u32,
    pub form: bool,
    pub cycle: u32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub passive: bool,
    pub first: bool,
    pub empowered: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub baron: bool,
    pub buff: bool,
    pub immune: bool,
}
impl Actor {
    pub(crate) fn has_hand_of_baron(&self, tick: u64) -> bool {
        tick < self.card_state.status.aura_until
            && self
                .card_state
                .status
                .buff_spec
                .and_then(|s| s["id"].as_str())
                .is_some_and(|id| id.ends_with(".hand-of-baron"))
    }

    pub(crate) fn attack_sound(&self, tick: u64) -> AttackSound {
        let a = self.attack;
        AttackSound {
            baron: self.has_hand_of_baron(tick),
            form: self.card_state.forms.changed,
            segment: a.map_or(0, |t| t.segment),
            cycle: a.map_or(1, |t| t.cycle),
            passive: a.zip(self.def.rules).is_some_and(|(t, rules)| {
                crate::classic::hits::per_hit(rules, "attack_passive_multipliers", t.cycle, 0.) > 0.
            }),
            first: a.is_some_and(|t| t.first),
            empowered: a.is_some_and(|t| t.empowered),
            // The last Hyper Charge shot consumes the buff before its launch and hit cues.
            buff: if self.def.key == "jayce" {
                a.is_some_and(|attack| attack.hyper_charge == Some(true))
            } else {
                self.active_skill_buff(tick)
            },
            immune: self.card_state.status.immunity > tick,
        }
    }
}
