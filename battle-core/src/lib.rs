//! Server-owned fixed-step 2D simulation. No clocks, renderer or transport.
mod action;
mod attack_clock;
mod attack_nodes;
mod audio_layers;
mod battle_audio;
pub use action::ActionOrigin as SoundOrigin;
pub use action::ActionOrigin;
pub use audio_layers::AudioState;
pub use battle_audio::AttackSound;
pub mod classic;
pub use classic::production::SummonFlight;
mod combat;
mod forms;
pub use forms::{HealthOnChange, Rebirth, Transform};
mod content;
mod lifecycle;
pub use lifecycle::{Lifecycle, SpawnBatch};
mod contact;
mod model;
mod movement;
mod navigation;
pub mod path_search;
mod projectiles;
pub use projectiles::{Delivery, Trajectory, Weapon};
mod control_rules;
mod skills;
mod space;
mod status;
mod timeline;
pub use timeline::{AreaAnchor, AreaPulse, AreaView, TimedArea};
mod targeting;
mod vitals;
use model::Actor;
pub use model::{
    Action, Activity, AttackTiming, Control, Event, Fact, Id, Projectile, Role, Snapshot, Team,
    UnitDef, UnitView, VisualState,
};
mod motion;
pub use motion::Motion;
pub use skills::{Aim, AimKind, Cast, Effect, Shape, Skill};
pub use space::{Arena, Layer, Point, Rect};
use std::collections::BTreeMap;
#[cfg(test)]
mod rule_fields;
mod rule_schema;
#[cfg(test)]
mod rule_validation;
mod time;
pub use time::{TICKS_PER_SECOND, TICK_MS};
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
    classic_attack_nodes: bool,
    march_lanes: [Vec<model::MarchLane>; 2],
    map: Arena,
    actors: BTreeMap<Id, Actor>,
    shots: Vec<Projectile>,
    tick: u64,
    areas: BTreeMap<Id, timeline::Area>,
    next_id: Id,
    sequence: u64,
    events: Vec<Event>,
    card_queue: Vec<classic::cast_queue::Pending>,
    resolving_casts: Vec<classic::cast_queue::Pending>,
    volley_hits: BTreeMap<Id, std::collections::BTreeSet<Id>>,
    kayn_forms: [classic::marks::Growth; 4],
    scheduled_phases: Vec<(u64, ActionOrigin, &'static str, Point)>,
    grants: Vec<classic::specialists::Grant>,
    attack_waves: Vec<classic::zones::Wave>,
    effect_paths: Vec<model::EffectPath>,
    summon_flights: Vec<classic::production::ReleasedSummon>,
    pending_births: Vec<(Id, Team, Point, classic::production::Birth)>,
    zones: Vec<classic::zones::Zone>,
    deaths: Vec<classic::production::Death>,
    // Retain ownership after death for projectiles, delayed births and effects.
    owners: BTreeMap<Id, usize>,
    gold_rewards: [u8; 4],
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
            classic_attack_nodes: false,
            march_lanes: Default::default(),
            map,
            actors: BTreeMap::new(),
            shots: vec![],
            tick: 0,
            areas: BTreeMap::new(),
            next_id: 1,
            sequence: 0,
            events: vec![],
            kayn_forms: Default::default(),
            scheduled_phases: vec![],
            grants: vec![],
            attack_waves: vec![],
            pending_births: vec![],
            effect_paths: vec![],
            summon_flights: vec![],
            zones: vec![],
            deaths: vec![],
            owners: BTreeMap::new(),
            gold_rewards: [0; 4],
            card_queue: vec![],
            resolving_casts: vec![],
            volley_hits: Default::default(),
        })
    }
    /// Preview only considers bodies visible to the acting team. Actual
    /// placement always checks all bodies, including newly arrived troops.
    fn can_place(&self, pos: Point, def: &UnitDef, viewer: Option<Team>) -> bool {
        let visible = |a: &Actor| {
            viewer.is_none_or(|team| a.team == team || a.hidden_until == 0 || a.def.key == "twitch")
        };
        let mut blocks = movement::blockers(&self.actors);
        if viewer.is_some() {
            blocks.retain(|b| visible(&self.actors[&b.id]));
        }
        let terrain = def.terrain_passage();
        let query = space::Query {
            terrain,
            map: &self.map,
            blocks: if terrain == space::TerrainPassage::All {
                &[]
            } else {
                &blocks
            },
            id: self.next_id,
            layer: def.layer,
            radius: def.radius,
        };
        query.legal(pos)
            && (!def.role.structure()
                || !self.actors.values().any(|a| {
                    visible(a)
                        && a.flight.is_none()
                        && a.def.layer == def.layer
                        && (a.pos - pos).length() < a.def.radius + def.radius + 1.5
                }))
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
        if a.def.key == "void_spawn_single" {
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
        if matches!(
            a.def.key,
            "melee_minion" | "ranged_minion" | "siege_minion" | "super_minion"
        ) {
            self.effect_paths.push(model::EffectPath {
                source_kind: Some(a.def.key),
                owner: id,
                team,
                kind: "minion_birth",
                target: None,
                path: vec![pos],
                start: self.tick,
                impact: self.tick,
                end: self.tick + 24,
                pose: None,
            });
        }
        a.placed();
        self.actors.insert(id, a);
        self.emit(Fact::Spawned(id));
        Ok(id)
    }
    pub fn control(&mut self, id: Id, kind: Control, ticks: u32) -> Result<(), Error> {
        self.control_from(id, kind, 0, ticks)
    }
    pub fn control_from(
        &mut self,
        id: Id,
        kind: Control,
        source: Id,
        ticks: u32,
    ) -> Result<(), Error> {
        self.apply_control(id, kind, source, ticks, self.tick + 1)
    }
    pub fn remove_control(&mut self, id: Id, kind: Control, source: Id) -> Result<(), Error> {
        let a = self.actors.get_mut(&id).ok_or(Error::NoTarget)?;
        a.controls.remove(kind, source);
        a.finish_control_presentation(self.tick);
        Ok(())
    }
    fn apply_control(
        &mut self,
        id: Id,
        kind: Control,
        source: Id,
        ticks: u32,
        first_tick: u64,
    ) -> Result<(), Error> {
        if ticks == 0 {
            return Err(Error::InvalidDefinition);
        }
        if kind == Control::Taunt {
            let actor = self.actors.get(&id).ok_or(Error::NoTarget)?;
            let src = self.actors.get(&source).ok_or(Error::NoTarget)?;
            if src.def.layer != Layer::Ground
                || actor.def.role.structure()
                || !targeting::Body::from(src).eligible(actor)
            {
                return Err(Error::NoTarget);
            }
        }
        let a = self.actors.get_mut(&id).ok_or(Error::NoTarget)?;
        if a.card_state.status.immunity > self.tick
            || a.card_state.status.untargetable > self.tick
            || a.card_state.lifecycle.dormant
            || a.def.role == Role::Nexus
            || (a.has(Control::Stasis) && kind != Control::Stasis)
        {
            return Err(Error::Controlled);
        }
        let cause = control_rules::Cause::from_control(kind);
        let stage = a.current_action_stage(self.tick);
        let previous_flight = a.flight;
        if a.flight.is_some_and(|f| {
            kind == Control::Stasis
                || (f.kind == motion::MotionKind::Dash && kind == Control::Root)
                || cause.is_some_and(|c| f.policy.interrupts.contains(c))
        }) {
            let blocks = movement::blockers(&self.actors);
            let a = self.actors.get_mut(&id).unwrap();
            if !movement::settle(&self.map, &blocks, a) {
                return Err(Error::InvalidPoint);
            }
        }
        let a = self.actors.get_mut(&id).unwrap();
        let until = first_tick + u64::from(ticks);
        if matches!(kind, Control::Freeze | Control::Stasis)
            && !a.has(Control::Freeze)
            && !a.has(Control::Stasis)
        {
            let mut visual = a.visual_state(self.tick);
            // A body pose carries no target identities or private world positions.
            visual.drain_targets.clear();
            visual.rewind_position = None;
            visual.sanctuary = None;
            a.frozen_pose = Some(Box::new(model::FrozenPose {
                tick: self.tick,
                body_event: a.last_body_event.take(),
                kind: a.def.key,
                alternate_form: a.card_state.forms.changed,
                activity: a.activity,
                since: a.since,
                facing: a.facing,
                attack: a.attack,
                skill: a
                    .card_state
                    .equipped_skill
                    .filter(|_| a.card_state.cast.end > self.tick),
                cast_start: a.card_state.cast.start,
                impact_tick: a.card_state.cast.impact_tick,
                cast_end: a.card_state.cast.end,
                visual,
                movement_rate: a.rates().0,
                controls: a.controls.types(),
                in_flight: previous_flight.is_some(),
                knocked_back: previous_flight
                    .is_some_and(|f| f.kind == motion::MotionKind::Knockback),
            }));
            a.last_pose_stop = Some(self.tick);
        }
        if kind == Control::Stasis && !a.has(kind) {
            a.stasis_start = Some(self.tick);
        }
        a.controls.apply(kind, source, self.tick, until);
        a.last_combat_tick = Some(self.tick);
        if kind == Control::Taunt && a.target != Some(source) {
            a.cancel_attack();
            a.route_goal = None;
        }
        if let Some(cause) = cause {
            self.interrupt_actions(id, cause, stage);
        }
        self.emit(Fact::Controlled(id, kind));
        if kind == Control::Stasis {
            self.recheck_projectiles_targeting(id);
        }
        Ok(())
    }
    fn inherit_owner(&mut self, source: Id, child: Id) {
        if let Some(&seat) = self.owners.get(&source) {
            self.owners.insert(child, seat);
        }
    }
    fn summoned(&mut self, source: Id, child: Id) {
        self.inherit_owner(source, child);
        self.emit(Fact::Summoned { source, child });
    }
    fn emit(&mut self, fact: Fact) {
        if let Fact::Health { target, change, .. } = fact {
            if change > 0 {
                if let Some(actor) = self.actors.get_mut(&target) {
                    let start = &mut actor.card_state.status.heal_pulse_start;
                    if start.is_none_or(|t| self.tick >= t + vitals::HEAL_PULSE_TICKS) {
                        *start = Some(self.tick);
                    }
                }
            }
        }
        // These models play a body clip on a resolved event. Keep its time so
        // a client joining during a freeze can sample the same clip.
        let body_event = match fact {
            Fact::Damage {
                target,
                lost,
                killed: false,
                ..
            } if lost > 0 => Some((target, "hit")),
            Fact::Summoned { source, .. } => Some((source, "summon")),
            _ => None,
        };
        if let Some((id, name)) = body_event {
            if let Some(a) = self.actors.get_mut(&id) {
                if a.frozen_pose.is_none()
                    && matches!(
                        (a.def.key, name),
                        (
                            "powder_keg" | "training_dummy" | "training_unit_dummy",
                            "hit"
                        ) | ("void_gate", "summon")
                    )
                {
                    a.last_body_event = Some((name, self.tick));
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
    pub fn snapshot(&self) -> Snapshot {
        // The windup belongs to the pending summon. An interrupt or death removes
        // it, while a successful release commits the remaining sound tail.
        let mut effect_paths = self.effect_paths.clone();
        for job in &self.card_queue {
            if job.spec["id"] == "inhibitor.super-reinforcements" {
                if let Some(caster) = self.actors.get(&job.ctx.caster) {
                    effect_paths.push(caster.reinforcement_flash(job.due));
                }
            }
        }
        Snapshot {
            effect_paths,
            tick: self.tick,
            projectiles: self.shots.clone(),
            summons: self.summon_flights.iter().map(|f| f.view).collect(),
            waves: self.attack_waves.iter().map(|w| w.view()).collect(),
            areas: self
                .areas
                .values()
                .map(|a| a.view)
                .chain(self.zones.iter().map(|z| z.view()))
                .collect(),
            units: self
                .actors
                .values()
                .map(|a| UnitView {
                    frozen_pose: a.frozen_pose.clone(),
                    visual: a.visual_state(self.tick),
                    bar: a.bar_indicators(self.tick),
                    dormant: a.card_state.lifecycle.dormant,
                    attack_sound: a.attack_sound(self.tick),
                    cast_action: a.card_state.cast.action,
                    audio_states: a.audio_states(self.tick),
                    audio_kind: a.base_kind(),
                    deployment_group: a.card_state.lifecycle.deployment_group,
                    sight: a.def.sight,
                    range: a.def.range,
                    radius: a.def.radius,
                    max_hp: a.def.hp,
                    id: a.id,
                    cast_end: a.card_state.cast.end,
                    skill: a
                        .card_state
                        .equipped_skill
                        .filter(|_| a.card_state.cast.end > self.tick),
                    form_changed: a.card_state.forms.changed,
                    kind: a.def.key,
                    name: a.def.rules.and_then(|s| s["name"].as_str()),
                    structure: a.def.role.structure(),
                    footprint: a.def.lifecycle.footprint.max(1),
                    air: a.def.layer == Layer::Air,
                    in_flight: a.flight.is_some(),
                    knocked_back: a
                        .flight
                        .is_some_and(|f| f.kind == motion::MotionKind::Knockback),
                    team: a.team,
                    position: a.pos,
                    facing: a.facing,
                    hp: a.hp,
                    target: a.target,
                    activity: a.activity,
                    action_serial: a.action_serial,
                    attack: a.attack,
                    cast_start: a.card_state.cast.start,
                    impact_tick: a.card_state.cast.impact_tick,
                    since: a.since,
                    deploy_start: a.deploy_start,
                    ready_tick: a.ready_tick,
                    rounds: a.rounds,
                    reload_left: a.reload_left,
                    shield: a.shields.total(),
                    effect_shield: a.effect_shield_until > self.tick,
                    controls: a.controls.types(),
                    hidden: a.hidden_until > 0,
                    movement_rate: a.rates().0,
                    attack_rate: a.rates().1,
                    damage_rate: a.rates().2,
                })
                .collect(),
        }
    }
    pub fn snapshot_for(&self, team: Team) -> Snapshot {
        let mut field = self.snapshot();
        field
            .units
            .retain(|u| u.team == team || !u.hidden || u.kind == "twitch");
        for u in &mut field.units {
            if u.target.is_some_and(|id| {
                self.actors
                    .get(&id)
                    .is_some_and(|a| a.team != team && a.hidden_until > 0)
            }) {
                u.target = None
            }
        }
        let hidden = |id: &Id| {
            self.actors
                .get(id)
                .is_some_and(|a| a.team != team && a.hidden_until > 0 && a.def.key != "twitch")
        };
        field.projectiles.retain_mut(|shot| {
            if hidden(&shot.owner) || shot.tracked_target().is_some_and(|id| hidden(&id)) {
                return false;
            }
            if hidden(&shot.target) {
                // An independently flying shot may be visible without revealing its initial aim.
                shot.target = 0;
            }
            true
        });
        for unit in &mut field.units {
            unit.visual.drain_targets.retain(|id| !hidden(id));
        }
        field.effect_paths.retain(|p| {
            p.target.is_none_or(|id| !hidden(&id))
                && (matches!(p.kind, "pantheon" | "reksai") || !hidden(&p.owner))
        });
        field.summons.retain(|f| !hidden(&f.source));
        field.waves.retain(|wave| !hidden(&wave.caster));
        field.areas.retain(|area| !hidden(&area.caster));
        field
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
    /// Commands arrive in host-accepted order. Validation failure does not spend cooldown.
    pub fn step(&mut self, commands: &[(Team, Cast)]) {
        self.begin_step();
        let mut changes = vec![];
        for &(team, cmd) in commands {
            if let Err(reason) = self.cast(team, cmd, &mut changes) {
                self.emit(Fact::Rejected {
                    caster: cmd.caster,
                    reason,
                })
            }
        }
        self.commit(changes);
        self.finish_step();
    }
    fn begin_step(&mut self) {
        // The nexus model holds its destroyed pose even after its particle tail ends.
        self.effect_paths
            .retain(|p| p.end > self.tick || p.kind == "nexus");
        self.tick += 1;
        if !self.scheduled_phases.is_empty() {
            for (due, source, phase, pos) in std::mem::take(&mut self.scheduled_phases) {
                if due <= self.tick {
                    self.action_phase(source, phase, pos, None);
                } else {
                    self.scheduled_phases.push((due, source, phase, pos));
                }
            }
        }
        self.deaths.clear();
        let mut bursts = vec![];
        let mut shield_heals = vec![];
        for a in self.actors.values_mut() {
            if let Some(s) = a.shields.expiry_burst(self.tick) {
                a.card_state.presentation.visual_action =
                    Some(("shield:explode", self.tick, self.tick + 12));
                bursts.push((
                    timeline::Origin {
                        caster: a.id,
                        team: a.team,
                        origin: a.pos,
                        source_pos: a.pos,
                        direction: a.facing,
                    },
                    s,
                ));
            }
            if a.shields.expire(self.tick) && !a.grievous_wounds {
                let gain = a.def.hp - a.hp;
                if gain > 0 {
                    shield_heals.push((a.id, gain));
                }
                a.hp = a.def.hp;
            }
            if a.move_haste.is_some_and(|haste| haste.until <= self.tick) {
                a.move_haste = None;
            }
            if a.card_state
                .forms
                .haste
                .is_some_and(|haste| haste.end <= self.tick)
            {
                a.card_state.forms.haste = None;
            }
            a.slows.expire(self.tick);
            if a.empowerment.is_some_and(|e| e.until <= self.tick) {
                a.empowerment = None;
            }
            a.controls.expire(self.tick);
            a.finish_control_presentation(self.tick);
            if a.hidden_until <= self.tick {
                a.hidden_until = 0
            }
            if a.sanctuary
                .is_some_and(|s| s.until <= self.tick || !s.contains(a.pos))
            {
                a.sanctuary = None;
            }
        }
        let mut changes = vec![];
        for (id, gain) in shield_heals {
            self.emit(Fact::Health {
                source: id,
                target: id,
                change: gain,
                heal_cast: None,
            });
        }
        for (ctx, s) in bursts {
            self.unit_phase(ctx.caster, "shield:explode", None);
            self.nova(ctx, s, &mut changes);
        }
        if !changes.is_empty() {
            self.commit(changes);
        }
        self.advance_forms();
        self.card_form_step();
        self.aura_heal_step();
        self.advance_card_states();
        self.advance_casts();
        self.advance_zones();
        self.advance_marks();
        self.advance_specialists();
        self.tick_areas();
    }
    fn finish_step(&mut self) {
        self.lifecycle_step();
        self.advance_production();
        contact::resolve(&self.map, &mut self.actors, self.tick, false);
        let view = targeting::Perception::new(&self.actors);
        for a in self.actors.values_mut() {
            if let Some(src) = a.controls.source(Control::Taunt) {
                if view
                    .bodies
                    .get(&src)
                    .is_none_or(|b| b.layer != Layer::Ground || !b.eligible(a))
                {
                    a.controls.remove(Control::Taunt, src);
                }
            }
        }
        let mut out = combat::Effects::new(self.next_id, self.tick);
        for a in self.actors.values_mut() {
            let old = a.published_activity;
            let start = out.facts.len();
            if a.ready_tick > self.tick {
                a.activity = Activity::Deploying;
            } else if let Some(form) = a
                .card_state
                .forms
                .transition
                .filter(|f| self.tick < f.end())
            {
                a.activity = form.activity(a, &view, self.map.width / 2., self.tick);
            } else if a.card_state.cast.attack_locked(self.tick) {
                a.activity = if a.card_state.cast.move_locked(self.tick) {
                    Activity::Channeling
                } else if let Some((target, march)) = view.choose(a, self.map.width / 2.) {
                    a.target = Some(target.id);
                    if march {
                        Activity::March
                    } else {
                        Activity::Chase
                    }
                } else {
                    Activity::Channeling
                };
            } else if a
                .def
                .rules
                .is_some_and(|s| s.get("returning_attack_distance").is_some())
                && self.shots.iter().any(|p| p.owner == a.id)
            {
                a.activity = Activity::Recover;
            } else {
                combat::decide(
                    a,
                    &view,
                    self.map.width / 2.,
                    self.classic_attack_nodes,
                    &mut out,
                )
            }
            a.update_attack_pose(self.tick);
            let cycle = out.facts[start..]
                .iter()
                .any(|f| matches!(f, Fact::AttackStarted(_, _)));
            a.update_action_pose(self.tick, cycle, &view);
            if cycle {
                a.card_state.status.last_stealth_break = self.tick;
                a.hidden_until = 0;
            }
            if old != a.activity || cycle {
                a.action_serial += 1;
                a.since = self.tick;
                a.published_activity = a.activity;
                out.facts.push(Fact::ActionChanged {
                    id: a.id,
                    serial: a.action_serial,
                    activity: a.activity,
                });
            }
        }
        self.next_id = out.next_id;
        self.attack_waves.extend(out.waves);
        self.shots.extend(out.shots);
        for f in out.facts {
            self.emit(f)
        }
        for (source, target, damage) in out.sacrifices {
            self.unit_phase(source, "sacrifice:start", None);
            let to = &self.actors[&target];
            let from = &self.actors[&source];
            let dir = (to.pos - from.pos).unit().unwrap_or(from.facing);
            let impact = self.tick
                + u64::from(time::ceil_ticks(
                    from.def.rules.unwrap()["sacrifice_delay"].as_f64().unwrap(),
                ));
            self.effect_paths.push(model::EffectPath {
                source_kind: None,
                owner: source,
                team: from.team,
                kind: "sacrifice",
                pose: None,
                target: Some(target),
                path: vec![from.pos, to.pos - dir * to.def.radius],
                start: self.tick,
                impact,
                end: impact + 1,
            });
            let a = self.actors.get_mut(&source).unwrap();
            let s = a.def.rules.unwrap();
            self.card_queue.push(classic::cast_queue::Pending {
                ctx: timeline::Origin {
                    caster: source,
                    team: a.team,
                    origin: a.pos,
                    source_pos: a.pos,
                    direction: a.facing,
                },
                spec: s,
                due: impact,
                stage: classic::cast_queue::Stage::Sacrifice(target, damage, a.action_origin()),
            });
            a.hp = 0;
        }
        self.commit(out.health);
        let mut facts = vec![];
        movement::advance(&self.map, &mut self.actors, self.tick, &mut facts);
        for f in facts {
            self.emit(f)
        }
        for a in self.actors.values_mut() {
            if a.sanctuary.is_some_and(|s| !s.contains(a.pos)) {
                a.sanctuary = None
            }
        }
        for path in &mut self.effect_paths {
            if path.kind == "hook" && self.tick < path.impact {
                if let Some(target) = path.target.and_then(|id| self.actors.get(&id)) {
                    path.path[1] = target.pos;
                }
            }
        }
        self.advance_waves();
        self.advance_sweeps();
        self.projectile_step();
        contact::resolve(&self.map, &mut self.actors, self.tick, false);
        let mut transitions = vec![];
        for a in self.actors.values_mut() {
            a.finish_action_pose(self.tick);
            if a.activity == a.published_activity {
                continue;
            }
            a.action_serial += 1;
            a.published_activity = a.activity;
            a.since = self.tick;
            transitions.push(Fact::ActionChanged {
                id: a.id,
                serial: a.action_serial,
                activity: a.activity,
            });
        }
        for fact in transitions {
            self.emit(fact)
        }
    }
}
