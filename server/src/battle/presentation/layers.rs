//! Seat-local phase edges enter the reliable window. A reconnect receives the elapsed phase.
use clash_battle_core::{AudioState, Fact, Id, Point, Snapshot, Team};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy)]
struct Layer {
    state: AudioState,
    owner: Id,
    form: bool,
    team: Team,
    start: u64,
    muted: bool,
    dance_order: Option<(Id, u64, u64)>,
}

fn muted_in_stasis(name: &str) -> bool {
    !matches!(name, "stasis_target" | "sanctuary")
}

impl Layer {
    fn cue(self, phase: &str) -> Value {
        json!({"kind":self.state.kind,"owner":self.owner,"team":self.team.index(),"form":self.form,
            "phase":phase,"position":self.state.position,"key":self.start})
    }
}
#[derive(Default)]
pub(super) struct Layers {
    current: BTreeMap<(Id, &'static str, &'static str), Layer>,
    // Both persistent missile events shuffle three takes per global container.
    // A new listener only needs the earlier public draws in the same round.
    flight_rounds: BTreeMap<&'static str, Vec<(Id, u64)>>,
    pub(super) flight_prefix: BTreeMap<Id, Vec<(Id, u64)>>,
    // The dance containers exclude all other takes in a full round. The
    // first public cue seeds the order, then every F0 advances one place.
    dances: BTreeMap<&'static str, (Id, u64, u64)>,
    last_tick: Option<u64>,
}
impl Layers {
    fn flights(&mut self, field: &Snapshot) {
        let mut next = BTreeMap::new();
        for shot in &field.projectiles {
            if shot.volley.is_some() || !matches!(shot.source_kind, "sun_disc" | "jack_in_the_box")
            {
                continue;
            }
            let prefix = self.flight_prefix.remove(&shot.id).unwrap_or_else(|| {
                let round = self.flight_rounds.entry(shot.source_kind).or_default();
                let prefix = round.clone();
                round.push((shot.id, shot.born));
                if round.len() == 3 {
                    round.clear();
                }
                prefix
            });
            next.insert(shot.id, prefix);
        }
        self.flight_prefix = next;
    }

    pub fn snapshot(&self) -> Vec<Value> {
        self.current
            .values()
            .filter(|l| !l.muted)
            .filter_map(|l| {
                let mut v = l.cue(l.state.family.sustain?);
                v["loop"] = json!(l.state.looping);
                if let Some(order) = l.dance_order {
                    v["danceOrder"] = json!(order);
                }
                if let Some(release) = l.state.release {
                    v["release"] = json!(release);
                }
                Some(v)
            })
            .collect()
    }
    pub fn advance(
        &mut self,
        field: &Snapshot,
        last: &super::scene::Scene,
        facts: &[clash_battle_core::Event],
    ) -> Vec<Value> {
        self.flights(field);
        let mut next = BTreeMap::new();
        let mut sounds = Vec::new();
        let casts: BTreeSet<_> = facts
            .iter()
            .filter_map(|e| match e.fact {
                Fact::Cast { caster, .. } => Some(caster),
                _ => None,
            })
            .collect();
        let cancelled: BTreeSet<_> = facts
            .iter()
            .filter_map(|e| match e.fact {
                Fact::CastInterrupted { id, start, .. } => Some((id, start)),
                _ => None,
            })
            .collect();
        let in_stasis: BTreeSet<_> = field
            .units
            .iter()
            .filter(|u| u.controls.contains(&clash_battle_core::Control::Stasis))
            .map(|u| u.id)
            .collect();
        for u in &field.units {
            for &state in &u.audio_states {
                let key = (u.id, state.kind, state.name);
                let old = self.current.remove(&key);
                let form = u.form_changed && u.audio_kind == state.kind;
                let mut layer = Layer {
                    state,
                    owner: u.id,
                    form,
                    team: u.team,
                    start: field.tick,
                    muted: in_stasis.contains(&u.id) && muted_in_stasis(state.name),
                    dance_order: None,
                };
                // Use the same entrance as SpawnSplat, including after a late
                // first snapshot or separation of overlapping gate children.
                if let ("deploy", Some(landing)) = (state.name, u.visual.void_birth_origin) {
                    layer.start = u.deploy_start;
                    layer.state.position = landing;
                }
                let continuing = old.filter(|old| {
                    old.state.serial == state.serial && old.state.family == state.family
                });
                if let Some(old) = continuing {
                    layer.start = old.start;
                    layer.dance_order = old.dance_order;
                } else {
                    if state.name == "mend" {
                        layer.start = state.serial;
                        let order =
                            self.dances
                                .entry(state.kind)
                                .or_insert((u.id, state.serial, 0));
                        layer.dance_order = Some(*order);
                        order.2 += 1;
                    }
                    if let Some(old) = old.filter(|old| !old.muted && !layer.muted) {
                        sounds.extend(old.state.family.end.iter().map(|cue| old.cue(cue)));
                    }
                    if (state.action
                        || (state.name == "active_buff" && state.serial != 0)
                        || matches!(
                            state.name,
                            "heal_aura"
                                | "persistent_area"
                                | "explosive_shield"
                                | "haste_aura"
                                | "lightning_shield"
                                | "solar_aegis"
                                | "golden_aegis"
                                | "stasis_target"
                        ))
                        && state.serial <= field.tick
                    {
                        layer.start = state.serial;
                    }
                    let just_cast =
                        state.action && casts.contains(&u.id) && state.name == u.cast_action;
                    // Workbench casts can arrive with the following step. Keep
                    // their actual onset for seeking, without dropping a live
                    // start cue or replaying it from a snapshot without facts.
                    let live_buff = state.name == "active_buff"
                        && casts.contains(&u.id)
                        && layer.start == u.cast_start;
                    if !layer.muted
                        && !just_cast
                        && state.name != "deploy"
                        && (layer.start == field.tick || live_buff)
                    {
                        sounds.extend(state.family.start.iter().map(|cue| layer.cue(cue)));
                    }
                }
                for (offset, phase) in &state.family.timed {
                    if !layer.muted
                        && layer.start + offset == field.tick
                        && (continuing.is_none() || self.last_tick != Some(field.tick))
                    {
                        let mut cue = layer.cue(phase);
                        cue["timed"] = json!(true);
                        sounds.push(cue);
                    }
                }
                next.insert(key, layer);
            }
        }
        let visible: BTreeMap<Id, Point> = field.units.iter().map(|u| (u.id, u.position)).collect();
        for (key, mut old) in std::mem::replace(&mut self.current, next) {
            if let Some(&pos) = visible.get(&old.owner) {
                if old.state.name != "sanctuary" {
                    old.state.position = pos;
                }
                // The 3.412 s rebirth take runs through a successful hatch.
                // Preserve its identity and offset, including for a late join.
                // A shattered egg never enters this tail.
                if (old.state.kind, old.state.name) == ("anivia_egg", "revival") {
                    if facts.iter().any(|e| {
                        matches!(e.fact,
                        Fact::FormChanged {id, from: "anivia_egg", to: "anivia"} if id == old.owner)
                    }) {
                        old.state.release = Some(old.start + 69);
                    }
                    if old.state.release.is_some_and(|end| field.tick < end) {
                        old.muted = in_stasis.contains(&old.owner);
                        self.current.insert(key, old);
                        continue;
                    }
                }
                let stopped = old.state.action && (cancelled.contains(&(old.owner, old.state.serial))
                    || facts.iter().any(|e| matches!(e.fact,
                        Fact::Controlled(id, clash_battle_core::Control::Freeze | clash_battle_core::Control::Stasis) if id == old.owner)));
                // Use isolation on the expiry tick, just like the simulation.
                // A layer removed while muted cannot return on a later exit.
                if !stopped && !(in_stasis.contains(&old.owner) && muted_in_stasis(old.state.name))
                {
                    sounds.extend(old.state.family.end.iter().map(|cue| old.cue(cue)));
                }
            } else if matches!(
                old.state.name,
                "continuous_attack" | "lightning_shield" | "solar_aegis" | "golden_aegis"
            ) && last.units.contains_key(&old.owner)
                && facts.iter().any(|e| e.fact == Fact::Died(old.owner))
            {
                sounds.extend(old.state.family.end.iter().map(|cue| old.cue(cue)));
            }
        }
        self.last_tick = Some(field.tick);
        sounds
    }
}
