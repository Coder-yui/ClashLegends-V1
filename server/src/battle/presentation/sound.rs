//! Audible context is captured from the same seat-visible facts as the models.
use super::scene::{Pose, Scene, Shot};
use clash_battle_core::{Fact, Id, Point};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

impl Pose {
    fn cue(&self, owner: Id, phase: &str, point: Point, key: Id) -> Value {
        let mut data = json!(self.attack);
        let obj = data.as_object_mut().unwrap();
        obj.retain(|_, v| *v != false);
        obj.extend(json!({"kind":self.kind,"team":self.team.index(),"owner":owner,"phase":phase,"position":point,"key":key}).as_object().unwrap().clone());
        data
    }
    fn spawn(&self, id: Id) -> Value {
        let mut cue = self.cue(id, "spawn", self.spawn_point, id);
        cue["deploy"] = json!(self.deploying);
        if self.group > 0 {
            cue["group"] = json!(self.group);
        }
        cue
    }
    fn stage(&self, phase: &str) -> String {
        format!("{}:{}", self.action, phase)
    }
}
#[derive(Default)]
pub(super) struct Step {
    fired: BTreeMap<Id, Shot>,
    released: BTreeSet<Id>,
    damaged_towers: BTreeSet<Id>,
    pub(super) burrow_hits: BTreeSet<Id>,
}
impl Step {
    pub fn landings(
        &self,
        current: &Scene,
        previous: &Scene,
        before: Option<u64>,
        tick: u64,
    ) -> Vec<Value> {
        let Some(before) = before else {
            return Vec::new();
        };
        current
            .units
            .iter()
            .filter(|(id, u)| {
                previous
                    .units
                    .get(id)
                    .is_some_and(|old| old.deploy_at == u.deploy_at)
                    && before < u.deploy_at
                    && u.deploy_at <= tick
            })
            .filter(|(id, _)| !self.burrow_hits.contains(id))
            .map(|(&id, u)| u.spawn(id))
            .collect()
    }

    pub fn sounds(&mut self, current: &Scene, last: &Scene, fact: &Fact, tick: u64) -> Vec<Value> {
        let unit = |id: &Id| current.units.get(id).or_else(|| last.units.get(id));
        let mut sounds = Vec::new();
        let mut local = |id: Id, phase: &str, key: u64| {
            if let Some(u) = unit(&id) {
                sounds.push(u.cue(id, phase, u.point, key));
            }
        };
        match *fact {
            Fact::FirstWave => {
                sounds.push(json!({
                    "kind":"match", "team":0, "owner":0, "phase":"minions_spawn",
                    "position":{"x":0,"y":0}, "key":tick
                }));
            }
            Fact::GoldReward {
                source, position, ..
            }
            | Fact::ActionPhase {
                source, position, ..
            } => {
                let phase = match fact {
                    Fact::ActionPhase { phase, .. } => *phase,
                    _ => "bounty:gain",
                };
                let Some(phase) = source.audio_cue(phase) else {
                    return sounds;
                };
                // W_hit stops the base emergence on this emitter. Keep the
                // per-target visual facts but play a single impact at the mark.
                let position = if source.kind == "reksai" && phase == "deploy:hit" {
                    if !self.burrow_hits.insert(source.owner) {
                        return sounds;
                    }
                    last.units.get(&source.owner).map_or(position, |u| u.point)
                } else {
                    position
                };
                sounds.push(json!({
                    "released":true, "kind":source.kind, "team":source.team.index(),
                    "form":source.form, "owner":source.owner, "phase":phase,
                    "position":position, "key":tick
                }));
            }
            Fact::Spawned(id) => {
                if let Some(u) = unit(&id).filter(|u| u.deploy_at <= tick) {
                    sounds.push(u.spawn(id));
                }
            }
            // Takeoff already owns the spin sound. Only a normal kill uses death.
            Fact::Died(id) if !current.leaps.contains_key(&id) => local(id, "death", tick),
            Fact::AttackStarted(id, _) => {
                if let Some(u) = unit(&id) {
                    let mut cue = u.cue(id, "windup", u.point, tick);
                    cue["release"] = json!(u.release);
                    sounds.push(cue);
                }
            }
            Fact::AttackReleased {
                source,
                start,
                attack,
                missed,
                ..
            } => {
                if let Some(u) = unit(&source) {
                    let origin = Pose { attack, ..*u };
                    let mut cue = origin.cue(source, "release", u.point, start);
                    if missed {
                        cue["missed"] = json!(true);
                    }
                    sounds.push(cue);
                    if !missed && u.kind == "soul_tentacle" {
                        sounds.push(origin.cue(source, "attack:ground", u.point, tick));
                    }
                }
            }
            Fact::Cast {
                caster,
                skill: Some("queen_nest.queen-s-wrath"),
                origin,
                ..
            } => {
                // The end-of-step pose is already the empty nest.
                if let Some(u) = unit(&caster) {
                    let mut nest = *u;
                    nest.attack.form = false;
                    sounds.push(nest.cue(caster, "active:cast", origin, tick));
                }
            }
            Fact::Cast { caster, .. } => {
                if let Some(u) = unit(&caster) {
                    local(caster, "active:cast", tick);
                    if !u.action.is_empty() {
                        let start = if u.kind == "ashe" {
                            "volleyStart".into()
                        } else {
                            u.stage("start")
                        };
                        local(caster, &start, tick);
                        local(caster, &u.stage("voice"), tick);
                    }
                }
            }
            Fact::Fired(owner, target, id) => {
                if let Some(u) = unit(&owner) {
                    self.fired.insert(id, Shot { source: *u, owner });
                    if target == 0 && self.released.insert(owner) && !u.action.is_empty() {
                        let release = if u.kind == "ashe" {
                            "volleyRelease".into()
                        } else {
                            u.stage("release")
                        };
                        let mut cue = u.cue(owner, &release, u.point, tick);
                        cue["released"] = json!(true);
                        cue["projectile"] = json!(id);
                        sounds.push(cue);
                    }
                }
            }
            Fact::ProjectileHit {
                path: clash_battle_core::ContactPath::Ground,
                ..
            } => {} // A landing owns the blast sound, even on an empty tile.
            Fact::ProjectileHit {
                projectile,
                attack,
                source_kind,
                team,
                volley,
                position,
                splash,
                ..
            } => {
                let shot = current
                    .shots
                    .get(&projectile)
                    .or_else(|| self.fired.get(&projectile))
                    .or_else(|| last.shots.get(&projectile));
                if let Some(s) = shot {
                    // A lethal hit can leave only the target's *previous* pose.
                    // A same-step shot can also outlive its firing stance.
                    let origin = Pose {
                        attack,
                        kind: source_kind,
                        team,
                        ..s.source
                    };
                    let phase = if !volley {
                        "hit".to_owned()
                    } else if source_kind == "ashe" {
                        "volleyHit".to_owned()
                    } else {
                        origin.stage("hit")
                    };
                    let point = splash.map_or(position, |(center, _, _)| center);
                    let mut cue = origin.cue(s.owner, &phase, point, projectile);
                    cue["projectile"] = json!(projectile);
                    sounds.push(cue);
                }
            }
            Fact::Damage {
                source,
                target,
                contact,
                lost,
                ..
            } => {
                if let Some(t) = unit(&target) {
                    // Keg damage feedback belongs to a surviving barrel, never
                    // a fully absorbed hit or the explosion that replaces it.
                    if t.kind != "powder_keg" || (lost > 0 && current.units.contains_key(&target)) {
                        local(target, "hurt", tick);
                    }
                    if let (Some(attack), Some(u)) = (contact, unit(&source)) {
                        let origin = Pose { attack, ..*u };
                        sounds.push(origin.cue(source, "hit", t.point, tick));
                    }
                    if t.kind == "princess_tower"
                        && current.units.contains_key(&target)
                        && last.units.get(&target).is_some_and(|p| p.stage < t.stage)
                        && self.damaged_towers.insert(target)
                    {
                        sounds.push(t.cue(
                            target,
                            if t.stage == 2 { "damage2" } else { "damage1" },
                            t.point,
                            tick,
                        ));
                    }
                }
            }
            Fact::EffectBlocked(id) => local(id, "effect_shield:block", tick),
            _ => (),
        }
        sounds
    }
}
