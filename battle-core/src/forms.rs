use crate::{movement, Battle, Error, Fact, Id, Team, UnitDef};
/// The health grant is fixed when received. Radius always uses the current form's base.
#[derive(Clone, Copy, Debug)]
pub(crate) struct BodyGrowth {
    pub bonus_hp: i32,
    pub radius_scale: f64,
}
impl Default for BodyGrowth {
    fn default() -> Self {
        Self {
            bonus_hp: 0,
            radius_scale: 1.,
        }
    }
}
impl BodyGrowth {
    pub(crate) fn apply(self, def: &mut UnitDef) {
        def.hp += self.bonus_hp;
        def.radius *= self.radius_scale;
    }
    fn base_form(self, mut def: UnitDef) -> UnitDef {
        def.hp -= self.bonus_hp;
        def.radius /= self.radius_scale;
        def
    }
}

#[derive(Clone, Copy, Debug)]
pub enum HealthOnChange {
    Keep,
    Full,
    Fraction,
}
#[derive(Clone, Copy, Debug)]
pub struct Transform {
    pub form: fn() -> UnitDef,
    pub health: HealthOnChange,
    pub lock: u32,
    pub revert_after: Option<u32>,
}
#[derive(Clone, Copy, Debug)]
pub struct Rebirth {
    pub replacement: &'static str,
    pub hatch_after: u32,
    pub charges: u8,
}
#[derive(Clone, Debug)]
pub(crate) struct Revert {
    form: UnitDef,
    due: u64,
    health: HealthOnChange,
}
impl UnitDef {
    pub(crate) fn is_revival_form(&self) -> bool {
        self.rules
            .is_some_and(|s| s.get("timed_revival_id").is_some())
    }
}

impl crate::Actor {
    // A standalone practice egg has the same body but no pending hatch.
    pub(crate) fn reviving(&self) -> bool {
        self.revival_until().is_some()
    }
    pub(crate) fn revival_until(&self) -> Option<u64> {
        self.revert
            .as_ref()
            .filter(|_| self.def.is_revival_form())
            .map(|r| r.due)
    }
}

impl Battle {
    pub(crate) fn replace_form(
        &mut self,
        id: Id,
        def: UnitDef,
        health: HealthOnChange,
        deploy_lock: Option<u32>,
    ) -> Result<UnitDef, Error> {
        if !def.valid() {
            return Err(Error::InvalidDefinition);
        }
        let a = self.actors.get(&id).ok_or(Error::NoTarget)?;
        let blocks = movement::blockers(&self.actors);
        let q = movement::body_query(&self.map, &blocks, id, &def);
        let (pos, radius) = if a.def.layer == def.layer
            && a.def.terrain_passage() == def.terrain_passage()
            && def.radius > a.def.radius
            && a.flight.is_none()
        {
            crate::contact::fit(&q, a.pos, a.def.radius, a.team, def.role.structure())
                .ok_or(Error::InvalidPoint)?
        } else {
            (
                q.nearest(a.pos, if a.team == Team::Blue { -1. } else { 1. })
                    .ok_or(Error::InvalidPoint)?,
                def.radius,
            )
        };
        let a = self.actors.get_mut(&id).unwrap();
        let mut old = std::mem::replace(&mut a.def, def);
        if let Some(r) = a.contact.requested.take() {
            old.radius = r
        }
        a.contact.requested = (radius < a.def.radius).then_some(a.def.radius);
        a.def.radius = radius;
        a.card_state.sync_specialists(&a.def);
        if a.def.role != crate::Role::Troop {
            a.lane = None;
        } else if a.lane.is_none() {
            a.assign_lane(&self.march_lanes[a.team.index()]);
        }
        a.hp = match health {
            HealthOnChange::Keep => a.hp.clamp(1, a.def.hp),
            HealthOnChange::Full => a.def.hp,
            HealthOnChange::Fraction => (i64::from(a.hp) * i64::from(a.def.hp) / i64::from(old.hp))
                .clamp(1, i64::from(a.def.hp)) as i32,
        };
        a.pos = pos;
        if let Some(lock) = deploy_lock {
            a.deploy_start = self.tick;
            a.ready_tick = self.tick + u64::from(lock);
        }
        a.reset_attack();
        a.target = None;
        a.route_goal = None;
        a.flight = None;
        a.production = crate::classic::production::Production::from_def(&a.def);
        // A nest becoming empty keeps its fractional health loss. Remainders
        // are denominated in decay ticks and cannot cross different periods.
        if !matches!(health, HealthOnChange::Keep)
            || old.lifecycle.decay_ticks != a.def.lifecycle.decay_ticks
        {
            a.decay_carry = 0;
        }
        a.rounds = a.def.weapon.magazine;
        a.reload_left = 0;
        a.beam_remainders.clear();
        a.revert = None;
        let key = a.def.key;
        self.cancel_owned_areas(id);
        self.emit(Fact::FormChanged {
            id,
            from: old.key,
            to: key,
        });
        Ok(old)
    }
    pub(crate) fn transform(&mut self, id: Id, t: Transform) -> Result<(), Error> {
        let growth = self
            .actors
            .get(&id)
            .ok_or(Error::NoTarget)?
            .card_state
            .body_growth();
        let mut form = (t.form)();
        growth.apply(&mut form);
        let old = self.replace_form(id, form, t.health, Some(t.lock))?;
        if let Some(duration) = t.revert_after {
            self.actors.get_mut(&id).unwrap().revert = Some(Revert {
                form: growth.base_form(old),
                due: self.tick + u64::from(duration),
                health: HealthOnChange::Keep,
            });
        }
        Ok(())
    }
    pub(crate) fn rebirth(&mut self, id: Id) -> bool {
        let a = &self.actors[&id];
        let Some(r) = a.def.lifecycle.rebirth else {
            return false;
        };
        if a.lives == 0 {
            return false;
        }
        let form = crate::classic::units::unit(r.replacement);
        let Ok(old) = self.replace_form(id, form, HealthOnChange::Full, Some(1)) else {
            return false;
        };
        self.classic.casts.cancel_unreleased(id);
        self.end_current_cast(id);
        let a = self.actors.get_mut(&id).unwrap();
        a.activity = crate::Activity::Idle;
        a.lives -= 1;
        a.controls = Default::default();
        a.finish_control_presentation(self.tick);
        a.shields = Default::default();
        a.effect_shield_until = 0;
        a.slows = Default::default();
        a.grievous_wounds = false;
        a.sunlight = None;
        a.empowerment = None;
        a.sanctuary = None;
        a.hidden_until = 0;
        a.blind = 0;
        a.revert = Some(Revert {
            form: a.card_state.body_growth().base_form(old),
            due: self.tick + u64::from(r.hatch_after),
            health: HealthOnChange::Full,
        });
        true
    }
    pub(crate) fn advance_forms(&mut self) {
        let due: Vec<_> = self
            .actors
            .values()
            .filter_map(|a| {
                a.revert
                    .as_ref()
                    .filter(|r| r.due <= self.tick)
                    .map(|r| (a.id, r.clone()))
            })
            .collect();
        for (id, mut r) in due {
            self.actors[&id].card_state.body_growth().apply(&mut r.form);
            let hatching = self.actors[&id].reviving();
            if self.replace_form(id, r.form, r.health, Some(0)).is_ok() && hatching {
                self.unit_phase(id, "revival:hatch", None);
            }
        }
    }
}
