//! One batch for melee, instant traces, flying projectiles and skills.
//! Resolve defenses in submission order, then healing, kills and on-hit effects.
mod defense;
mod health;
mod rewards;
use rewards::SegmentHeal;
mod shields;
use crate::projectiles::Contact;
use crate::{classic::Attack, combat::StrikeType, Battle, Fact, Id};
pub(crate) use shields::Shields;

/// Only a primary strike can produce an on-hit receipt. A secondary hit
/// inherits dodge eligibility, never the primary hit's triggers.
#[derive(Clone, Copy, Debug)]
enum Strike {
    Primary(Attack),
    Secondary(StrikeType),
    // Index in the swept wave batch, retained until all defenses settle.
    Wave(usize),
    Connection(Option<u64>),
    // Batch-local index of this segment's first submitted contact. Two
    // releases by one source at the same tick must never share a reward.
    Area {
        start: usize,
        hit: Attack,
        primary: bool,
    },
}

impl Strike {
    fn primary(self) -> Option<Attack> {
        match self {
            Self::Primary(hit)
            | Self::Area {
                hit, primary: true, ..
            } => Some(hit),
            _ => None,
        }
    }

    fn kind(self) -> StrikeType {
        match self {
            Self::Primary(hit) | Self::Area { hit, .. } => hit.strike_type(),
            Self::Secondary(kind) => kind,
            Self::Connection(_) | Self::Wave(_) => StrikeType::Skill,
        }
    }
}

/// A group emits once if any recipient passed defense. An aimed area keeps
/// the point locked on release even when its original target is absent.
#[derive(Clone, Copy, Debug)]
enum GroupAnchor {
    Caster { center: bool },
    Aim(crate::Point),
}

/// Duration of a single three-cross healing animation at 20 Hz.
pub(crate) const HEAL_PULSE_TICKS: u64 = 16;
#[derive(Clone, Copy, Debug)]
pub(crate) struct Change {
    pub(crate) credited_spell: Option<Id>,
    source: Id,
    target: Id,
    amount: i32,
    steal: u16,
    /// False once the producer has admitted the recipient and handled defense.
    pending_contact: bool,
    overflow: Option<(crate::ActionOrigin, f64, u64)>,
    execute: Option<f64>,
    sound: Option<(crate::ActionOrigin, &'static str)>,
    contact: Option<crate::AttackContext>,
    group: Option<(crate::ActionOrigin, &'static str, GroupAnchor)>,
    strike: Option<Strike>,
}
impl Change {
    pub fn new(source: Id, target: Id, amount: i32) -> Self {
        Self {
            credited_spell: None,
            source,
            target,
            amount,
            steal: 0,
            pending_contact: true,
            overflow: None,
            execute: None,
            contact: None,
            group: None,
            sound: None,
            strike: None,
        }
    }
    pub fn attack(source: Id, target: Id, damage: i32, hit: Attack) -> Self {
        Self {
            strike: Some(Strike::Primary(hit)),
            steal: hit.steal,
            ..Self::new(source, target, -damage)
        }
    }
    pub fn strike(source: Id, target: Id, damage: i32, kind: StrikeType) -> Self {
        Self {
            strike: Some(Strike::Secondary(kind)),
            ..Self::new(source, target, -damage)
        }
    }
    pub(crate) fn wave(source: Id, target: Id, damage: i32, index: usize) -> Self {
        Self {
            strike: Some(Strike::Wave(index)),
            ..Self::new(source, target, -damage)
        }
    }
    pub(crate) fn area_contact(
        source: Id,
        target: Id,
        damage: i32,
        hit: Attack,
        primary: bool,
        start: usize,
    ) -> Self {
        Self {
            strike: Some(Strike::Area {
                start,
                hit,
                primary,
            }),
            steal: if primary { hit.steal } else { 0 },
            ..Self::new(source, target, -damage)
        }
    }
    pub fn contact(mut self, context: crate::AttackContext) -> Self {
        self.contact = Some(context);
        self
    }
    pub fn on_sound(mut self, source: crate::ActionOrigin, phase: &'static str) -> Self {
        self.sound = Some((source, phase));
        self
    }
    pub fn group_sound(
        mut self,
        source: crate::ActionOrigin,
        phase: &'static str,
        center: bool,
    ) -> Self {
        self.group = Some((source, phase, GroupAnchor::Caster { center }));
        self
    }
    pub fn group_at(
        mut self,
        source: crate::ActionOrigin,
        phase: &'static str,
        aim: crate::Point,
    ) -> Self {
        self.group = Some((source, phase, GroupAnchor::Aim(aim)));
        self
    }
    pub fn execute(source: Id, target: Id, ratio: f64) -> Self {
        Self {
            execute: Some(ratio),
            ..Self::new(source, target, 0)
        }
    }
    pub fn overheal(
        source: Id,
        target: Id,
        cast: crate::ActionOrigin,
        amount: i32,
        ratio: f64,
        expiry: u64,
    ) -> Self {
        Self {
            overflow: Some((cast, ratio, expiry)),
            ..Self::delivered(source, target, amount)
        }
    }
    pub fn delivered(source: Id, target: Id, amount: i32) -> Self {
        Self {
            pending_contact: false,
            ..Self::new(source, target, amount)
        }
    }
    pub fn skill_hit(source: Id, target: Id, amount: i32, steal: f64) -> Self {
        Self {
            steal: (steal * 1000.).round() as u16,
            strike: Some(Strike::Secondary(StrikeType::Skill)),
            ..Self::delivered(source, target, -amount)
        }
    }
    pub fn drain(
        source: Id,
        target: Id,
        damage: i32,
        steal: u16,
        first_remainder: Option<u64>,
    ) -> Self {
        // Continuous attacks use the auto-attack clock, with skill contacts.
        Self {
            steal,
            strike: Some(Strike::Connection(first_remainder)),
            pending_contact: first_remainder.is_some(),
            ..Self::new(source, target, -damage)
        }
    }
}
#[derive(Default)]
struct Batch {
    heals: Vec<Change>,
    // Thousandths of an HP, accumulated from actual HP lost, never overkill.
    steal: std::collections::BTreeMap<Id, u64>,
    kills: Vec<(Id, Id, bool)>,
    contacts: Vec<HitReceipt>,
    blocked_spreads: std::collections::BTreeSet<(Id, Id)>,
    rewards: std::collections::BTreeMap<usize, SegmentHeal>,
    groups: std::collections::BTreeMap<(Id, &'static str), (crate::ActionOrigin, GroupAnchor)>,
}

pub(crate) struct HitReceipt {
    pub source: Id,
    pub target: Id,
    pub hit: Attack,
    pub outcome: HitOutcome,
}

/// A dodge never creates a hit. An effect shield confirms the contact for
/// the attacker's counters, without granting damage or target-side effects.
pub(crate) enum HitOutcome {
    Blocked,
    Applied {
        /// Before any recipient's marks, mitigation, shields or HP cap.
        base_damage: i32,
        projectile: Option<crate::projectiles::ContactSource>,
    },
}

/// The same queue carries ordinary changes and contacts pending defense.
/// Keep each projectile beside its recipient, including simultaneous pellets.
#[derive(Default)]
pub(crate) struct Impacts(Vec<(Change, Option<Contact>)>);

impl Impacts {
    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }

    pub(crate) fn push(&mut self, change: Change) {
        self.0.push((change, None));
    }

    pub(crate) fn projectile(&mut self, change: Change, contact: Contact) {
        self.0.push((change, Some(contact)));
    }
}

impl Battle {
    pub(crate) fn commit(&mut self, changes: Vec<Change>) {
        self.settle_batch(changes, Batch::default());
    }

    pub(crate) fn commit_impacts(&mut self, impacts: Impacts) {
        let mut batch = Batch::default();
        for (change, contact) in impacts.0 {
            self.submit(change, contact, &mut batch);
        }
        self.settle_batch(Vec::new(), batch);
    }

    // A simultaneous heal never rescues lethal damage. This also applies if
    // a completely unrelated shooter adds a trace to this batch.
    fn submit(&mut self, input: Change, contact: Option<Contact>, batch: &mut Batch) {
        if input.amount > 0 {
            batch.heals.push(input);
        } else {
            self.apply_change(input, batch, contact);
        }
    }

    fn settle_batch(&mut self, mut changes: Vec<Change>, mut batch: Batch) {
        loop {
            for input in changes.drain(..) {
                self.submit(input, None, &mut batch);
            }
            batch.queue_segment_heals();
            for input in std::mem::take(&mut batch.heals) {
                self.apply_change(input, &mut batch, None);
            }
            for (source, scaled) in batch.steal {
                self.settle_steal(source, scaled);
            }
            for (source, target, execute) in batch.kills {
                if execute {
                    self.unit_phase(source, "execute:kill", Some(target));
                }
                self.card_kill(source, target);
            }
            for receipt in batch.contacts {
                self.attack_landed(receipt, &mut changes);
            }
            for ((_, phase), (origin, anchor)) in batch.groups {
                match anchor {
                    GroupAnchor::Caster { center } => self.grouped_impact(origin, phase, center),
                    GroupAnchor::Aim(point) => self.action_phase(origin, phase, point, None),
                }
            }

            if changes.is_empty() {
                break;
            }
            batch = Batch::default();
        }
        self.remove_dead()
    }

    fn record_primary(&mut self, batch: &mut Batch, receipt: HitReceipt) {
        // Assist credit must be present before kills are settled. The rest
        // of the attacker's hit responses see the completed damage batch.
        self.record_structure_attack(receipt.source, receipt.target);
        batch.contacts.push(receipt);
    }

    fn apply_change(
        &mut self,
        input: Change,
        batch: &mut Batch,
        projectile: Option<crate::projectiles::Contact>,
    ) {
        // A later stasis in this batch cannot roll back an admitted contact.
        // New contacts (including rewards returning to the attacker) still
        // need an eligible recipient, irrespective of the original source.
        if input.pending_contact
            && self
                .actors
                .get(&input.target)
                .is_some_and(|a| !a.effects_enabled())
        {
            return;
        }
        let Change {
            credited_spell,
            source,
            target,
            mut amount,
            steal: _,
            pending_contact,
            overflow,
            execute,
            sound,
            group,
            contact,
            strike,
        } = input;
        let attack = strike.and_then(Strike::primary);
        if let Some(hit) = attack {
            amount = -hit.contact_damage(self, source, target, -amount);
        }
        if let Some(defense) = self.defend(
            source,
            target,
            strike,
            pending_contact && amount < 0,
            projectile.as_ref(),
            batch,
        ) {
            if defense == crate::Defense::Shield {
                if let Some(hit) = attack {
                    self.record_primary(
                        batch,
                        HitReceipt {
                            source,
                            target,
                            hit,
                            outcome: HitOutcome::Blocked,
                        },
                    );
                }
            }
            if let Some(contact) = projectile {
                contact.defended(self, defense);
            }
            return;
        }
        let shot = projectile.as_ref().map(Contact::source);
        if let Some(contact) = projectile {
            contact.resolve(self);
        }
        let credit = credited_spell.and_then(|id| self.owners.get(&id).copied());
        let damage_source = credited_spell.unwrap_or(source);
        let Some(a) = self.actors.get_mut(&target) else {
            return;
        };
        if a.hp <= 0 || (a.grievous_wounds && amount > 0) {
            return;
        }
        let position = a.pos;
        if let Some(ratio) = execute {
            if a.card_state.status.undying <= self.tick
                && f64::from(a.hp) < f64::from(a.def.hp) * ratio
            {
                self.classic.stats.damage(damage_source, a, a.hp);
                a.hp = 0;
                a.last_combat_tick = Some(self.tick);
                a.lethal_source = Some(source);
                a.killed_by = credit.or_else(|| self.owners.get(&source).copied());
                if let Some(attacker) = self.actors.get_mut(&source) {
                    attacker.last_combat_tick = Some(self.tick);
                }
                if let Some((origin, phase)) = sound {
                    self.action_phase(origin, phase, position, Some(target));
                }
            }
            return;
        }
        if let Some(hit) = attack {
            amount = -hit.damage_against(a, -amount);
        }
        let health::HealthDelta {
            before,
            amount,
            absorbed,
            change,
            heal_cast,
            sunlight,
            broke_explosive,
            broke_deployment,
        } = a.change_health(amount, self.tick, overflow);
        if a.hp == 0 {
            a.lethal_source = Some(source);
            a.killed_by = credit.or_else(|| self.owners.get(&source).copied());
        }
        if change < 0 {
            self.classic.stats.damage(damage_source, a, -change);
            if let Some(path) = a.tower_break(before, self.tick) {
                self.effect_paths.push(path);
            }
            a.gain_damage_resource(-change, self.tick);
        }
        let structure = a.def.role.structure();
        let target_origin = a.action_origin();
        if broke_explosive {
            self.action_phase(
                target_origin,
                "explosive_shield:break",
                position,
                Some(target),
            );
        }
        if broke_deployment {
            self.action_phase(
                target_origin,
                "deployment_shield:break",
                position,
                Some(target),
            );
        }
        if let Some((origin, phase, anchor)) = group {
            let entry = batch
                .groups
                .entry((origin.owner, phase))
                .or_insert((origin, anchor));
            if let GroupAnchor::Caster { center: true } = anchor {
                entry.1 = anchor;
            }
        }
        if let Some(origin) = sunlight {
            self.action_phase(origin, "spell:sunlight", position, Some(target));
        }
        if let Some((origin, phase)) = heal_cast.map(|cast| (cast, "spell:hit")).or(sound) {
            self.impact_phase(origin, phase, position, target);
        }
        if let Some(Strike::Wave(index)) = strike {
            self.wave_impact(index, position, target);
        }
        if amount < 0 {
            self.emit(Fact::Damage {
                contact,
                secondary: contact.is_some()
                    && matches!(
                        strike,
                        Some(Strike::Secondary(_) | Strike::Area { primary: false, .. })
                    ),
                direction: self.contact_direction(source, contact, position),
                source,
                target,
                requested: -amount,
                absorbed,
                lost: -change,
                killed: before + change == 0,
            });
        }
        if amount < 0 || attack.is_some() {
            if let Some(attacker) = self.actors.get_mut(&source) {
                attacker.last_combat_tick = Some(self.tick);
            }
        }
        if change != 0 || heal_cast.is_some() {
            self.emit(Fact::Health {
                heal_cast: heal_cast.map(|cast| cast.owner),
                source,
                target,
                change,
            });
        }
        if amount < 0 && before + change == 0 {
            let execute = attack.is_some_and(Attack::executes);
            batch.kills.push((source, target, execute));
        }
        if let Some(hit) = attack {
            self.record_primary(
                batch,
                HitReceipt {
                    source,
                    target,
                    hit,
                    outcome: HitOutcome::Applied {
                        projectile: shot,
                        base_damage: -input.amount,
                    },
                },
            );
        }
        batch.collect_healing(input, structure, change);
    }
}
