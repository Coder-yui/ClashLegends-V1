use super::{
    roster::rules,
    units::{from_stats, stat},
};
use crate::time::ceil_ticks;
use crate::{targeting, Activity, Actor, Battle, HealthOnChange, Id};

#[derive(Clone, Copy, Debug)]
pub(crate) struct FormHaste {
    pub start: u64,
    pub end: u64,
    pub rate: u16,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct FormTransition {
    pub start: u64,
    pub ticks: u32,
    pub active_cast: bool,
    /// A finishing melee contact can share the first tick of a reversion.
    pub contact: Option<(u64, u32, bool)>,
    allows_movement: bool,
}

impl FormTransition {
    pub(crate) fn end(self) -> u64 {
        self.start + u64::from(self.ticks)
    }

    pub(crate) fn activity(
        self,
        a: &mut Actor,
        view: &targeting::Perception,
        mid: f64,
        tick: u64,
    ) -> Activity {
        if !self.allows_movement {
            return Activity::Transforming;
        }
        view.approach_while_locked(a, mid, tick)
            .unwrap_or(Activity::Transforming)
    }
}

impl Actor {
    fn refresh_form_haste(&mut self, tick: u64, base: &serde_json::Value) {
        self.card_state.forms.haste =
            base["form_speed_boost_multiplier"]
                .as_f64()
                .map(|rate| FormHaste {
                    start: self
                        .card_state
                        .forms
                        .haste
                        .filter(|h| h.end >= tick)
                        .map_or(tick, |h| h.start),
                    end: tick + u64::from(ceil_ticks(stat(base, "form_speed_boost_duration", 0.))),
                    rate: (1000. * rate).round() as u16,
                });
    }

    pub(crate) fn skill_ready_tick(&self) -> u64 {
        self.ready_tick
            .max(self.card_state.cast.end)
            .max(self.card_state.cast.recovery_until)
            .max(
                self.card_state
                    .forms
                    .transition
                    .map_or(0, FormTransition::end),
            )
    }
}

impl Battle {
    pub(super) fn switch_card_form(&mut self, id: Id, active: bool) -> bool {
        self.change_card_form(id, active, None)
    }

    pub(super) fn change_card_form(
        &mut self,
        id: Id,
        active: bool,
        cast_ticks: Option<u32>,
    ) -> bool {
        let Some(a) = self.actors.get(&id) else {
            return false;
        };
        let key = a.card_state.forms.base_key.unwrap_or(a.def.key);
        let base = &rules()[key];
        let entering = !a.card_state.forms.changed;
        let spec = if entering {
            &base["transformed_stats"]
        } else {
            base
        };
        if !spec.is_object() {
            return false;
        }
        let mut def = from_stats(
            if entering && key == "scarecrow" {
                "fiddlesticks"
            } else {
                key
            },
            spec,
            entering,
        );
        // A living unit keeps its growth. Death forms use their own revival stats.
        if a.hp > 0 {
            a.card_state.body_growth().apply(&mut def);
        }
        def.skill = a.def.skill.clone();
        let transformation = base["active_skills"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|s| matches!(s["kind"].as_str(), Some("dual_form" | "timed_form")));
        let grant = entering && transformation.is_some();
        let carry_passive =
            key == "aatrox" && !entering && a.next_swing(true) != a.next_swing(false);
        // A threshold hit can arrive from a released boomerang during knockback.
        let knockback = a.flight.filter(|f| {
            !active
                && a.card_state.forms.hit_form.due.is_some()
                && f.kind == crate::motion::MotionKind::Knockback
        });
        let prior_target = a.target;
        // replace_form clears the attack. Keep only the pose of the hit that
        // triggered reversion, never an older recovery or an in-flight shot.
        let contact = a
            .attack
            .filter(|hit| {
                key == "gnar" && !entering && !active && hit.released && hit.release == self.tick
            })
            .map(|hit| (hit.start, hit.segment, hit.structure_target));
        let old_hp = a.hp;
        let old_max = a.def.hp;
        let max = def.hp;
        // An active transformation shares the cast's clock, even in the
        // workbench when the transformation is forced without a carried skill.
        let duration = if let Some(skill) = transformation.filter(|_| active && entering) {
            cast_ticks.unwrap_or_else(|| ceil_ticks(skill["cast_duration"].as_f64().unwrap()))
        } else if !entering && key != "jinx" {
            ceil_ticks(stat(base, "revert_duration", 0.))
        } else {
            ceil_ticks(stat(base, "transform_duration", 0.))
        };
        if self
            .replace_form(id, def, HealthOnChange::Keep, None)
            .is_err()
        {
            return false;
        }
        let a = self.actors.get_mut(&id).unwrap();
        a.hp = (old_hp + if grant { (max - old_max).max(0) } else { 0 }).clamp(1, max);
        a.card_state.forms.base_key = Some(key);
        a.card_state.forms.changed = entering;
        a.card_state.forms.transition = Some(FormTransition {
            start: self.tick,
            ticks: duration,
            active_cast: active,
            contact,
            allows_movement: matches!(key, "aatrox" | "jinx") || (key == "gnar" && !active),
        });
        a.flight = knockback;
        a.card_state.forms.hits = 0;
        a.card_state.forms.hit_form.complete(None);
        a.card_state.attacks.hit_haste = None;
        a.card_state.attacks.kayle_enrage = None;
        // The ground cycle ends with the thrust. Its following slot is the
        // first ordinary attack, including after a carried thrust hits a unit.
        a.card_state.attacks.swing = if carry_passive {
            base["attack_passive_multipliers"].as_array().unwrap().len() as u32 - 1
        } else {
            0
        };
        a.card_state.attacks.held_passive_swings = 0;
        if let Some(sword) = &mut a.card_state.special.sword {
            let landing = (!entering).then_some(self.tick + u64::from(duration));
            sword.change_form(landing);
        }
        let lifetime = stat(base, "form_lifetime", 0.);
        let cycle = stat(base, "form_cycle_interval", 0.);
        a.card_state.forms.timed_form.complete(if cycle > 0. {
            Some(self.tick + u64::from(ceil_ticks(cycle)))
        } else if entering && lifetime > 0. {
            Some(
                self.tick
                    + u64::from(ceil_ticks(lifetime))
                    + if base["form_lifetime_after_transition"] == true {
                        u64::from(duration)
                    } else {
                        0
                    },
            )
        } else {
            None
        });
        if entering {
            a.refresh_form_haste(self.tick, base);
        } else {
            a.card_state.forms.haste = None;
        }
        if key == "gnar" {
            // A boomerang can trigger this after the movement pass. Publish the
            // new reach and pursuit immediately, including on its impact frame.
            let view = targeting::Perception::new(&self.actors);
            let a = self.actors.get_mut(&id).unwrap();
            a.target = prior_target.filter(|id| view.bodies.get(id).is_some_and(|b| b.eligible(a)));
            a.activity = if knockback.is_some() {
                Activity::Displaced
            } else {
                a.card_state.forms.transition.unwrap().activity(
                    a,
                    &view,
                    self.map.width / 2.,
                    self.tick,
                )
            };
        }
        true
    }
    pub(crate) fn card_form_step(&mut self) {
        let mut switches = vec![];
        let mut bursts = vec![];
        for a in self.actors.values_mut() {
            let Some(s) = a.def.rules else {
                continue;
            };
            if self.tick < a.ready_tick || a.hp <= 0 {
                continue;
            }
            if a.card_state.forms.changed && a.def.key == "aatrox" {
                if let Some(form) = a.card_state.forms.transition {
                    let delay = ceil_ticks(stat(&rules()["aatrox"], "form_burst_delay", 0.25));
                    if self.tick == form.start + u64::from(delay) {
                        bursts.push(crate::Fact::WorldEnderBurst {
                            id: a.id,
                            position: a.pos,
                            facing: a.facing,
                            opening: true,
                        });
                    }
                }
            }
            if a.card_state.forms.timed_form.due.is_none() {
                if let Some(interval) = s["form_cycle_interval"].as_f64() {
                    a.card_state
                        .forms
                        .timed_form
                        .request(self.tick + u64::from(ceil_ticks(interval)));
                }
            }
            if a.card_state.forms.timed_form.due.is_some()
                || a.card_state.forms.hit_form.due.is_some()
            {
                let active = a.action_blockers();
                if a.card_state.forms.timed_form.ready(self.tick, active)
                    || a.card_state.forms.hit_form.ready(self.tick, active)
                {
                    switches.push(a.id);
                }
            }
            if a.card_state
                .attacks
                .hit_haste
                .is_some_and(|(until, _, _)| until <= self.tick)
            {
                a.card_state.attacks.hit_haste = None;
            }
        }
        for burst in bursts {
            self.emit(burst);
        }
        for id in switches {
            self.switch_card_form(id, false);
        }
    }
    pub(super) fn request_hit_form_change(&mut self, id: Id) {
        let a = self.actors.get_mut(&id).unwrap();
        a.card_state.forms.hit_form.request(self.tick);
        if a.card_state
            .forms
            .hit_form
            .ready(self.tick, a.action_blockers())
        {
            self.switch_card_form(id, false);
        }
    }

    pub(crate) fn hit_form_progress(&mut self, id: Id, released: &serde_json::Value) {
        let Some(a) = self.actors.get_mut(&id) else {
            return;
        };
        let Some(s) = a.def.rules else {
            return;
        };
        if let Some(gain) = released["hit_haste_per_stack"]
            .as_f64()
            .filter(|_| a.effects_enabled() && std::ptr::eq(s, released))
        {
            let (_, stacks, _) = a.card_state.attacks.hit_haste.unwrap_or_default();
            let cap = stat(s, "hit_haste_max_stacks", 1.) as u8;
            let next = (stacks + 1).min(cap);
            let end = self.tick + u64::from(ceil_ticks(stat(s, "hit_haste_duration", 0.)));
            if next == cap && matches!(a.def.key, "kayle" | "kayle_ranged") {
                // Refresh the existing wing material without restarting its blend.
                let start = a
                    .card_state
                    .attacks
                    .kayle_enrage
                    .filter(|&(_, until)| stacks == cap && until >= self.tick)
                    .map_or(self.tick, |(start, _)| start);
                a.card_state.attacks.kayle_enrage = Some((start, end));
            }
            a.card_state.attacks.hit_haste = Some((
                end,
                next,
                (1000. * (1. + gain * f64::from(next))).round() as u16,
            ));
        }
        let base = &rules()[a.card_state.forms.base_key.unwrap_or(a.def.key)];
        let threshold = base[if a.card_state.forms.changed {
            "revert_after_hits"
        } else {
            "transform_after_hits"
        }]
        .as_u64();
        // A small-form boomerang already in flight still lands after an active
        // transform, but is not one of the four mega-form attacks.
        if let Some(n) = threshold.filter(|_| {
            a.hp > 0 && a.card_state.forms.hit_form.due.is_none() && std::ptr::eq(s, released)
        }) {
            a.card_state.forms.hits += 1;
            if u64::from(a.card_state.forms.hits) >= n {
                self.request_hit_form_change(id);
            }
        }
    }
    pub(crate) fn extend_form_on_kill(&mut self, id: Id, target: &Actor) {
        let Some(a) = self.actors.get_mut(&id) else {
            return;
        };
        if !a.card_state.forms.changed
            || !a.effects_enabled()
            || a.team == target.team
            || a.hp <= 0
            || target.def.role.structure()
        {
            return;
        }
        let base = &rules()[a.card_state.forms.base_key.unwrap_or(a.def.key)];
        let Some(extension) = base["form_kill_extension"].as_f64() else {
            return;
        };
        // A kill during the opening animation leaves the full lifetime available afterwards.
        let countdown = if base["form_lifetime_after_transition"] == true {
            a.card_state
                .forms
                .transition
                .map_or(self.tick, |f| f.end().max(self.tick))
        } else {
            self.tick
        };
        let cap = countdown + u64::from(ceil_ticks(stat(base, "form_lifetime", 0.)));
        if let Some(due) = &mut a.card_state.forms.timed_form.due {
            *due = (*due + u64::from(ceil_ticks(extension))).min(cap);
        }
        a.card_state.attacks.swing = 0;
        a.card_state.attacks.held_passive_swings = 0;
        a.refresh_form_haste(self.tick, base);
        let burst = crate::Fact::WorldEnderBurst {
            id,
            position: a.pos,
            facing: a.facing,
            opening: false,
        };
        self.emit(burst);
        self.unit_phase(id, "form:refresh", None);
    }
    pub(crate) fn card_kill(&mut self, id: Id, target: Id) {
        let structure = self
            .actors
            .get(&target)
            .is_some_and(|a| a.def.role.structure());
        if let Some(a) = self.actors.get_mut(&id) {
            if let Some(gain) = a
                .def
                .rules
                .and_then(|s| s["skill_resource_kill_gain"].as_f64())
            {
                a.gain_resource(gain, self.tick);
            }
        }
        let mut audible = vec![];
        if structure {
            for a in self.actors.values_mut() {
                if a.card_state
                    .attacks
                    .structure_hits
                    .remove(&target)
                    .is_some_and(|until| until >= self.tick)
                    && a.effects_enabled()
                {
                    audible.push(a.id);
                    let s = &rules()[a.card_state.forms.base_key.unwrap_or(a.def.key)];
                    let until =
                        self.tick + u64::from(ceil_ticks(stat(s, "structure_haste_duration", 0.)));
                    let start = a
                        .card_state
                        .attacks
                        .structure_haste
                        .filter(|&(_, end)| {
                            end > self.tick && a.empowerment.is_some_and(|buff| buff.until == end)
                        })
                        .map_or(self.tick, |(start, _)| start);
                    a.card_state.attacks.structure_haste = Some((start, until));
                    a.empowerment = Some(crate::status::Empowerment {
                        until,
                        movement: (1000. * (1. + stat(s, "structure_haste_speed_bonus", 0.)))
                            .round() as u16,
                        attack: (1000. * stat(s, "structure_haste_attack_speed", 1.)).round()
                            as u16,
                        damage: 1000,
                    });
                }
            }
        }
        for unit in audible {
            self.unit_phase(unit, "structure_haste:start", None);
        }
    }
    pub(crate) fn native_death_form(&mut self, id: Id) -> bool {
        let a = &self.actors[&id];
        let Some(s) = a.def.rules.filter(|s| s.get("death_form_delay").is_some()) else {
            return false;
        };
        if a.card_state.forms.changed {
            return false;
        }
        self.unit_phase(id, "rebirth:begin", None);
        self.unit_phase(id, "rebirth:voice", None);
        if !self.switch_card_form(id, false) {
            return false;
        }
        let a = self.actors.get_mut(&id).unwrap();
        a.hp = a.def.hp;
        a.def.skill = None;
        a.controls = Default::default();
        a.finish_control_presentation(self.tick);
        a.last_pose_stop = None;
        a.last_stasis_exit = None;
        a.shields = Default::default();
        a.grievous_wounds = false;
        a.ready_tick = self.tick + u64::from(ceil_ticks(stat(s, "death_form_delay", 0.)));
        a.card_state.presentation.visual_action = Some(("death_form", self.tick, a.ready_tick));
        a.card_state.status.untargetable = a.ready_tick;
        a.def.lifecycle.decay_ticks = ceil_ticks(stat(s, "death_form_decay_duration", 0.));
        true
    }
}
