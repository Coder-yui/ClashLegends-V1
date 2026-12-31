use crate::{Actor, Arena, Control, Error, Id, Point, Team};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AimKind {
    Instant,
    Point,
    Direction,
    PointAndDirection,
}
#[derive(Clone, Copy, Debug)]
pub enum Aim {
    Instant,
    Point(Point),
    Direction(Point),
    PointAndDirection { origin: Point, direction: Point },
}
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub enum Shape {
    Circle {
        radius: f64,
    },
    Ring {
        inner: f64,
        outer: f64,
    },
    Fan {
        radius: f64,
        half_angle: f64,
    },
    Strip {
        length: f64,
        half_width: f64,
    },
    Trapezoid {
        length: f64,
        near_half: f64,
        far_half: f64,
    },
}
// Same inclusive boundary as attack range. Projection onto a rotated edge
// can add a few floating-point units to a mathematically tangent distance.
pub(crate) const RANGE_EPS: f64 = 1e-8;

fn fan_distance(offset: Point, dir: Point, radius: f64, angle: f64, half_width: f64) -> f64 {
    let p = Point::new(offset.dot(dir), (offset.x * dir.y - offset.y * dir.x).abs());
    let nearest = if p.y.atan2(p.x) <= angle {
        let len = p.length();
        if len <= radius {
            p
        } else {
            p * (radius / len)
        }
    } else {
        let (sin, cos) = angle.sin_cos();
        let edge = Point::new(cos, sin);
        edge * p.dot(edge).clamp(0., radius)
    };
    if nearest.y <= half_width {
        return (p - nearest).length();
    }
    // The closest point on the full fan falls outside its bonus strip.
    // Project onto the finite segment between the radial edge and the arc.
    let start = half_width / angle.tan();
    let end = (radius * radius - half_width * half_width).max(0.).sqrt();
    let x = p.x.clamp(start.min(end), end);
    (p - Point::new(x, half_width)).length()
}

impl Shape {
    pub(crate) fn hits(self, offset: Point, dir: Point, body: f64) -> bool {
        let body = body + RANGE_EPS;
        match self {
            Self::Circle { radius } => offset.length() <= radius + body,
            Self::Ring { inner, outer } => {
                offset.length() + body >= inner && offset.length() <= outer + body
            }
            Self::Fan { radius, half_angle } => {
                fan_distance(offset, dir, radius, half_angle, f64::INFINITY) <= body
            }
            Self::Trapezoid {
                length,
                near_half,
                far_half,
            } => {
                let along = offset.dot(dir);
                let side = (offset.x * dir.y - offset.y * dir.x).abs();
                let x = along.clamp(0., length);
                let edge = Point::new(length, far_half - near_half);
                if side <= near_half + edge.y * x / length {
                    return (along - x).abs() <= body;
                }
                // Nearest point on the sloping edge, including its two corners.
                let p = Point::new(along, side - near_half);
                let t = (p.dot(edge) / edge.dot(edge)).clamp(0., 1.);
                (p - edge * t).length() <= body
            }
            Self::Strip { length, half_width } => {
                let along = offset.dot(dir);
                let across = offset.x * dir.y - offset.y * dir.x;
                let dx = along - along.clamp(0., length);
                let dy = across - across.clamp(-half_width, half_width);
                dx.hypot(dy) <= body
            }
        }
    }

    /// Constant-width bonus region inside a frontal hit, measured from the same origin.
    pub(crate) fn hits_center(self, offset: Point, dir: Point, body: f64, half_width: f64) -> bool {
        match self {
            Self::Fan { radius, half_angle } => {
                fan_distance(offset, dir, radius, half_angle, half_width) <= body + RANGE_EPS
            }
            Self::Strip { length, .. } | Self::Trapezoid { length, .. } => {
                Self::Strip { length, half_width }.hits(offset, dir, body)
            }
            _ => false,
        }
    }
}
#[derive(Clone, Copy, Debug)]
pub enum Effect {
    CardAbility(crate::classic::CardAbility),
    Area(crate::TimedArea),
    Summon(crate::SpawnBatch),
    Transform(crate::Transform),
    HealTroops(i32),
    Empower {
        movement: u16,
        attack: u16,
        damage: u16,
        ticks: u32,
    },
    Motion(crate::Motion),
    Damage(i32),
    Slow {
        movement: u16,
        attack: u16,
        ticks: u32,
    },
    Heal(i32),
    Stealth {
        ticks: u32,
    },
    Sanctuary {
        radius: f64,
        ticks: u32,
    },
    EffectShield {
        ticks: u32,
    },
    Blind {
        charges: u8,
    },
    SelfShield {
        amount: i32,
        ticks: u32,
    },
    Shield {
        amount: i32,
        ticks: u32,
    },
    Control {
        kind: Control,
        ticks: u32,
    },
    Push {
        distance: f64,
        speed: f64,
        extension: f64,
    },
}
impl Effect {
    pub(crate) fn valid(self) -> bool {
        match self {
            Self::CardAbility(_) => true,
            Self::Transform(t) => t.revert_after != Some(0),
            Self::HealTroops(n) => n >= 0,
            Self::Empower {
                movement,
                attack,
                damage,
                ticks,
            } => [movement, attack, damage].iter().all(|&r| r >= 1000) && ticks > 0,
            Self::Area(area) => area.valid(),
            Self::Stealth { ticks } | Self::EffectShield { ticks } => ticks > 0,
            Self::Sanctuary { radius, ticks } => radius.is_finite() && radius > 0. && ticks > 0,
            Self::Blind { charges } => charges > 0,
            Self::Shield { amount, ticks } | Self::SelfShield { amount, ticks } => {
                amount > 0 && ticks > 0
            }
            Self::Motion(m) => m.valid(),
            Self::Summon(b) => b.count > 0,
            Self::Damage(n) | Self::Heal(n) => n > 0,
            Self::Control { ticks, .. } => ticks > 0,
            Self::Slow {
                movement,
                attack,
                ticks,
            } => ticks > 0 && (1..=1000).contains(&movement) && (1..=1000).contains(&attack),
            Self::Push {
                distance,
                speed,
                extension,
            } => {
                distance.is_finite()
                    && distance > 0.
                    && speed.is_finite()
                    && speed > 0.
                    && extension.is_finite()
                    && extension >= 0.
            }
        }
    }
    pub(crate) fn ally(self) -> bool {
        matches!(
            self,
            Self::Heal(_) | Self::HealTroops(_) | Self::Shield { .. }
        )
    }
}
#[derive(Clone, Debug)]
pub struct Skill {
    pub aim: AimKind,
    pub cast_range: f64,
    pub shape: Shape,
    pub effects: Vec<Effect>,
    pub cooldown: u32,
}
impl Skill {
    pub(crate) fn valid(&self) -> bool {
        let ok = |v: f64| v.is_finite() && v >= 0.;
        !self.effects.is_empty()
            && self.effects.iter().all(|effect| effect.valid())
            && self.effects.iter().skip(1).all(|e| {
                !matches!(e,Effect::Motion(m) if m.autonomous())
                    && !matches!(e, Effect::Transform(_))
            })
            && self.cooldown > 0
            && ok(self.cast_range)
            && self.shape.valid()
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Cast {
    pub caster: Id,
    pub aim: Aim,
}
pub(crate) fn activation_locked(a: &Actor, skill: &Skill, tick: u64) -> bool {
    if let Some(Effect::CardAbility(s)) = skill.effects.first() {
        use crate::classic::SkillKind::*;
        if a.has(Control::Root)
            && matches!(s.kind, Dash | DashStrike | MovementStrike | TerrainCharge)
            || s.kind == MovementStrike && a.card_state.mobility.prepared_charge.is_some()
        {
            return true;
        }
        if s.spec["requires_full_resource"] == true
            && a.card_state.meter.value
                < a.def
                    .rules
                    .and_then(|r| r["skill_resource_max"].as_f64())
                    .unwrap_or(0.)
        {
            return true;
        }
    }
    if a.card_state
        .attacks
        .empowered
        .is_some_and(|(s, _)| s["projectile_piercing"] == true)
    {
        return true;
    }
    let while_controlled =
        matches!(skill.effects.first(), Some(Effect::CardAbility(s)) if s.cast.while_controlled);
    tick < a.skill_ready_tick()
        || !a.effects_enabled()
        || (!while_controlled && (a.disabled() || a.has(Control::Taunt) || a.has(Control::Silence)))
}

pub(crate) fn resolve(
    map: &Arena,
    a: &Actor,
    team: Team,
    tick: u64,
    aim: Aim,
) -> Result<(Skill, Point, Point), Error> {
    if a.team != team {
        return Err(Error::Ownership);
    }
    let skill = a.def.skill.as_ref().ok_or(Error::NoSkill)?;
    if activation_locked(a, skill, tick) {
        return Err(Error::Controlled);
    }
    if tick < a.next_skill && !a.card_state.status.free_execute {
        return Err(Error::Cooldown);
    }
    let (origin, heading) = match (skill.aim, aim) {
        (AimKind::Instant, Aim::Instant) => (a.pos, a.facing),
        (AimKind::Point, Aim::Point(p)) => (p, a.facing),
        (AimKind::Direction, Aim::Direction(d)) => (a.pos, d),
        (AimKind::PointAndDirection, Aim::PointAndDirection { origin, direction }) => {
            (origin, direction)
        }
        _ => return Err(Error::WrongAim),
    };
    if !map.contains(origin) || (origin - a.pos).length() > skill.cast_range {
        return Err(Error::InvalidPoint);
    }
    Ok((
        skill.clone(),
        origin,
        heading.unit().ok_or(Error::InvalidDirection)?,
    ))
}

impl Shape {
    pub(crate) fn valid(self) -> bool {
        let ok = |v: f64| v.is_finite() && v >= 0.;
        match self {
            Self::Circle { radius } => ok(radius),
            Self::Ring { inner, outer } => ok(inner) && ok(outer) && inner <= outer,
            Self::Fan { radius, half_angle } => {
                ok(radius) && (0.0..=std::f64::consts::PI).contains(&half_angle)
            }
            Self::Strip { length, half_width } => ok(length) && ok(half_width),
            Self::Trapezoid {
                length,
                near_half,
                far_half,
            } => ok(length) && length > 0. && ok(near_half) && ok(far_half),
        }
    }
}

#[test]
fn skill_shapes_include_tangent_bodies_and_respect_endpoints() {
    // The same offsets relative to the impact origin must work on both axes.
    let circle = Shape::Circle { radius: 20. };
    let ring = Shape::Ring {
        inner: 10.,
        outer: 20.,
    };
    let strip = Shape::Strip {
        length: 20.,
        half_width: 10.,
    };
    let fan = Shape::Fan {
        radius: 20.,
        half_angle: std::f64::consts::FRAC_PI_4,
    };
    for (shape, x, y, outward) in [
        (circle, 25., 0., 1.),
        (ring, 5., 0., -1.),
        (ring, 25., 0., 1.),
        (strip, -5., 0., -1.),
        (strip, 25., 0., 1.),
        (strip, 23., 14., 1.), // rounded far corner, 3-4-5
        (fan, -5., 0., -1.),
        (fan, 25., 0., 1.),
    ] {
        for d in [-0.01, 0., 0.01] {
            let along = x + d * outward;
            for (offset, dir) in [
                (Point::new(along, y), Point::new(1., 0.)),
                (Point::new(-y, along), Point::new(0., 1.)),
            ] {
                assert_eq!(shape.hits(offset, dir, 5.), d <= 0., "{shape:?} {offset:?}");
            }
        }
    }
    for sign in [-1., 1.] {
        for (shape, side) in [(strip, 15.), (fan, 8. + 5. * 2_f64.sqrt())] {
            for d in [-0.01, 0., 0.01] {
                let offset = Point::new(8., sign * (side + d));
                assert_eq!(
                    shape.hits(offset, Point::new(1., 0.), 5.),
                    d <= 0.,
                    "{shape:?} {offset:?}"
                );
            }
        }
    }
}

#[test]
fn frontal_edges_and_bonus_regions_use_the_nearest_point_in_the_region() {
    let dir = Point::new(1., 0.);
    let trapezoid = Shape::Trapezoid {
        length: 40.,
        near_half: 10.,
        far_half: 40.,
    };
    for sign in [-1., 1.] {
        // The perpendicular from (17, 29) touches (20, 25), not (17, 22.75).
        for d in [-0.01, 0., 0.01] {
            assert_eq!(
                trapezoid.hits(Point::new(17., sign * (29. + d)), dir, 5.),
                d <= 0.
            );
            assert_eq!(
                trapezoid.hits(Point::new(43., sign * (44. + d)), dir, 5.),
                d <= 0.
            );
            assert_eq!(
                trapezoid.hits_center(Point::new(43., sign * (9. + d)), dir, 5., 5.),
                d <= 0.
            );
        }
    }
    let fan = Shape::Fan {
        radius: 25.,
        half_angle: std::f64::consts::FRAC_PI_4,
    };
    // The bonus strip ends at (20,15) on the arc. Reaching the arc and
    // reaching the infinite strip separately does not imply a bonus hit.
    let outside = Point::new(22., 19.9);
    assert!(fan.hits(outside, dir, 5.));
    assert!(!fan.hits_center(outside, dir, 5., 15.));
    assert!(fan.hits_center(Point::new(23., 19.), dir, 5., 15.));
}
