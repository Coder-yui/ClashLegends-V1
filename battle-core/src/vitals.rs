//! Integer health and per-source shield layers. Lifesteal reads the receipt from
//! the exact hit, before corpses are removed from the current batch.
use crate::{classic::Attack, combat::StrikeType, Battle, Control, Fact, Id};

/// Only a primary strike can produce an on-hit receipt. A secondary hit
/// inherits dodge eligibility, never the primary hit's triggers.
#[derive(Clone, Copy, Debug)]
enum Strike {
    Primary(Attack),
    Secondary(StrikeType),
}

impl Strike {
    fn kind(self) -> StrikeType {
        match self {
            Self::Primary(hit) => hit.strike_type(),
            Self::Secondary(kind) => kind,
        }
    }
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
    check_shield: bool,
    overflow: Option<(crate::ActionOrigin, f64, u64)>,
    execute: Option<f64>,
    sound: Option<(crate::ActionOrigin, &'static str)>,
    contact: Option<crate::AttackSound>,
    group: Option<(crate::ActionOrigin, &'static str, bool)>,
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
            check_shield: true,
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
    pub fn secondary_attack(source: Id, target: Id, damage: i32) -> Self {
        Self::strike(source, target, damage, StrikeType::Basic)
    }
    pub fn contact(mut self, sound: crate::AttackSound) -> Self {
        self.contact = Some(sound);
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
        self.group = Some((source, phase, center));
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
            ..Self::new(source, target, amount)
        }
    }
    pub fn delivered(source: Id, target: Id, amount: i32) -> Self {
        Self {
            check_shield: false,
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
    pub fn drain(source: Id, target: Id, damage: i32, steal: u16) -> Self {
        // Continuous attacks use the auto-attack clock, with skill contacts.
        Self {
            steal,
            ..Self::strike(source, target, damage, StrikeType::Skill)
        }
    }
}
#[derive(Clone, Copy, Debug)]
enum ShieldVisual {
    Plain,
    Pool(u64),
    Lightning(u64),
    GoldenAegis(u64),
    SolarAegis(u64, Id),
}
#[derive(Clone, Copy, Debug)]
struct Layer {
    capacity: i32,
    hp: i32,
    expires: u64,
    visual: ShieldVisual,
    restore: bool,
    explosive: Option<&'static serde_json::Value>,
    deployment: bool,
    decay: Option<(i32, u64)>,
}
#[derive(Clone, Debug, Default)]
pub(crate) struct Shields(Vec<Layer>);
impl Shields {
    pub fn restoration_until(&self) -> Option<u64> {
        self.0
            .iter()
            .filter(|l| l.restore && l.hp > 0)
            .map(|l| l.expires)
            .max()
    }
    pub fn pool_start(&self) -> Option<u64> {
        self.0
            .iter()
            .filter(|l| l.hp > 0)
            .find_map(|l| match l.visual {
                ShieldVisual::Pool(start) => Some(start),
                _ => None,
            })
    }
    pub fn lightning_start(&self) -> Option<u64> {
        self.0.iter().rev().find_map(|l| match l.visual {
            ShieldVisual::Lightning(start) if l.hp > 0 => Some(start),
            _ => None,
        })
    }
    pub fn solar_aegis(&self) -> Option<(u64, Id)> {
        self.0.iter().rev().find_map(|l| match l.visual {
            ShieldVisual::SolarAegis(start, caster) if l.hp > 0 => Some((start, caster)),
            _ => None,
        })
    }
    pub fn add_solar_aegis(&mut self, hp: i32, start: u64, expires: u64, caster: Id) {
        self.add_layer(hp, expires, ShieldVisual::SolarAegis(start, caster));
    }
    pub fn golden_aegis_start(&self) -> Option<u64> {
        self.0.iter().rev().find_map(|l| match l.visual {
            ShieldVisual::GoldenAegis(start) if l.hp > 0 => Some(start),
            _ => None,
        })
    }
    pub fn explosive_active(&self) -> bool {
        self.0.iter().any(|l| l.explosive.is_some() && l.hp > 0)
    }
    pub fn add(&mut self, hp: i32, expires: u64) {
        self.add_layer(hp, expires, ShieldVisual::Plain);
    }
    pub fn add_lightning(&mut self, hp: i32, start: u64, expires: u64) {
        self.add_layer(hp, expires, ShieldVisual::Lightning(start));
    }
    pub fn add_golden_aegis(&mut self, hp: i32, start: u64, expires: u64) {
        self.add_layer(hp, expires, ShieldVisual::GoldenAegis(start));
    }
    fn add_layer(&mut self, hp: i32, expires: u64, visual: ShieldVisual) {
        let idx = self.0.partition_point(|l| l.expires <= expires);
        self.0.insert(
            idx,
            Layer {
                capacity: hp,
                hp,
                expires,
                visual,
                restore: false,
                explosive: None,
                deployment: false,
                decay: None,
            },
        );
    }
    pub fn decaying(&mut self, hp: i32, start: u64, end: u64) {
        if end <= start || hp <= 0 {
            return;
        }
        let idx = self.0.partition_point(|layer| layer.expires <= end);
        self.0.insert(
            idx,
            Layer {
                capacity: hp,
                hp,
                expires: end,
                decay: Some((hp, end - start)),
                visual: ShieldVisual::Plain,
                restore: false,
                explosive: None,
                deployment: false,
            },
        );
    }
    pub fn replenish(&mut self, hp: i32, tick: u64, expires: u64) {
        let previous = self
            .0
            .iter()
            .position(|layer| matches!(layer.visual, ShieldVisual::Pool(_)))
            .map(|idx| self.0.remove(idx));
        let capacity = previous.map_or(0, |l| l.capacity);
        let hp = hp.saturating_add(previous.map_or(0, |l| l.hp));
        let idx = self.0.partition_point(|l| l.expires <= expires);
        self.0.insert(
            idx,
            Layer {
                hp,
                capacity: capacity.max(hp),
                expires,
                visual: previous
                    .filter(|l| l.hp > 0)
                    .map_or(ShieldVisual::Pool(tick), |l| l.visual),
                restore: false,
                explosive: None,
                deployment: false,
                decay: None,
            },
        );
    }
    pub fn explosive(&mut self, hp: i32, expires: u64, s: &'static serde_json::Value) {
        self.0.retain(|l| l.explosive.is_none());
        let idx = self.0.partition_point(|l| l.expires <= expires);
        self.0.insert(
            idx,
            Layer {
                capacity: hp,
                hp,
                expires,
                visual: ShieldVisual::Plain,
                restore: false,
                explosive: Some(s),
                deployment: false,
                decay: None,
            },
        );
    }
    pub fn expiry_burst(&self, tick: u64) -> Option<&'static serde_json::Value> {
        self.0
            .iter()
            .find(|l| l.hp > 0 && l.expires <= tick && l.explosive.is_some())
            .and_then(|l| l.explosive)
    }
    pub fn deployment(&mut self, hp: i32) {
        self.0.push(Layer {
            capacity: hp,
            hp,
            expires: u64::MAX,
            visual: ShieldVisual::Plain,
            restore: false,
            explosive: None,
            deployment: true,
            decay: None,
        });
    }
    pub fn has_deployment(&self) -> bool {
        self.0.iter().any(|l| l.deployment)
    }
    pub fn restoration(&mut self, hp: i32, expires: u64) {
        let idx = self.0.partition_point(|l| l.expires <= expires);
        self.0.insert(
            idx,
            Layer {
                capacity: hp,
                hp,
                expires,
                visual: ShieldVisual::Plain,
                restore: true,
                explosive: None,
                deployment: false,
                decay: None,
            },
        );
    }
    pub fn expire(&mut self, tick: u64) -> bool {
        for layer in &mut self.0 {
            if let Some((initial, duration)) = layer.decay {
                let left = layer.expires.saturating_sub(tick).min(duration);
                let previous = (left + 1).min(duration);
                let original_at = |t: u64| (i64::from(initial) * t as i64 / duration as i64) as i32;
                layer.hp = layer
                    .hp
                    .saturating_sub(original_at(previous) - original_at(left))
                    .max(0);
            }
        }
        let restore = self
            .0
            .iter()
            .any(|s| s.expires <= tick && s.restore && s.hp > 0);
        self.0.retain(|s| s.expires > tick);
        restore
    }
    pub fn capacity(&self) -> i32 {
        self.0
            .iter()
            .filter(|l| l.hp > 0)
            .fold(0i32, |sum, l| sum.saturating_add(l.capacity))
    }
    pub fn total(&self) -> i32 {
        self.0.iter().fold(0i32, |sum, s| sum.saturating_add(s.hp))
    }
    fn absorb(&mut self, mut damage: i32) -> i32 {
        for l in &mut self.0 {
            let spent = l.hp.min(damage);
            damage -= spent;
            l.hp -= spent;
            if damage == 0 {
                break;
            }
        }
        self.0.retain(|s| s.hp > 0);
        damage
    }
}

#[derive(Default)]
struct Batch {
    heals: Vec<Change>,
    // Thousandths of an HP, accumulated from actual HP lost, never overkill.
    steal: std::collections::BTreeMap<Id, u64>,
    kills: Vec<(Id, Id, bool)>,
    contacts: Vec<HitReceipt>,
    groups: std::collections::BTreeMap<(Id, &'static str), (crate::ActionOrigin, bool)>,
}

struct HitReceipt {
    source: Id,
    target: Id,
    hit: Attack,
    requested: i32,
    lost: i32,
}

impl Battle {
    /// Each call is one authority batch. Competing hits on the same target
    /// spend its shields and claim lethal damage in submitted contact order.
    /// Neither healing nor on-hit side effects may intervene in primary damage.
    pub(crate) fn commit(&mut self, mut changes: Vec<Change>) {
        loop {
            let mut batch = Batch::default();
            for input in changes.drain(..) {
                if input.amount > 0 {
                    batch.heals.push(input);
                } else {
                    self.apply_change(input, &mut batch);
                }
            }
            for input in std::mem::take(&mut batch.heals) {
                self.apply_change(input, &mut batch);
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
            for HitReceipt {
                source,
                target,
                hit,
                requested,
                lost,
            } in batch.contacts
            {
                self.attack_landed(source, target, hit, requested, lost, &mut changes);
            }
            for ((id, phase), (origin, center)) in batch.groups {
                if let Some(pos) = self.actors.get(&id).map(|a| a.pos) {
                    let phased = match (phase, center) {
                        ("@hit_first", true) => "@hit_first_center",
                        ("@hit_middle", true) => "@hit_middle_center",
                        ("@hit_last", true) => "@hit_last_center",
                        _ => phase,
                    };
                    self.action_phase(origin, phased, pos, None);
                    if center {
                        self.action_phase(origin, "@hit_center", pos, None);
                    }
                }
            }

            if changes.is_empty() {
                break;
            }
        }
        self.remove_dead()
    }

    fn settle_steal(&mut self, source: Id, scaled: u64) {
        let Some(caster) = self
            .actors
            .get_mut(&source)
            .filter(|a| a.hp > 0 && !a.has(Control::Stasis) && !a.grievous_wounds)
        else {
            return;
        };
        let scaled = scaled + u64::from(caster.steal_carry);
        caster.steal_carry = (scaled % 1000) as u16;
        let cap = (f64::from(caster.def.hp)
            * caster
                .card_state
                .status
                .lifesteal
                .map_or(1., |(_, _, cap)| cap))
        .round() as i32;
        let heal = (scaled / 1000).min((cap - caster.hp).max(0) as u64) as i32;
        caster.hp += heal;
        if heal > 0 {
            self.emit(Fact::Health {
                heal_cast: None,
                source,
                target: source,
                change: heal,
            });
        }
    }

    fn apply_change(&mut self, input: Change, batch: &mut Batch) {
        let Change {
            credited_spell,
            source,
            target,
            mut amount,
            steal,
            check_shield,
            overflow,
            execute,
            mut sound,
            group,
            contact,
            strike,
        } = input;
        if strike.map(Strike::kind) == Some(StrikeType::Basic) && self.dodge_attack(target) {
            return;
        }
        let attack = match strike {
            Some(Strike::Primary(hit)) => Some(hit),
            _ => None,
        };
        if let Some(hit) = attack {
            if let Some(sk) = hit.ability.filter(|s| s["kind"] == "bleeding_execute") {
                let stacks = self
                    .actors
                    .get(&target)
                    .and_then(|b| b.card_state.status.bleed.get(&source))
                    .map_or(0, |m| m.stacks);
                let rage = if self
                    .actors
                    .get(&source)
                    .is_some_and(|a| a.card_state.status.rage_until > self.tick)
                {
                    2.
                } else {
                    1.
                };
                amount = -(sk["damage"].as_f64().unwrap()
                    * rage
                    * (1. + f64::from(stacks) * sk["execute_damage_per_stack"].as_f64().unwrap()))
                .round() as i32;
            }
        }
        if amount < 0 && check_shield && self.actors.get(&target).is_some_and(|a| a.hp > 0) {
            if let Some(heal) = self.block_effect(target) {
                if heal > 0 {
                    batch.heals.push(Change::new(target, target, heal));
                }
                return;
            }
        }
        let credit = credited_spell.and_then(|id| self.owners.get(&id).copied());
        let damage_source = credited_spell.unwrap_or(source);
        let Some(a) = self.actors.get_mut(&target) else {
            return;
        };
        if a.hp <= 0 || (a.grievous_wounds && amount > 0) {
            return;
        }
        if let Some(hit) = attack {
            if a.def.role.structure() {
                if let Some(rate) = hit
                    .rules
                    .and_then(|r| r["structure_attack_multiplier"].as_f64())
                {
                    amount = (f64::from(amount) * rate).round() as i32;
                }
            }
            amount -= hit.bonus(a);
        }
        let mut sunlight = None;
        let position = a.pos;
        if amount < 0 {
            if let Some((origin, until, bonus)) = a.sunlight.take() {
                if self.tick < until {
                    amount -= bonus;
                    sunlight = Some(origin);
                }
            }
        }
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
        if amount < 0 {
            amount = (f64::from(amount) * (1. - a.reduction(self.tick))).round() as i32;
        }
        let explosive = a.shields.explosive_active();
        let deployment = a.shields.has_deployment();
        let before = a.hp;
        let delta = if amount < 0 {
            -a.shields.absorb(-amount)
        } else {
            amount
        };
        a.hp = if delta <= 0 {
            a.hp.saturating_add(delta).max(0)
        } else {
            a.hp.max(a.hp.saturating_add(delta).min(a.def.hp))
        };
        if a.card_state.status.undying > self.tick {
            a.hp = a.hp.max(1);
        }
        if a.hp == 0 {
            a.lethal_source = Some(source);
            a.killed_by = credit.or_else(|| self.owners.get(&source).copied());
        }
        let change = a.hp - before;
        if change < 0 {
            self.classic.stats.damage(damage_source, a, -change);
        }
        if a.def.key == "princess_tower" && a.hp > 0 && change < 0 {
            // A hit crossing both thresholds starts only the reached stage, as on the tower model.
            let stage = |hp: i32| {
                if i64::from(hp) * 3 <= i64::from(a.def.hp) {
                    2
                } else if i64::from(hp) * 3 <= i64::from(a.def.hp) * 2 {
                    1
                } else {
                    0
                }
            };
            let next = stage(a.hp);
            if next > stage(before) {
                self.effect_paths.push(crate::model::EffectPath {
                    source_kind: None,
                    owner: target,
                    team: a.team,
                    kind: if next == 1 {
                        "tower_break_1"
                    } else {
                        "tower_break_2"
                    },
                    target: None,
                    path: vec![a.pos],
                    start: self.tick,
                    impact: self.tick,
                    end: self.tick + 200,
                    pose: Some(crate::model::ReleasedPose {
                        facing: a.facing,
                        radius: a.def.radius,
                        cast_end: self.tick + 200,
                    }),
                });
            }
        }
        if amount < 0 {
            a.last_combat_tick = Some(self.tick);
        }
        if change < 0 {
            let gain = a
                .def
                .rules
                .and_then(|s| s["skill_resource_damage_gain_multiplier"].as_f64())
                .unwrap_or(0.);
            a.gain_resource(f64::from(-change) * gain, self.tick);
        }
        let mut heal_cast = None;
        if let Some((cast, ratio, expiry)) = overflow {
            let hp = (f64::from(amount - change) * ratio).round() as i32;
            if hp > 0 {
                a.shields.add(hp, expiry);
            }
            if hp > 0 || change > 0 {
                heal_cast = Some(cast.owner);
                sound = Some((cast, "spell:hit"));
            }
        }
        let disabled = a.hp > 0 && a.def.lightning_disables() && a.has(Control::Stun);
        let structure = a.def.role.structure();
        let target_origin = a.action_origin();
        let broke_explosive = explosive && !a.shields.explosive_active();
        let broke_deployment = deployment && !a.shields.has_deployment();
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
        if let Some((origin, phase, center)) = group {
            let entry = batch
                .groups
                .entry((origin.owner, phase))
                .or_insert((origin, false));
            entry.1 |= center;
        }
        if let Some(origin) = sunlight {
            self.action_phase(origin, "spell:sunlight", position, Some(target));
        }
        if let Some((origin, phase)) = sound {
            self.action_phase(origin, phase, position, Some(target));
            if origin.kind == "medium_lightning" && disabled {
                self.action_phase(origin, "spell:tower_disable", position, Some(target));
            }
        }
        if amount < 0 {
            self.emit(Fact::Damage {
                contact,
                // AatroxPassiveAttack uses cast type 0 and hit orientation 2:
                // the zero input falls back to the two object positions.
                direction: contact
                    .filter(|hit| hit.passive)
                    .and_then(|_| self.actors.get(&source))
                    .filter(|a| a.base_kind() == "aatrox")
                    .and_then(|a| (position - a.pos).unit()),
                source,
                target,
                requested: -amount,
                absorbed: delta - amount,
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
                heal_cast,
                source,
                target,
                change,
            });
        }
        if attack.is_some() {
            self.record_structure_attack(source, target);
        }

        if amount < 0 && before + change == 0 {
            let execute = attack
                .is_some_and(|hit| hit.ability.is_some_and(|s| s["kind"] == "bleeding_execute"));
            batch.kills.push((source, target, execute));
        }
        if let Some(hit) = attack {
            batch.contacts.push(HitReceipt {
                source,
                target,
                hit,
                requested: -amount,
                lost: -change,
            });
        }
        if change < 0 && steal > 0 && !structure {
            *batch.steal.entry(source).or_default() +=
                u64::from((-change) as u32) * u64::from(steal);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Shields;

    #[test]
    fn lightning_visual_tracks_only_its_live_shield_layers() {
        let mut shields = Shields::default();
        shields.add(60, 120);
        shields.add_lightning(180, 10, 70);
        shields.add_lightning(180, 20, 80);
        shields.absorb(180);
        assert_eq!(shields.lightning_start(), Some(20));
        shields.absorb(180);
        assert_eq!(shields.lightning_start(), None);
        assert_eq!(shields.total(), 60);
    }

    #[test]
    fn standard_aura_ends_with_its_own_shield() {
        let mut shields = Shields::default();
        shields.add_lightning(80, 3, 100);
        assert_eq!(shields.golden_aegis_start(), None);
        shields.add_golden_aegis(60, 8, 55);
        assert_eq!(shields.golden_aegis_start(), Some(8));
        shields.absorb(60);
        assert_eq!(shields.golden_aegis_start(), None);
        assert_eq!(shields.lightning_start(), Some(3));
        shields.add_golden_aegis(40, 16, 65);
        shields.expire(65);
        assert_eq!(shields.golden_aegis_start(), None);
        assert_eq!(shields.total(), 80);
    }

    #[test]
    fn bar_capacity_tracks_only_live_layers_and_retains_their_peak() {
        let mut shields = Shields::default();
        shields.add(40, 5);
        shields.replenish(60, 0, 10);
        shields.absorb(25);
        assert_eq!((shields.total(), shields.capacity()), (75, 100));
        shields.expire(5);
        assert_eq!((shields.total(), shields.capacity()), (60, 60));
        shields.absorb(30);
        shields.replenish(10, 2, 12);
        assert_eq!((shields.total(), shields.capacity()), (40, 60));
        shields.replenish(30, 3, 13);
        assert_eq!((shields.total(), shields.capacity()), (70, 70));
        assert_eq!(shields.pool_start(), Some(0));
        shields.absorb(70);
        assert_eq!(shields.pool_start(), None);
        assert_eq!((shields.total(), shields.capacity()), (0, 0));
    }
}
