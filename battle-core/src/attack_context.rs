//! Immutable attack inputs shared by contact particles, audio and replay.
//! Never infer the last empowered swing from the actor's remaining charges.
use crate::Actor;

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
pub struct AttackContext {
    /// Damage part within one release. The animation segment may be shared.
    #[serde(rename = "hitIndex", skip_serializing_if = "Option::is_none")]
    pub hit_index: Option<usize>,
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

    pub(crate) fn attack_context(&self, tick: u64) -> AttackContext {
        let a = self.attack;
        AttackContext {
            hit_index: None,
            baron: self.has_hand_of_baron(tick),
            form: self.card_state.forms.changed,
            segment: a.map_or(0, |t| t.segment),
            cycle: a.map_or(1, |t| t.cycle),
            passive: a.zip(self.def.rules).is_some_and(|(t, rules)| {
                crate::classic::attack::per_hit(rules, "attack_passive_multipliers", t.cycle, 0.)
                    > 0.
            }),
            first: a.is_some_and(|t| t.first),
            empowered: a.is_some_and(|t| t.empowered),
            // The last Hyper Charge shot consumes the buff before its launch and hit cues.
            buff: if self.burst_attack(tick).is_some() {
                a.is_some_and(|attack| attack.hyper_charge == Some(true))
            } else if self.def.key == "tibbers" {
                // Furious Arrival's aura outlasts the five-second attack speed bonus.
                self.burning_aura_active()
            } else {
                // Void Regeneration is a death trigger. Snapshot it for the
                // projectile without changing the fish's attack animation.
                self.active_skill_buff(tick)
                    || self.card_state.lifecycle.regeneration(tick).is_some()
            },
            immune: self.control_immune(tick),
        }
    }
}
