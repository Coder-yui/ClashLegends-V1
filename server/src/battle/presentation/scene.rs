//! One seat's frame of reference for motion, visual contacts and sound.
//! A fact that fails the visibility filter must not advance this seat's cursor.
use clash_battle_core::{AttackContext, Event, Fact, Id, Point, Snapshot, Team, UnitView};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy)]
pub(super) struct Pose {
    pub(super) kind: &'static str,
    pub(super) air: bool,
    pub(super) team: Team,
    pub(super) point: Point,
    pub(super) spawn_point: Point,
    pub(super) facing: Point,
    pub(super) radius: f64,
    pub(super) structure: bool,
    pub(super) attack: AttackContext,
    pub(super) action: &'static str,
    pub(super) deploying: bool,
    pub(super) deploy_at: u64,
    pub(super) release: u64,
    pub(super) group: Id,
    pub(super) stage: u8,
}
impl From<&UnitView> for Pose {
    fn from(u: &UnitView) -> Self {
        Self {
            kind: u.audio_kind,
            air: u.air,
            team: u.team,
            point: u.position,
            // Spit starts at the gate even on the frame it destroys itself.
            // Each child's later landing still uses its own deployment point.
            spawn_point: u.visual.void_gate_origin.unwrap_or(u.position),
            facing: u.facing,
            radius: u.radius,
            structure: u.structure,
            action: u.cast_action,
            release: u.attack.map_or(0, |a| a.release),
            group: u.deployment_group,
            deploying: u.ready_tick > u.deploy_start,
            deploy_at: u.deploy_start,
            attack: u.attack_context,
            stage: u.visual.tower_stage.unwrap_or_default(),
        }
    }
}
#[derive(Clone, Copy)]
pub(super) struct Shot {
    pub(super) source: Pose,
    pub(super) owner: Id,
}
#[derive(Default)]
pub(super) struct Scene {
    pub(super) units: BTreeMap<Id, Pose>,
    pub(super) shots: BTreeMap<Id, Shot>,
    areas: BTreeSet<Id>,
    detached_sources: BTreeSet<Id>,
    detached_waves: BTreeSet<Id>,
    detached_bleeds: BTreeSet<(Id, Id)>,
    arrivals: BTreeSet<(&'static str, Id, Id)>,
    shrines: BTreeSet<Id>,
    // Visible detached bodies retain the launch transform after the unit dies.
    pub(super) leaps: BTreeMap<Id, (Point, f64)>,
}
impl Scene {
    pub(super) fn from_field(field: &Snapshot) -> Self {
        let units: BTreeMap<_, _> = field.units.iter().map(|u| (u.id, Pose::from(u))).collect();
        // snapshot_for removes a hidden unit's carriers as well. Only a
        // public carrier whose owner has already gone can stand in for it.
        let detached = |id: &Id| !units.contains_key(id);
        Self {
            areas: field.areas.iter().map(|a| a.id).collect(),
            detached_sources: field
                .projectiles
                .iter()
                .map(|shot| shot.owner)
                .chain(field.areas.iter().map(|area| area.caster))
                .filter(detached)
                .collect(),
            detached_waves: field
                .waves
                .iter()
                .map(|wave| wave.caster)
                .filter(detached)
                .collect(),
            detached_bleeds: field.detached_bleeds.iter().copied().collect(),
            // A released hammer or fist can arrive after its owner dies.
            // Only its published recipient and the matching phase qualify.
            arrivals: field
                .effect_paths
                .iter()
                .filter_map(|path| {
                    let phase = match path.kind {
                        "forge" => "forge:arrive",
                        "hook" if field.tick < path.impact => "pull:hit",
                        _ => return None,
                    };
                    Some((phase, path.owner, path.target?))
                })
                .collect(),
            shrines: field
                .areas
                .iter()
                .filter(|a| matches!(a.source_kind, "scuttle_crab" | "void_scuttle_crab"))
                .map(|a| a.caster)
                .filter(detached)
                .collect(),
            leaps: field
                .effect_paths
                .iter()
                .filter(|p| p.kind == "sacrifice")
                .filter_map(|p| {
                    p.pose
                        .as_ref()
                        .map(|pose| (p.owner, (pose.facing, pose.radius)))
                })
                .collect(),
            units,
            shots: field
                .projectiles
                .iter()
                .map(|p| {
                    (
                        p.id,
                        Shot {
                            owner: p.owner,
                            source: Pose {
                                kind: p.source_kind,
                                air: false,
                                team: p.team,
                                point: p.origin,
                                spawn_point: p.origin,
                                facing: p.release_facing,
                                radius: p.release_radius,
                                structure: false,
                                attack: p.attack_context,
                                action: p.cast_action,
                                deploying: false,
                                deploy_at: 0,
                                group: 0,
                                release: 0,
                                stage: 0,
                            },
                        },
                    )
                })
                .collect(),
        }
    }
}

/// Tracks projectiles that may be fired and resolved between snapshots,
/// and units whose final action was visible just before they died.
pub(super) struct Visibility<'a> {
    team: usize,
    current: &'a Scene,
    previous: &'a Scene,
    pub(super) dead: BTreeMap<Id, u64>,
    fired: BTreeSet<Id>,
}

impl<'a> Visibility<'a> {
    pub(super) fn new(
        team: usize,
        current: &'a Scene,
        previous: &'a Scene,
        facts: &[Event],
    ) -> Self {
        let dead = facts
            .iter()
            .filter_map(|e| match e.fact {
                Fact::Died(id) if previous.units.contains_key(&id) => Some((id, e.tick)),
                _ => None,
            })
            .collect();
        Self {
            team,
            current,
            previous,
            dead,
            fired: BTreeSet::new(),
        }
    }

    pub(super) fn unit(&self, id: &Id) -> bool {
        self.current.units.contains_key(id) || self.dead.contains_key(id)
    }

    fn projectile(&self, id: &Id) -> bool {
        self.fired.contains(id)
            || self.current.shots.contains_key(id)
            || self.previous.shots.contains_key(id)
    }

    fn released_wave(&self, source: &Id) -> bool {
        self.current.detached_waves.contains(source)
            || self.previous.detached_waves.contains(source)
    }

    pub(super) fn shrine(&self, source: &Id) -> bool {
        self.current.shrines.contains(source) || self.previous.shrines.contains(source)
    }

    fn damage_source(&self, source: &Id, target: &Id) -> bool {
        self.unit(source)
            || self.released_wave(source)
            || self.current.detached_sources.contains(source)
            || self.previous.detached_sources.contains(source)
            || self.current.detached_bleeds.contains(&(*source, *target))
            || self.previous.detached_bleeds.contains(&(*source, *target))
    }

    /// Process facts in simulation order to track launches between snapshots.
    pub(super) fn observe(&mut self, fact: &Fact) -> bool {
        match fact {
            Fact::SkillImpact { caster: id, .. }
            | Fact::SpellContact { target: id, .. }
            | Fact::EffectBlocked(id)
            | Fact::Resisted { target: id, .. }
            | Fact::Spawned(id)
            | Fact::Died(id)
            | Fact::CastInterrupted { id, .. }
            | Fact::Controlled(id, _)
            | Fact::Displaced(id, _)
            | Fact::Landed(id, _)
            | Fact::Blinked(id, _)
            | Fact::ActionChanged { id, .. }
            | Fact::WorldEnderBurst { id, .. }
            | Fact::FormChanged { id, .. }
            | Fact::Cast { caster: id, .. } => self.unit(id),
            Fact::FirstWave => true,
            Fact::GoldReward { source, .. } => self.unit(&source.owner),
            Fact::ActionPhase {
                source,
                target,
                phase,
                ..
            } => {
                let intended_seat = if source.kind == "medium_lightning" {
                    match *phase {
                        "spell:warning" | "spell:cast" => self.team == source.team.index(),
                        "spell:warning_enemy" => self.team != source.team.index(),
                        _ => true,
                    }
                } else {
                    true
                };
                (source.owner == 0
                    || self.unit(&source.owner)
                    || target.is_some_and(|id| {
                        self.previous.arrivals.contains(&(*phase, source.owner, id))
                    })
                    || (*phase == "sacrifice:impact"
                        && self.current.leaps.contains_key(&source.owner))
                    || (matches!(
                        *phase,
                        "attack_wave:launch" | "attack_wave:hit" | "attack_wave:followup"
                    ) && self.released_wave(&source.owner))
                    || self.projectile(&source.owner)
                    || self.current.areas.contains(&source.owner)
                    || self.previous.areas.contains(&source.owner)
                    || source.spell)
                    && target.as_ref().is_none_or(|id| self.unit(id))
                    && intended_seat
            }
            Fact::Rejected { .. } => false,
            Fact::AreaStarted(id) => self.current.areas.contains(id),
            Fact::AreaEnded(id) => self.previous.areas.contains(id),
            Fact::SpellPlayed { .. } | Fact::SpellImpact { .. } => true,
            // A direction locked at windup survives the loss of its reference.
            Fact::Missed { source, target } | Fact::AttackReleased { source, target, .. } => {
                self.unit(source) && (*target == 0 || self.unit(target))
            }
            // The last pulse can remove its carrier before this snapshot.
            // Only a public shrine can heal on behalf of a missing unit.
            Fact::Damage { source, target, .. } => {
                self.unit(target) && self.damage_source(source, target)
            }
            Fact::Health {
                source,
                target,
                change,
                ..
            } if *change < 0 => self.unit(target) && self.damage_source(source, target),
            Fact::Health {
                source,
                target,
                change,
                ..
            } if *change > 0 => self.unit(target) && (self.unit(source) || self.shrine(source)),
            Fact::Summoned {
                source,
                child: target,
            }
            | Fact::Health { source, target, .. }
            | Fact::AttackStarted(source, target) => self.unit(source) && self.unit(target),
            Fact::Fired(source, target, id) => {
                self.unit(source) && (*target == 0 || self.unit(target)) && self.fired.insert(*id)
            }
            Fact::ProjectileLost(id) => {
                self.fired.contains(id) || self.previous.shots.contains_key(id)
            }
            Fact::ProjectileDefended {
                projectile, target, ..
            }
            | Fact::ProjectileHit {
                projectile, target, ..
            } => self.unit(target) && self.projectile(projectile),
        }
    }
}
