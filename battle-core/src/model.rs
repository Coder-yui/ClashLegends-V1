use crate::{Layer, Point};
use std::collections::{BTreeMap, VecDeque};
pub type Id = u64;
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum Team {
    Blue,
    Red,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Troop,
    Building,
    LaneTower,
    Nexus,
}
impl Role {
    pub fn structure(self) -> bool {
        self != Self::Troop
    }
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    Idle,
    Strike {
        damage: i32,
        windup: u32,
        interval: u32,
    },
    Shot {
        damage: i32,
        windup: u32,
        interval: u32,
        speed: f64,
    },
    Drain {
        per_second: u32,
        active: u32,
        pause: u32,
        steal: u16,
    },
    Beam {
        per_second: u32,
    },
    Mend {
        per_second: u32,
    },
}
#[derive(Clone, Debug)]
pub struct UnitDef {
    pub key: &'static str,
    pub rules: Option<&'static serde_json::Value>,
    pub role: Role,
    pub layer: Layer,
    pub radius: f64,
    pub mass: f64,
    pub hp: i32,
    pub sight: f64,
    pub range: f64,
    pub speed: f64,
    pub buildings_only: bool,
    pub hits_air: bool,
    pub action: Action,
    pub skill: Option<crate::Skill>,
    pub lifecycle: crate::Lifecycle,
    pub weapon: crate::Weapon,
}
impl UnitDef {
    pub(crate) fn lightning_disables(&self) -> bool {
        self.role == Role::LaneTower || self.key == "sun_disc"
    }

    pub(crate) fn valid(&self) -> bool {
        let nonnegative = |v: f64| v.is_finite() && v >= 0.;
        self.radius.is_finite()
            && self.radius > 0.
            && self.mass.is_finite()
            && self.mass > 0.
            && self.hp > 0
            && nonnegative(self.range)
            && nonnegative(self.sight)
            && nonnegative(self.speed)
            && match self.action {
                Action::Strike {
                    damage, interval, ..
                } => damage > 0 && interval > 0,
                Action::Shot {
                    damage,
                    interval,
                    speed,
                    ..
                } => damage > 0 && interval > 0 && speed.is_finite() && speed > 0.,
                Action::Drain {
                    active, per_second, ..
                } => active > 0 && per_second > 0,
                Action::Beam { per_second } | Action::Mend { per_second } => per_second > 0,
                Action::Idle => true,
            }
            && self
                .lifecycle
                .production
                .is_none_or(|(n, b)| n > 0 && b.count > 0)
            && self
                .lifecycle
                .death_area
                .is_none_or(|a| a.valid() && a.anchor == crate::AreaAnchor::Independent)
            && self.weapon.valid()
            && self.skill.as_ref().is_none_or(|s| s.valid())
    }
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, serde::Serialize)]
pub enum Control {
    Root,
    Stun,
    Freeze,
    Silence,
    Taunt,
    Stasis,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum Activity {
    Idle,
    March,
    Chase,
    Windup,
    Recover,
    /// A valid target is in reach, but the next swing cannot start yet.
    /// No previous attack is playing. Keep the target and use the idle stance.
    WaitingToAttack,
    Mending,
    Folding,
    Dormant,
    Waking,
    Channeling,
    Displaced,
    Deploying,
    Transforming,
}

impl Activity {
    pub(crate) fn sleep_protected(self) -> bool {
        matches!(self, Self::Dormant | Self::Waking)
    }

    pub(crate) fn walking(self) -> bool {
        matches!(self, Self::March | Self::Chase)
    }
}
#[derive(Clone, Copy, Debug)]
pub(crate) struct Flight {
    pub policy: crate::motion::TravelPolicy,
    pub kind: crate::motion::MotionKind,
    pub end: Point,
    pub step: f64,
    pub lock_until: u64,
}
/// Visual progress only. The next attack is gated by the attack clock.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct RecoveryAnchor {
    pub tick: u64,
    pub progress: f64,
    pub span: u64,
}

/// Tick timeline of one swing, stable across Windup -> Recover and reconnect.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct AttackTiming {
    // Host-only binding. Public target visibility still belongs to UnitView.
    #[serde(skip)]
    pub(crate) planned_target: Id,
    /// Branch, cost and cost immunity are fixed at windup start. Animation
    /// segment numbers never determine damage.
    #[serde(skip)]
    pub(crate) resource: crate::classic::AttackResource,
    /// A telegraphed strip is independent of the initiating body from now on.
    #[serde(skip)]
    pub(crate) locked_direction: Option<Point>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<&'static str>,
    #[serde(rename = "phaseTick")]
    pub phase_tick: u64,
    pub progress: u16,
    #[serde(skip)]
    pub(crate) windup_units: u64,
    #[serde(skip)]
    pub(crate) interval_units: u64,
    #[serde(skip)]
    pub(crate) after_first_step: u64,
    #[serde(skip)]
    pub(crate) due: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<RecoveryAnchor>,
    #[serde(rename = "hyperCharge", skip_serializing_if = "Option::is_none")]
    pub hyper_charge: Option<bool>,
    pub segment: u32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub first: bool,
    pub start: u64,
    pub release: u64,
    pub end: u64,
    pub cycle: u32,
    pub released: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub empowered: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub close: bool,
    #[serde(rename = "structureTarget", skip_serializing_if = "std::ops::Not::not")]
    pub structure_target: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct MarchLane {
    pub index: usize,
    pub tower: Id,
    pub nexus: Id,
    pub tower_step: usize,
    pub points: std::sync::Arc<[Point]>,
}
impl MarchLane {
    pub fn nearest_segment(&self, p: Point) -> (usize, f64) {
        self.points
            .windows(2)
            .enumerate()
            .map(|(i, s)| {
                let d = s[1] - s[0];
                let t = ((p - s[0]).dot(d) / d.dot(d).max(1e-9)).clamp(0., 1.);
                let delta = p - (s[0] + d * t);
                (i + 1, delta.dot(delta))
            })
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap()
    }
}
#[derive(Clone, Copy, Debug)]
pub(crate) struct MoveHaste {
    pub until: u64,
    pub rate: u16,
    // Ekko's repeat-hit haste uses the same gameplay slot without Nami's buff.
    pub wave_start: Option<u64>,
}

#[derive(Clone, Debug)]
pub(crate) struct Actor {
    pub killed_by: Option<usize>,
    pub lethal_source: Option<Id>,
    /// Latest resolved hostile hit, incoming damage, or applied control.
    pub last_combat_tick: Option<u64>,
    pub id: Id,
    pub def: UnitDef,
    pub team: Team,
    pub pos: Point,
    pub facing: Point,
    pub hp: i32,
    pub target: Option<Id>,
    pub activity: Activity,
    pub action_serial: u64,
    pub attack: Option<AttackTiming>,
    /// May restart on this target only during the current decision.
    pub(crate) replacement_target: Option<Id>,
    pub frozen_pose: Option<Box<FrozenPose>>,
    pub last_pose_stop: Option<u64>,
    pub stasis_start: Option<u64>,
    pub last_stasis_exit: Option<u64>,
    pub published_activity: Activity,
    pub production: Option<Box<crate::classic::production::Production>>,
    pub card_state: crate::classic::state::CardState,
    pub field_shift: Point,
    pub contact: crate::contact::State,
    pub since: u64,
    pub deploy_start: u64,
    pub route: VecDeque<Point>,
    pub route_goal: Option<Point>,
    pub route_bridge: Option<crate::bridges::Bridge>,
    /// Keep a marching detour on its lane until pursuit or external displacement.
    pub march_x: Option<f64>,
    pub lane: Option<MarchLane>,
    pub lane_step: usize,
    pub replan: u64,
    pub next_attack: u64,
    pub attack_clock: u64,
    pub empowerment: Option<crate::status::Empowerment>,
    pub slows: crate::status::Slows,
    pub beam_remainders: BTreeMap<Id, u64>,
    pub heal_remainder: u32,
    pub controls: crate::status::Controls,
    pub hidden_until: u64,
    pub sanctuary: Option<crate::status::Sanctuary>,
    pub flight: Option<Flight>,
    pub next_skill: u64,
    pub shields: crate::vitals::Shields,
    pub effect_shield_until: u64,
    pub steal_carry: u16,
    pub grievous_wounds: bool,
    pub move_haste: Option<MoveHaste>,
    pub sunlight: Option<(crate::ActionOrigin, u64, i32)>,
    pub blind: u8,
    pub lives: u8,
    pub revert: Option<crate::forms::Revert>,
    pub rounds: u8,
    pub reload_left: u32,
    pub drain: crate::combat::DrainState,
    pub ready_tick: u64,
    pub decay_carry: i64,
}
impl Actor {
    pub fn assign_lane(&mut self, lanes: &[MarchLane]) {
        // All launch paths meet at the muster point. A manually placed unit
        // there takes the straight central road; the wave assigns each lane explicitly.
        let best = lanes
            .iter()
            .enumerate()
            .map(|(i, lane)| {
                let (step, distance) = lane.nearest_segment(self.pos);
                (lane, step, distance, i.abs_diff(lanes.len() / 2))
            })
            .min_by(|(_, _, da, ia), (_, _, db, ib)| da.total_cmp(db).then(ia.cmp(ib)));
        if let Some((lane, step, _, _)) = best {
            self.lane = Some(lane.clone());
            self.lane_step = step;
        }
    }
    pub fn new(id: Id, team: Team, pos: Point, def: UnitDef) -> Self {
        let card_state = crate::classic::state::CardState::for_rules(&def);
        Self {
            killed_by: None,
            lethal_source: None,
            last_combat_tick: None,
            id,
            team,
            pos,
            production: crate::classic::production::Production::from_def(&def),
            hp: def.hp,
            rounds: def.weapon.magazine,
            lives: def.lifecycle.rebirth.map_or(0, |r| r.charges),
            revert: None,
            reload_left: 0,
            def,
            facing: Point::new(0., if team == Team::Blue { -1. } else { 1. }),
            target: None,
            activity: Activity::Idle,
            action_serial: 0,
            attack: None,
            replacement_target: None,
            frozen_pose: None,
            last_pose_stop: None,
            stasis_start: None,
            last_stasis_exit: None,
            published_activity: Activity::Idle,
            card_state,
            field_shift: Point::default(),
            contact: Default::default(),
            since: 0,
            deploy_start: 0,
            route: VecDeque::new(),
            route_goal: None,
            route_bridge: None,
            march_x: Some(pos.x),
            lane: None,
            lane_step: 0,
            replan: 0,
            next_attack: 0,
            attack_clock: 0,
            empowerment: None,
            slows: Default::default(),
            beam_remainders: BTreeMap::new(),
            heal_remainder: 0,
            controls: Default::default(),
            hidden_until: 0,
            sanctuary: None,
            flight: None,
            next_skill: 0,
            shields: Default::default(),
            effect_shield_until: 0,
            steal_carry: 0,
            grievous_wounds: false,
            sunlight: None,
            move_haste: None,
            blind: 0,
            drain: Default::default(),
            ready_tick: 0,
            decay_carry: 0,
        }
    }
    pub(crate) fn finish_control_presentation(&mut self, tick: u64) {
        if !self.has(Control::Stasis) && self.stasis_start.take().is_some() {
            self.last_stasis_exit = Some(tick);
        }
        if !self.has(Control::Freeze) && !self.has(Control::Stasis) {
            self.frozen_pose = None;
        }
    }
    pub fn has(&self, c: Control) -> bool {
        self.controls.has(c)
    }
    pub(crate) fn action_blockers(&self) -> crate::control_rules::Blockers {
        use crate::control_rules::Cause;
        let mut active = self.controls.action_blockers();
        if let Some(f) = self.flight {
            active.insert(if f.kind == crate::motion::MotionKind::Knockback {
                Cause::Knockback
            } else {
                Cause::OtherMotion
            });
        }
        active
    }
    pub(crate) fn pose_locked(&self) -> bool {
        self.has(Control::Stasis) || self.has(Control::Freeze)
    }
    pub fn disabled(&self) -> bool {
        self.pose_locked() || self.has(Control::Stun) || self.flight.is_some()
    }
    pub(crate) fn pending_release(&self) -> Option<u64> {
        self.attack.filter(|a| !a.released).map(|a| a.due)
    }
    pub fn cancel_attack(&mut self) {
        self.attack = None;
        self.replacement_target = None;
        if let Some(charge) = &mut self.card_state.mobility.prepared_charge {
            charge.inherited = None;
        }
        self.drain = Default::default();
    }
    pub fn reset_attack(&mut self) {
        self.cancel_attack();
        self.next_attack = 0;
    }

    /// A player replaces an unfired swing, not its completed windup time.
    pub(crate) fn replace_attack(&mut self) {
        let prior = self
            .attack
            .filter(|t| !t.released && t.locked_direction.is_none())
            .map(|t| t.planned_target)
            .or(self.replacement_target);
        self.reset_attack();
        self.replacement_target = prior;
    }
}
#[derive(Clone, Debug, PartialEq)]
pub struct Projectile {
    pub release_radius: f64,
    pub release_facing: Point,
    /// The source's idle clock must survive the source for mid-flight seeks.
    pub release_ready_tick: u64,
    pub attack_context: crate::AttackContext,
    pub cast_action: &'static str,
    pub born: u64,
    pub source_kind: &'static str,
    pub volley: Option<Id>,
    pub on_hit: crate::classic::Attack,
    pub trajectory: crate::Trajectory,
    pub team: Team,
    pub origin: Point,
    pub radius: f64,
    pub hits_air: bool,
    pub buildings_only: bool,
    pub id: Id,
    pub owner: Id,
    pub target: Id,
    pub position: Point,
    pub damage: i32,
    pub speed: f64,
}
/// Extra bar indicators are projected only for a visible actor with an active indicator.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BarIndicators {
    pub shield_capacity: i32,
    pub bleed_stacks: u32,
    pub untargetable: bool,
    pub wounds: bool,
    pub forged: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ruin_foundation: bool,
    pub resource: Option<(f64, f64)>,
    pub rounds: Option<u8>,
    pub recovery_ticks: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SwordDraw {
    Ordinary,
    Passive,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SwordFold {
    Moving,
    Standing,
    PassiveStanding,
}

/// After release, advance one castFrame's worth of animation per windup
/// units of the attack clock. This can outlive the combat target.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct SwingPlayback {
    pub start: u64,
    pub release: u64,
    pub segment: u32,
    pub windup: u64,
    pub tick: u64,
    pub elapsed: u64,
    pub rate: u16,
}

#[derive(Clone, Debug, PartialEq, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualState {
    /// Shared by the tower pose, damage sound and debris layer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tower_stage: Option<u8>,
    /// Weapon index and the stance clock origin. Samira also draws both guns
    /// for her ultimate and pauses the clock during control.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stance: Option<(u32, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub swing_playback: Option<Box<SwingPlayback>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heal_pulse_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pose_stop: Option<u64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub control_starts: BTreeMap<Control, u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stasis_exit: Option<u64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub blind: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub first_ready: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub rewind_ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rewind_position: Option<Point>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regeneration_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regeneration_until: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_buff_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub void_empower_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revival_until: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub void_birth_origin: Option<Point>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub void_gate_origin: Option<Point>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lifesteal_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sand_ward_until: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field_until: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyper_charge_until: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slow_field_radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sanctuary: Option<(Point, f64, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sunlight_until: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tidal_haste: Option<(u64, u64)>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub burning_aura: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pool_shield: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pool_shield_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lightning_shield_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solar_aegis: Option<(u64, Id)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub golden_aegis_start: Option<u64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub explosive_shield: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub deployment_shield: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aura_start: Option<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub drain_targets: Vec<Id>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub move_slow: bool,
    /// Progress from the unit's own gait, after contact and external motion.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub walked: Option<bool>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub attack_slow: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<(&'static str, u64, u64)>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub empowered: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub buff: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub immune: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub charge: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub terrain: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub full: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full_since: Option<u64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub reload: bool,
    /// Clip window at the current reload progress, including any paused steps.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reload_window: Option<(u64, u64)>,
    /// Dash clip offset, fraction per tick and fractional landing since cast start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slash: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub strong: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub active_form: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sword_draw: Option<(SwordDraw, u64, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub form_start: Option<u64>,
    /// Start, selected segment and structure flag of the outgoing form's last hit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub form_contact: Option<(u64, u32, bool)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weapon_swap_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weapon_stance_start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub form_ticks: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub form_haste: Option<(u64, u64)>,
    /// First full-stack contact and last refreshed expiry, including the fade-out window.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kayle_enrage: Option<(u64, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structure_haste: Option<(u64, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub world_ender: Option<(u64, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sword_drawn_until: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sword_fold: Option<(SwordFold, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sword_landing: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sword_swing: Option<u8>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub deathbringer_ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cast_action: Option<&'static str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub parallel_cast: bool,
}

/// Snapshot of the body action just before an accepted control cancels it.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenPose {
    pub controls: Vec<Control>,
    pub in_flight: bool,
    pub knocked_back: bool,
    pub tick: u64,
    pub facing: Point,
    pub kind: &'static str,
    pub alternate_form: bool,
    pub activity: Activity,
    pub since: u64,
    pub attack: Option<AttackTiming>,
    pub skill: Option<&'static str>,
    pub cast_start: u64,
    pub impact_tick: u64,
    pub cast_end: u64,
    pub visual: VisualState,
    pub movement_rate: u16,
}

#[derive(Clone, Debug, PartialEq)]
pub struct UnitView {
    pub frozen_pose: Option<Box<FrozenPose>>,
    pub deployment_group: Id,
    pub audio_states: Vec<crate::AudioState>,
    pub audio_kind: &'static str,
    pub attack_context: crate::AttackContext,
    pub cast_action: &'static str,
    pub visual: VisualState,
    pub bar: Option<BarIndicators>,
    pub dormant: bool,
    pub cast_start: u64,
    pub impact_tick: u64,
    pub cast_end: u64,
    pub skill: Option<&'static str>,
    pub form_changed: bool,
    pub sight: f64,
    pub range: f64,
    pub radius: f64,
    pub max_hp: i32,
    pub id: Id,
    pub kind: &'static str,
    pub name: Option<&'static str>,
    pub structure: bool,
    pub footprint: u8,
    pub air: bool,
    pub in_flight: bool,
    pub knocked_back: bool,
    pub team: Team,
    pub position: Point,
    pub facing: Point,
    pub hp: i32,
    pub target: Option<Id>,
    pub activity: Activity,
    pub action_serial: u64,
    pub attack: Option<AttackTiming>,
    pub since: u64,
    pub deploy_start: u64,
    pub ready_tick: u64,
    pub controls: Vec<Control>,
    pub shield: i32,
    pub effect_shield: bool,
    pub hidden: bool,
    pub rounds: u8,
    pub reload_left: u32,
    pub movement_rate: u16,
    pub attack_rate: u16,
    pub damage_rate: u16,
}
/// Public visual paths with an independent lifetime (including after the source despawns).
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct EffectPath {
    #[serde(rename = "sourceKind", skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<&'static str>,
    pub owner: Id,
    pub team: Team,
    pub kind: &'static str,
    pub target: Option<Id>,
    pub path: Vec<Point>,
    pub start: u64,
    pub impact: u64,
    pub end: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pose: Option<ReleasedPose>,
}
/// The source transform and action end when a detached animation effect was committed.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct ReleasedPose {
    pub facing: Point,
    pub radius: f64,
    pub cast_end: u64,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub effect_paths: Vec<EffectPath>,
    /// Host-only attribution for bleeding that outlives its attacker.
    /// Keep the receiver with the source so another target cannot inherit it.
    pub detached_bleeds: Vec<(Id, Id)>,
    pub tick: u64,
    pub units: Vec<UnitView>,
    pub projectiles: Vec<Projectile>,
    pub areas: Vec<crate::AreaView>,
    pub waves: Vec<crate::classic::WaveView>,
    pub summons: Vec<crate::SummonFlight>,
}
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", content = "data", rename_all = "camelCase")]
pub enum Fact {
    GoldReward {
        source: crate::ActionOrigin,
        position: Point,
        amount: u8,
    },
    ActionPhase {
        source: crate::ActionOrigin,
        phase: &'static str,
        position: Point,
        target: Option<Id>,
    },
    FirstWave,
    EffectBlocked(Id),
    Resisted {
        target: Id,
        resistance: crate::Resistance,
    },
    Spawned(Id),
    SkillImpact {
        caster: Id,
        skill: &'static str,
        position: Point,
        direction: Point,
        enhanced: bool,
    },
    SpellContact {
        key: &'static str,
        /// Map-space direction from the blast centre to this contact.
        #[serde(skip_serializing_if = "Option::is_none")]
        direction: Option<Point>,
        #[serde(skip_serializing_if = "Option::is_none")]
        radius: Option<f64>,
        target: Id,
        position: Point,
    },
    SpellImpact {
        id: Id,
        key: &'static str,
        position: Point,
    },
    SpellPlayed {
        #[serde(skip)]
        skill: Option<&'static str>,
        range: f64,
        #[serde(rename = "waveWidth")]
        wave_width: f64,
        speed: f64,
        impact: u64,
        end: u64,
        origin: Point,
        enhanced: bool,
        #[serde(rename = "skillRadius")]
        skill_radius: f64,
        #[serde(rename = "innerRadius")]
        inner_radius: f64,
        radius: f64,
        id: Id,
        key: &'static str,
        team: Team,
        position: Point,
    },
    ActionChanged {
        id: Id,
        serial: u64,
        activity: Activity,
    },
    WorldEnderBurst {
        id: Id,
        position: Point,
        facing: Point,
        opening: bool,
    },
    FormChanged {
        id: Id,
        from: &'static str,
        to: &'static str,
    },
    AreaStarted(Id),
    AreaEnded(Id),
    Missed {
        source: Id,
        target: Id,
    },
    Damage {
        #[serde(skip_serializing_if = "Option::is_none")]
        contact: Option<crate::AttackContext>,
        /// A secondary contact stays secondary even when the primary dodges.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        secondary: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        direction: Option<Point>,
        source: Id,
        target: Id,
        requested: i32,
        absorbed: i32,
        lost: i32,
        killed: bool,
    },
    Summoned {
        source: Id,
        child: Id,
    },
    AttackStarted(Id, Id),
    AttackReleased {
        source: Id,
        target: Id,
        start: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        skill: Option<&'static str>,
        attack: crate::AttackContext,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        missed: bool,
    },
    Fired(Id, Id, Id),
    ProjectileLost(Id),
    /// Physical contact only. Resisted / EffectBlocked owns the defender feedback.
    ProjectileDefended {
        projectile: Id,
        target: Id,
        form: bool,
        position: Point,
        path: crate::ContactPath,
        defense: crate::Defense,
    },
    /// Physical contact that produces a presentation cue. On first contact
    /// the target is the interceptor, not evidence that it took damage.
    ProjectileHit {
        trigger: crate::ProjectileTrigger,
        /// First-contact bursts keep the action chosen at launch, even if
        /// the shooter no longer exists when the projectile collides.
        #[serde(skip_serializing_if = "Option::is_none")]
        action: Option<&'static str>,
        path: crate::ContactPath,
        #[serde(flatten)]
        attack: crate::AttackContext,
        /// Horizontal reference for the hit, captured before either body disappears.
        #[serde(skip_serializing_if = "Option::is_none")]
        direction: Option<Point>,
        team: Team,
        #[serde(skip_serializing_if = "Option::is_none")]
        /// Center, radius and whether the primary target was airborne at impact.
        splash: Option<(Point, f64, bool)>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        volley: bool,
        position: Point,
        source_kind: &'static str,
        projectile: Id,
        target: Id,
    },
    Health {
        #[serde(skip_serializing_if = "Option::is_none")]
        heal_cast: Option<Id>,
        source: Id,
        target: Id,
        change: i32,
    },
    Died(Id),
    Cast {
        #[serde(skip)]
        team: Team,
        skill: Option<&'static str>,
        caster: Id,
        origin: Point,
        direction: Point,
    },
    Rejected {
        caster: Id,
        reason: crate::Error,
    },
    CastInterrupted {
        id: Id,
        start: u64,
        action: &'static str,
    },
    Controlled(Id, Control),
    Displaced(Id, Point),
    Landed(Id, Point),
    Blinked(Id, Point),
}
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub tick: u64,
    pub sequence: u64,
    pub fact: Fact,
}
