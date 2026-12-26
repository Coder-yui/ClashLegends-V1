//! Advance the released geometry. Return ordered intersections and the end
//! of this step without consulting cards, defense or presentation.
use super::{contact::Touch, first_hit, ContactPath, Trajectory};
use crate::{
    skills::RANGE_EPS,
    targeting::{AttackFilter, Perception},
    Point, Projectile, Shape,
};

pub(super) enum Travel {
    Flying,
    Lost,
    Ended,
    Turned,
    Caught,
    Landed { index: u8, total: u8 },
}

impl Projectile {
    pub(super) fn advance(
        &mut self,
        view: &Perception,
        filter: AttackFilter,
        touches: &mut Vec<Touch>,
    ) -> Travel {
        let step = crate::time::per_tick(self.speed);
        match &mut self.trajectory {
            Trajectory::Homing => {
                let Some(&body) = view
                    .bodies
                    .get(&self.target)
                    .filter(|b| filter.accepts(**b))
                else {
                    return Travel::Lost;
                };
                let delta = body.pos - self.position;
                if delta.length() <= step + RANGE_EPS {
                    touches.push(Touch {
                        body,
                        position: body.pos,
                        path: ContactPath::Homing,
                    });
                    return Travel::Ended;
                }
                self.position = self.position + delta.unit().unwrap_or_default() * step;
                Travel::Flying
            }
            Trajectory::Ground {
                destination,
                direction,
                radius,
                total,
                bounces,
                hop_distance,
            } => {
                let delta = *destination - self.position;
                if delta.length() > step + RANGE_EPS {
                    self.position = self.position + delta.unit().unwrap() * step;
                    return Travel::Flying;
                }
                self.position = *destination;
                let circle = Shape::Circle { radius: *radius };
                view.nearby(self.position, *radius, |body| {
                    if filter.accepts(body)
                        && circle.hits(body.pos - self.position, *direction, body.radius)
                    {
                        touches.push(Touch {
                            body,
                            position: body.pos,
                            path: ContactPath::Ground,
                        });
                    }
                });
                let index = *total - *bounces;
                *bounces -= 1;
                *destination = *destination + *direction * *hop_distance;
                Travel::Landed {
                    index,
                    total: *total,
                }
            }
            Trajectory::Line {
                direction,
                left,
                pierce,
                returns,
                inbound,
                flat_front,
                hit,
            } => {
                if *inbound {
                    let delta = filter.source - self.position;
                    *left = delta.length();
                    *direction = delta.unit().unwrap_or(*direction);
                }
                let travel = step.min(*left);
                let mid = self.position + *direction * (travel / 2.);
                let (round, half_width) = if *flat_front {
                    (0., self.radius)
                } else {
                    (self.radius, 0.)
                };
                let mut contacts = vec![];
                view.nearby(mid, travel / 2. + self.radius, |body| {
                    if filter.accepts(body) && !hit.contains(&body.id) {
                        if let Some(t) = first_hit(
                            self.position,
                            *direction,
                            travel,
                            body.pos,
                            round + body.radius,
                            half_width,
                        ) {
                            contacts.push((t, body));
                        }
                    }
                });
                contacts.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.id.cmp(&b.1.id)));
                let path = if !*pierce {
                    ContactPath::First
                } else if *inbound {
                    ContactPath::Return
                } else {
                    ContactPath::Pierce
                };
                for (distance, body) in contacts {
                    let mut position = self.position + *direction * distance;
                    if *flat_front {
                        // A wide beam contacts the body along its front, not
                        // necessarily at the center of that front.
                        let normal = Point::new(-direction.y, direction.x);
                        let lateral = (body.pos - position)
                            .dot(normal)
                            .clamp(-half_width, half_width);
                        position = position + normal * lateral;
                    }
                    touches.push(Touch {
                        body,
                        position,
                        path,
                    });
                    if !*pierce {
                        return Travel::Ended;
                    }
                    hit.push(body.id);
                }
                self.position = self.position + *direction * travel;
                *left -= travel;
                if *left > RANGE_EPS {
                    Travel::Flying
                } else if *inbound {
                    Travel::Caught
                } else if *returns {
                    *inbound = true;
                    hit.clear();
                    Travel::Turned
                } else {
                    Travel::Ended
                }
            }
        }
    }
}
