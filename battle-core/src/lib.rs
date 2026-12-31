//! Server-owned fixed-step 2D simulation. No clocks, renderer or transport.
mod action;
mod attack_clock;
mod attack_context;
mod attack_nodes;
mod audio_layers;
mod battle_audio;
mod bridges;
pub mod classic;
mod combat;
mod contact;
mod content;
mod control;
mod control_rules;
mod forms;
mod lifecycle;
mod model;
mod motion;
mod movement;
mod navigation;
pub mod path_search;
mod projectiles;
mod resistance;
#[cfg(test)]
mod rule_fields;
mod rule_schema;
#[cfg(test)]
mod rule_validation;
mod skills;
mod snapshot;
mod space;
mod status;
mod step;
mod targeting;
mod time;
mod timeline;
mod vitals;

pub use action::ActionOrigin as SoundOrigin;
pub use action::ActionOrigin;
pub use attack_context::AttackContext;
pub use audio_layers::AudioState;
pub use classic::production::SummonFlight;
pub use forms::{HealthOnChange, Rebirth, Transform};
pub use lifecycle::{Lifecycle, SleepCycle, SpawnBatch};
pub use model::{
    Action, Activity, AttackTiming, Control, Event, Fact, Id, Projectile, Role, Snapshot, Team,
    UnitDef, UnitView, VisualState,
};
pub use motion::Motion;
pub use projectiles::{
    ContactPath, Defense, Delivery, GroundArc, ProjectileTrigger, Trajectory, Weapon,
};
pub use resistance::Resistance;
pub use skills::{Aim, AimKind, Cast, Effect, Shape, Skill};
pub use space::{Arena, Layer, Point, Rect};
pub use time::{TICKS_PER_SECOND, TICK_MS};
pub use timeline::{AreaAnchor, AreaPulse, AreaView, TimedArea};

use model::Actor;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
pub enum Error {
    InvalidDefinition,
    InvalidPoint,
    InvalidDirection,
    NoTarget,
    Ownership,
    NoSkill,
    Controlled,
    Cooldown,
    WrongAim,
    InvalidMotion,
}

pub struct Battle {
    classic: classic::state::WorldState,
    classic_attack_nodes: bool,
    march_lanes: [Vec<model::MarchLane>; 2],
    crossings: bridges::Crossings,
    map: Arena,
    actors: BTreeMap<Id, Actor>,
    shots: Vec<Projectile>,
    tick: u64,
    areas: BTreeMap<Id, timeline::Area>,
    next_id: Id,
    sequence: u64,
    events: Vec<Event>,
    volley_hits: BTreeMap<Id, std::collections::BTreeSet<Id>>,
    scheduled_phases: Vec<(u64, ActionOrigin, &'static str, Point)>,
    effect_paths: Vec<model::EffectPath>,
    // Retain ownership after death for projectiles, delayed births and effects.
    owners: BTreeMap<Id, usize>,
}
impl Actor {
    // Stealth affects combat perception only. Both players see deployed bodies
    // and their footprints. Only the owner receives a pending entrance early.
    fn visible_to(&self, team: Team, tick: u64) -> bool {
        self.team == team || self.deploy_start <= tick
    }
}

impl Battle {
    pub fn new(map: Arena) -> Result<Self, Error> {
        if !map.width.is_finite()
            || !map.height.is_finite()
            || map.width <= 0.
            || map.height <= 0.
            || map
                .ground_obstacles
                .iter()
                .chain(&map.land_obstacles)
                .any(|r| {
                    !map.contains(r.min)
                        || !map.contains(r.max)
                        || r.min.x > r.max.x
                        || r.min.y > r.max.y
                })
        {
            return Err(Error::InvalidDefinition);
        }
        Ok(Self {
            classic: Default::default(),
            classic_attack_nodes: false,
            march_lanes: Default::default(),
            crossings: bridges::Crossings::new(&map),
            map,
            actors: BTreeMap::new(),
            shots: vec![],
            tick: 0,
            areas: BTreeMap::new(),
            next_id: 1,
            sequence: 0,
            events: vec![],
            scheduled_phases: vec![],
            effect_paths: vec![],
            owners: BTreeMap::new(),
            volley_hits: Default::default(),
        })
    }
    /// Preview only considers bodies visible to the acting team. Actual
    /// placement always checks all fixed obstacles, including hidden ones.
    fn placement_blocks(&self, viewer: Option<Team>) -> Vec<space::Block> {
        let mut blocks = movement::blockers(&self.actors);
        if let Some(team) = viewer {
            blocks.retain(|b| self.actors[&b.id].visible_to(team, self.tick));
        }
        blocks
    }
    fn placement_query<'a>(
        &'a self,
        def: &UnitDef,
        blocks: &'a [space::Block],
    ) -> space::Query<'a> {
        space::Query {
            pass_structures: false,
            ..movement::body_query(&self.map, blocks, self.next_id, def)
        }
    }
    fn can_place(&self, pos: Point, def: &UnitDef, viewer: Option<Team>) -> bool {
        let blocks = self.placement_blocks(viewer);
        // Troops are soft contacts. A new structure separates them in the
        // normal contact pass. Terrain, other structures and stasis stay solid.
        self.placement_query(def, &blocks).legal(pos)
    }
    pub fn spawn(&mut self, team: Team, pos: Point, def: UnitDef) -> Result<Id, Error> {
        if !def.valid() {
            return Err(Error::InvalidDefinition);
        }
        let id = self.next_id;
        let mut a = Actor::new(id, team, pos, def);
        if a.def.role == Role::Troop {
            a.assign_lane(&self.march_lanes[team.index()]);
        }
        a.since = self.tick;
        a.deploy_start = self.tick;
        // Each member's detached landing dust must stay at its own deployment
        // position when seeking after the troop has started walking.
        if matches!(a.def.key, "void_spawn" | "void_spawn_single") {
            a.card_state.lifecycle.void_birth_origin = Some(pos);
        }
        if let Some(shield) = a.def.rules.and_then(|s| s["deployment_shield"].as_i64()) {
            a.shields.deployment(shield as i32);
        }
        if a.def.key == "jack_in_the_box"
            || a.def
                .rules
                .is_some_and(|s| s.get("stealth_delay").is_some())
        {
            a.hidden_until = u64::MAX;
        }
        if !self.can_place(pos, &a.def, None) {
            return Err(Error::InvalidPoint);
        }
        self.next_id += 1;
        if let Some(path) = a.birth_path(self.tick) {
            self.effect_paths.push(path);
        }
        a.placed();
        self.actors.insert(id, a);
        self.classic.stats.spawn(id, team);
        self.emit(Fact::Spawned(id));
        Ok(id)
    }
    fn inherit_owner(&mut self, source: Id, child: Id) {
        self.classic.stats.inherit(source, child);
        if let Some(&seat) = self.owners.get(&source) {
            self.owners.insert(child, seat);
        }
    }
    fn summoned(&mut self, source: Id, child: Id) {
        self.inherit_owner(source, child);
        // Void Burst removes the gate on this very step. Keep the departure
        // point for the entrance animation without moving the collision body.
        if let Some(gate) = self
            .actors
            .get(&source)
            .filter(|a| a.def.key == "void_gate")
        {
            let origin = gate.pos;
            if let Some(a) = self
                .actors
                .get_mut(&child)
                .filter(|a| a.def.key == "void_spawn_single")
            {
                a.card_state.lifecycle.void_gate_origin = Some(origin);
            }
        }
        self.emit(Fact::Summoned { source, child });
    }
    fn emit(&mut self, fact: Fact) {
        if let Fact::Health { target, change, .. } = fact {
            if change > 0 {
                self.classic.stats.heal(target, change);
                if let Some(actor) = self.actors.get_mut(&target) {
                    let start = &mut actor.card_state.status.heal_pulse_start;
                    if start.is_none_or(|t| self.tick >= t + vitals::HEAL_PULSE_TICKS) {
                        *start = Some(self.tick);
                    }
                }
            }
        }
        self.sequence += 1;
        self.events.push(Event {
            tick: self.tick,
            sequence: self.sequence,
            fact,
        });
    }
    pub fn drain_events(&mut self) -> impl Iterator<Item = Event> + '_ {
        self.events.drain(..)
    }
    fn cast(
        &mut self,
        team: Team,
        command: Cast,
        changes: &mut Vec<crate::vitals::Change>,
    ) -> Result<(), Error> {
        let a = self.actors.get(&command.caster).ok_or(Error::NoTarget)?;
        let (skill, mut origin, dir) = skills::resolve(&self.map, a, team, self.tick, command.aim)?;
        if let Some(Effect::Transform(t)) = skill.effects.first() {
            self.transform(command.caster, *t)?;
        }
        if let Some(Effect::Motion(m)) = skill.effects.first() {
            if m.autonomous() {
                let end = self.resolve_motion(
                    command.caster,
                    origin,
                    dir,
                    *m,
                    self.tick,
                    &serde_json::Value::Null,
                )?;
                if matches!(m, Motion::Blink { .. }) {
                    origin = end;
                }
            }
        }
        self.actors.get_mut(&command.caster).unwrap().next_skill =
            self.tick + u64::from(skill.cooldown);
        self.actors
            .get_mut(&command.caster)
            .unwrap()
            .card_state
            .cast
            .action = "";
        self.emit(Fact::Cast {
            team,
            skill: self.actors[&command.caster].card_state.equipped_skill,
            caster: command.caster,
            origin,
            direction: dir,
        });
        self.resolve_effects(
            timeline::Origin {
                caster: command.caster,
                source_pos: self.actors[&command.caster].pos,
                team,
                origin,
                direction: dir,
            },
            skill.shape,
            &skill.effects,
            changes,
        );
        Ok(())
    }
}
