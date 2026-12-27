//! Seat-visible effects that outlive their original event. Keep their start tick
//! and projection inputs for seeking, before attaching any one-shot audio.
use super::scene::{Pose, Scene};
use clash_battle_core::{Control, Event, Fact, Id, Point, Snapshot};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::Arc;

// 0.8 s at 20 Hz. Mirrored in web/src/field/combat-text.ts.
const COMBAT_TEXT_TICKS: u64 = 16;

fn effect_source(id: Id, pose: &Pose) -> Value {
    json!({
        "id":id, "kind":pose.kind, "team":pose.team.index(), "radius":pose.radius,
        "x":pose.point.x, "y":pose.point.y, "facing":pose.facing,
    })
}

// Only the visible segment of an in-flight shot can seed its particle trail on seek.
pub(super) type ShotPaths = BTreeMap<Id, Vec<(u64, Point, Point)>>;

// Global_Slow leaves detached footprints for 2.4 seconds. Keep only the
// public positions actually walked, split where a new strip begins.
#[derive(Clone, serde::Serialize)]
pub(super) struct SlowStrip {
    id: Id,
    start: u64,
    first: u64,
    // Global_Slow tiles by total distance, including the pruned prefix.
    distance: f64,
    points: VecDeque<Point>,
}
impl SlowStrip {
    fn end(&self) -> u64 {
        self.first + self.points.len() as u64
    }
}

#[derive(Default)]
pub(super) struct Visuals {
    pub(super) shot_paths: ShotPaths,
    pub(super) slow_strips: Vec<SlowStrip>,
    blinked: BTreeSet<Id>,
    // Per-step aim, shared by a thrust and its individual impacts.
    tap_directions: BTreeMap<(u64, Id), Point>,
    pool_shields: BTreeSet<Id>,
    solar_shields: BTreeSet<Id>,
    spell_tails: Vec<(u64, u64, Value)>,
    impact_tails: Vec<(u64, Value)>,
    // Frequent contacts are sent only on a baseline or a standalone lab frame.
    pub(super) contacts: Vec<(u64, Arc<Value>)>,
}

impl Visuals {
    pub(super) fn retain(
        &mut self,
        event: &Event,
        item: &mut Value,
        current: &Scene,
        previous: &Scene,
    ) {
        let unit = |id| current.units.get(&id).or_else(|| previous.units.get(&id));
        let receiver = match event.fact {
            Fact::ProjectileHit {
                trigger: clash_battle_core::ProjectileTrigger::Recipient,
                target,
                ..
            }
            | Fact::EffectBlocked(target)
            | Fact::Damage {
                target,
                contact: Some(_),
                ..
            } => unit(target),
            _ => None,
        };
        if let Some(t) = receiver {
            item["receiver"] = json!({"x":t.point.x, "y":t.point.y, "radius":t.radius,
                "air":t.air, "structure":t.structure, "facing":t.facing});
        }
        // Keep the impact plane even if the victim is gone at impact or replay time.
        let mut keep_plane = |id: Id| {
            if let Some(victim) = current.units.get(&id).or_else(|| previous.units.get(&id)) {
                item["fact"]["data"]["targetAir"] = json!(victim.air);
            }
        };
        // Restore active visuals on seek without replaying sounds or changing
        // the cursor. Lifetimes are upper bounds in 20 Hz steps.
        let mut baseline_only = false;
        let lifetime = match event.fact {
            Fact::Blinked(id, _) => {
                self.blinked.insert(id);
                0
            }
            Fact::ActionPhase {
                source,
                phase: "aftershock:explode",
                ..
            } if source.kind == "target_dummy" => {
                baseline_only = true;
                60
            }
            Fact::Summoned { source: id, .. } | Fact::Died(id)
                if unit(id).is_some_and(|p| p.kind == "void_gate")
                    || (matches!(event.fact, Fact::Died(_))
                        && !current.leaps.contains_key(&id)
                        && unit(id).is_some_and(|p| {
                            matches!(p.kind, "void_spawn" | "void_spawn_single")
                        })) =>
            {
                // A self-destroying gate can spit on its last step. Ordinary
                // deaths also outlive the body. Capture only the visible pose.
                if !current.units.contains_key(&id) {
                    item["effectSource"] = effect_source(id, &previous.units[&id]);
                }
                baseline_only = true;
                if matches!(event.fact, Fact::Died(_)) {
                    44
                } else {
                    52
                }
            }
            Fact::AttackReleased { source, .. }
                if unit(source).is_some_and(|p| p.kind == "soul_tentacle") =>
            {
                // The ground strike commits even when the original target has
                // left the rectangle. Its heading must survive reacquisition.
                item["effectSource"] = effect_source(source, unit(source).unwrap());
                baseline_only = true;
                100 // Illaoi_Base_P_TentacleCas, 5 seconds.
            }
            Fact::AttackReleased {
                source,
                skill: Some(_),
                ..
            } => {
                let Some(caster) = unit(source) else { return };
                let data = &mut item["fact"]["data"];
                data["position"] = json!(caster.point);
                data["direction"] = json!(caster.facing);
                baseline_only = true;
                40
            }
            Fact::ProjectileHit {
                path: clash_battle_core::ContactPath::Ground,
                ..
            } => 0,
            Fact::ProjectileHit { .. } | Fact::EffectBlocked(_) => {
                baseline_only = true;
                40
            }
            Fact::ActionPhase {
                source,
                phase: "bomb:basic_impact" | "bomb:impact",
                ..
            } if source.kind == "ziggs" => {
                baseline_only = true;
                100
            }
            Fact::GoldReward { .. } => 24,
            Fact::ActionPhase {
                source,
                phase: "sacrifice:impact",
                ..
            } => {
                let Some(&(direction, radius)) = current.leaps.get(&source.owner) else {
                    return;
                };
                let data = &mut item["fact"]["data"];
                data["direction"] = json!(direction);
                data["radius"] = json!(radius);
                baseline_only = true;
                44 // Jade_VoidSpawn_Base_TurretDeath, 2.2 seconds.
            }
            Fact::ActionPhase {
                source,
                phase: "stealth:exit" | "active:impact",
                ..
            } if source.kind == "jack_in_the_box" => 14,
            Fact::Resisted { .. } | Fact::Missed { .. } => COMBAT_TEXT_TICKS,
            // The sweep consumes effect shields before emitting deploy:hit.
            // Every remaining contact gets a W vortex, even without displacement.
            Fact::ActionPhase {
                source,
                phase: "deploy:hit",
                target: Some(_),
                ..
            } if source.kind == "reksai" => 20,
            Fact::Damage {
                source,
                target,
                contact: Some(hit),
                ..
            } => {
                let Some(caster) = unit(source) else {
                    return;
                };
                baseline_only = !(caster.kind == "enraged_reksai"
                    || (caster.kind == "reksai" && hit.empowered));
                // Keep the release branch and the original birth point even
                // if a seek lands after the caster or victim has died.
                let data = &mut item["fact"]["data"];
                data["source_kind"] = json!(caster.kind);
                data["sourceTeam"] = json!(caster.team.index());
                data["sourceFacing"] = json!(caster.facing);
                if let Some(body) = unit(target) {
                    data["position"] = json!(body.point);
                    if !baseline_only {
                        data["direction"] = json!(body.point - caster.point);
                    }
                }
                40
            }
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
                self.tap_directions.insert((event.tick, caster), direction);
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
                if let Some(direction) = self.tap_directions.get(&(event.tick, source.owner)) {
                    item["fact"]["data"]["direction"] = json!(direction);
                }
                40
            }
            Fact::SkillImpact {
                skill: "gnar.rage-burst",
                ..
            } => 80,
            Fact::SpellContact {
                key: "powder_keg", ..
            } => 20,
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
        if baseline_only {
            self.contacts
                .push((event.tick + lifetime, Arc::new(item.clone())));
        } else if lifetime > 0 {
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
    }

    fn record_slow_strips(&mut self, field: &Snapshot) {
        const TAIL: u64 = 48;
        let tick = field.tick;
        self.slow_strips.retain_mut(|strip| {
            // Repeated workbench edits replace this tick, never extend it.
            if strip.end() > tick {
                strip.points.pop_back();
            }
            !strip.points.is_empty() && strip.end() + TAIL > tick + 1
        });
        for u in &field.units {
            if !u.visual.move_slow
                || u.visual.walked != Some(true)
                || u.hp <= 0
                || u.structure
                || u.in_flight
                || u.knocked_back
                || u.movement_rate == 0
                || u.controls.iter().any(|c| {
                    matches!(
                        c,
                        Control::Stun | Control::Root | Control::Freeze | Control::Stasis
                    )
                })
            {
                continue;
            }
            let last = self.slow_strips.iter_mut().rev().find(|s| s.id == u.id);
            if let Some(strip) = last.filter(|s| s.end() == tick && !self.blinked.contains(&u.id)) {
                let d = u.position - *strip.points.back().unwrap();
                if (0.001..=20.).contains(&d.length()) {
                    strip.points.push_back(u.position);
                    // Keep the same window as WalkPath. After the walk ends
                    // its knots (and their tangents) freeze until it fades.
                    if strip.first + TAIL < tick {
                        let first = strip.points.pop_front().unwrap();
                        strip.distance += (strip.points[0] - first).length();
                        strip.first += 1;
                    }
                    continue;
                }
            }
            self.slow_strips.push(SlowStrip {
                id: u.id,
                start: tick,
                first: tick,
                distance: 0.,
                points: VecDeque::from([u.position]),
            });
        }
        self.blinked.clear();
    }

    pub(super) fn finish_step(&mut self, field: &Snapshot, cursor: u64, scene: &Scene) {
        self.record_slow_strips(field);
        let mut paths = ShotPaths::new();
        for shot in &field.projectiles {
            if shot.source_kind != "jack_in_the_box" {
                continue;
            }
            if let Some(target) = scene.units.get(&shot.target) {
                let mut path = self.shot_paths.remove(&shot.id).unwrap_or_default();
                // Keep up to one second, including the longest smoke births. Lab
                // edits at the same tick replace the endpoint instead of appending.
                path.retain(|(t, _, _)| *t < field.tick && *t + 20 >= field.tick);
                path.push((field.tick, shot.position, target.point));
                paths.insert(shot.id, path);
            }
        }
        self.shot_paths = paths;
        self.tap_directions.clear();
        self.contacts.retain(|(expires, _)| field.tick < *expires);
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
                        "tick": field.tick, "seq": cursor,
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
                        "tick": field.tick, "seq": cursor,
                        "fact": {"kind": "poolShieldBreak", "data": u.id}
                    }),
                ));
            }
        }
        self.pool_shields = shields;
        self.solar_shields = solar;
        self.spell_tails
            .retain(|(_, expires, _)| field.tick < *expires);
        self.impact_tails
            .retain(|(expires, _)| field.tick < *expires);
    }

    pub(super) fn impact_tails(&self) -> impl Iterator<Item = &Value> {
        self.impact_tails.iter().map(|(_, impact)| impact)
    }
    pub(super) fn spell_tails(&self, tick: u64) -> impl Iterator<Item = &Value> {
        self.spell_tails
            .iter()
            .filter_map(move |(end, _, spell)| (tick >= *end).then_some(spell))
    }
}
