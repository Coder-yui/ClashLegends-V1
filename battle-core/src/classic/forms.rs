use super::{
    roster::rules,
    units::{from_stats, stat, ticks},
};
use crate::{targeting, Activity, Actor, Battle, Control, HealthOnChange, Id, Role};

const SWORD_SHEATHE_DELAY: u64 = 3 * crate::TICKS_PER_SECOND;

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
        let fold_start = self.card_state.sword_drawn_until;
        let ready = self.next_swing(true) != self.next_swing(false);
        let moving =
            matches!(self.activity, Activity::March | Activity::Chase) && !self.has(Control::Root);
        if fold_start > 0 && tick >= fold_start && self.card_state.sword_fold.is_none() {
            let (clip, frames) = match (moving, ready) {
                (true, _) => ("Aatrox_ReSheath_fullbody_anm", 29),
                (_, true) => ("Resheath_To_Idle", 29),
                (_, false) => ("Idle_in_sheath", 34),
            };
            let end = fold_start + (frames * crate::TICKS_PER_SECOND).div_ceil(30);
            self.card_state.sword_fold = Some((clip, end));
        }
        let in_hand = tick < fold_start
            || self
                .card_state
                .sword_fold
                .is_some_and(|(_, end)| tick < end);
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

        if let Some((_, _, end)) = self.card_state.sword_draw {
            let stopped = self.published_activity == Activity::Chase && !chasing;
            if tick >= end || !engaged || (!starting_attack && stopped) {
                self.card_state.sword_draw = None;
            }
        }
        if starting_attack {
            let ordinary = self.attack.is_some_and(|swing| swing.segment % 4 < 3);
            self.card_state.sword_swing = if !ordinary {
                0
            } else if !in_hand || self.card_state.sword_draw.is_some() {
                1
            } else {
                let swing = if self.card_state.sword_reverse_next {
                    3
                } else {
                    2
                };
                self.card_state.sword_reverse_next = !self.card_state.sword_reverse_next;
                swing
            };
            self.card_state.sword_draw = None;
        } else if self.attack.is_none() {
            if let Some(body) = draw_target.filter(|_| !in_hand) {
                let (clip, steps) = if ready && !body.role.structure() {
                    ("Unsheath_to_Passive", 17)
                } else {
                    ("Aatrox_unsheath_anm", 15) // 26 frames at this node's 35 Hz
                };
                self.card_state.sword_draw = Some((clip, tick, tick + steps));
            }
        }
        if engaged {
            self.card_state.sword_drawn_until = tick + SWORD_SHEATHE_DELAY;
            self.card_state.sword_fold = None;
        }
    }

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
        let old_hp = a.hp;
        let old_max = a.def.hp;
        let max = def.hp;
        let duration = ticks(stat(
            base,
            if !entering {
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
            allows_movement: key == "aatrox",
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
            a.card_state.sword_draw = None;
            a.card_state.sword_fold = None;
            a.card_state.sword_swing = 0;
            a.card_state.sword_drawn_until = if entering {
                0
            } else {
                self.tick + u64::from(duration) + SWORD_SHEATHE_DELAY
            };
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
    pub(crate) fn hit_form_progress(&mut self, id: Id) {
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
        if let Some(n) = threshold {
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
