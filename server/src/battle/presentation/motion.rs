//! Seat-local animation inputs for seeks and reconnects. Store changes, never
//! skeletons, commands or an unfiltered world snapshot. No event cursor here.
use clash_battle_core::{
    Activity, AttackTiming, Control, Id, Point, Snapshot, UnitView, VisualState, TICKS_PER_SECOND,
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::Arc,
};

const MAX_CHANGES: usize = 24;
const DEATH_TICKS: u64 = 96;
// A bounded reconstruction window. The browser clips it to the actual
// animation duration and holds it at the captured time while frozen.
const REACTION_TICKS: u64 = 96;
// Skin0 LockRootOrientation through F2 at 30 fps, plus 0.3 s (9 frames).
const JAX_TURN_TICKS: u64 = (TICKS_PER_SECOND * (2 + 9)).div_ceil(30);
type Reaction = (&'static str, u64, u64);
// Visible root transforms for detached particles. Bone poses stay in the browser.
type SocketSample = (u64, Point, Point, f64, Option<u64>);

#[derive(Default)]
pub(super) struct Reactions {
    hits: BTreeMap<Id, u64>,
    head_hits: BTreeSet<Id>,
    fired_before_hit: BTreeSet<Id>,
    actions: BTreeMap<Id, Reaction>,
}

impl Reactions {
    pub(super) fn observe(&mut self, event: &clash_battle_core::Event, serial: u64) {
        use clash_battle_core::Fact;
        match event.fact {
            Fact::ProjectileHit {
                source_kind: "teemo",
                target,
                attack,
                ..
            } if attack.empowered => {
                self.head_hits.insert(target);
            }
            Fact::Damage {
                target,
                lost,
                killed: false,
                ..
            } => {
                // ActorModel.hit flashes even when a numeric shield absorbs
                // everything. Dedicated hit clips still require health loss.
                self.hits.insert(target, event.tick);
                if lost > 0 {
                    self.actions.insert(target, ("hit", event.tick, serial));
                }
            }
            Fact::Fired(owner, ..) if !self.hits.contains_key(&owner) => {
                self.fired_before_hit.insert(owner);
            }
            Fact::Summoned { source, .. } => {
                self.actions.insert(source, ("summon", event.tick, serial));
            }
            _ => {}
        }
    }
}

#[derive(PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    #[serde(skip_serializing_if = "Option::is_none")]
    ready_tick: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alternate_form: Option<bool>,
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
        let activity = held.map_or(u.activity, |p| p.activity);
        Self {
            // Resurrection sets a second deadline without a new deployment.
            // Using it on earlier frames would replace the final swing with Idle_In.
            ready_tick: (u.kind == "sion").then_some(u.ready_tick),
            alternate_form: matches!(u.kind, "jinx" | "sion").then_some(u.form_changed),
            rate_since: None,
            body_action: None,
            activity,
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
            // A freeze cancels the live channel. Its held pose still uses
            // the visible target as the animation key, just like live play.
            target: u.target.filter(|_| activity == Activity::Channeling),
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
                parallel_cast: v.parallel_cast,
                kayle_enrage: u.visual.kayle_enrage,
                immune: v.immune,
                empowered: v.empowered,
                buff: v.buff,
                charge: v.charge,
                terrain: v.terrain,
                full: v.full,
                reload: v.reload,
                reload_window: v.reload_window,
                slash: v.slash,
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

#[derive(Clone, Copy)]
struct EffectClock {
    field: &'static str,
    start: u64,
    released: Option<u64>,
    origin: Point,
    facing: Point,
}

impl EffectClock {
    fn observe(previous: Option<Self>, u: &UnitView, tick: u64) -> Option<Self> {
        // The shovel can outlive consumption, including a missed attack.
        // Keep its birth and release for one second plus the last 60 Hz step.
        if u.kind == "yorick" && !u.visual.empowered {
            let mut clock = previous?;
            let release = *clock.released.get_or_insert(tick);
            return (tick <= release + TICKS_PER_SECOND).then_some(clock);
        }
        // Reaching the cap and refreshing its decay deadline are separate.
        let field = match u.kind {
            "samira" | "sett" if u.visual.full => "fullSince",
            "ziggs" | "blitzcrank" | "yorick" if u.visual.empowered => "empoweredStart",
            "twitch" if u.hidden => "stealthStart",
            "twitch" if previous.is_some() => "stealthEnd",
            "missfortune" if u.visual.buff => "skillBuffStart",
            "missfortune" if previous.is_some() => "skillBuffEnd",
            _ => return None,
        };
        let stamp = previous
            .filter(|old| old.field == field && old.released.is_none())
            .unwrap_or(Self {
                field,
                released: None,
                start: if u.kind == "missfortune" && u.visual.buff {
                    u.visual.skill_buff_start.unwrap_or(tick)
                } else {
                    tick
                },
                origin: u.position,
                facing: u.facing,
            });
        match field {
            "stealthEnd" if tick > stamp.start + 9 => None,
            "skillBuffEnd" if tick > stamp.start + 42 => None,
            _ => Some(stamp),
        }
    }
}

// Streaks are emitted in world space. Keep their last visible roots when
// the movement buff ends without extending the buff or replaying its burst.
#[derive(Clone, Serialize)]
struct Streaks {
    start: u64,
    from: u64,
    points: VecDeque<(u64, Point, Point)>,
}

#[derive(Clone, Serialize)]
pub(super) struct Track {
    keys: VecDeque<(u64, Arc<Input>)>,
    #[serde(skip)]
    head_hit: Option<u64>,
    #[serde(skip_serializing_if = "VecDeque::is_empty")]
    scrape: VecDeque<SocketSample>,
    #[serde(rename = "idleTrail", skip_serializing_if = "VecDeque::is_empty")]
    idle_trail: VecDeque<SocketSample>,
    // The first attack-to-run heading can outlive the visible weapon trail.
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<(u64, Point)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    streaks: Option<Streaks>,
    #[serde(rename = "drainSource", skip_serializing_if = "VecDeque::is_empty")]
    drain_source: VecDeque<SocketSample>,
    #[serde(skip_serializing_if = "Option::is_none")]
    awaken: Option<SocketSample>,
    #[serde(skip_serializing_if = "VecDeque::is_empty")]
    drain: VecDeque<(u64, Point)>,
    #[serde(skip)]
    last: Body,
    // Frame-only visual transitions, independent of animation and resource
    // refreshes. Never infer a hidden enemy's onset from a private timer.
    #[serde(skip)]
    effect: Option<EffectClock>,
    #[serde(skip)]
    release_hit: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    death: Option<(u64, Body)>,
    // Baselines only. Reconstruct the current flash / roll without a
    // second damage event, its attacker or any sound.
    #[serde(skip_serializing_if = "Option::is_none")]
    hit: Option<u64>,
}

impl Track {
    // These detached particles age with a fitted clip. A held pose may
    // last longer than the entire normal history window. Keep its birth
    // poses through the tail, without chaining together older freezes.
    fn trail_start(&self, u: &UnitView, input: &Input, tick: u64, history: u64) -> u64 {
        let window = tick.saturating_sub(history);
        if !matches!(u.kind, "samira" | "tryndamere" | "daisy") {
            return window;
        }
        let origin = |pose: &Input| {
            pose.frozen_at?;
            match u.kind {
                "daisy" => (pose.activity == Activity::Deploying).then_some(u.deploy_start),
                _ => pose.attack.map(|attack| attack.start),
            }
        };
        let mut from = origin(input).unwrap_or(window).min(window);
        for (at, pose) in self.keys.iter().rev() {
            if let Some(start) = origin(pose) {
                from = from.min(start);
            }
            if *at <= window {
                break;
            }
        }
        from
    }

    fn trim_keys(&mut self, ribbon: bool) {
        // The first joint may still be blending from an earlier action.
        // Preserve its normal history plus changes since the first knot.
        let first = self.idle_trail.front().filter(|_| ribbon).map(|p| p.0);
        while self.keys.len() > MAX_CHANGES {
            if first.is_some_and(|at| self.keys[MAX_CHANGES - 1].0 >= at) {
                break;
            }
            self.keys.pop_front();
        }
    }
}

#[derive(Default, Clone, Serialize)]
pub(super) struct MotionHistory(BTreeMap<Id, Track>);

impl MotionHistory {
    pub(super) fn release_hit(&self, id: Id) -> Option<u64> {
        self.0.get(&id)?.release_hit
    }

    pub(super) fn pose_fields(&self, id: Id, unit: &mut serde_json::Value) {
        let Some(track) = self.0.get(&id) else { return };
        if let Some(effect) = track.effect {
            unit["visual"][effect.field] = serde_json::json!(effect.start);
            if let Some(release) = effect.released {
                unit["visual"]["empoweredEnd"] = serde_json::json!(release);
            }
            if track.last.kind == "twitch" {
                unit["visual"]["stealthPose"] = serde_json::json!([effect.origin, effect.facing]);
            }
        }
        if let Some((_, pose)) = track.keys.back() {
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
        reactions: &Reactions,
        visible: impl Fn(&Id) -> bool,
        shrine: impl Fn(&Id) -> bool,
    ) {
        let tick = field.tick;
        // W_Tar's bright3 can live for 0.75s × 3, longer than a full
        // two-second drain. Share one visible path per receiver.
        let drained: BTreeSet<_> = field
            .units
            .iter()
            .filter(|u| {
                matches!(u.kind, "scarecrow" | "fiddlesticks" | "aurelionsol") && visible(&u.id)
            })
            .flat_map(|u| u.visual.drain_targets.iter().copied())
            .collect();
        // A snapshot can arrive a step after a public death. Match the
        // live cue's origin for both the clip and attached emitter tails.
        for (id, &at) in dead {
            if let Some(track) = self.0.get_mut(id) {
                track.hit = None;
                track.scrape.clear();
                track.streaks = None;
                // Footprints, Hatch and unbound flashes keep the last public
                // placement of the emitting clip, even after a turn.
                if !matches!(
                    track.last.kind,
                    "scuttle_crab"
                        | "void_scuttle_crab"
                        | "daisy"
                        | "garen"
                        | "twisted_fate"
                        | "jinx"
                        | "kassadin"
                        | "samira"
                        | "sion"
                        | "twitch"
                        | "tristana"
                        | "missfortune"
                        | "rift_herald"
                        | "tryndamere"
                        | "sett"
                        | "yorick"
                        | "ekko"
                        | "blitzcrank"
                        | "voidmite"
                ) && track.head_hit.is_none_or(|hit| at > hit + TICKS_PER_SECOND)
                {
                    track.idle_trail.clear();
                }
                track.drain_source.clear();
                track.awaken = None;
                track.drain.clear();
                track.trim_keys(!track.idle_trail.is_empty());
                track.death.get_or_insert_with(|| (at, track.last.clone()));
            }
        }
        // Leaving visibility without a public death drops all history.
        self.0.retain(|id, track| match &track.death {
            // A scuttle shrine replaces the corpse and lasts through its last heal.
            Some((start, _)) => {
                track.turn = track.turn.filter(|(at, _)| tick < at + JAX_TURN_TICKS);
                if tick >= start + 2 * TICKS_PER_SECOND {
                    track.idle_trail.clear();
                }
                tick < start + DEATH_TICKS || shrine(id)
            }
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
                // Sion's stats change on death. The old body still owns the
                // entire resurrection clip until the passive rig takes over.
                alternate_form: u.form_changed
                    && !matches!(u.visual.action, Some(("death_form", ..))),
                x: u.position.x,
                y: u.position.y,
                facing: u.facing,
                radius: u.radius,
                deploy_start: u.deploy_start,
                ready_tick: u.ready_tick,
            };
            let track = self.0.entry(u.id).or_insert_with(|| Track {
                keys: VecDeque::new(),
                scrape: VecDeque::new(),
                idle_trail: VecDeque::new(),
                turn: None,
                head_hit: None,
                streaks: None,
                drain_source: VecDeque::new(),
                awaken: None,
                drain: VecDeque::new(),
                last: body.clone(),
                effect: None,
                release_hit: None,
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
                        || (!matches!(u.kind, "jinx" | "sion")
                            && track.last.alternate_form != body.alternate_form)))
            {
                track.keys.clear();
                track.turn = None;
                track.scrape.clear();
                track.idle_trail.clear();
                track.drain_source.clear();
                track.awaken = None;
                track.drain.clear();
                track.hit = None;
                track.head_hit = None;
                track.effect = None;
                track.streaks = None;
            } else if u.kind == "sion" && track.last.alternate_form != body.alternate_form {
                // Passive_Death is the outgoing action on the shared rig. Its
                // axe and its directed blends survive the change of stance.
                track
                    .keys
                    .retain(|(_, p)| matches!(p.visual.action, Some(("death_form", ..))));
            }
            track.effect = EffectClock::observe(track.effect, u, tick);
            if u.kind == "jinx" {
                // Streaks has a 0.3 s base lifetime with a random 1–2x
                // multiplier. Resume from the first root after stasis.
                const STREAK_TICKS: u64 = 12;
                if let Some((start, _)) = u
                    .visual
                    .structure_haste
                    .filter(|_| visible(&u.id) && !u.controls.contains(&Control::Stasis))
                {
                    let from = start.max(u.visual.stasis_exit.unwrap_or(0));
                    let path = track.streaks.get_or_insert_with(|| Streaks {
                        start,
                        from,
                        points: VecDeque::new(),
                    });
                    if path.from != from || path.start != start {
                        path.points.clear();
                        path.start = start;
                        path.from = from;
                    }
                    path.points
                        .retain(|p| p.0 < tick && p.0 + STREAK_TICKS >= tick);
                    path.points.push_back((tick, u.position, u.facing));
                } else if track
                    .streaks
                    .as_ref()
                    .is_some_and(|s| s.points.back().is_none_or(|p| p.0 + STREAK_TICKS < tick))
                {
                    track.streaks = None;
                }
            }
            // ActorModel.hit accepts at most one reaction in four host steps.
            if track.hit.is_none_or(|at| tick >= at + 4) {
                track.hit = reactions
                    .hits
                    .get(&u.id)
                    .copied()
                    .filter(|at| tick < at + 4);
            }
            // A later damage fact on the same step cannot rotate a shot
            // already sampled by consumeEvents.
            track.release_hit = track
                .hit
                .filter(|at| *at != tick || !reactions.fired_before_hit.contains(&u.id));
            // All receivers share this caster's animated Chest. Keep the
            // same time window as their paths, once per visible caster.
            if matches!(u.kind, "scarecrow" | "fiddlesticks")
                && visible(&u.id)
                && u.visual.drain_targets.iter().any(&visible)
            {
                track
                    .drain_source
                    .retain(|s| s.0 < tick && s.0 + 2 * TICKS_PER_SECOND >= tick);
                track
                    .drain_source
                    .push_back((tick, u.position, u.facing, u.radius, track.hit));
            } else if u.activity != Activity::Channeling
                || !visible(&u.id)
                || track.drain_source.back().is_none_or(|s| s.0 + 1 < tick)
            {
                // Only a still-playing channel can own the transition frame.
                track.drain_source.clear();
            }
            if drained.contains(&u.id) && visible(&u.id) {
                track
                    .drain
                    .retain(|s| s.0 < tick && s.0 + 2 * TICKS_PER_SECOND >= tick);
                track.drain.push_back((tick, u.position));
            } else {
                track.drain.clear();
            }
            // The chest burst has a single birth pose, even when the new
            // form turns to drain a different target six steps later.
            // A paused cast is visible at T. A live cast may first reach
            // presentation at T+1. Keep that first displayed pose in both.
            if u.kind == "fiddlesticks"
                && u.form_changed
                && u.visual.form_start.is_some()
                && track.awaken.is_none_or(|s| s.0 == tick)
            {
                track.awaken = Some((tick, u.position, u.facing, u.radius, track.hit));
            } else if track.awaken.is_some_and(|s| tick > s.0 + 32) {
                track.awaken = None;
            }
            if u.kind == "fiddlesticks"
                && matches!(u.activity, Activity::Chase | Activity::March)
                && !u.knocked_back
                && !u.in_flight
                && u.movement_rate > 0
                && !u.controls.iter().any(|c| {
                    matches!(
                        c,
                        Control::Root | Control::Stun | Control::Freeze | Control::Stasis
                    )
                })
            {
                track
                    .scrape
                    .retain(|s| s.0 < tick && s.0 + TICKS_PER_SECOND >= tick);
                track
                    .scrape
                    .push_back((tick, u.position, u.facing, u.radius, track.hit));
            } else {
                track.scrape.clear();
            }
            // WAKE knots sample cumulative travel from the start of the
            // effect. The rendered bone, including hit roll, only exists on
            // the client. Keep changes to its public inputs, never skeletons.
            let mut input = Input::new(u);
            // The held swipe may outlive a cancelled cast. Gwen's last
            // sparks can also live 0.7 × 2 s, through the turn at release.
            let cast_origin = matches!(
                (u.kind, input.skill),
                ("sett", Some("sett.haymaker")) | ("gwen", Some("gwen.snip-snip"))
            );
            let continuous = u.kind == "jax"
                || (u.kind == "ekko"
                    && (u.visual.rewind_ready || u.skill == Some("ekko.chronobreak")));
            let since = |start| tick.saturating_sub(start).max(TICKS_PER_SECOND);
            let history = match u.kind {
                _ if continuous => since(u.deploy_start),
                _ if cast_origin => since(input.cast_start),
                // Looped events need their first crossing even after a speed change.
                "hecarim" | "garen" => 2 * TICKS_PER_SECOND,
                // Horn smoke, fuse sparks and ejected casings detach from
                // animated sockets. Include the step bracketing a fractional birth.
                "ornn" => 2 * TICKS_PER_SECOND + 1,
                "ziggs" => 3 * TICKS_PER_SECOND / 2,
                "jinx" => TICKS_PER_SECOND + 1,
                "sun_disc" if u.attack.is_some() => TICKS_PER_SECOND / 2 + 1,
                "malphite" if u.visual.deployment_shield => TICKS_PER_SECOND + 1,
                "graves" if u.skill == Some("graves.quickdraw") => TICKS_PER_SECOND,
                "twisted_fate" => 6, // SlashBase lasts 0.3 seconds.
                "tryndamere" | "ivern" => 3 * TICKS_PER_SECOND,
                "nocturne" | "aurelionsol" | "gwen" | "scuttle_crab" | "void_scuttle_crab"
                | "blitzcrank" | "daisy" | "sett" | "ekko" | "kassadin" => TICKS_PER_SECOND,
                // Short clip events can still be drawing on the next action.
                "sion" | "tristana" | "rift_herald" | "yorick" => 2 * TICKS_PER_SECOND + 1,
                // The orbiting readiness sparks live for up to 1.2s.
                "samira" if u.visual.full => 6 * TICKS_PER_SECOND / 5 + 1,
                "samira" => TICKS_PER_SECOND,
                "twitch" => 6,
                // Magic_Puffs detach before Wild Growth resolves. The last
                // display interval can already interpolate a resumed stride.
                "lulu" if u.skill == Some("lulu.wild-growth") => TICKS_PER_SECOND,
                "xin" if u.skill == Some("xin.crescent-guard") => TICKS_PER_SECOND,
                "olaf" | "olaf_single" if u.visual.immune => {
                    since(u.visual.skill_buff_start.unwrap_or(tick))
                }
                "olaf" | "olaf_single" if u.visual.buff && u.shield > 0 => 3 * TICKS_PER_SECOND,
                // The axes keep glowing even if their shield breaks early.
                "olaf" | "olaf_single" if u.visual.buff => TICKS_PER_SECOND / 2,
                "missfortune" if u.visual.buff => since(u.visual.skill_buff_start.unwrap_or(tick)),
                "missfortune" => 3 * TICKS_PER_SECOND / 2,
                "kayn" | "kayn_assassin" | "kayn_slayer" if u.skill.is_some() => TICKS_PER_SECOND,
                // Herald offspring can move immediately. Retain their
                // HEAD paths through Hatch and the remaining trail.
                "voidmite"
                    if u.ready_tick <= u.deploy_start
                        && tick <= u.deploy_start + 2 * TICKS_PER_SECOND =>
                {
                    2 * TICKS_PER_SECOND
                }
                "voidmite" if tick <= u.ready_tick => TICKS_PER_SECOND,
                _ => 0,
            };
            // The blind dart emits detached smoke from the hit head during
            // its first 1/20 s. Retain just the bracketing poses for the
            // lifetime of that smoke, regardless of the blind charge count.
            if reactions.head_hits.contains(&u.id) {
                track.head_hit = Some(tick);
            }
            track.head_hit = track.head_hit.filter(|at| tick <= at + TICKS_PER_SECOND);
            // Rooted Temp_Sphere1 detaches for 1.5s. A blink while the
            // control is refreshed still needs both sides of the birth step.
            let history = if u.controls.contains(&Control::Root) {
                history.max(3 * TICKS_PER_SECOND / 2 + 1)
            } else {
                history
            };
            let sample_root = history > 0 || track.head_hit.is_some_and(|at| tick <= at + 1);
            let history = history.max(track.head_hit.map_or(0, |_| TICKS_PER_SECOND));
            let in_stasis = u.controls.contains(&Control::Stasis);
            // The ground mark and outbound hook continue through stasis.
            // Keep their last visible roots without emitting hidden steps.
            let spans_stasis = matches!(u.kind, "garen" | "blitzcrank");
            if history > 0 && visible(&u.id) && (!in_stasis || spans_stasis) {
                let from = track.trail_start(u, &input, tick, history);
                let roots = &mut track.idle_trail;
                while roots.back().is_some_and(|s| s.0 >= tick) {
                    roots.pop_back();
                }
                while roots.front().is_some_and(|s| s.0 < from) {
                    // A shorter window may now start inside a held root.
                    if !spans_stasis && roots.get(1).is_none_or(|s| s.0 > from) {
                        roots[0].0 = from;
                        break;
                    }
                    roots.pop_front();
                }
                // Reuse a stationary root while the mixer advances. Only
                // histories spanning stasis need gaps between visible steps.
                let unchanged = !spans_stasis
                    && roots.back().is_some_and(|s| {
                        (s.1, s.2, s.3, s.4) == (u.position, u.facing, u.radius, track.hit)
                    });
                if sample_root && !in_stasis && !unchanged {
                    roots.push_back((tick, u.position, u.facing, u.radius, track.hit));
                }
            } else {
                track.idle_trail.clear();
            }
            track.last = body;
            let previous = track.keys.back().map(|(_, p)| p.as_ref());
            if u.kind == "jax" {
                // Stasis clears particle paths but holds the pose clock.
                let at = input.frozen_at.unwrap_or(tick);
                if visible(&u.id)
                    && matches!(input.activity, Activity::March | Activity::Chase)
                    && previous.is_some_and(|p| p.attack.is_some())
                {
                    track.turn = Some((at, u.frozen_pose.as_ref().map_or(u.facing, |p| p.facing)));
                }
                track.turn = track.turn.filter(|(start, _)| at < start + JAX_TURN_TICKS);
            }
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
                let current = reactions
                    .actions
                    .get(&u.id)
                    .copied()
                    .filter(|_| held.is_none());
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
            if track.keys.back().is_none_or(|(_, prev)| **prev != input) {
                // A paused edit happens after the step advanced at the old rate.
                if same_tick {
                    if let Some((start, previous)) = track.keys.back() {
                        if *start < tick {
                            track.keys.push_back((tick, Arc::clone(previous)));
                        }
                    }
                }
                track.keys.push_back((tick, Arc::new(input)));
            }
            // Drop extra changes when a trail ends, even on an idle pose.
            track.trim_keys(!track.idle_trail.is_empty());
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
    fn a_shared_rig_keeps_the_outgoing_pose_and_original_deadline() {
        for kind in ["sion", "jinx"] {
            let mut world = Battle::new(Arena::classic()).unwrap();
            let id = world
                .spawn(Team::Blue, Point::new(300., 900.), UnitDef::melee())
                .unwrap();
            let mut field = world.snapshot();
            let mut stream = Stream::default();
            for tick in [1, 10, 49, 50, 51] {
                field.tick = tick;
                let u = &mut field.units[0];
                u.kind = kind;
                u.form_changed = tick >= if kind == "sion" { 10 } else { 50 };
                if kind == "sion" && tick >= 10 {
                    u.ready_tick = 50;
                    u.visual.action = (tick < 50).then_some(("death_form", 10, 50));
                }
                stream.advance(&field, &[], &[]);
            }
            let baseline = json!(stream.history().since(None));
            let keys = baseline["motion"][id.to_string()]["keys"]
                .as_array()
                .unwrap();
            let before = &keys[keys.len() - 2][1];
            if kind == "sion" {
                assert_eq!(before["visual"]["action"], json!(["death_form", 10, 50]));
                assert_eq!(before["readyTick"], 50);
            } else {
                assert_eq!(before["alternateForm"], false);
            }
            assert_eq!(keys.last().unwrap()[1]["alternateForm"], true);
            assert_eq!(baseline["events"], json!([]));
        }
    }

    #[test]
    fn excited_refresh_resumes_at_the_first_visible_root_and_includes_random_lifetimes() {
        let mut world = Battle::new(Arena::classic()).unwrap();
        let id = world
            .spawn(Team::Blue, Point::new(300., 900.), UnitDef::melee())
            .unwrap();
        let mut field = world.snapshot();
        let mut stream = Stream::default();
        for tick in 1..=58 {
            field.tick = tick;
            let u = &mut field.units[0];
            u.kind = "jinx";
            u.position.y -= 1.;
            u.visual.structure_haste = (tick < 45).then_some((1, if tick < 6 { 31 } else { 45 }));
            u.controls.clear();
            if (10..30).contains(&tick) {
                u.controls.push(Control::Stasis);
            }
            u.visual.stasis_exit = (tick >= 30).then_some(30);
            stream.advance(&field, &[], &[]);
            let history = stream.history();
            let baseline = json!(history.since(None));
            let path = &baseline["motion"][id.to_string()]["streaks"];
            if (22..30).contains(&tick) || tick >= 57 {
                assert!(path.is_null());
            } else {
                let from = if tick < 30 { 1 } else { 30 };
                let last = if tick < 30 { tick.min(9) } else { tick.min(44) };
                let points = path["points"].as_array().unwrap();
                assert_eq!(path["start"], 1);
                assert_eq!(path["from"], from);
                assert_eq!(points[0][0], last.saturating_sub(12).max(from));
                assert_eq!(points.last().unwrap()[0], last);
            }
            assert!(json!(history.since(Some(history.cursor)))
                .get("motion")
                .is_none());
        }
    }

    #[test]
    fn a_held_clip_keeps_its_birth_poses_only_through_the_tail() {
        use clash_battle_core::classic::workbench::Workbench;
        for (kind, held, start, history) in [
            ("daisy", 26, 5, 20),
            ("samira", 30, 25, 20),
            ("tryndamere", 34, 25, 60),
        ] {
            let mut world = Workbench::new();
            for _ in 0..5 {
                world.step();
            }
            let id = world
                .deploy(kind, None, Team::Blue, Point::new(300., 980.))
                .unwrap()
                .unwrap();
            world
                .deploy(
                    "training_unit_dummy",
                    None,
                    Team::Red,
                    Point::new(300., 940.),
                )
                .unwrap();
            let mut stream = Stream::for_team(0);
            let thaw = held + 77;
            for tick in 5..=thaw + history {
                if (held..=held + 56).contains(&tick) && (tick - held) % 14 == 0 {
                    world.control(id, Control::Freeze).unwrap();
                }
                let field = world.game().view(Team::Blue).field;
                stream.advance(&field, &world.facts(), &[]);
                let trail = &stream.motion.0[&id].idle_trail;
                if (thaw - 1..thaw + history).contains(&tick) {
                    assert_eq!(trail[0].0, start, "{kind} at {tick}");
                } else if tick == thaw + history {
                    assert_eq!(trail[0].0, thaw, "{kind} still has stale sockets");
                }
                world.step();
            }
        }
    }

    #[test]
    fn jax_replays_the_first_run_heading_without_reviving_a_weapon_trail() {
        use clash_battle_core::classic::workbench::Workbench;
        for hold in [false, true] {
            let mut world = Workbench::new();
            let id = world
                .deploy("jax", None, Team::Blue, Point::new(300., 980.))
                .unwrap()
                .unwrap();
            let first = world
                .deploy(
                    "training_unit_dummy",
                    None,
                    Team::Red,
                    Point::new(300., 940.),
                )
                .unwrap()
                .unwrap();
            let mut streams = [Stream::for_team(0), Stream::for_team(1)];
            let mut heading = None;
            for tick in 0..=74 {
                match tick {
                    48 => world.kill(first).unwrap(),
                    50 => {
                        world
                            .deploy(
                                "training_unit_dummy",
                                None,
                                Team::Red,
                                Point::new(448., 969.),
                            )
                            .unwrap();
                    }
                    52 if hold => world.control(id, Control::Stasis).unwrap(),
                    _ => {}
                }
                let facts = world.facts();
                for (team, stream) in [Team::Blue, Team::Red].into_iter().zip(&mut streams) {
                    let field = world.game().view(team).field;
                    stream.advance(&field, &facts, &[]);
                    let u = field.units.iter().find(|u| u.id == id).unwrap();
                    let track = &stream.motion.0[&id];
                    if tick == 49 {
                        heading = Some((tick, u.facing));
                    }
                    if tick == 51 {
                        assert_ne!(heading.unwrap().1, u.facing);
                    }
                    let held = hold && u.frozen_pose.is_some();
                    if held {
                        assert!(track.idle_trail.is_empty());
                    }
                    if tick < 57 || held {
                        assert_eq!(track.turn, heading, "T{tick}");
                    } else {
                        assert!(track.turn.is_none(), "T{tick}");
                    }
                }
                world.step();
            }
        }
    }

    #[test]
    fn weapon_wakes_keep_their_first_blend_and_only_public_root_changes() {
        for kind in ["jax", "ekko", "sett", "gwen", "olaf_single", "missfortune"] {
            let mut world = Battle::new(Arena::classic()).unwrap();
            let id = world
                .spawn(Team::Blue, Point::new(300., 900.), UnitDef::melee())
                .unwrap();
            let mut field = world.snapshot();
            let mut stream = Stream::default();
            for tick in 1..=64 {
                field.tick = tick;
                let u = &mut field.units[0];
                u.kind = kind;
                u.since = tick;
                u.visual.rewind_ready = kind == "ekko";
                if tick >= 28 {
                    if matches!(kind, "sett" | "gwen") {
                        u.skill = Some(if kind == "sett" {
                            "sett.haymaker"
                        } else {
                            "gwen.snip-snip"
                        });
                        u.cast_start = 28;
                    } else if matches!(kind, "missfortune" | "olaf_single") {
                        u.visual.buff = true;
                        u.visual.immune = kind == "olaf_single";
                        u.visual.skill_buff_start = Some(28);
                    }
                }
                if kind == "sett" && tick >= 33 {
                    if tick == 33 {
                        world.control(id, Control::Freeze, 32).unwrap();
                        u.frozen_pose = world.snapshot().units[0].frozen_pose.take();
                        u.controls.push(Control::Freeze);
                        let pose = u.frozen_pose.as_mut().unwrap();
                        pose.tick = tick;
                        pose.skill = u.skill;
                        pose.cast_start = u.cast_start;
                    }
                    u.skill = None;
                    u.cast_start = 0;
                }
                if tick == 40 {
                    u.position.x += 10.;
                }
                stream.advance(&field, &[], &[]);
            }
            let track = &stream.motion.0[&id];
            assert!(
                track.keys.front().unwrap().0 < 28,
                "{kind} lost the entering blend"
            );
            let ticks: Vec<_> = track.idle_trail.iter().map(|p| p.0).collect();
            if matches!(kind, "jax" | "ekko") {
                assert_eq!(ticks, [1, 40], "stationary {kind}");
            } else {
                assert_eq!(ticks, [28, 40], "held {kind}");
            }
            let history = stream.history();
            assert!(json!(history.since(Some(history.cursor)))
                .get("motion")
                .is_none());
            field.tick = 65;
            field.units[0].frozen_pose = None;
            field.units[0].controls.push(Control::Stasis);
            stream.advance(&field, &[], &[]);
            let track = &stream.motion.0[&id];
            assert!(track.idle_trail.is_empty());
            assert_eq!(track.keys.len(), MAX_CHANGES);
            field.tick = 66;
            field.units[0].controls.clear();
            stream.advance(&field, &[], &[]);
            let trail = &stream.motion.0[&id].idle_trail;
            assert_eq!(trail.len(), 1);
            assert_eq!(trail[0].0, 66);
        }
    }

    #[test]
    fn a_blink_under_a_refreshed_root_keeps_the_original_sphere_births() {
        let mut world = Battle::new(Arena::classic()).unwrap();
        let target = world
            .spawn(Team::Blue, Point::new(300., 900.), UnitDef::melee())
            .unwrap();
        let mut field = world.snapshot();
        let mut stream = Stream::default();
        field.units[0].controls.push(Control::Root);
        for tick in 1..=36 {
            field.tick = tick;
            if tick == 4 {
                field.units[0].position.x = 400.;
            } else if tick == 36 {
                field.units[0].controls.clear();
            }
            stream.advance(&field, &[], &[]);
            let roots = &stream.motion.0[&target].idle_trail;
            match tick {
                34 => {
                    assert_eq!(roots.len(), 2);
                    assert_eq!((roots[0].0, roots[0].1.x), (3, 300.));
                    assert_eq!((roots[1].0, roots[1].1.x), (4, 400.));
                }
                35 => assert_eq!(roots.len(), 1),
                36 => assert!(roots.is_empty()),
                _ => {}
            }
        }
    }

    #[test]
    fn blind_dart_retains_only_the_head_birth_interval_after_the_charge_is_spent() {
        let mut world = Battle::new(Arena::classic()).unwrap();
        let target = world
            .spawn(Team::Blue, Point::new(300., 900.), UnitDef::melee())
            .unwrap();
        let source = world
            .spawn(Team::Red, Point::new(300., 740.), UnitDef::melee())
            .unwrap();
        let mut field = world.snapshot();
        let mut stream = Stream::default();
        for tick in 1..=26 {
            field.tick = tick;
            let u = &mut field.units[0];
            u.position.x += 5.;
            u.visual.blind = tick == 5;
            let fired = Event {
                tick,
                sequence: tick * 2,
                fact: Fact::Fired(source, target, 80 + tick),
            };
            let hit = Event {
                tick,
                sequence: tick * 2 + 1,
                fact: Fact::ProjectileHit {
                    source_kind: "teemo",
                    team: Team::Red,
                    trigger: clash_battle_core::ProjectileTrigger::Recipient,
                    path: clash_battle_core::ContactPath::Homing,
                    target,
                    projectile: 80 + tick,
                    position: u.position,
                    attack: clash_battle_core::AttackContext {
                        empowered: tick == 5,
                        ..Default::default()
                    },
                    action: None,
                    direction: None,
                    splash: None,
                    volley: false,
                },
            };
            let events = [fired, hit];
            let events: &[Event] = if matches!(tick, 2 | 5) { &events } else { &[] };
            stream.advance(&field, events, &[]);
            let roots = &stream.motion.0[&target].idle_trail;
            match tick {
                1..=4 | 26 => assert!(roots.is_empty()),
                5 => assert_eq!(roots.len(), 1),
                _ => {
                    assert_eq!(roots.len(), 2);
                    assert_eq!((roots[0].0, roots[1].0), (5, 6));
                }
            }
        }
    }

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
        field.units[0].kind = "training_unit_dummy";
        for (tick, source, absorbed, expected) in [
            (1, Some(999), 55, None),
            (2, Some(other), 55, Some(2)),
            (3, Some(other), 0, Some(2)),
            (5, None, 0, Some(2)),
            (6, None, 0, None),
            (7, Some(other), 0, Some(7)),
            (11, Some(other), 55, Some(11)),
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
                    lost: 55 - absorbed,
                    absorbed,
                    killed: false,
                },
            });
            stream.advance(&field, hits.as_slice(), &[]);
            let history = stream.history();
            let base = json!(history.since(None));
            assert_eq!(base["events"], json!([]));
            assert_eq!(base["motion"][id.to_string()]["hit"].as_u64(), expected);
            // A numeric shield still flashes. Only health loss restarts the
            // dummy's full-body hit clip, independent of the flash cooldown.
            let mut pose = json!({});
            stream.pose_fields(id, &mut pose);
            let body_start = match tick {
                1 | 2 => None,
                3..=6 => Some(3),
                _ => Some(7),
            };
            assert_eq!(pose["bodyAction"][1].as_u64(), body_start);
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
