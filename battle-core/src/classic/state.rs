//! World-level effects can outlive their source. Per-actor state survives
//! normal form changes, including pending combat and the equipped skill.
//! A lethal replacement specifically cancels the old body's unfinished cast.
use super::abilities::DeathSpawn;
use crate::{Id, Point, Team};
use serde_json::Value;

#[derive(Default)]
pub(crate) struct WorldState {
    pub(crate) stats: super::stats::Counters,
    pub(crate) casts: super::cast_queue::CastQueue,
    pub(crate) kayn_forms: [super::KaynGrowth; 4],
    pub(crate) grants: Vec<super::specialists::Grant>,
    pub(super) growth_refunds: Vec<super::growth::GrowthPayment>,
    pub(crate) attack_waves: Vec<super::zones::Wave>,
    pub(crate) zones: Vec<super::zones::Zone>,
    pub(crate) summon_flights: Vec<super::production::ReleasedSummon>,
    pub(crate) pending_births: Vec<(Id, Team, Point, super::production::Birth)>,
    pub(crate) deaths: Vec<super::production::Death>,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct CardState {
    pub(crate) equipped_skill: Option<&'static str>,
    pub(crate) cast: CastState,
    pub(crate) attacks: AttacksState,
    pub(crate) forms: FormsState,
    pub(crate) mobility: MobilityState,
    pub(crate) status: StatusState,
    pub(crate) special: SpecialState,
    pub(crate) meter: MeterState,
    pub(crate) lifecycle: LifecycleState,
    pub(crate) presentation: PresentationState,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct CastState {
    pub(super) growth_payment: Option<Box<super::growth::GrowthPayment>>,
    pub(crate) channel: Option<super::casts::Channel>,
    pub(crate) anchor: bool,
    pub(crate) heading: Option<(u64, Point)>,
    pub(crate) interrupts: crate::control_rules::Blockers,
    pub(super) preparation: Option<super::casts::Preparation>,
    pub(crate) action: &'static str,
    pub(crate) start: u64,
    pub(crate) impact_tick: u64,
    pub(super) slash: Option<[f64; 3]>,
    pub(crate) end: u64,
    pub(super) lock_attack: bool,
    pub(super) lock_move: bool,
    pub(super) recovery_until: u64,
    pub(crate) resource: f64,
    pub(crate) uses: u32,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct AttacksState {
    pub(crate) first_targets: std::collections::BTreeSet<Id>,
    pub(crate) swing: u32,
    pub(super) stance: Option<(u32, u64)>,
    pub(crate) swing_playback: Option<Box<crate::model::SwingPlayback>>,
    pub(crate) held_passive_swings: u32,
    pub(crate) empowered: Option<(&'static Value, u8)>,
    pub(crate) ranged_base: Option<(u64, f64, crate::Action, crate::Weapon)>,
    pub(crate) burst: Option<(u64, u8, f64)>,
    pub(crate) repeat_hits: std::collections::BTreeMap<Id, u8>,
    pub(crate) hit_haste: Option<(u64, u8, u16)>,
    pub(super) kayle_enrage: Option<(u64, u64)>,
    pub(crate) structure_haste: Option<(u64, u64)>,
    pub(crate) structure_hits: std::collections::BTreeMap<Id, u64>,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct FormsState {
    pub(crate) base_key: Option<&'static str>,
    pub(crate) changed: bool,
    pub(crate) transition: Option<super::forms::FormTransition>,
    pub(crate) hits: u32,
    pub(crate) hit_form: crate::control_rules::DeferredTrigger,
    pub(crate) timed_form: crate::control_rules::DeferredTrigger,
    pub(crate) haste: Option<super::forms::FormHaste>,
    // Wild Growth and Void Empowerment can each grant health once, in either order.
    pub(super) permanent_growth: Option<crate::forms::BodyGrowth>,
    pub(super) void_empowerment: Option<(u64, crate::forms::BodyGrowth)>,
    // Expiry, temporary bonus health and temporary radius multiplier.
    pub(super) growth: Option<(u64, i32, f64)>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct PreparedCharge {
    pub(super) skill: &'static Value,
    /// Consumed on the first specialist decision, even if no dash starts.
    pub(crate) inherited: Option<Id>,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct MobilityState {
    pub(crate) sweep: Option<super::maneuvers::Sweep>,
    pub(crate) prepared_charge: Option<PreparedCharge>,
    pub(crate) marched: f64,
    pub(crate) rush_used: bool,
    pub(crate) landing_due: Option<u64>,
    pub(crate) in_terrain: bool,
    pub(crate) entry: Option<(u64, u64)>,
    pub(crate) entry_hits: std::collections::BTreeSet<Id>,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct StatusState {
    /// Start and original deadline, retained while muted and across form changes.
    pub(crate) field: Option<(u64, u64)>,
    pub(crate) lifesteal_start: Option<u64>,
    pub(crate) rage_until: u64,
    pub(crate) free_execute: bool,
    pub(crate) bleed: std::collections::BTreeMap<Id, super::marks::Bleed>,
    pub(crate) aura_until: u64,
    pub(super) buff_start: u64,
    pub(super) reduction: Option<(u64, f64, &'static Value)>,
    pub(crate) on_block: Option<&'static Value>,
    pub(crate) aura_attack: u16,
    pub(crate) lifesteal: Option<(u64, f64, f64)>,
    pub(crate) control_immunity_until: u64,
    pub(crate) dodge_until: u64,
    pub(crate) last_stealth_break: u64,
    pub(crate) untargetable: u64,
    pub(crate) undying: u64,
    pub(crate) counter: Option<(u64, u8, &'static Value)>,
    pub(crate) heal_cycle: Option<u64>,
    pub(super) heal_trigger: crate::control_rules::DeferredTrigger,
    pub(crate) heal_pulse_start: Option<u64>,
    pub(crate) buff_spec: Option<&'static Value>,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct SpecialState {
    pub(super) history: Option<Box<super::periodic::PositionHistory>>,
    pub(super) sword: Option<Box<super::aatrox::Sword>>,
    pub(crate) snip_heal: i32,
    pub(crate) forged: f64,
    pub(crate) forge: crate::control_rules::DeferredTrigger,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct MeterState {
    pub(crate) value: f64,
    pub(crate) updated: u64,
}

#[derive(Default, Debug, Clone)]
pub(crate) struct LifecycleState {
    pub(crate) deployment_group: Id,
    pub(crate) conversion: Option<(u64, Id, crate::Team, &'static Value)>,
    pub(crate) death_spawn: Option<DeathSpawn>,
    pub(crate) alert_lost_at: Option<u64>,
    pub(crate) blast_ratio: Option<f64>,
    pub(crate) skip_reward: bool,
    pub(crate) void_birth_origin: Option<Point>,
    pub(crate) void_gate_origin: Option<Point>,
    pub(crate) burning_aura: bool,
}

impl LifecycleState {
    pub(crate) fn regeneration(&self, tick: u64) -> Option<DeathSpawn> {
        self.death_spawn.filter(|s| tick < s.until)
    }
}

#[derive(Default, Debug, Clone)]
pub(crate) struct PresentationState {
    pub(crate) last_resistance: Option<(crate::Resistance, u64)>,
    pub(crate) tower_disable_audio_until: u64,
    pub(crate) visual_action: Option<(&'static str, u64, u64)>,
}

impl CardState {
    pub(crate) fn body_growth(&self) -> crate::forms::BodyGrowth {
        let mut growth = self.forms.permanent_growth.unwrap_or_default();
        if let Some((_, own)) = self.forms.void_empowerment {
            growth.bonus_hp += own.bonus_hp;
            growth.radius_scale *= own.radius_scale;
        }
        if let Some((_, bonus_hp, scale)) = self.forms.growth {
            growth.bonus_hp += bonus_hp;
            growth.radius_scale *= scale;
        }
        growth
    }

    pub(crate) fn for_rules(def: &crate::UnitDef) -> Self {
        use crate::control_rules::{Blockers, DeferredTrigger};
        let rule = def.rules;
        let mut state = Self::default();
        state.special.forge = DeferredTrigger::new(rule, "forge", Blockers::MOVEMENT_AND_HARD);
        state.status.heal_trigger =
            DeferredTrigger::new(rule, "heal_aura", Blockers::MOVEMENT_AND_HARD);
        state.forms.timed_form =
            DeferredTrigger::new(rule, "timed_form", Blockers::MOVEMENT_AND_HARD);
        state.forms.hit_form = DeferredTrigger::new(rule, "hit_form", Blockers::POSE);
        state.sync_specialists(def);
        state
    }
    pub(crate) fn sync_specialists(&mut self, def: &crate::UnitDef) {
        if def.key == "aatrox" {
            self.special.sword.get_or_insert_with(Box::default);
        } else {
            self.special.sword = None;
        }
        // Retain exactly the interval the equipped rewind will consume. Both
        // targeting preview and cast capture read the front of this history.
        let rewind = def
            .skill
            .iter()
            .flat_map(|skill| &skill.effects)
            .find_map(|effect| match effect {
                crate::Effect::CardAbility(ability) => ability.spec["rewind_seconds"].as_f64(),
                _ => None,
            });
        if let Some(seconds) = rewind {
            self.special
                .history
                .get_or_insert_with(Box::default)
                .rewind_ticks = crate::time::ceil_ticks(seconds);
        } else {
            self.special.history = None;
        }
    }
}

// Each owner contributes its own interval. Releasing one cannot erase another
// with the same deadline. Endpoints are exclusive, like the battle clock.
impl CastState {
    fn busy(&self, tick: u64) -> bool {
        self.recovery_until > tick
            || self.preparation.is_some_and(|p| p.lock_until > tick)
            || self.channel.is_some_and(|c| c.until > tick)
    }
    pub(crate) fn attack_locked(&self, tick: u64) -> bool {
        self.busy(tick) || self.lock_attack && self.end > tick
    }
    pub(crate) fn move_locked(&self, tick: u64) -> bool {
        self.busy(tick) || self.lock_move && self.end > tick
    }
}

#[test]
fn independent_action_locks_survive_equal_deadlines() {
    let mut cast = CastState {
        lock_attack: true,
        end: 14,
        recovery_until: 14,
        ..Default::default()
    };
    cast.end = 10; // an interruption releases the cast only
    assert!(cast.attack_locked(10) && cast.move_locked(10));
    assert!(!cast.attack_locked(14) && !cast.move_locked(14));
    cast.end = 16;
    assert!(cast.attack_locked(14) && !cast.move_locked(14));
}
