//! Seat-local animation inputs for seeks and reconnects. Store changes, never
//! skeletons, commands or an unfiltered world snapshot. No event cursor here.
use clash_battle_core::{
    Activity, AttackTiming, Control, Id, Point, Snapshot, UnitView, VisualState,
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::Arc,
};

const MAX_CHANGES: usize = 24;
const DEATH_TICKS: u64 = 96;

#[derive(PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    activity: Activity,
    since: u64,
    movement_rate: u16,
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
}

#[derive(Default, Clone, Serialize)]
pub(super) struct MotionHistory(BTreeMap<Id, Track>);

impl MotionHistory {
    pub fn advance(
        &mut self,
        field: &Snapshot,
        dead: &BTreeSet<Id>,
        same_tick: bool,
        visible: impl Fn(&Id) -> bool,
    ) {
        let tick = field.tick;
        for id in dead {
            if let Some(track) = self.0.get_mut(id) {
                track
                    .death
                    .get_or_insert_with(|| (tick, track.last.clone()));
            }
        }
        // Leaving visibility without a public death drops all history.
        self.0.retain(|id, track| match &track.death {
            Some((start, _)) => tick < start + DEATH_TICKS,
            None => visible(id),
        });
        for u in &field.units {
            // Structures have their own state/debris snapshots.
            if u.structure || tick < u.deploy_start {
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
            });
            if track.death.take().is_some()
                || track.last.kind != body.kind
                || track.last.alternate_form != body.alternate_form
                || track.last.deploy_start != body.deploy_start
            {
                track.keys.clear();
            }
            track.last = body;
            let input = Input::new(u);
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
        field.tick += 1;
        stream.advance(
            &field,
            &[Event {
                tick: field.tick,
                sequence: 1,
                fact: Fact::Died(id),
            }],
            &[],
        );
        let retired = json!(stream.history().since(None));
        assert_eq!(retired["motion"][&key]["death"][0], field.tick);
        assert_eq!(retired["motion"][&key]["keys"].as_array().unwrap().len(), 1);
        assert_eq!(retired["events"], json!([]));
        field.tick += DEATH_TICKS;
        stream.advance(&field, &[], &[]);
        assert!(json!(stream.history().since(None))["motion"]
            .get(&key)
            .is_none());
    }
}
