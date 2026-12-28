//! Every river in the roster maps spans the arena midline. Use the physical
//! openings, including the surveyed dock, rather than wave or tower positions.
use crate::{Arena, Point, Team};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Bridge {
    pub center: Point,
    half_width: f64,
}
impl Bridge {
    pub fn permits(self, a: Point, b: Point) -> bool {
        let y = self.center.y;
        // A body already on the dividing line can leave its current bridge.
        // Entry onto that line is checked on the incoming segment.
        if a.y == y || (a.y - y) * (b.y - y) > 0. {
            return true;
        }
        let x = a.x + (b.x - a.x) * ((y - a.y) / (b.y - a.y));
        (x - self.center.x).abs() <= self.half_width
    }
}

pub(crate) struct Crossings {
    bridges: Vec<Bridge>,
    mid: f64,
}

impl Crossings {
    pub fn new(map: &Arena) -> Self {
        let y = map.height * 0.5;
        let mut water: Vec<_> = map
            .ground_obstacles
            .iter()
            .filter(|r| r.min.y <= y && r.max.y >= y)
            .collect();
        water.sort_by(|a, b| a.min.x.total_cmp(&b.min.x));
        let mut bridges = Vec::new();
        // Isolated pools don't define lanes.
        if water.first().is_some_and(|r| r.min.x == 0.) {
            let mut edge: f64 = 0.;
            for r in water {
                if r.min.x > edge {
                    bridges.push(Bridge {
                        center: Point::new((r.min.x + edge) * 0.5, y),
                        half_width: (r.min.x - edge) * 0.5,
                    });
                }
                edge = edge.max(r.max.x);
            }
            if edge < map.width {
                bridges.clear();
            }
        }
        Self {
            bridges,
            mid: map.width * 0.5,
        }
    }

    pub fn nearest(&self, x: f64, forward: f64) -> Option<Bridge> {
        self.bridges.iter().copied().min_by(|a, b| {
            (a.center.x - x)
                .abs()
                .total_cmp(&(b.center.x - x).abs())
                .then_with(|| (b.center.x * forward).total_cmp(&(a.center.x * forward)))
        })
    }

    // At the exact bridge centre, favour the inside edge of the lane.
    pub fn spawn_side(&self, x: f64, team: Team) -> f64 {
        let Some(b) = self.nearest(x, crate::movement::forward(team)) else {
            return if x < self.mid { -1. } else { 1. };
        };
        if x != b.center.x {
            return (b.center.x - x).signum();
        }
        if x == self.mid {
            return crate::movement::forward(team);
        }
        (self.mid - x).signum()
    }

    pub fn march(&self, x: f64, lane: Option<usize>, forward: f64) -> Option<Bridge> {
        lane.and_then(|i| self.bridges.get(i).copied())
            .or_else(|| self.nearest(x, forward))
    }

    pub fn chase(&self, from: Point, target: Point) -> Option<Bridge> {
        // Compare the unblocked detours. A short-lived blocker must not send a
        // pursuer to the opposite end of the map.
        let distance = |b: &Bridge| (b.center - from).length() + (target - b.center).length();
        self.bridges
            .iter()
            .copied()
            .min_by(|a, b| distance(a).total_cmp(&distance(b)))
    }
}
