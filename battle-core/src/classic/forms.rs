use super::{
    roster::rules,
    units::{from_stats, stat, ticks},
};
use crate::{targeting, Activity, Actor, Battle, Control, HealthOnChange, Id};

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
        if self.allows_movement
            && a.card_state.move_lock <= tick
            && !a.disabled()
            && !a.has(Control::Root)
        {
            if let Some((target, march)) = view.choose(a, mid) {
                a.target = Some(target.id);
                if targeting::gap(a, target) > a.def.range + 1e-8 {
                    return if march {
                        Activity::March
                    } else {
                        Activity::Chase
                    };
                }
                a.route_goal = None;
            }
        }
        Activity::Transforming
    }
}

impl Actor {
    fn refresh_form_haste(&mut self, tick: u64, base: &serde_json::Value) {
        self.card_state.form_haste =
            base["form_speed_boost_multiplier"]
                .as_f64()
                .map(|rate| FormHaste {
                    start: self
                        .card_state
                        .form_haste
                        .filter(|h| h.end >= tick)
                        .map_or(tick, |h| h.start),
                    end: tick + u64::from(ticks(stat(base, "form_speed_boost_duration", 0.))),
                    rate: (1000. * rate).round() as u16,
                });
    }

    pub(crate) fn skill_ready_tick(&self) -> u64 {
        self.ready_tick.max(self.card_state.cast_end).max(
            self.card_state
                .form_transition
                .map_or(0, FormTransition::end),
        )
    }
}

impl Battle {
    pub(super) fn switch_card_form(&mut self, id: Id, active: bool) -> bool {
        let Some(a) = self.actors.get(&id) else {
            return false;
        };
        let key = a.card_state.base_key.unwrap_or(a.def.key);
        let base = &rules()[key];
        let entering = !a.card_state.changed_form;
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
        );
        def.skill = a.def.skill.clone();
        let grant = entering && matches!(key, "gnar" | "aatrox");
        let carry_passive =
            key == "aatrox" && !entering && a.next_swing(true) != a.next_swing(false);
        let prior_target = a.target;
        let old_hp = a.hp;
        let old_max = a.def.hp;
        let max = def.hp;
        let duration = ticks(stat(
            base,
            if !entering && key != "jinx" {
                "revert_duration"
            } else if active && grant {
                "active_transform_duration"
            } else {
                "transform_duration"
            },
            0.,
        ));
        if self
            .replace_form(id, def, HealthOnChange::Keep, None)
            .is_err()
        {
            return false;
        }
        let a = self.actors.get_mut(&id).unwrap();
        a.hp = (old_hp + if grant { (max - old_max).max(0) } else { 0 }).clamp(1, max);
        a.card_state.base_key = Some(key);
        a.card_state.changed_form = entering;
        a.card_state.form_transition = Some(FormTransition {
            start: self.tick,
            ticks: duration,
            active_cast: active,
            allows_movement: matches!(key, "aatrox" | "jinx") || (key == "gnar" && !active),
        });
        a.card_state.form_hits = 0;
        a.card_state.hit_haste = None;
        // The ground cycle ends with the thrust. Its following slot is the
        // first ordinary attack, including after a carried thrust hits a unit.
        a.card_state.swing = if carry_passive {
            base["attack_passive_multipliers"].as_array().unwrap().len() as u32 - 1
        } else {
            0
        };
        a.card_state.held_passive_swings = 0;
        if key == "aatrox" {
            let landing = (!entering).then_some(self.tick + u64::from(duration));
            a.card_state.sword.change_form(landing);
        }
        let lifetime = stat(base, "form_lifetime", 0.);
        let cycle = stat(base, "form_cycle_interval", 0.);
        a.card_state.form_due = if cycle > 0. {
            self.tick + u64::from(ticks(cycle))
        } else if entering && lifetime > 0. {
            self.tick
                + u64::from(ticks(lifetime))
                + if base["form_lifetime_after_transition"] == true {
                    u64::from(duration)
                } else {
                    0
                }
        } else {
            0
        };
        if entering {
            a.refresh_form_haste(self.tick, base);
        } else {
            a.card_state.form_haste = None;
        }
        if key == "gnar" {
            // A boomerang can trigger this after the movement pass. Publish the
            // new reach and pursuit immediately, including on its impact frame.
            let view = targeting::Perception::new(&self.actors);
            let a = self.actors.get_mut(&id).unwrap();
            a.target = prior_target.filter(|id| view.bodies.get(id).is_some_and(|b| b.eligible(a)));
            a.activity = a.card_state.form_transition.unwrap().activity(
                a,
                &view,
                self.map.width / 2.,
                self.tick,
            );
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
            if self.tick < a.ready_tick {
                continue;
            }
            if a.card_state.changed_form && a.def.key == "aatrox" {
                if let Some(form) = a.card_state.form_transition {
                    let delay = ticks(stat(&rules()["aatrox"], "form_burst_delay", 0.25));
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
            if a.card_state.form_due == 0 && s.get("form_cycle_interval").is_some() {
                a.card_state.form_due =
                    self.tick + u64::from(ticks(stat(s, "form_cycle_interval", 0.)));
            }
            if a.card_state.form_due > 0
                && self.tick >= a.card_state.form_due
                && (!a.disabled() || a.def.key == "aatrox")
            {
                switches.push(a.id);
            }
            if a.card_state
                .hit_haste
                .is_some_and(|(until, _, _)| until <= self.tick)
            {
                a.card_state.hit_haste = None;
            }
        }
        for burst in bursts {
            self.emit(burst);
        }
        for id in switches {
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
        if let Some(gain) = s["hit_haste_per_stack"].as_f64() {
            let (_, stacks, _) = a.card_state.hit_haste.unwrap_or_default();
            let next = (stacks + 1).min(stat(s, "hit_haste_max_stacks", 1.) as u8);
            a.card_state.hit_haste = Some((
                self.tick + u64::from(ticks(stat(s, "hit_haste_duration", 0.))),
                next,
                (1000. * (1. + gain * f64::from(next))).round() as u16,
            ));
        }
        let base = &rules()[a.card_state.base_key.unwrap_or(a.def.key)];
        let threshold = base[if a.card_state.changed_form {
            "revert_after_hits"
        } else {
            "transform_after_hits"
        }]
        .as_u64();
        // A small-form boomerang already in flight still lands after an active
        // transform, but is not one of the four mega-form attacks.
        if let Some(n) = threshold.filter(|_| std::ptr::eq(s, released)) {
            a.card_state.form_hits += 1;
            if u64::from(a.card_state.form_hits) >= n {
                self.switch_card_form(id, false);
            }
        }
    }
    pub(crate) fn extend_form_on_kill(&mut self, id: Id, target: &Actor) {
        let Some(a) = self.actors.get_mut(&id) else {
            return;
        };
        if !a.card_state.changed_form
            || a.team == target.team
            || a.hp <= 0
            || target.def.role.structure()
        {
            return;
        }
        let base = &rules()[a.card_state.base_key.unwrap_or(a.def.key)];
        let Some(extension) = base["form_kill_extension"].as_f64() else {
            return;
        };
        // A kill during the opening animation leaves the full lifetime available afterwards.
        let countdown = if base["form_lifetime_after_transition"] == true {
            a.card_state
                .form_transition
                .map_or(self.tick, |f| f.end().max(self.tick))
        } else {
            self.tick
        };
        let cap = countdown + u64::from(ticks(stat(base, "form_lifetime", 0.)));
        a.card_state.form_due = (a.card_state.form_due + u64::from(ticks(extension))).min(cap);
        a.card_state.swing = 0;
        a.card_state.held_passive_swings = 0;
        a.refresh_form_haste(self.tick, base);
        let burst = crate::Fact::WorldEnderBurst {
            id,
            position: a.pos,
            facing: a.facing,
            opening: false,
        };
        self.emit(burst);
        self.unit_sound(id, "form:refresh", None);
    }
    pub(crate) fn card_kill(&mut self, id: Id, target: Id) {
        let structure = self
            .actors
            .get(&target)
            .is_some_and(|a| a.def.role.structure());
        if let Some((a, s)) = self
            .actors
            .get_mut(&id)
            .and_then(|a| a.def.rules.map(|s| (a, s)))
        {
            a.card_state.resource = (a.card_state.resource
                + stat(s, "skill_resource_kill_gain", 0.))
            .min(stat(s, "skill_resource_max", 0.));
        }
        let mut audible = vec![];
        if structure {
            for a in self.actors.values_mut() {
                if a.card_state
                    .structure_hits
                    .remove(&target)
                    .is_some_and(|until| until >= self.tick)
                {
                    audible.push(a.id);
                    let s = &rules()[a.card_state.base_key.unwrap_or(a.def.key)];
                    let until =
                        self.tick + u64::from(ticks(stat(s, "structure_haste_duration", 0.)));
                    let start = a
                        .card_state
                        .structure_haste
                        .filter(|&(_, end)| {
                            end > self.tick && a.empowerment.is_some_and(|buff| buff.until == end)
                        })
                        .map_or(self.tick, |(start, _)| start);
                    a.card_state.structure_haste = Some((start, until));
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
            self.unit_sound(unit, "structure_haste:start", None);
        }
    }
    pub(crate) fn native_death_form(&mut self, id: Id) -> bool {
        let a = &self.actors[&id];
        if a.def.key != "sion" || a.def.rules.is_none() || a.card_state.changed_form {
            return false;
        }
        self.unit_sound(id, "rebirth:begin", None);
        self.unit_sound(id, "rebirth:voice", None);
        if !self.switch_card_form(id, false) {
            return false;
        }
        let a = self.actors.get_mut(&id).unwrap();
        a.hp = a.def.hp;
        a.def.skill = None;
        a.controls = Default::default();
        a.shields = Default::default();
        a.grievous_wounds = false;
        let s = &rules()["sion"];
        a.ready_tick = self.tick + u64::from(ticks(stat(s, "death_form_delay", 0.)));
        a.card_state.visual_action = Some(("death_form", self.tick, a.ready_tick));
        a.card_state.untargetable = a.ready_tick;
        a.def.lifecycle.decay_ticks = ticks(stat(s, "death_form_decay_duration", 0.));
        true
    }
}
