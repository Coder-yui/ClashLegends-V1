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
        let mut cue = self.cue(id, "spawn", self.point, id);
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
impl Scene {
    pub fn landings(&self, previous: &Scene, before: Option<u64>, tick: u64) -> Vec<Value> {
        let Some(before) = before else {
            return Vec::new();
        };
        self.units
            .iter()
            .filter(|(id, u)| {
                previous
                    .units
                    .get(id)
                    .is_some_and(|old| old.deploy_at == u.deploy_at)
                    && before < u.deploy_at
                    && u.deploy_at <= tick
            })
            .map(|(&id, u)| u.spawn(id))
            .collect()
    }
}

#[derive(Default)]
pub(super) struct Step {
    fired: BTreeMap<Id, Shot>,
    released: BTreeSet<Id>,
    damaged_towers: BTreeSet<Id>,
}
impl Step {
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
            Fact::Died(id) => local(id, "death", tick),
            Fact::AttackStarted(id, _) => {
                if let Some(u) = unit(&id) {
                    let mut cue = u.cue(id, "windup", u.point, tick);
                    cue["release"] = json!(u.release);
                    sounds.push(cue);
                }
            }
            Fact::AttackReleased { source, start, .. } => {
                local(source, "release", start);
                if unit(&source).is_some_and(|u| u.kind == "soul_tentacle") {
                    local(source, "attack:ground", tick);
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
                        local(owner, &release, tick);
                    }
                }
            }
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
                ..
            } => {
                if let Some(t) = unit(&target) {
                    local(target, "hurt", tick);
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
