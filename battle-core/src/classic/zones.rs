//! Areas which survive their caster capture the release point, team and bonuses.
use super::units::stat;
use crate::time::ceil_ticks;
use crate::{targeting::Body, timeline::Origin, vitals::Change, Battle, Control, Id, Role};
use serde_json::Value;
use std::collections::BTreeSet;

pub(crate) struct Zone {
    sound: crate::ActionOrigin,
    born: u64,
    id: Id,
    ctx: Origin,
    spec: &'static Value,
    full: bool,
    stage: Phase,
    due: u64,
}
enum Phase {
    Impact,
    Pulses(u32),
    // The same zone owns the first tick, full-strength transition and final tick.
    Storm { left: u32, full_at: u64 },
    Ring { age: u32, hit: BTreeSet<Id> },
}
impl Zone {
    fn storm_radius(&self, tick: u64, full_at: u64) -> f64 {
        // Skin0 IndicatorExpand interpolates linearly from 0.5 to 1.
        let fraction = (tick.min(full_at) - self.born) as f64 / (full_at - self.born) as f64;
        stat(self.spec, "radius", 0.) * (0.5 + 0.5 * fraction)
    }

    pub(crate) fn view(&self, tick: u64) -> crate::AreaView {
        let (radius, pulses) = match self.stage {
            Phase::Impact => (stat(self.spec, "radius", 0.), 1),
            Phase::Pulses(n) => (stat(self.spec, "radius", 0.), n),
            Phase::Storm { left, full_at } => (self.storm_radius(tick, full_at), left),
            Phase::Ring { age, .. } => (
                stat(self.spec, "shockwave_end_radius", 0.) * f64::from(age)
                    / f64::from(ceil_ticks(stat(self.spec, "shockwave_duration", 1.)).max(1)),
                1,
            ),
        };
        crate::AreaView {
            born: self.born,
            phase: match self.stage {
                Phase::Impact => "warning",
                Phase::Storm { full_at, .. } if tick < full_at => "growth",
                Phase::Pulses(_) | Phase::Storm { .. } => "sustain",
                Phase::Ring { .. } => "wave",
            },
            source_kind: self.sound.kind,
            enhanced: self.full,
            effect: self.sound.action,
            audio: if matches!(self.stage, Phase::Pulses(_) | Phase::Storm { .. }) {
                crate::audio_layers::cue(self.sound, "@zone_sustain")
                    .map(|phase| (self.sound, phase, self.born))
            } else {
                None
            },
            id: self.id,
            caster: self.ctx.caster,
            team: self.ctx.team,
            anchor: crate::AreaAnchor::Independent,
            position: self.ctx.origin,
            direction: self.ctx.direction,
            shape: crate::Shape::Circle { radius },
            next_tick: self.due,
            pulses,
        }
    }
}
impl Battle {
    fn register_zone(&mut self, mut zone: Zone) -> Zone {
        zone.id = self.next_id;
        zone.sound.owner = zone.id;
        self.next_id += 1;
        // A released star is its own emitter, including its warning sound.
        if matches!(zone.stage, Phase::Impact)
            && zone.spec["independent_on_creation"] == true
            && zone.spec["zone_duration"].as_f64().unwrap_or(0.) <= 0.
        {
            self.action_phase(zone.sound, "@start", zone.ctx.origin, None);
        }
        self.emit(crate::Fact::AreaStarted(zone.id));
        zone
    }
    pub(super) fn forward_release(
        &mut self,
        mut ctx: Origin,
        s: &'static Value,
        full: bool,
        delay: u32,
        changes: &mut Vec<Change>,
    ) {
        ctx.origin = ctx.origin + ctx.direction * stat(s, "forward_distance", 0.);
        let sound = self.actors[&ctx.caster].action_origin();
        let stage = if let Some(growth) = s["zone_growth_duration"].as_f64() {
            debug_assert_eq!(delay, 0);
            let ticks = ceil_ticks(stat(s, "zone_duration", 0.));
            let period = ceil_ticks(stat(s, "zone_tick_interval", 1.));
            Phase::Storm {
                left: 1 + ticks / period,
                full_at: self.tick + u64::from(ceil_ticks(growth)),
            }
        } else {
            Phase::Impact
        };
        let zone = self.register_zone(Zone {
            born: self.tick,
            sound,
            id: 0,
            ctx,
            spec: s,
            full,
            stage,
            due: self.tick + u64::from(delay),
        });
        self.resolve_zones([zone], changes);
    }
    pub(super) fn ground_pulses(
        &mut self,
        ctx: Origin,
        sound: crate::ActionOrigin,
        s: &'static Value,
    ) {
        let period = ceil_ticks(stat(s, "zone_tick_interval", 1.)).max(1);
        let count = ceil_ticks(stat(s, "zone_duration", 0.)) / period;
        if count > 0 {
            let zone = self.register_zone(Zone {
                born: self.tick,
                sound,
                id: 0,
                ctx,
                spec: s,
                full: false,
                stage: Phase::Pulses(count),
                due: self.tick + u64::from(period),
            });
            self.classic.zones.push(zone);
        }
    }
    pub(crate) fn advance_zones(&mut self) {
        let mut changes = vec![];
        let zones = std::mem::take(&mut self.classic.zones);
        self.resolve_zones(zones, &mut changes);
        if !changes.is_empty() {
            self.commit(changes);
        }
    }
    fn resolve_zones(&mut self, zones: impl IntoIterator<Item = Zone>, changes: &mut Vec<Change>) {
        for mut z in zones {
            if z.due > self.tick {
                self.classic.zones.push(z);
                continue;
            }
            let s = z.spec;
            let (radius, damage, slow, duration, stun) = match &z.stage {
                Phase::Impact => (
                    stat(s, "radius", 0.),
                    stat(s, "damage", 0.)
                        * if z.full {
                            stat(s, "resource_full_damage_multiplier", 1.)
                        } else {
                            1.
                        },
                    stat(s, "slow_multiplier", 1.),
                    stat(s, "slow_duration", 0.),
                    stat(s, "stun_duration", 0.)
                        * if z.full {
                            stat(s, "resource_full_stun_multiplier", 1.)
                        } else {
                            1.
                        },
                ),
                Phase::Storm { full_at, .. } if self.tick < *full_at => (
                    z.storm_radius(self.tick, *full_at),
                    stat(s, "damage", 0.),
                    stat(s, "slow_multiplier", 1.),
                    stat(s, "slow_duration", 0.),
                    0.,
                ),
                Phase::Pulses(_) | Phase::Storm { .. } => (
                    stat(s, "radius", 0.),
                    stat(s, "zone_damage", 0.),
                    stat(s, "zone_slow_multiplier", 1.),
                    stat(s, "zone_slow_duration", 0.),
                    0.,
                ),
                Phase::Ring { age, .. } => (
                    stat(s, "shockwave_end_radius", 0.) * f64::from(*age)
                        / f64::from(ceil_ticks(stat(s, "shockwave_duration", 1.))),
                    stat(s, "shockwave_damage", 0.),
                    stat(s, "shockwave_slow_multiplier", 1.),
                    stat(s, "shockwave_slow_duration", 0.),
                    0.,
                ),
            };
            if matches!(z.stage, Phase::Storm { full_at, .. } if full_at == self.tick) {
                self.action_phase(z.sound, "@zone_full", z.ctx.origin, None);
            }
            let ids: Vec<_> = self
                .actors
                .values()
                .filter(|a| {
                    a.team != z.ctx.team
                        && Body::from(*a).allows(z.ctx.team, z.ctx.source_pos)
                        && (a.pos - z.ctx.origin).length() <= radius + a.def.radius
                })
                .map(|a| a.id)
                .collect();
            for id in ids {
                if let Phase::Ring { hit, .. } = &mut z.stage {
                    if !hit.insert(id) {
                        continue;
                    }
                }
                if self.consume_effect_shield(id, changes) {
                    continue;
                }
                let hit = Change::delivered(z.ctx.caster, id, -(damage.round() as i32));
                changes.push(match z.stage {
                    Phase::Ring { .. } => hit.on_sound(z.sound, "@wave_hit"),
                    Phase::Storm { .. } => hit.on_sound(z.sound, "@zone_hit"),
                    _ => hit,
                });
                let a = self.actors.get_mut(&id).unwrap();
                if a.def.role != Role::Nexus && duration > 0. {
                    self.apply_slow(
                        id,
                        z.ctx.caster,
                        (slow * 1000.) as u16,
                        1000,
                        self.tick + u64::from(ceil_ticks(duration)),
                    );
                }
                if stun > 0. {
                    let _ = self.apply_control(
                        id,
                        Control::Stun,
                        z.ctx.caster,
                        ceil_ticks(stun),
                        self.tick,
                    );
                }
            }
            match z.stage {
                Phase::Impact => {
                    self.action_phase(z.sound, "@impact", z.ctx.origin, None);
                    self.ground_pulses(z.ctx, z.sound, s);
                    if z.full && s.get("shockwave_duration").is_some() {
                        z.stage = Phase::Ring {
                            age: 1,
                            hit: Default::default(),
                        };
                        z.due += 1;
                        self.classic.zones.push(z);
                    } else {
                        self.emit(crate::Fact::AreaEnded(z.id))
                    }
                }
                Phase::Pulses(ref mut left) | Phase::Storm { ref mut left, .. } if *left > 1 => {
                    *left -= 1;
                    z.due += u64::from(ceil_ticks(stat(s, "zone_tick_interval", 1.)));
                    self.classic.zones.push(z);
                }
                Phase::Ring { ref mut age, .. }
                    if *age < ceil_ticks(stat(s, "shockwave_duration", 0.)) =>
                {
                    *age += 1;
                    z.due += 1;
                    self.classic.zones.push(z);
                }
                _ => {
                    self.action_phase(z.sound, "@zone_end", z.ctx.origin, None);
                    self.emit(crate::Fact::AreaEnded(z.id));
                }
            }
        }
    }
}

pub(crate) struct Wave {
    sound: crate::ActionOrigin,
    played_impact: bool,
    ctx: Origin,
    start: u64,
    travel: f64,
    length: f64,
    spec: &'static Value,
    hit: BTreeSet<Id>,
}
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct WaveView {
    pub caster: Id,
    pub team: crate::Team,
    pub start: u64,
    pub origin: crate::Point,
    pub direction: crate::Point,
    pub travel: f64,
    pub length: f64,
    pub width: f64,
}
impl Wave {
    fn width_at(&self, distance: f64) -> f64 {
        let progress = (distance / self.length.max(0.001)).clamp(0., 1.);
        stat(self.spec, "attack_wave_near_width", 48.)
            * (1. + progress * (stat(self.spec, "attack_wave_max_scale", 2.) - 1.))
    }

    pub(crate) fn view(&self) -> WaveView {
        WaveView {
            caster: self.ctx.caster,
            team: self.ctx.team,
            start: self.start,
            origin: self.ctx.origin,
            direction: self.ctx.direction,
            travel: self.travel,
            length: self.length,
            width: self.width_at(self.travel),
        }
    }

    pub(crate) fn new(
        a: &crate::Actor,
        target: crate::targeting::Body,
        s: &'static Value,
        tick: u64,
    ) -> Self {
        let direction = (target.pos - a.pos).unit().unwrap_or(a.facing);
        let origin = a.pos + direction * a.def.radius;
        Self {
            sound: a.action_origin(),
            played_impact: false,
            ctx: Origin {
                caster: a.id,
                team: a.team,
                source_pos: a.pos,
                origin,
                direction,
            },
            start: tick + u64::from(ceil_ticks(stat(s, "attack_wave_delay", 0.))),
            travel: 0.,
            length: (target.pos - origin).length() + stat(s, "attack_wave_tail_distance", 40.),
            spec: s,
            hit: Default::default(),
        }
    }
}
impl Battle {
    pub(crate) fn wave_impact(&mut self, index: usize, position: crate::Point, target: Id) {
        let wave = &mut self.classic.attack_waves[index];
        // Every accepted recipient gets Enraged_Tar. Only the first contact
        // of this wave carries the impact sound.
        let phase = if std::mem::replace(&mut wave.played_impact, true) {
            "attack_wave:followup"
        } else {
            "attack_wave:hit"
        };
        let source = wave.sound;
        self.action_phase(source, phase, position, Some(target));
    }

    pub(crate) fn advance_waves(&mut self) {
        let mut damage = vec![];
        let mut waves = std::mem::take(&mut self.classic.attack_waves);
        for (index, w) in waves.iter_mut().enumerate() {
            if self.tick < w.start {
                continue;
            }
            if w.travel == 0. {
                self.action_phase(w.sound, "attack_wave:launch", w.ctx.origin, None);
            }
            let next = (w.travel + crate::time::per_tick(stat(w.spec, "attack_wave_speed", 420.)))
                .min(w.length);
            let origin = w.ctx.origin + w.ctx.direction * w.travel;
            let swept = crate::Shape::Trapezoid {
                length: next - w.travel,
                near_half: w.width_at(w.travel) * 0.5,
                far_half: w.width_at(next) * 0.5,
            };
            for a in self.actors.values() {
                if a.team != w.ctx.team
                    && Body::from(a).allows(w.ctx.team, w.ctx.source_pos)
                    && swept.hits(a.pos - origin, w.ctx.direction, a.def.radius)
                    && w.hit.insert(a.id)
                {
                    damage.push(Change::wave(
                        w.ctx.caster,
                        a.id,
                        stat(w.spec, "attack_wave_damage", 0.) as i32,
                        index,
                    ));
                }
            }
            w.travel = next;
        }
        // Keep even terminal sweeps addressable while a single batch decides
        // which contacts passed shields. Only the first accepted hit sounds.
        self.classic.attack_waves = waves;
        if !damage.is_empty() {
            self.commit(damage);
        }
        self.classic.attack_waves.retain(|w| w.travel < w.length);
    }
}
