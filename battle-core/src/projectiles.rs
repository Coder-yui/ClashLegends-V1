use crate::skills::RANGE_EPS;
use crate::targeting::{Body, Perception};
use crate::vitals::Change;
use crate::{Actor, Battle, Fact, Id, Layer, Point, Projectile};
#[derive(Clone, Copy, Debug)]
pub enum Delivery {
    Homing,
    /// One trigger fires the whole spread; each ray has independent collisions.
    Line {
        count: u8,
        degrees: f64,
        distance: f64,
        pierce: bool,
        returns: bool,
    },
    Ground {
        radius: f64,
        bounces: u8,
        hop_distance: f64,
    },
}
#[derive(Clone, Copy, Debug)]
pub struct Weapon {
    pub delivery: Delivery,
    pub radius: f64,
    pub magazine: u8,
    pub reload: u32,
}
impl Default for Weapon {
    fn default() -> Self {
        Self {
            delivery: Delivery::Homing,
            radius: 4.,
            magazine: 0,
            reload: 0,
        }
    }
}
impl Weapon {
    pub fn valid(self) -> bool {
        self.radius.is_finite()
            && self.radius >= 0.
            && (self.magazine == 0 || self.reload > 0)
            && match self.delivery {
                Delivery::Homing => true,
                Delivery::Line {
                    count,
                    degrees,
                    distance,
                    ..
                } => {
                    count > 0
                        && degrees.is_finite()
                        && (0.0..=360.).contains(&degrees)
                        && distance.is_finite()
                        && distance > 0.
                }
                Delivery::Ground {
                    radius,
                    bounces,
                    hop_distance,
                } => {
                    bounces > 0
                        && radius.is_finite()
                        && radius >= 0.
                        && hop_distance.is_finite()
                        && hop_distance >= 0.
                }
            }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub enum Trajectory {
    Homing,
    Line {
        direction: Point,
        left: f64,
        pierce: bool,
        returns: bool,
        inbound: bool,
        hit: Vec<Id>,
    },
    Ground {
        destination: Point,
        direction: Point,
        radius: f64,
        bounces: u8,
        hop_distance: f64,
    },
}
pub(crate) fn fire(
    a: &Actor,
    target: Body,
    damage: i32,
    speed: f64,
    mut on_hit: crate::classic::Attack,
    out: &mut crate::combat::Effects,
) {
    let d = (target.pos - a.pos).unit().unwrap_or(a.facing);
    let spawn_offset = a.def.rules.map_or(0., |s| {
        s["projectile_spawn_offset"].as_f64().unwrap_or(0.)
            + if s["projectile_spawn_at_edge"] == true {
                a.def.radius
            } else {
                0.
            }
    });
    let muzzle = a.pos + d * spawn_offset;
    if let Some(s) = on_hit
        .rules
        .filter(|s| s.get("attack_wave_damage").is_some())
    {
        out.waves
            .push(crate::classic::zones::Wave::new(a, target, s, out.tick));
    }
    if out.tick < a.card_state.status.aura_until {
        on_hit.buff_splash_radius = a
            .card_state
            .status
            .buff_spec
            .and_then(|s| s["projectile_explosion_radius"].as_f64())
            .unwrap_or_default();
    }
    let beam = on_hit.ability.filter(|s| s["projectile_piercing"] == true);
    let target_id = if beam.is_some() { 0 } else { target.id };
    let mut launch = |trajectory| {
        let id = out.next_id;
        out.next_id += 1;
        out.shots.push(Projectile {
            release_radius: a.def.radius,
            release_facing: a.facing,
            release_ready_tick: a.ready_tick,
            attack_sound: a.attack_sound(out.tick),
            cast_action: "",
            born: out.tick,
            source_kind: a.base_kind(),
            id,
            owner: a.id,
            team: a.team,
            origin: a.pos,
            hits_air: a.def.hits_air,
            radius: beam.map_or(a.def.weapon.radius, |s| s["width"].as_f64().unwrap() / 2.),
            target: target_id,
            position: muzzle,
            damage,
            speed: beam.map_or(speed, |s| s["projectile_speed"].as_f64().unwrap()),
            trajectory,
            on_hit,
            volley: None,
        });
        out.facts.push(Fact::Fired(a.id, target_id, id));
    };
    let delivery = if let Some(s) = beam {
        Delivery::Line {
            count: 1,
            degrees: 0.,
            distance: s["length"].as_f64().unwrap(),
            pierce: true,
            returns: false,
        }
    } else if let Some(s) = on_hit.ability.filter(|s| s.get("bounce_count").is_some()) {
        Delivery::Ground {
            radius: s["radius"].as_f64().unwrap(),
            bounces: s["bounce_count"].as_u64().unwrap() as u8,
            hop_distance: s["bounce_distance"].as_f64().unwrap(),
        }
    } else {
        a.def.weapon.delivery
    };
    match delivery {
        Delivery::Homing => launch(Trajectory::Homing),
        Delivery::Line {
            count,
            degrees,
            distance,
            pierce,
            returns,
        } => {
            for n in 0..count {
                let t = if count == 1 {
                    0.
                } else {
                    f64::from(n) / f64::from(count - 1) - 0.5
                };
                let (sin, cos) = (degrees.to_radians() * t).sin_cos();
                launch(Trajectory::Line {
                    direction: Point::new(d.x * cos - d.y * sin, d.x * sin + d.y * cos),
                    left: distance,
                    pierce,
                    returns,
                    inbound: false,
                    hit: vec![],
                });
            }
        }
        Delivery::Ground {
            radius,
            bounces,
            hop_distance,
        } => launch(Trajectory::Ground {
            destination: target.pos,
            direction: d,
            radius,
            bounces,
            hop_distance,
        }),
    }
}
// The swept front is a point for a round projectile or a transverse
// segment for a flat beam. Only the victim expands a rectangular front.
fn first_hit(
    start: Point,
    dir: Point,
    length: f64,
    center: Point,
    radius: f64,
    half_width: f64,
) -> Option<f64> {
    let offset = center - start;
    let along = offset.dot(dir);
    // Work in the ray's local frame. An inflated quadratic radius moves
    // tangent impacts upstream, so use the tolerance for acceptance only.
    let side = ((offset.x * dir.y - offset.y * dir.x).abs() - half_width).max(0.);
    if (along - along.clamp(0., length)).hypot(side) > radius + RANGE_EPS {
        return None;
    }
    let half_chord = ((radius - side) * (radius + side)).max(0.).sqrt();
    Some((along - half_chord).clamp(0., length))
}
impl Projectile {
    pub(crate) fn tracked_target(&self) -> Option<Id> {
        matches!(self.trajectory, Trajectory::Homing).then_some(self.target)
    }
}

impl Battle {
    /// Revoke existing locks at the transition itself, even when eligibility
    /// returns before the next simulation step (including same-ID rebirth).
    pub(crate) fn recheck_projectiles_targeting(&mut self, target: Id) {
        let actors = &self.actors;
        let recipient = actors.get(&target).filter(|a| a.hp > 0).map(Body::from);
        let allowed = |team, origin| recipient.is_some_and(|b| b.allows(team, origin));
        let mut lost = Vec::new();
        self.shots.retain(|p| {
            if p.tracked_target() == Some(target)
                && !allowed(p.team, actors.get(&p.owner).map_or(p.origin, |a| a.pos))
            {
                lost.push(p.id);
                return false;
            }
            true
        });
        self.recheck_targeted_deliveries(target, allowed);
        for id in lost {
            self.emit(Fact::ProjectileLost(id));
        }
    }

    pub(crate) fn projectile_step(&mut self) {
        if self.shots.is_empty() {
            return;
        }
        let view = Perception::new(&self.actors);
        let mut changes = vec![];
        let mut events = vec![];
        let mut caught = Vec::new();
        let mut audio = Vec::new();
        self.shots.retain_mut(|p| {
            let sound = crate::ActionOrigin {
                owner: p.id,
                kind: p.source_kind,
                form: p.attack_sound.form,
                team: p.team,
                action: p.cast_action,
                spell: false,
            };
            let segment_start = p.position;
            let mut hit = |b: Body, position: Point| {
                if p.volley
                    .is_some_and(|id| !self.volley_hits.entry(id).or_default().insert(b.id))
                {
                    return;
                }
                changes.push(Change::attack(p.owner, b.id, p.damage, p.on_hit));
                let direction = match p.source_kind {
                    // The separate siege splash uses the projectile's last segment.
                    "siege_minion" if p.attack_sound.baron => Some(
                        (position - segment_start)
                            .unit()
                            .unwrap_or(p.release_facing),
                    ),
                    // Direct impacts using the native receiver-facing branch.
                    "princess_tower" | "sun_disc" => Some(self.actors[&b.id].facing),
                    "ranged_minion" if p.attack_sound.baron => Some(self.actors[&b.id].facing),
                    _ => None,
                };
                events.push(Fact::ProjectileHit {
                    attack: p.attack_sound,
                    direction,
                    team: p.team,
                    // The collision point can lie on the hull. Splash damage
                    // is centered on the primary target at impact.
                    splash: ((p.source_kind == "jinx" && !p.attack_sound.form)
                        || (p.source_kind == "apex_turret" && !p.attack_sound.empowered)
                        || p.on_hit.buff_splash_radius > 0.)
                        .then(|| (b.pos, p.on_hit.splash_radius(), b.layer == Layer::Air)),
                    volley: p.volley.is_some(),
                    position,
                    source_kind: p.source_kind,
                    projectile: p.id,
                    target: b.id,
                });
            };
            let source_pos = view.bodies.get(&p.owner).map_or(p.origin, |b| b.pos);
            let eligible = |b: Body| {
                b.team != p.team
                    && b.allows(p.team, source_pos)
                    && (p.hits_air || b.layer != Layer::Air)
            };
            let step = crate::time::per_tick(p.speed);
            match &mut p.trajectory {
                Trajectory::Homing => {
                    let Some(&b) = view.bodies.get(&p.target).filter(|b| eligible(**b)) else {
                        events.push(Fact::ProjectileLost(p.id));
                        return false;
                    };
                    let d = b.pos - p.position;
                    if d.length() <= step + RANGE_EPS {
                        hit(b, b.pos);
                        false
                    } else {
                        p.position = p.position + d.unit().unwrap_or_default() * step;
                        true
                    }
                }
                Trajectory::Line {
                    direction,
                    left,
                    pierce,
                    returns,
                    inbound,
                    hit: already,
                } => {
                    let home = view.bodies.get(&p.owner).map_or(p.origin, |b| b.pos);
                    if *inbound {
                        let delta = home - p.position;
                        *left = delta.length();
                        *direction = delta.unit().unwrap_or(*direction);
                    }
                    let travel = step.min(*left);
                    let mid = p.position + *direction * (travel / 2.);
                    let beam = p.source_kind == "apex_turret"
                        && p.on_hit
                            .ability
                            .is_some_and(|s| s["projectile_piercing"] == true);
                    let (round, half_width) = if beam { (0., p.radius) } else { (p.radius, 0.) };
                    let mut contacts = vec![];
                    view.nearby(mid, travel / 2. + p.radius, |b| {
                        if eligible(b) && !already.contains(&b.id) {
                            if let Some(t) = first_hit(
                                p.position,
                                *direction,
                                travel,
                                b.pos,
                                round + b.radius,
                                half_width,
                            ) {
                                contacts.push((t, b));
                            }
                        }
                    });
                    contacts.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.id.cmp(&b.1.id)));
                    for (distance, b) in contacts {
                        let mut contact = p.position + *direction * distance;
                        if beam {
                            // Keep the contact sound and fallback position on the
                            // victim's side of the front, even if it dies this step.
                            let normal = Point::new(-direction.y, direction.x);
                            let lateral =
                                (b.pos - contact).dot(normal).clamp(-half_width, half_width);
                            contact = contact + normal * lateral;
                        }
                        hit(b, contact);
                        if !*pierce {
                            return false;
                        }
                        already.push(b.id);
                    }
                    p.position = p.position + *direction * travel;
                    *left -= travel;
                    if *left > RANGE_EPS {
                        return true;
                    }
                    if *returns && !*inbound {
                        audio.push((sound, "attack_return:launch", p.position));
                        *inbound = true;
                        already.clear();
                        return true;
                    }
                    if beam {
                        // After the last swept segment only the unbound particles
                        // remain. Preserve the same birth path across a seek.
                        self.effect_paths.push(crate::model::EffectPath {
                            owner: p.id,
                            team: p.team,
                            kind: "apex_beam_tail",
                            source_kind: None,
                            target: None,
                            path: vec![p.origin, p.position],
                            start: p.born,
                            impact: self.tick,
                            end: self.tick + crate::TICKS_PER_SECOND as u64,
                            pose: Some(crate::model::ReleasedPose {
                                radius: p.release_radius,
                                facing: *direction,
                                cast_end: self.tick,
                            }),
                        });
                    }
                    if *inbound {
                        caught.push(p.owner);
                    }
                    false
                }
                Trajectory::Ground {
                    destination,
                    direction,
                    radius,
                    bounces,
                    hop_distance,
                } => {
                    let d = *destination - p.position;
                    if d.length() > step + RANGE_EPS {
                        p.position = p.position + d.unit().unwrap() * step;
                        return true;
                    }
                    p.position = *destination;
                    view.nearby(p.position, *radius, |b| {
                        if eligible(b)
                            && (crate::Shape::Circle { radius: *radius }).hits(
                                b.pos - p.position,
                                *direction,
                                b.radius,
                            )
                        {
                            hit(b, b.pos)
                        }
                    });
                    let total = p
                        .on_hit
                        .ability
                        .and_then(|s| s["bounce_count"].as_u64())
                        .unwrap_or(1);
                    let bounce = total.saturating_sub(u64::from(*bounces));
                    audio.push((
                        sound,
                        if total > 1 {
                            "bomb:impact"
                        } else {
                            "bomb:basic_impact"
                        },
                        p.position,
                    ));
                    *bounces -= 1;
                    if *bounces > 0 {
                        audio.push((
                            sound,
                            if bounce == 0 {
                                "bomb:second_launch"
                            } else {
                                "bomb:third_launch"
                            },
                            p.position,
                        ));
                    }
                    *destination = *destination + *direction * *hop_distance;
                    *bounces > 0
                }
            }
        });
        for (origin, cue, pos) in audio {
            self.action_phase(origin, cue, pos, None);
        }
        for owner in caught {
            if let Some(a) = self.actors.get_mut(&owner) {
                a.card_state.presentation.visual_action =
                    Some(("attack:return", self.tick, self.tick + 4));
            }
        }
        self.volley_hits
            .retain(|id, _| self.shots.iter().any(|p| p.volley == Some(*id)));
        for f in events {
            if let Fact::ProjectileHit {
                projectile,
                team,
                source_kind: "apex_turret",
                splash: Some((center, _, _)),
                ..
            } = &f
            {
                // One stationary blast per shell. A seek can land inside the
                // burst even when both shooter and victim have disappeared.
                self.effect_paths.push(crate::model::EffectPath {
                    owner: *projectile,
                    team: *team,
                    kind: "apex_blast",
                    source_kind: None,
                    target: None,
                    path: vec![*center],
                    start: self.tick,
                    impact: self.tick,
                    end: self.tick + 10,
                    pose: None,
                });
            }
            self.emit(f)
        }
        self.commit(changes)
    }
}
pub(crate) fn start_reload(a: &mut Actor) {
    if a.def.weapon.magazine > 0 && a.rounds < a.def.weapon.magazine && a.reload_left == 0 {
        a.reload_left = a.def.weapon.reload
    }
}
pub(crate) fn reload_tick(a: &mut Actor) {
    if a.reload_left == 0 || a.disabled() {
        return;
    }
    a.reload_left -= 1;
    if a.reload_left == 0 {
        a.rounds = a.def.weapon.magazine
    }
}
pub(crate) fn spent(a: &mut Actor) {
    if a.def.weapon.magazine > 0 {
        a.rounds = a.rounds.saturating_sub(1);
        a.reload_left = 0;
        if a.rounds == 0 {
            start_reload(a)
        }
    }
}

#[test]
fn finite_ray_includes_rotated_tangencies_and_reports_the_first_contact() {
    let p = Point::new(300., 300.);
    let dir = Point::new(0.6, 0.8);
    let side = Point::new(-0.8, 0.6);
    let hit = |x, y| first_hit(p, dir, 25., p + dir * x + side * y, 20., 0.);
    for (x, y, t) in [
        (2., 20., 2.),
        (25., -20., 25.),
        (45., 0., 25.),
        (-20., 0., 0.),
        (3., 4., 0.),
        (30., 16., 18.),
    ] {
        assert!((hit(x, y).unwrap() - t).abs() < 1e-6, "{x},{y}");
    }
    for (x, y) in [(2., 20.00001), (45.00001, 0.), (-20.00001, 0.), (26., 20.)] {
        assert_eq!(hit(x, y), None);
    }
}

#[test]
fn flat_front_sweeps_a_rotated_rectangle_without_end_caps() {
    let p = Point::new(120., 400.);
    let dir = Point::new(0.6, -0.8);
    let side = Point::new(0.8, 0.6);
    let hit = |x, y| first_hit(p, dir, 400., p + dir * x + side * y, 10., 40.);
    for (x, y, t) in [
        (-10., 40., 0.),
        (410., -40., 400.),
        (408., 46., 400.),
        (250., 50., 250.),
        (55., -37., 45.),
    ] {
        assert!((hit(x, y).unwrap() - t).abs() < 1e-6, "{x},{y}");
    }
    for (x, y) in [
        (-10.001, 0.),
        (410.001, 0.),
        (408., 46.001),
        (200., -50.001),
    ] {
        assert_eq!(hit(x, y), None, "{x},{y}");
    }
}
