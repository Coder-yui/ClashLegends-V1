//! A bounded history allows each socket to skip frames without
//! triggering an action twice. Cursors count only facts visible to this seat.
use clash_battle_core::{Event, Fact, Id, Point, Snapshot};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::Arc;

mod layers;
mod motion;
mod scene;
mod sound;
mod visuals;

// Six instantaneous rays share one weapon pose. Keep it with the public
// tracers, independent of the fired-event cursor and the current shooter.
#[derive(serde::Serialize)]
pub(super) struct ScatterRelease {
    owner: Id,
    team: usize,
    tick: u64,
    origin: Point,
    facing: Point,
    radius: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    hit: Option<u64>,
    // Ray id and its first public contact, including a defended hit.
    rays: Vec<(Id, Option<Id>)>,
}

impl ScatterRelease {
    fn record(
        groups: &mut Vec<Self>,
        event: &Event,
        current: &scene::Scene,
        previous: &scene::Scene,
    ) {
        match event.fact {
            Fact::Fired(owner, 0, ray) => {
                let Some(pose) = current
                    .units
                    .get(&owner)
                    .or_else(|| previous.units.get(&owner))
                    .filter(|u| u.kind == "graves")
                else {
                    return;
                };
                if let Some(group) = groups
                    .iter_mut()
                    .find(|g| g.owner == owner && g.tick == event.tick)
                {
                    group.rays.push((ray, None));
                } else {
                    groups.push(ScatterRelease {
                        owner,
                        team: pose.team.index(),
                        tick: event.tick,
                        origin: pose.point,
                        facing: pose.facing,
                        radius: pose.radius,
                        hit: None,
                        rays: vec![(ray, None)],
                    });
                }
            }
            Fact::ProjectileHit {
                projectile, target, ..
            }
            | Fact::ProjectileDefended {
                projectile, target, ..
            } => {
                if let Some((_, contact)) = groups
                    .iter_mut()
                    .filter(|g| g.tick == event.tick)
                    .flat_map(|g| g.rays.iter_mut())
                    .find(|(id, _)| *id == projectile)
                {
                    *contact = Some(target);
                }
            }
            _ => {}
        }
    }
}

#[derive(Default)]
pub(super) struct Stream {
    pub(super) scatter_releases: Vec<ScatterRelease>,
    motion: motion::MotionHistory,
    layers: layers::Layers,
    team: usize,
    winding: BTreeMap<Id, u64>,
    previous: scene::Scene,
    visuals: visuals::Visuals,
    // Keep the same landing branch as the one-shot audio for the entire path.
    pub(super) burrow_hits: BTreeSet<Id>,
    // Public HUD state, independent of caster visibility and the delivery cursor.
    pub(super) skill_uses: Vec<(u64, usize, &'static str)>,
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
        let current = scene::Scene::from_field(field);
        let next = field
            .units
            .iter()
            .filter_map(|u| {
                u.attack
                    .filter(|attack| !attack.released)
                    .map(|attack| (u.id, attack.start))
            })
            .collect::<BTreeMap<_, _>>();
        let mut sound_step = sound::Step::default();
        let mut visibility = scene::Visibility::new(self.team, &current, &self.previous, facts);
        let mut reactions = motion::Reactions::default();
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
            if let Fact::AttackReleased { source, start, .. } = event.fact {
                // A reset can begin and release a new attack in the same step.
                // Keep the interrupted windup until its cancellation is emitted.
                if self.winding.get(&source) == Some(&start) {
                    self.winding.remove(&source);
                }
            }
            if visibility.observe(&event.fact) {
                self.cursor += 1;
                // Only a public contact can become a pose. Retain neither its
                // partner nor the simulation-wide event sequence.
                reactions.observe(event, self.cursor);
                ScatterRelease::record(&mut self.scatter_releases, event, &current, &self.previous);
                let mut item = json!({"tick":event.tick,"seq":self.cursor,"fact":event.fact});
                self.visuals
                    .retain(event, &mut item, &current, &self.previous);
                // A same-tick cast, control or death can replace the swing
                // before its first pose. It never enters self.winding, so
                // there will be no later cancellation. Keep instant releases.
                let audible = match event.fact {
                    Fact::AttackStarted(id, _) => {
                        next.get(&id) == Some(&event.tick)
                            || facts.iter().any(|f| {
                                matches!(f.fact,
                            Fact::AttackReleased { source, start, .. }
                            if source == id && start == event.tick)
                            })
                    }
                    _ => true,
                };
                if audible {
                    let sounds =
                        sound_step.sounds(&current, &self.previous, &event.fact, event.tick);
                    if !sounds.is_empty() {
                        item["sounds"] = Value::Array(sounds);
                    }
                }
                self.events
                    .push_back((event.tick, self.cursor, Arc::new(item)));
            }
        }
        for (&id, &start) in &self.winding {
            if visibility.unit(&id) && next.get(&id) != Some(&start) {
                self.cursor += 1;
                self.events.push_back((
                    field.tick,
                    self.cursor,
                    Arc::new(json!({"tick":field.tick,"seq":self.cursor,
                    "fact":{"kind":"attackCancelled","data":{"id":id,"start":start}}})),
                ));
            }
        }
        self.winding = next;
        let mut edges = self.layers.advance(field, &self.previous, facts);
        edges.extend(sound_step.landings(&current, &self.previous, self.last_tick, field.tick));
        self.burrow_hits.extend(sound_step.burrow_hits);
        self.burrow_hits.retain(|id| {
            field
                .effect_paths
                .iter()
                .any(|p| p.kind == "reksai" && p.owner == *id)
        });
        self.motion.advance(
            field,
            &visibility.dead,
            self.last_tick == Some(field.tick),
            &reactions,
            |id| current.units.contains_key(id),
            |id| visibility.shrine(id),
        );
        self.scatter_releases.retain_mut(|group| {
            if group.tick == field.tick {
                group.hit = self.motion.release_hit(group.owner);
            }
            field.effect_paths.iter().any(|p| {
                p.kind == "scatter"
                    && field.tick < p.end
                    && group.rays.iter().any(|(ray, _)| *ray == p.owner)
            })
        });
        self.visuals
            .finish_step(field, self.cursor, &current, &self.motion);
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
        self.previous = current;
    }
    pub fn pose_fields(&self, id: Id, unit: &mut Value) {
        self.motion.pose_fields(id, unit)
    }
    pub fn shot(&self, p: &clash_battle_core::Projectile) -> Value {
        let mut shot = super::frame::shot(p);
        if let Some(prefix) = self.layers.flight_prefix.get(&p.id) {
            shot["flightPrefix"] = json!(prefix);
        }
        shot
    }
    pub fn impact_tails(&self) -> impl Iterator<Item = &Value> {
        self.visuals.impact_tails()
    }
    pub fn spell_tails(&self, tick: u64) -> impl Iterator<Item = &Value> {
        self.visuals.spell_tails(tick)
    }
    pub fn layers(&self) -> Vec<Value> {
        self.layers.snapshot()
    }
    pub fn history(&self) -> History {
        History {
            contacts: self
                .visuals
                .contacts
                .iter()
                .map(|contact| Arc::clone(&contact.event))
                .collect(),
            motion: self.motion.clone(),
            shot_paths: self.visuals.shot_paths.clone(),
            shot_tails: self.visuals.shot_tails.values().cloned().collect(),
            slow_strips: self.visuals.slow_strips.clone(),
            cursor: self.cursor,
            events: self.events.iter().map(|(_, _, v)| Arc::clone(v)).collect(),
        }
    }
    pub fn lab_window(&self) -> Value {
        // A captured workbench frame must be independently inspectable.
        let history = self.history();
        let mut window = history.since(Some(history.oldest_cursor()));
        window.motion = Some(&history.motion);
        window.contact_tails = &history.contacts;
        window.shot_paths = Some(&history.shot_paths).filter(|paths| !paths.is_empty());
        window.shot_tails = &history.shot_tails;
        window.slow_strips = &history.slow_strips;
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
    contacts: Vec<Arc<Value>>,
    shot_paths: visuals::ShotPaths,
    shot_tails: Vec<Arc<visuals::ShotTail>>,
    slow_strips: Vec<visuals::SlowStrip>,
    motion: motion::MotionHistory,
    pub cursor: u64,
    events: Vec<Arc<Value>>,
}
#[derive(serde::Serialize)]
pub(super) struct Window<'a> {
    #[serde(skip_serializing_if = "<[_]>::is_empty", rename = "contactTails")]
    contact_tails: &'a [Arc<Value>],
    #[serde(skip_serializing_if = "Option::is_none")]
    motion: Option<&'a motion::MotionHistory>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "shotPaths")]
    shot_paths: Option<&'a visuals::ShotPaths>,
    #[serde(skip_serializing_if = "<[_]>::is_empty", rename = "shotTails")]
    shot_tails: &'a [Arc<visuals::ShotTail>],
    #[serde(skip_serializing_if = "<[_]>::is_empty", rename = "slowStrips")]
    slow_strips: &'a [visuals::SlowStrip],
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
            contact_tails: if valid.is_none() { &self.contacts } else { &[] },
            after,
            cursor: self.cursor,
            baseline: valid.is_none(),
            motion: valid.is_none().then_some(&self.motion),
            shot_paths: (valid.is_none() && !self.shot_paths.is_empty())
                .then_some(&self.shot_paths),
            shot_tails: if valid.is_none() {
                &self.shot_tails
            } else {
                &[]
            },
            slow_strips: if valid.is_none() {
                &self.slow_strips
            } else {
                &[]
            },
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
