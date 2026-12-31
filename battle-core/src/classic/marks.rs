use super::units::stat;
use crate::time::ceil_ticks;
use crate::{targeting::Body, vitals::Change, Battle, Id, Team};
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Bleed {
    pub stacks: u8,
    until: u64,
    remainder: u32,
    dps: u32,
}

impl crate::Actor {
    pub(crate) fn blood_rage_multiplier(&self, tick: u64) -> f64 {
        if self.card_state.status.rage_until > tick {
            self.def
                .rules
                .and_then(|s| s["blood_rage_damage_multiplier"].as_f64())
                .unwrap_or(1.)
        } else {
            1.
        }
    }
}

impl Battle {
    pub(super) fn apply_bleed(&mut self, source: Id, target: Id, s: &'static Value, execute: bool) {
        let Some(a) = self.actors.get(&source) else {
            return;
        };
        let enabled = a.effects_enabled();
        let raging = enabled && a.card_state.status.rage_until > self.tick;
        let cap = stat(s, "bleed_max_stacks", 4.) as u8;
        let b = self.actors.get_mut(&target).unwrap();
        let killed = b.hp <= 0;
        let mark = b.card_state.status.bleed.entry(source).or_default();
        mark.stacks = if raging {
            cap
        } else {
            mark.stacks.saturating_add(1).min(cap)
        };
        mark.dps = stat(s, "bleed_damage_per_second", 0.) as u32;
        mark.until = self.tick + u64::from(ceil_ticks(stat(s, "bleed_duration", 0.)));
        if enabled && (mark.stacks == cap || (execute && killed)) {
            let a = self.actors.get_mut(&source).unwrap();
            a.card_state.status.rage_until =
                self.tick + u64::from(ceil_ticks(stat(s, "blood_rage_duration", 0.)));
            if execute && killed {
                a.card_state.status.free_execute = true;
            }
        }
    }
    pub(crate) fn advance_marks(&mut self) {
        let mut changes = vec![];
        for a in self.actors.values_mut() {
            let id = a.id;
            let enabled = a.effects_enabled();
            a.card_state.status.bleed.retain(|&source, mark| {
                let total = mark.remainder + mark.dps * u32::from(mark.stacks);
                let hz = crate::TICKS_PER_SECOND as u32;
                mark.remainder = total % hz;
                // Advance the original fractional schedule even on skipped ticks.
                if enabled && total >= hz {
                    changes.push(Change::delivered(source, id, -((total / hz) as i32)));
                }
                mark.until > self.tick
            });
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
    }

    pub(crate) fn reveal_traps(&mut self) {
        // A revealed box can itself trigger another box. Resolve the chain before
        // either side can break stealth through the ordinary attack-start path.
        let mut revealed = Vec::new();
        while let Some(a) = self.actors.values().find(|a| {
            a.hidden_until > 0
                && a.def.key == "jack_in_the_box"
                && a.ready_tick <= self.tick
                && !a.disabled()
                && self.actors.values().any(|b| Body::from(b).attackable_by(a))
        }) {
            let id = a.id;
            let duration = ceil_ticks(stat(a.def.rules.unwrap(), "proximity_reveal_stun", 1.));
            self.actors.get_mut(&id).unwrap().hidden_until = 0;
            self.unit_phase(id, "stealth:exit", None);
            revealed.push((id, duration));
        }
        let mut changes = Vec::new();
        for (id, duration) in revealed {
            self.fright(id, duration, &mut changes);
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
    }

    pub(super) fn fright(&mut self, id: Id, duration: u32, changes: &mut Vec<Change>) {
        let a = &self.actors[&id];
        let targets: Vec<_> = self
            .actors
            .values()
            .map(Body::from)
            .filter(|b| b.team != a.team && b.allows(a.team, a.pos) && b.in_attack_range(a))
            .map(|b| b.id)
            .collect();
        for target in targets {
            if !self.consume_effect_shield(target, changes)
                && self
                    .apply_control(target, crate::Control::Stun, id, duration, self.tick)
                    .is_ok()
            {
                self.unit_phase(id, "fright:hit", Some(target));
            }
        }
    }
    pub(super) fn deployment_form(&self, key: &'static str, team: Team, gold: u8) -> &'static str {
        self.deployment_terms(key, team.index(), gold, 0).0
    }
    pub(super) fn deployment_terms(
        &self,
        key: &'static str,
        seat: usize,
        gold: u8,
        cost: u8,
    ) -> (&'static str, u8) {
        if key == "kayn" {
            return (
                self.classic.kayn_forms[seat]
                    .unlocked
                    .map_or(key, |(form, _)| form),
                cost,
            );
        }
        let rules = super::roster::rules();
        if let Some(upgrade) = rules[key]["deployment_upgrade_id"].as_str() {
            let price = rules[upgrade]["cost"].as_u64().unwrap() as u8;
            if gold >= price {
                return (upgrade, price);
            }
        }
        (key, cost)
    }
}
/// Private to the owning seat. The unlock tick lets a restored frame
/// show only the remainder of the notice, even if the card is in the queue.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, serde::Serialize)]
pub struct KaynGrowth {
    pub melee: u8,
    pub ranged: u8,
    pub unlocked: Option<(&'static str, u64)>,
}
impl KaynGrowth {
    pub(super) fn record(&mut self, ranged: bool, s: &'static Value, tick: u64) {
        if self.unlocked.is_some() {
            return;
        }
        let (n, count, key) = if ranged {
            (&mut self.ranged, "growth_ranged_hits", "growth_ranged_id")
        } else {
            (&mut self.melee, "growth_melee_hits", "growth_melee_id")
        };
        *n += 1;
        if *n >= stat(s, count, 255.) as u8 {
            self.unlocked = s[key].as_str().map(|form| (form, tick));
        }
    }
}
