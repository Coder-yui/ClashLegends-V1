//! A bounded history allows each socket to skip frames without
//! triggering an action twice. Cursors count only facts visible to this seat.
use clash_battle_core::{Event, Fact, Id, Snapshot};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::Arc;

mod layers;
mod motion;
mod sound;

#[derive(Default)]
pub(super) struct Stream {
    motion: motion::MotionHistory,
    layers: layers::Layers,
    team: usize,
    winding: BTreeMap<Id, u64>,
    previous: sound::Scene,
    previous_areas: BTreeSet<Id>,
    pool_shields: BTreeSet<Id>,
    solar_shields: BTreeSet<Id>,
    // Public HUD state, independent of caster visibility and the delivery cursor.
    pub(super) skill_uses: Vec<(u64, usize, &'static str)>,
    spell_tails: Vec<(u64, u64, Value)>,
    impact_tails: Vec<(u64, Value)>,
    events: VecDeque<(u64, u64, Arc<Value>)>,
    cursor: u64,
    last_tick: Option<u64>,
}
impl Stream {
    pub fn for_team(team: usize) -> Self {
        Self {
            team,
            ..Self::default()
        }
    }
    pub fn advance(
        &mut self,
        field: &Snapshot,
        facts: &[Event],
        completed: &[(u64, Option<&str>)],
    ) {
        let current = sound::Scene::from_field(field);
        let mut sound_step = sound::Step::default();
        let areas: BTreeSet<_> = field.areas.iter().map(|a| a.id).collect();
        let dead: BTreeSet<_> = facts
            .iter()
            .filter_map(|e| match e.fact {
                Fact::Died(id) if self.previous.units.contains_key(&id) => Some(id),
                _ => None,
            })
            .collect();
        let mut body_actions = BTreeMap::new();
        let unit = |id: &Id| current.units.contains_key(id) || dead.contains(id);
        let mut fired = BTreeSet::new();
        let mut tap_directions = BTreeMap::new();
        for event in facts {
            // One Cast per formation, one SpellPlayed per card. Only reveal
            // the skill and its side, even if the caster is hidden or gone.
            if let Fact::Cast {
                team,
                skill: Some(skill),
                ..
            }
            | Fact::SpellPlayed {
                team,
                skill: Some(skill),
                ..
            } = event.fact
            {
                self.skill_uses.push((event.tick, team.index(), skill));
            }
            let visible = match &event.fact {
                Fact::SkillImpact { caster: id, .. }
                | Fact::SpellContact { target: id, .. }
                | Fact::EffectBlocked(id)
                | Fact::Spawned(id)
                | Fact::Died(id)
                | Fact::CastInterrupted { id, .. }
                | Fact::Controlled(id, _)
                | Fact::Displaced(id, _)
                | Fact::Landed(id, _)
                | Fact::Blinked(id, _)
                | Fact::ActionChanged { id, .. }
                | Fact::WorldEnderBurst { id, .. }
                | Fact::FormChanged { id, .. }
                | Fact::Cast { caster: id, .. } => unit(id),
                Fact::FirstWave => true,
                Fact::GoldReward { source, .. } => unit(&source.owner),
                Fact::ActionPhase {
                    source,
                    target,
                    phase,
                    ..
                } => {
                    let intended_seat = if source.kind == "medium_lightning" {
                        match *phase {
                            "spell:warning" | "spell:cast" => self.team == source.team.index(),
                            "spell:warning_enemy" => self.team != source.team.index(),
                            _ => true,
                        }
                    } else {
                        true
                    };
                    (source.owner == 0
                        || unit(&source.owner)
                        || fired.contains(&source.owner)
                        || current.shots.contains_key(&source.owner)
                        || self.previous.shots.contains_key(&source.owner)
                        || areas.contains(&source.owner)
                        || self.previous_areas.contains(&source.owner)
                        || source.spell)
                        && target.as_ref().is_none_or(unit)
                        && intended_seat
                }
                Fact::Rejected { .. } => false,
                Fact::AreaStarted(id) => areas.contains(id),
                Fact::AreaEnded(id) => self.previous_areas.contains(id),
                Fact::SpellPlayed { .. } | Fact::SpellImpact { .. } => true,
                Fact::Missed { source, target }
                | Fact::Damage { source, target, .. }
                | Fact::Summoned {
                    source,
                    child: target,
                }
                | Fact::Health { source, target, .. }
                | Fact::AttackStarted(source, target)
                | Fact::AttackReleased { source, target, .. } => unit(source) && unit(target),
                Fact::Fired(source, target, id) => {
                    unit(source) && (*target == 0 || unit(target)) && fired.insert(*id)
                }
                Fact::ProjectileLost(id) => {
                    fired.contains(id) || self.previous.shots.contains_key(id)
                }
                Fact::ProjectileHit {
                    projectile, target, ..
                } => {
                    unit(target)
                        && (current.shots.contains_key(projectile)
                            || fired.contains(projectile)
                            || self.previous.shots.contains_key(projectile))
                }
            };
            if let Fact::AttackReleased { source, start, .. } = event.fact {
                // A reset can begin and release a new attack in the same step.
                // Keep the interrupted windup until its cancellation is emitted.
                if self.winding.get(&source) == Some(&start) {
                    self.winding.remove(&source);
                }
            }
            if visible {
                self.cursor += 1;
                // Only a public contact can become a pose. Retain neither its
                // partner nor the simulation-wide event sequence.
                if let Some((id, action)) = motion::body_action(&event.fact) {
                    body_actions.insert(id, (action, event.tick, self.cursor));
                }
                let mut item = json!({"tick":event.tick,"seq":self.cursor,"fact":event.fact});
                // Keep the impact plane even if the victim is gone at impact or replay time.
                let mut keep_plane = |id: Id| {
                    if let Some(victim) = current
                        .units
                        .get(&id)
                        .or_else(|| self.previous.units.get(&id))
                    {
                        item["fact"]["data"]["targetAir"] = json!(victim.air);
                    }
                };
                // Rebuild visible particles on seek without replaying sounds or changing
                // the cursor. Lifetimes are upper bounds in 20 Hz steps, shortened by
                // the renderer when the last native emitter finishes.
                let lifetime = match event.fact {
                    Fact::GoldReward { .. } => 24,
                    Fact::Cast {
                        skill: Some("sun_disc.solar-aegis"),
                        ..
                    } => 56,
                    Fact::SkillImpact {
                        skill: "pantheon.comet-spear",
                        caster,
                        direction,
                        ..
                    } => {
                        tap_directions.insert((event.tick, caster), direction);
                        35 // two-second track, already five steps into the cast
                    }
                    Fact::ActionPhase {
                        source,
                        phase: "@hit",
                        target: Some(_),
                        ..
                    } if source.kind == "pantheon" => {
                        // Each hit outlives the thrust. Keep its original aim even
                        // when a seek restores only the per-target effects.
                        if let Some(direction) = tap_directions.get(&(event.tick, source.owner)) {
                            item["fact"]["data"]["direction"] = json!(direction);
                        }
                        40
                    }
                    Fact::SkillImpact {
                        skill: "gnar.rage-burst",
                        ..
                    } => 80,
                    Fact::SpellContact {
                        key: "gnar_wallop_hit" | "severing_bolt" | "severing_bolt_passive",
                        ..
                    } => 40,
                    Fact::SpellContact {
                        key: "explosive_cask" | "final_spark",
                        ..
                    } => 60,
                    Fact::SpellContact {
                        key: "mega_inferno_bomb",
                        target,
                        ..
                    } => {
                        keep_plane(target);
                        60
                    }
                    Fact::ActionPhase {
                        source,
                        phase,
                        target,
                        ..
                    } if source.spell => match (source.kind, phase) {
                        ("lightning", "spell:strike") => 22,
                        ("zap", "spell:strike") => 42,
                        ("medium_lightning", "spell:tower_disable") => 46,
                        ("event_horizon", "spell:meteor" | "spell:impact")
                        | ("solar_flare", "spell:sunlight") => 100,
                        ("stellar_convergence", "spell:execute") => {
                            if let Some(id) = target {
                                keep_plane(id);
                            }
                            140
                        }
                        _ => 0,
                    },
                    _ => 0,
                };
                if let Fact::ActionPhase { source, phase, .. } = event.fact {
                    if phase.starts_with('@') {
                        item["fact"]["data"]["phase"] = json!(source.phase_name(phase));
                    }
                }
                if lifetime > 0 {
                    self.impact_tails
                        .push((event.tick + lifetime, item.clone()));
                }
                if let Fact::SpellPlayed { key, end, team, .. } = event.fact {
                    let tail_ticks = match key {
                        "lightning" => 4,
                        "event_horizon" => 13,
                        "corrosion" => 32, // Includes the unlooped sound release.
                        "stasis" | "stellar_convergence" => 40,
                        "tidal_wave" => 41,
                        "explosive_cask" => 43,
                        "heal" | "medium_lightning" => 60,
                        "convergent_pulse" | "airdrop_bear" | "solar_flare" | "severing_bolt"
                        | "mega_inferno_bomb" | "final_spark" | "pool_of_reflection" => 100,
                        _ => 0,
                    };
                    if tail_ticks > 0 {
                        let mut field = item["fact"]["data"].clone();
                        field["born"] = json!(event.tick);
                        field["team"] = json!(team.index());
                        self.spell_tails.push((end, end + tail_ticks, field));
                    }
                }
                let sounds = sound_step.sounds(&current, &self.previous, &event.fact, event.tick);
                if !sounds.is_empty() {
                    item["sounds"] = Value::Array(sounds);
                }
                self.events
                    .push_back((event.tick, self.cursor, Arc::new(item)));
            }
        }
        let next = field
            .units
            .iter()
            .filter_map(|u| {
                u.attack
                    .filter(|attack| !attack.released)
                    .map(|attack| (u.id, attack.start))
            })
            .collect::<BTreeMap<_, _>>();
        for (&id, &start) in &self.winding {
            if unit(&id) && next.get(&id) != Some(&start) {
                self.cursor += 1;
                self.events.push_back((
                    field.tick,
                    self.cursor,
                    Arc::new(json!({"tick":field.tick,"seq":self.cursor,
                    "fact":{"kind":"attackCancelled","data":{"id":id,"start":start}}})),
                ));
            }
        }
        // Shield loss is a visual state transition. Stasis can mute the sound
        // independently, so an audio edge is not sufficient to reconstruct it.
        let mut shields = BTreeSet::new();
        let mut solar = BTreeSet::new();
        for u in &field.units {
            if u.visual.solar_aegis.is_some() {
                solar.insert(u.id);
            } else if self.solar_shields.contains(&u.id) {
                self.impact_tails.push((
                    field.tick + 30,
                    json!({
                        "tick": field.tick, "seq": self.cursor,
                        "fact": {"kind": "solarShieldBreak", "data": u.id}
                    }),
                ));
            }
            if u.visual.pool_shield {
                shields.insert(u.id);
            } else if self.pool_shields.contains(&u.id) {
                self.impact_tails.push((
                    field.tick + 120,
                    json!({
                        "tick": field.tick, "seq": self.cursor,
                        "fact": {"kind": "poolShieldBreak", "data": u.id}
                    }),
                ));
            }
        }
        self.pool_shields = shields;
        self.solar_shields = solar;
        self.winding = next;
        let mut edges = self.layers.advance(field, &self.previous, facts);
        edges.extend(current.landings(&self.previous, self.last_tick, field.tick));
        self.motion.advance(
            field,
            &dead,
            self.last_tick == Some(field.tick),
            &body_actions,
            |id| current.units.contains_key(id),
        );
        self.last_tick = Some(field.tick);
        if !edges.is_empty() {
            self.cursor += 1;
            self.events.push_back((field.tick,self.cursor,Arc::new(json!({"tick":field.tick,"seq":self.cursor,"fact":{"kind":"audioPhases"},"sounds":edges}))));
        }
        for &(sequence, error) in completed {
            self.cursor += 1;
            self.events.push_back((field.tick,self.cursor,Arc::new(json!({"tick":field.tick,"seq":self.cursor,"fact":{"kind":"commandFinished","data":{"sequence":sequence,"error":error}}}))));
        }
        while self
            .events
            .front()
            .is_some_and(|(t, _, _)| t + 24 < field.tick)
            || self.events.len() > 512
        {
            self.events.pop_front();
        }
        self.skill_uses
            .retain(|(tick, _, _)| field.tick < tick + 24);
        self.spell_tails
            .retain(|(_, expires, _)| field.tick < *expires);
        self.impact_tails
            .retain(|(expires, _)| field.tick < *expires);
        self.previous = current;
        self.previous_areas = areas;
    }
    pub fn pose_fields(&self, id: Id, unit: &mut Value) {
        self.motion.pose_fields(id, unit)
    }
    pub fn impact_tails(&self) -> impl Iterator<Item = &Value> {
        self.impact_tails.iter().map(|(_, impact)| impact)
    }
    pub fn spell_tails(&self, tick: u64) -> impl Iterator<Item = &Value> {
        self.spell_tails
            .iter()
            .filter_map(move |(end, _, spell)| (tick >= *end).then_some(spell))
    }
    pub fn layers(&self) -> Vec<Value> {
        self.layers.snapshot()
    }
    pub fn history(&self) -> History {
        History {
            motion: self.motion.clone(),
            cursor: self.cursor,
            events: self.events.iter().map(|(_, _, v)| Arc::clone(v)).collect(),
        }
    }
    pub fn lab_window(&self) -> Value {
        // A captured workbench frame must be independently inspectable.
        let history = self.history();
        let mut window = history.since(Some(history.oldest_cursor()));
        window.motion = Some(&history.motion);
        json!(window)
    }
    #[cfg(test)]
    pub fn window(&self) -> Value {
        let history = self.history();
        json!(history.since(Some(history.oldest_cursor())))
    }
}

/// Frames in a watch channel share immutable event payloads across the retention period.
pub(super) struct History {
    motion: motion::MotionHistory,
    pub cursor: u64,
    events: Vec<Arc<Value>>,
}
#[derive(serde::Serialize)]
pub(super) struct Window<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    motion: Option<&'a motion::MotionHistory>,
    after: u64,
    cursor: u64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    baseline: bool,
    events: &'a [Arc<Value>],
}
impl History {
    fn oldest_cursor(&self) -> u64 {
        self.cursor - self.events.len() as u64
    }
    pub fn since(&self, delivered: Option<u64>) -> Window<'_> {
        let oldest = self.oldest_cursor();
        let valid = delivered.filter(|n| (oldest..=self.cursor).contains(n));
        let after = valid.unwrap_or(self.cursor);
        Window {
            after,
            cursor: self.cursor,
            baseline: valid.is_none(),
            motion: valid.is_none().then_some(&self.motion),
            events: &self.events[(after - oldest) as usize..],
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod combat_contract;

#[cfg(test)]
mod roster_audio;
