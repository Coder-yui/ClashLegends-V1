//! Seat-local animation inputs for seeks and reconnects. Store changes, never
//! skeletons, commands or an unfiltered world snapshot. No event cursor here.
use clash_battle_core::{
    Activity, AttackTiming, Control, Id, Point, Snapshot, UnitView, VisualState,
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, VecDeque},
    sync::Arc,
};

const MAX_CHANGES: usize = 24;
const DEATH_TICKS: u64 = 96;
// A bounded reconstruction window. The browser clips it to the actual
// animation duration and holds it at the captured time while frozen.
const REACTION_TICKS: u64 = 96;
type Reaction = (&'static str, u64, u64);

pub(super) fn body_action(fact: &clash_battle_core::Fact) -> Option<(Id, &'static str)> {
    use clash_battle_core::Fact;
    match fact {
        Fact::Damage {
            target,
            lost,
            killed: false,
            ..
        } if *lost > 0 => Some((*target, "hit")),
        Fact::Summoned { source, .. } => Some((*source, "summon")),
        _ => None,
    }
}

#[derive(PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    activity: Activity,
    since: u64,
    movement_rate: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    rate_since: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body_action: Option<Reaction>,
    controls: Vec<Control>,
    #[serde(skip_serializing_if = "Option::is_none")]
    frozen_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attack: Option<AttackTiming>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skill: Option<&'static str>,
    cast_start: u64,
    cast_end: u64,
    impact_tick: u64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    hidden: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    dormant: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    in_flight: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    knocked_back: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<Id>,
    visual: VisualState,
}

impl Input {
    fn new(u: &UnitView) -> Self {
        let held = u.frozen_pose.as_deref();
        let v = held.map_or(&u.visual, |p| &p.visual);
        Self {
            rate_since: None,
            body_action: None,
            activity: held.map_or(u.activity, |p| p.activity),
            since: held.map_or(u.since, |p| p.since),
            movement_rate: held.map_or(u.movement_rate, |p| p.movement_rate),
            controls: held.map_or(&u.controls, |p| &p.controls).clone(),
            frozen_at: held.map(|p| p.tick),
            attack: held.map_or(u.attack, |p| p.attack),
            skill: held.map_or(u.skill, |p| p.skill),
            cast_start: held.map_or(u.cast_start, |p| p.cast_start),
            cast_end: held.map_or(u.cast_end, |p| p.cast_end),
            impact_tick: held.map_or(u.impact_tick, |p| p.impact_tick),
            hidden: u.hidden,
            dormant: u.dormant,
            in_flight: held.map_or(u.in_flight, |p| p.in_flight),
            knocked_back: held.map_or(u.knocked_back, |p| p.knocked_back),
            target: u.target.filter(|_| u.activity == Activity::Channeling),
            // Whitelist the fields read by motionFor. In particular do not
            // retain world positions, private loadouts or damage recipients.
            visual: VisualState {
                action: v.action,
                pose_stop: v.pose_stop,
                control_starts: v.control_starts.clone(),
                stance: v.stance,
                swing_playback: v.swing_playback.clone(),
                form_start: v.form_start,
                form_ticks: v.form_ticks,
                weapon_swap_start: v.weapon_swap_start,
                active_form: v.active_form,
                sword_draw: v.sword_draw,
                sword_fold: v.sword_fold,
                sword_drawn_until: v.sword_drawn_until,
                sword_landing: v.sword_landing,
                sword_swing: v.sword_swing,
                deathbringer_ready: v.deathbringer_ready,
                cast_action: v.cast_action,
                immune: v.immune,
                empowered: v.empowered,
                buff: v.buff,
                charge: v.charge,
                terrain: v.terrain,
                full: v.full,
                reload: v.reload,
                ..Default::default()
            },
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Body {
    kind: &'static str,
    team: usize,
    alternate_form: bool,
    x: f64,
    y: f64,
    facing: Point,
    radius: f64,
    deploy_start: u64,
    ready_tick: u64,
}

#[derive(Clone, Serialize)]
pub(super) struct Track {
    keys: VecDeque<(u64, Arc<Input>)>,
    #[serde(skip)]
    last: Body,
    #[serde(skip_serializing_if = "Option::is_none")]
    death: Option<(u64, Body)>,
    // Baselines only. Reconstruct the current flash / roll without a
    // second damage event, its attacker or any sound.
    #[serde(skip_serializing_if = "Option::is_none")]
    hit: Option<u64>,
}

#[derive(Default, Clone, Serialize)]
pub(super) struct MotionHistory(BTreeMap<Id, Track>);

impl MotionHistory {
    pub(super) fn pose_fields(&self, id: Id, unit: &mut serde_json::Value) {
        if let Some((_, pose)) = self.0.get(&id).and_then(|track| track.keys.back()) {
            if let Some(since) = pose.rate_since {
                unit["rateSince"] = serde_json::json!(since);
            }
            if let Some(action) = pose.body_action {
                unit["bodyAction"] = serde_json::json!(action);
            }
        }
    }
    pub fn advance(
        &mut self,
        field: &Snapshot,
        dead: &BTreeMap<Id, u64>,
        same_tick: bool,
        reactions: &BTreeMap<Id, Reaction>,
        visible: impl Fn(&Id) -> bool,
    ) {
        let tick = field.tick;
        // A snapshot can arrive a step after a public death. Match the
        // live cue's origin for both the clip and attached emitter tails.
        for (id, &at) in dead {
            if let Some(track) = self.0.get_mut(id) {
                track.hit = None;
                track.death.get_or_insert_with(|| (at, track.last.clone()));
            }
        }
        // Leaving visibility without a public death drops all history.
        self.0.retain(|id, track| match &track.death {
            Some((start, _)) => tick < start + DEATH_TICKS,
            None => visible(id),
        });
        for u in &field.units {
            // Lane towers and the nexus reconstruct their own staged debris.
            // Ordinary buildings use the same action history as troops.
            if matches!(u.kind, "princess_tower" | "nexus") || tick < u.deploy_start {
                continue;
            }
            let body = Body {
                kind: u.kind,
                team: u.team.index(),
                alternate_form: u.form_changed,
                x: u.position.x,
                y: u.position.y,
                facing: u.facing,
                radius: u.radius,
                deploy_start: u.deploy_start,
                ready_tick: u.ready_tick,
            };
            let track = self.0.entry(u.id).or_insert_with(|| Track {
                keys: VecDeque::new(),
                last: body.clone(),
                death: None,
                hit: None,
            });
            // The mobile effigy keeps the same rig and mixer. A switch during
            // recovery must retain the previous channel-to-idle transition.
            let same_effigy = track.last.kind == "scarecrow" && body.kind == "fiddlesticks";
            if track.death.take().is_some()
                || track.last.deploy_start != body.deploy_start
                || (!same_effigy
                    && (track.last.kind != body.kind
                        || track.last.alternate_form != body.alternate_form))
            {
                track.keys.clear();
                track.hit = None;
            }
            // ActorModel.hit accepts at most one reaction in four host steps.
            if track.hit.is_none_or(|at| tick >= at + 4) {
                track.hit = reactions
                    .get(&u.id)
                    .and_then(|&(action, at, _)| (action == "hit" && tick < at + 4).then_some(at));
            }
            track.last = body;
            let mut input = Input::new(u);
            let previous = track.keys.back().map(|(_, p)| p.as_ref());
            if let Some(prev) = previous {
                input.rate_since = if prev.movement_rate != input.movement_rate {
                    Some(tick)
                } else {
                    prev.rate_since
                };
            }
            let held = input.frozen_at;
            let interrupted = input.knocked_back || input.controls.contains(&Control::Stun);
            if !interrupted {
                let current = reactions.get(&u.id).copied().filter(|_| held.is_none());
                let prior = previous
                    .filter(|prev| held.is_some() || prev.frozen_at.is_none())
                    .and_then(|p| p.body_action);
                input.body_action = current.or(prior).filter(|&(name, at, _)| {
                    held.unwrap_or(tick) < at + REACTION_TICKS
                        && matches!(
                            (u.kind, name),
                            ("void_gate", "summon")
                                | (
                                    "powder_keg"
                                        | "target_dummy"
                                        | "training_dummy"
                                        | "training_unit_dummy",
                                    "hit"
                                )
                        )
                });
            }
            if track.keys.back().is_some_and(|(_, prev)| **prev == input) {
                continue;
            }
            // A paused lab edit happens after the step has already advanced
            // at the old rate. Retain that sample before replacing its input.
            if same_tick {
                if let Some((start, previous)) = track.keys.back() {
                    if *start < tick {
                        track.keys.push_back((tick, Arc::clone(previous)));
                    }
                }
            }
            track.keys.push_back((tick, Arc::new(input)));
            while track.keys.len() > MAX_CHANGES {
                track.keys.pop_front();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::battle::presentation::Stream;
    use clash_battle_core::{Arena, Battle, Event, Fact, Team, UnitDef};
    use serde_json::json;

    #[test]
    fn only_baselines_carry_bounded_visible_motion_and_a_real_death() {
        let mut world = Battle::new(Arena::classic()).unwrap();
        let id = world
            .spawn(Team::Blue, Point::new(300., 300.), UnitDef::melee())
            .unwrap();
        let key = id.to_string();
        let mut field = world.snapshot();
        let mut stream = Stream::default();
        for i in 1..=48 {
            field.tick = i;
            field.units[0].since = i;
            stream.advance(&field, &[], &[]);
        }
        let h = stream.history();
        assert!(json!(h.since(Some(h.cursor))).get("motion").is_none());
        let baseline = json!(h.since(None));
        assert_eq!(baseline["events"], json!([]));
        assert_eq!(
            baseline["motion"][&key]["keys"].as_array().unwrap().len(),
            MAX_CHANGES
        );
        assert!(baseline["motion"][&key].get("last").is_none());

        let saved = field.units.pop().unwrap();
        field.tick += 1;
        stream.advance(&field, &[], &[]);
        assert!(json!(stream.history().since(None))["motion"]
            .get(&key)
            .is_none());
        field.units.push(saved);
        stream.advance(&field, &[], &[]);
        field.units.clear();
        let died = field.tick;
        field.tick += 1;
        stream.advance(
            &field,
            &[Event {
                tick: died,
                sequence: 1,
                fact: Fact::Died(id),
            }],
            &[],
        );
        let retired = json!(stream.history().since(None));
        assert_eq!(retired["motion"][&key]["death"][0], died);
        assert_eq!(retired["motion"][&key]["keys"].as_array().unwrap().len(), 1);
        assert_eq!(retired["events"], json!([]));
        field.tick += DEATH_TICKS;
        stream.advance(&field, &[], &[]);
        assert!(json!(stream.history().since(None))["motion"]
            .get(&key)
            .is_none());
    }

    #[test]
    fn turret_history_keeps_the_full_sleep_cycle_before_the_first_attack() {
        let mut world = Battle::new(Arena::classic()).unwrap();
        let id = world
            .spawn(Team::Blue, Point::new(300., 300.), UnitDef::melee())
            .unwrap();
        let mut field = world.snapshot();
        field.units[0].kind = "evolution_turret";
        field.units[0].structure = true;
        let mut stream = Stream::default();
        for (tick, since, activity) in [
            (20, 20, Activity::Idle),
            (30, 30, Activity::Folding),
            (50, 50, Activity::Dormant),
            (51, 50, Activity::Dormant),
            (60, 60, Activity::Waking),
            (80, 80, Activity::Windup),
        ] {
            field.tick = tick;
            field.units[0].activity = activity;
            field.units[0].since = since;
            field.units[0].dormant = activity == Activity::Dormant;
            stream.advance(&field, &[], &[]);
        }
        let history = json!(stream.history().since(None));
        let keys = history["motion"][id.to_string()]["keys"]
            .as_array()
            .unwrap();
        assert_eq!(keys.len(), 5);
        for (key, name) in keys
            .iter()
            .zip(["Idle", "Folding", "Dormant", "Waking", "Windup"])
        {
            assert_eq!(key[1]["activity"], name);
            assert_eq!(key[1]["since"], key[0]);
            assert_eq!(
                key[1]["dormant"].as_bool().unwrap_or_default(),
                name == "Dormant"
            );
        }
    }

    #[test]
    fn baselines_only_carry_the_visible_hit_time_within_the_flinch_window() {
        let mut world = Battle::new(Arena::classic()).unwrap();
        let id = world
            .spawn(Team::Blue, Point::new(300., 300.), UnitDef::melee())
            .unwrap();
        let other = world
            .spawn(Team::Red, Point::new(380., 300.), UnitDef::melee())
            .unwrap();
        let mut field = world.snapshot();
        let mut stream = Stream::default();
        stream.advance(&field, &[], &[]);
        for (tick, source, expected) in [
            (1, Some(999), None),
            (2, Some(other), Some(2)),
            (3, Some(other), Some(2)),
            (5, None, Some(2)),
            (6, None, None),
            (7, Some(other), Some(7)),
        ] {
            field.tick = tick;
            let hits = source.map(|source| Event {
                tick,
                sequence: tick,
                fact: Fact::Damage {
                    source,
                    target: id,
                    contact: None,
                    secondary: false,
                    direction: None,
                    requested: 55,
                    lost: 55,
                    absorbed: 0,
                    killed: false,
                },
            });
            stream.advance(&field, hits.as_slice(), &[]);
            let history = stream.history();
            let base = json!(history.since(None));
            assert_eq!(base["events"], json!([]));
            assert_eq!(base["motion"][id.to_string()]["hit"].as_u64(), expected);
            assert!(base["motion"][other.to_string()].get("hit").is_none());
            assert!(json!(history.since(Some(history.cursor)))
                .get("motion")
                .is_none());
        }
    }

    #[test]
    fn visible_reactions_are_pose_inputs_and_never_replayed_facts() {
        let mut world = Battle::new(Arena::classic()).unwrap();
        let id = world
            .spawn(Team::Blue, Point::new(300., 300.), UnitDef::melee())
            .unwrap();
        let child = world
            .spawn(Team::Blue, Point::new(500., 300.), UnitDef::melee())
            .unwrap();
        for (kind, reaction) in [
            ("target_dummy", "hit"),
            ("powder_keg", "hit"),
            ("void_gate", "summon"),
        ] {
            let mut field = world.snapshot();
            field.units[0].structure = true;
            field.units[0].kind = kind;
            let mut stream = Stream::default();
            stream.advance(&field, &[], &[]);
            let fact = |other| {
                if reaction == "hit" {
                    Fact::Damage {
                        source: other,
                        target: id,
                        contact: None,
                        secondary: false,
                        direction: None,
                        requested: 3,
                        lost: 3,
                        absorbed: 0,
                        killed: false,
                    }
                } else {
                    Fact::Summoned {
                        source: id,
                        child: other,
                    }
                }
            };
            field.tick = 5;
            stream.advance(
                &field,
                &[Event {
                    tick: 5,
                    sequence: 55,
                    fact: fact(700),
                }],
                &[],
            );
            let mut state = json!({});
            stream.pose_fields(id, &mut state);
            assert!(state.get("bodyAction").is_none());
            field.tick = 10;
            stream.advance(
                &field,
                &[Event {
                    tick: 10,
                    sequence: 88,
                    fact: fact(child),
                }],
                &[],
            );
            let serial = stream.history().cursor;
            field.tick = 12;
            field.units[1].movement_rate = 500;
            stream.advance(&field, &[], &[]);
            stream.pose_fields(id, &mut state);
            assert_eq!(state["bodyAction"], json!([reaction, 10, serial]));
            let history = stream.history();
            let baseline = json!(history.since(None));
            assert_eq!(baseline["events"], json!([]));
            assert_eq!(
                baseline["motion"][id.to_string()]["keys"]
                    .as_array()
                    .unwrap()
                    .last()
                    .unwrap()[1]["bodyAction"],
                state["bodyAction"]
            );
            let mut moving = json!({});
            stream.pose_fields(child, &mut moving);
            assert_eq!(moving["rateSince"], 12);
            field.tick = 13;
            field.units[0].controls.push(Control::Stun);
            stream.advance(&field, &[], &[]);
            field.tick = 14;
            field.units[0].controls.clear();
            stream.advance(&field, &[], &[]);
            let mut state = json!({});
            stream.pose_fields(id, &mut state);
            assert!(state.get("bodyAction").is_none());
            field.tick = 15;
            stream.advance(
                &field,
                &[Event {
                    tick: 15,
                    sequence: 89,
                    fact: fact(child),
                }],
                &[],
            );
            field.tick += REACTION_TICKS;
            stream.advance(&field, &[], &[]);
            stream.pose_fields(id, &mut state);
            assert!(state.get("bodyAction").is_none());
        }
    }
}
