//! Numeric shields absorb damage after a successful contact. Effect shields
//! are a defense against the whole incoming effect and never enter this pool.
use crate::Id;

#[derive(Clone, Copy, Debug)]
enum ShieldKind {
    Plain,
    Pool(u64),
    Lightning(u64),
    GoldenAegis(u64),
    SolarAegis(u64, Id),
    Restoration,
    Deployment,
    Explosive(&'static serde_json::Value),
    Decaying { duration: u64 },
}
#[derive(Clone, Copy, Debug)]
struct Layer {
    capacity: i32,
    hp: i32,
    expires: u64,
    kind: ShieldKind,
}
#[derive(Clone, Debug, Default)]
pub(crate) struct Shields(Vec<Layer>);
impl Shields {
    pub fn restoration_until(&self) -> Option<u64> {
        self.0
            .iter()
            .filter(|l| matches!(l.kind, ShieldKind::Restoration) && l.hp > 0)
            .map(|l| l.expires)
            .max()
    }
    pub fn pool_start(&self) -> Option<u64> {
        self.0
            .iter()
            .filter(|l| l.hp > 0)
            .find_map(|l| match l.kind {
                ShieldKind::Pool(start) => Some(start),
                _ => None,
            })
    }
    pub fn lightning_start(&self) -> Option<u64> {
        self.0.iter().rev().find_map(|l| match l.kind {
            ShieldKind::Lightning(start) if l.hp > 0 => Some(start),
            _ => None,
        })
    }
    pub fn solar_aegis(&self) -> Option<(u64, Id)> {
        self.0.iter().rev().find_map(|l| match l.kind {
            ShieldKind::SolarAegis(start, caster) if l.hp > 0 => Some((start, caster)),
            _ => None,
        })
    }
    pub fn add_solar_aegis(&mut self, hp: i32, start: u64, expires: u64, caster: Id) {
        self.add_layer(hp, expires, ShieldKind::SolarAegis(start, caster));
    }
    pub fn golden_aegis_start(&self) -> Option<u64> {
        self.0.iter().rev().find_map(|l| match l.kind {
            ShieldKind::GoldenAegis(start) if l.hp > 0 => Some(start),
            _ => None,
        })
    }
    pub fn explosive_active(&self) -> bool {
        self.0
            .iter()
            .any(|l| matches!(l.kind, ShieldKind::Explosive(_)) && l.hp > 0)
    }
    pub fn add(&mut self, hp: i32, expires: u64) {
        self.add_layer(hp, expires, ShieldKind::Plain);
    }
    pub fn add_lightning(&mut self, hp: i32, start: u64, expires: u64) {
        self.add_layer(hp, expires, ShieldKind::Lightning(start));
    }
    pub fn add_golden_aegis(&mut self, hp: i32, start: u64, expires: u64) {
        self.add_layer(hp, expires, ShieldKind::GoldenAegis(start));
    }
    // Earliest expiry absorbs first, preserving insertion order on ties.
    // Every shield has one behavior and one independently tracked HP bar.
    fn insert(&mut self, layer: Layer) {
        let idx = self.0.partition_point(|l| l.expires <= layer.expires);
        self.0.insert(idx, layer);
    }
    fn add_layer(&mut self, hp: i32, expires: u64, kind: ShieldKind) {
        self.insert(Layer {
            capacity: hp,
            hp,
            expires,
            kind,
        });
    }
    pub fn decaying(&mut self, hp: i32, start: u64, end: u64) {
        if end > start && hp > 0 {
            self.add_layer(
                hp,
                end,
                ShieldKind::Decaying {
                    duration: end - start,
                },
            );
        }
    }
    pub fn replenish(&mut self, hp: i32, tick: u64, expires: u64) {
        let previous = self
            .0
            .iter()
            .position(|l| matches!(l.kind, ShieldKind::Pool(_)))
            .map(|idx| self.0.remove(idx));
        let hp = hp.saturating_add(previous.map_or(0, |l| l.hp));
        self.insert(Layer {
            hp,
            capacity: previous.map_or(hp, |l| l.capacity.max(hp)),
            expires,
            kind: previous
                .filter(|l| l.hp > 0)
                .map_or(ShieldKind::Pool(tick), |l| l.kind),
        });
    }
    pub fn explosive(&mut self, hp: i32, expires: u64, s: &'static serde_json::Value) {
        self.0
            .retain(|l| !matches!(l.kind, ShieldKind::Explosive(_)));
        self.add_layer(hp, expires, ShieldKind::Explosive(s));
    }
    pub fn expiry_burst(&self, tick: u64) -> Option<&'static serde_json::Value> {
        self.0.iter().find_map(|l| match l.kind {
            ShieldKind::Explosive(s) if l.hp > 0 && l.expires <= tick => Some(s),
            _ => None,
        })
    }
    pub fn deployment(&mut self, hp: i32) {
        self.add_layer(hp, u64::MAX, ShieldKind::Deployment);
    }
    pub fn has_deployment(&self) -> bool {
        self.0
            .iter()
            .any(|l| matches!(l.kind, ShieldKind::Deployment))
    }
    pub fn restoration(&mut self, hp: i32, expires: u64) {
        self.add_layer(hp, expires, ShieldKind::Restoration);
    }
    pub fn expire(&mut self, tick: u64) -> bool {
        for layer in &mut self.0 {
            if let ShieldKind::Decaying { duration } = layer.kind {
                let initial = layer.capacity;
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
            .any(|s| s.expires <= tick && matches!(s.kind, ShieldKind::Restoration) && s.hp > 0);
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
    pub(super) fn absorb(&mut self, mut damage: i32) -> i32 {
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

#[cfg(test)]
mod tests {
    use super::Shields;

    #[test]
    fn equal_expiration_keeps_order_and_only_surviving_layers_trigger() {
        let mut shields = Shields::default();
        shields.deployment(100);
        shields.restoration(40, 8);
        shields.explosive(30, 8, &serde_json::Value::Null);
        shields.decaying(40, 0, 4);
        assert!(!shields.expire(1));
        assert_eq!(shields.total(), 200);
        shields.absorb(70);
        assert_eq!(shields.restoration_until(), None);
        assert!(shields.explosive_active());
        assert!(shields.expiry_burst(8).is_some());
        assert!(!shields.expire(8));
        assert_eq!(shields.total(), 100);
        assert!(shields.has_deployment());
        shields.absorb(100);
        assert!(!shields.has_deployment());
    }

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
