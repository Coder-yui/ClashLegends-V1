//! Seat-visible effects that outlive their original event. Keep their start tick
//! and projection inputs for seeking, before attaching any one-shot audio.
use super::scene::{Pose, Scene};
use clash_battle_core::{Control, Event, Fact, Id, Point, Snapshot, Trajectory};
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

// Only visible steps can seed detached flight particles. Once the projectile
// retires, the baseline also needs its release socket and last public aim.
pub(super) type ShotPaths = BTreeMap<Id, Vec<ShotSample>>;

#[derive(Clone, serde::Serialize)]
pub(super) struct ShotSample(
    u64,
    Point,
    Point,
    // Release precedes crowd separation. The rendered socket uses the
    // final public position and the owner's own hit reaction.
    #[serde(skip_serializing_if = "Option::is_none")] Option<(Point, Option<u64>)>,
);

#[derive(serde::Serialize)]
pub(super) struct ShotTail {
    stop: u64,
    shot: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    aim: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    defended: Option<Point>,
    #[serde(skip)]
    expires: u64,
}

struct Flight {
    release: Value,
    bounce: u8,
    target: Option<Pose>,
    defended: Option<Point>,
    linger: u64,
}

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

// Only contacts with delayed, detached particles or a changing bind
// weight need more than the centre at impact. Keep only the steps that
// bracket their last birth or the end of their motion contribution.
fn receiver_steps(kind: &str, attack: &clash_battle_core::AttackContext) -> u64 {
    match kind {
        "blitzcrank" if attack.empowered => 4, // Sparks through 0.2 s
        "darius" if !attack.empowered => 2,
        "garen" => 2,
        "twitch" if attack.buff => 3,
        "blitzcrank" | "kassadin" | "xin" | "voidmite" => 1,
        "sett" if attack.segment % 2 == 1 => 1,
        // 1/60 s initial burst, then weight goes to zero at 50% of
        // 0.25 s (Jax) or 10% of at most 0.65 s (Ornn).
        // Ashe's two arrow rings fall from 1 to 0 over 0.1 s,
        // starting within the first 1/60 s. Keep the turn in between.
        "ashe" | "jax" => 3,
        "ornn" => 2,
        _ => 0,
    }
}

pub(super) struct Contact {
    expires: u64,
    pub(super) event: Arc<Value>,
    trace: Option<(Id, u64)>,
}
impl Contact {
    fn sample(&mut self, tick: u64, scene: &Scene) {
        let Some((id, until)) = self.trace else {
            return;
        };
        if tick > until {
            self.trace = None;
            return;
        }
        if tick <= self.event["tick"].as_u64().unwrap() {
            return;
        }
        // Death and concealment both end the public path. A later reveal
        // must not fill the interval with the victim's new position.
        let Some(body) = scene.units.get(&id) else {
            Arc::make_mut(&mut self.event)["receiver"]["closed"] = json!(true);
            self.trace = None;
            return;
        };
        let receiver = &mut Arc::make_mut(&mut self.event)["receiver"];
        let path = receiver
            .as_object_mut()
            .unwrap()
            .entry("path")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .unwrap();
        if path.last().is_some_and(|last| last[0] == tick) {
            path.pop();
        }
        path.push(json!([tick, body.point.x, body.point.y, body.radius]));
    }
}

#[derive(Default)]
pub(super) struct Visuals {
    pub(super) shot_paths: ShotPaths,
    flying: BTreeMap<Id, Flight>,
    pub(super) shot_tails: BTreeMap<Id, Arc<ShotTail>>,
    pub(super) slow_strips: Vec<SlowStrip>,
    blinked: BTreeSet<Id>,
    // Per-step aim, shared by a thrust and its individual impacts.
    tap_directions: BTreeMap<(u64, Id), Point>,
    pool_shields: BTreeSet<Id>,
    solar_shields: BTreeSet<Id>,
    spell_tails: Vec<(u64, u64, Value)>,
    impact_tails: Vec<(u64, Value)>,
    // Frequent contacts are sent only on a baseline or a standalone lab frame.
    pub(super) contacts: Vec<Contact>,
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
            | Fact::SpellContact {
                key: "rewind_hit",
                target,
                ..
            }
            | Fact::ActionPhase {
                phase:
                    "counter_strike:hit"
                    | "charge:hit"
                    | "aftershock:hit"
                    | "fright:hit"
                    | "@wave_hit"
                    | "@zone_hit"
                    | "attack_wave:hit"
                    | "attack_wave:followup",
                target: Some(target),
                ..
            }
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
            // These are one-shot bindings. Rebuild them only on a baseline,
            // with the original sequence and before sound selection. Keep the
            // exact endpoint for non-looping particles (age <= duration).
            Fact::Spawned(id)
                if unit(id).is_some_and(|p| {
                    matches!(p.kind, "sand_soldier" | "shurima_guard" | "xin")
                }) =>
            {
                let birth = unit(id).unwrap();
                item["effectSource"] = effect_source(id, birth);
                baseline_only = true;
                if birth.kind == "xin" {
                    41
                } else {
                    36
                }
            }
            Fact::Cast {
                caster,
                skill: Some("kayn.reaping-slash"),
                ..
            } => {
                // Keep the visible cast for the same 24 ticks as the crystal
                // badge. A hidden use has only the public skill ID. Never
                // attach private hand progress or replay its sound or dash.
                let Some(owner) = unit(caster) else { return };
                item["fact"]["data"]["source_kind"] = json!(owner.kind);
                item["fact"]["data"]["sourceTeam"] = json!(owner.team.index());
                baseline_only = true;
                24
            }
            Fact::Cast {
                skill: Some(skill), ..
            } if matches!(
                skill,
                "garen.decisive-strike"
                    | "masteryi.highlander"
                    | "scuttle_crab.humility"
                    | "sion.soul-furnace"
            ) =>
            {
                baseline_only = true;
                match skill {
                    "scuttle_crab.humility" => 61,
                    "sion.soul-furnace" => 23,
                    _ => 41,
                }
            }
            Fact::Fired(owner, target, _)
            | Fact::AttackReleased {
                source: owner,
                target,
                missed: true,
                ..
            } if unit(owner).is_some_and(|u| u.kind == "jinx") => {
                let shooter = unit(owner).unwrap();
                let mut source = effect_source(owner, shooter);
                source["form"] = json!(shooter.attack.form);
                source["segment"] = json!(shooter.attack.segment);
                item["effectSource"] = source;
                if let Some(t) = unit(target) {
                    item["receiver"] = json!({"x": t.point.x, "y": t.point.y, "radius": t.radius,
                        "air": t.air, "structure": t.structure, "facing": t.facing});
                }
                baseline_only = true;
                41
            }
            Fact::SkillImpact {
                skill: "sett.haymaker",
                ..
            } => {
                baseline_only = true;
                61
            }
            Fact::SpellContact {
                key: "rewind_hit", ..
            } => {
                baseline_only = true;
                101
            }
            Fact::Spawned(id) if unit(id).is_some_and(|p| matches!(p.kind, "imp" | "voidling")) => {
                let birth = unit(id).unwrap();
                item["effectSource"] = effect_source(id, birth);
                baseline_only = true;
                // Detached ground bursts stay at each child's first visible pose.
                // GhoulActivate has a 3 s track, Malzahar W lasts 1.5 s.
                if birth.kind == "imp" {
                    60
                } else {
                    30
                }
            }
            Fact::Summoned { child, .. } if unit(child).is_some_and(|p| p.kind == "voidling") => {
                baseline_only = true;
                40 // Avatar1 follows the individual summoned body for two seconds.
            }
            Fact::ActionPhase {
                source,
                phase: "summon:start",
                ..
            } if source.kind == "malzahar" => {
                baseline_only = true;
                70 // Portal close starts after 30 steps and lasts up to 40 more.
            }
            Fact::ActionPhase {
                source,
                phase: "@impact",
                ..
            } if source.kind == "aurelionsol" => {
                baseline_only = true;
                81 // Both four-second tracks include the exact final sample.
            }
            Fact::ActionPhase {
                source,
                phase: phase @ ("@zone_hit" | "@zone_full" | "@zone_end" | "revival:hatch"),
                ..
            } if source.kind == "anivia" => {
                baseline_only = true;
                match phase {
                    "@zone_full" => 60,
                    "revival:hatch" => 40,
                    _ => 20,
                }
            }
            Fact::ActionPhase {
                source,
                phase: "@wave_hit",
                target: Some(_),
                ..
            } if source.kind == "aurelionsol" => {
                baseline_only = true;
                40 // Each target has its own R_Tar_Shockwave, even after the ring ends.
            }
            Fact::ActionPhase {
                phase: "attack_wave:hit" | "attack_wave:followup",
                target: Some(_),
                ..
            } => {
                baseline_only = true;
                40 // Kayle's wave contacts outlive the projectile and the caster.
            }
            Fact::Blinked(id, _) => {
                self.blinked.insert(id);
                0
            }
            Fact::ActionPhase {
                source,
                phase: phase @ ("aftershock:explode" | "aftershock:hit"),
                ..
            } if source.kind == "target_dummy" => {
                baseline_only = true;
                if phase == "aftershock:hit" {
                    14 // Two bound flashes and detached sparks, at most 0.7 s.
                } else {
                    60
                }
            }
            Fact::Summoned { source, .. }
                if current
                    .units
                    .get(&source)
                    .is_some_and(|p| p.kind == "void_gate") =>
            {
                // BirthSpit only belongs to a living gate. Void Burst keeps
                // the children's entrance clocks and the gate's death below.
                baseline_only = true;
                52
            }
            Fact::Died(id)
                if unit(id).is_some_and(|p| p.kind == "void_gate")
                    || (!current.leaps.contains_key(&id)
                        && unit(id).is_some_and(|p| {
                            matches!(p.kind, "void_spawn" | "void_spawn_single")
                        })) =>
            {
                // Death outlives the body. Capture only the visible pose.
                if !current.units.contains_key(&id) {
                    item["effectSource"] = effect_source(id, &previous.units[&id]);
                }
                baseline_only = true;
                44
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
                if caster.kind == "nocturne" {
                    41
                } else {
                    40
                }
            }
            Fact::ProjectileHit {
                path: clash_battle_core::ContactPath::Ground,
                ..
            } => 0,
            Fact::ProjectileDefended {
                projectile,
                path: clash_battle_core::ContactPath::Homing | clash_battle_core::ContactPath::First,
                position,
                ..
            } => {
                // Stop only an existing, visible trail. A defense is not a
                // successful hit, so never replay the fact as a contact.
                if let Some(flight) = self.flying.get_mut(&projectile) {
                    flight.defended = Some(position);
                }
                0
            }
            Fact::ProjectileHit { .. } | Fact::EffectBlocked(_) => {
                baseline_only = true;
                // The browser samples non-looping contacts through age 2.0
                // inclusive. Teemo's smoke ring may still draw on step 40.
                41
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
            Fact::ActionPhase {
                phase: "fright:hit",
                target: Some(_),
                ..
            } => {
                baseline_only = true;
                40 // Shaco_Base_W_box_hit has a two-second published track.
            }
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
            } => 57, // Locket still draws its last motes at age 2.8 s.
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
            Fact::ActionPhase { source, phase, .. } if !source.spell => {
                baseline_only = true;
                match (source.kind, phase) {
                    ("xin", "charge:hit") => 121,
                    ("ekko", "active:land") => 101,
                    ("kassadin", "active:land") => 61,
                    ("jax", "counter_strike:explode" | "counter_strike:hit")
                    | ("malphite", "active:impact" | "deployment_shield:break") => 81,
                    ("kayn" | "kayn_slayer" | "kayn_assassin", "active:spin")
                    | ("ornn", "charge:impact") => 41,
                    ("sion", "shield:explode") => 27,
                    _ => 0,
                }
            }
            _ => 0,
        };
        if let Fact::ActionPhase { source, phase, .. } = event.fact {
            if phase.starts_with('@') {
                item["fact"]["data"]["phase"] = json!(source.phase_name(phase));
            }
        }
        if baseline_only && lifetime > 0 {
            let trace = match event.fact {
                Fact::Damage {
                    source,
                    target,
                    contact: Some(hit),
                    ..
                } => unit(source).map(|caster| (target, receiver_steps(caster.kind, &hit))),
                Fact::ProjectileHit {
                    source_kind,
                    target,
                    attack,
                    ..
                } => Some((target, receiver_steps(source_kind, &attack))),
                _ => None,
            }
            .filter(|(_, steps)| *steps > 0 && receiver.is_some())
            .map(|(target, steps)| {
                let until = event.tick + steps;
                item["receiver"]["through"] = json!(until);
                (target, until)
            });
            self.contacts.push(Contact {
                expires: event.tick + lifetime,
                event: Arc::new(item.clone()),
                trace,
            });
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

    fn record_flights(
        &mut self,
        field: &Snapshot,
        scene: &Scene,
        motion: &super::motion::MotionHistory,
    ) {
        self.shot_tails.retain(|_, tail| field.tick < tail.expires);
        let mut flying = BTreeMap::new();
        for shot in &field.projectiles {
            // Preserve one second of visible positions. Zero means only the
            // in-flight path is needed. Sona's wave sheds particles for 1.5 s.
            let linger = match shot.source_kind {
                "jack_in_the_box" | "anivia" => 0,
                "sona" if shot.volley.is_some() => 30,
                // Hold the release height while Wild Cards' hit is visible,
                // and the original weapon while Jinx's muzzle flash remains.
                "twisted_fate" if shot.volley.is_some() => 41,
                "jinx" => 41,
                // All rebounds share one id. Sparks last at most one
                // second after the last contact, independent of hit VFX.
                "ziggs" => 20,
                "sona" | "ivern" | "samira" | "tristana" | "twisted_fate" => 0,
                "ashe" | "missfortune" | "sivir" | "sun_disc" | "teemo" | "twitch" => 9,
                "corki" | "kayle_ranged" | "lulu" | "malzahar" | "pix" | "pix_single" => 9,
                _ => continue,
            };
            let target = scene.units.get(&shot.target).copied();
            if shot.target != 0 && target.is_none() && matches!(shot.trajectory, Trajectory::Homing)
            {
                continue;
            }
            // A public line or ground shot can outlive its initial target.
            // Its own coordinates are sufficient. Never look up a hidden aim.
            let path = self.shot_paths.entry(shot.id).or_default();
            let bounce = shot.trajectory.bounce_index();
            // Each Ziggs bounce replaces the previous emitter with a new
            // local clock. Never seed the new emitter with the old arc.
            if self
                .flying
                .get(&shot.id)
                .is_some_and(|f| f.bounce != bounce)
            {
                self.flying.remove(&shot.id);
                path.clear();
            }
            path.retain(|s| s.0 < field.tick && s.0 + 20 >= field.tick);
            let pose = scene
                .units
                .get(&shot.owner)
                .filter(|_| field.tick == shot.born)
                .and_then(|p| {
                    let hit = motion
                        .release_hit(shot.owner)
                        .filter(|t| shot.born < *t + 3);
                    (hit.is_some() || p.point != shot.origin).then_some((p.point, hit))
                });
            path.push(ShotSample(
                field.tick,
                shot.position,
                target.map_or(shot.origin, |t| t.point),
                pose,
            ));
            if linger > 0 {
                self.shot_tails.remove(&shot.id);
                let release = self
                    .flying
                    .remove(&shot.id)
                    .map_or_else(|| crate::battle::frame::shot(shot), |flight| flight.release);
                flying.insert(
                    shot.id,
                    Flight {
                        release,
                        bounce,
                        target,
                        defended: None,
                        linger,
                    },
                );
            }
        }
        for (id, flight) in std::mem::replace(&mut self.flying, flying) {
            let Some(last) = self.shot_paths.get(&id).and_then(|path| path.last()) else {
                continue;
            };
            let mut shot = flight.release;
            shot["position"] = json!(last.1);
            let aim = flight
                .target
                .map(|p| json!({"x":p.point.x, "y":p.point.y, "radius":p.radius, "air":p.air}));
            self.shot_tails.insert(
                id,
                Arc::new(ShotTail {
                    shot,
                    aim,
                    defended: flight.defended,
                    stop: field.tick,
                    expires: field.tick + flight.linger,
                }),
            );
        }
        self.shot_paths
            .retain(|id, _| scene.shots.contains_key(id) || self.shot_tails.contains_key(id));
    }

    pub(super) fn finish_step(
        &mut self,
        field: &Snapshot,
        cursor: u64,
        scene: &Scene,
        motion: &super::motion::MotionHistory,
    ) {
        self.record_slow_strips(field);
        self.record_flights(field, scene, motion);
        self.tap_directions.clear();
        self.contacts.retain_mut(|contact| {
            contact.sample(field.tick, scene);
            field.tick < contact.expires
        });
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
