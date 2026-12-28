use crate::{
    bridges::Bridge,
    path_search,
    space::{Point, Query},
};
use std::collections::VecDeque;

const CELL: f64 = 20.;
type Cell = (usize, usize);

// Pre-deployment travel must have a complete route. Walking may instead
// approach a temporary obstruction and retry while it remains in place.
pub(crate) fn route(q: &Query, start: Point, target: Point, reach: f64) -> VecDeque<Point> {
    Walk { q, bridge: None }.path(start, target, reach, false)
}

pub(crate) struct Walk<'a> {
    pub q: &'a Query<'a>,
    pub bridge: Option<Bridge>,
}

impl Walk<'_> {
    pub fn clear(&self, a: Point, b: Point) -> bool {
        self.bridge.is_none_or(|bridge| bridge.permits(a, b)) && self.q.clear(a, b)
    }

    pub fn approach(&self, from: Point, target: Point) -> Point {
        self.bridge
            .filter(|b| (from.y - b.center.y) * (target.y - b.center.y) < 0.)
            .map_or(target, |b| b.center)
    }

    pub fn path(&self, start: Point, target: Point, reach: f64, partial: bool) -> VecDeque<Point> {
        let endpoint = |p: Point| target - (target - p).unit().unwrap_or_default() * reach;
        if self.clear(start, endpoint(start)) {
            return VecDeque::from([endpoint(start)]);
        }
        let map = self.q.map;
        let size = (
            (map.width / CELL).ceil() as usize,
            (map.height / CELL).ceil() as usize,
        );
        let first = ((start.x / CELL) as usize, (start.y / CELL) as usize);
        let pos = |(x, y): Cell| {
            if (x, y) == first {
                start
            } else {
                Point::new((x as f64 + 0.5) * CELL, (y as f64 + 0.5) * CELL)
            }
        };
        let reached = |p: Point| (p - target).length() <= reach || self.clear(p, endpoint(p));
        let cells = path_search::search(
            size,
            first,
            |c| reached(pos(c)),
            |c| (((pos(c) - target).length() - reach).max(0.) / CELL * 9.) as i64,
            |a, b| {
                self.clear(pos(a), pos(b))
                    .then_some(path_search::step_cost(a, b))
            },
            None,
        );
        let mut points: VecDeque<_> = cells.into_iter().map(pos).collect();
        if points.is_empty() {
            points = self.refined_path(start, target, reached, partial);
        }
        if let Some(&last) = points.back() {
            if (last - target).length() > reach {
                let end = if reached(last) {
                    endpoint(last)
                } else {
                    self.q.clip_travel(last, self.approach(last, target))
                };
                if (end - last).length() > 1e-7 && self.clear(last, end) {
                    points.push_back(end)
                }
            }
        }
        points.pop_front();
        points
    }

    // When the regular grid misses a passage, include both exact centers
    // and the expanded obstacle boundaries. A legal edge may run along
    // the bank even when no neighboring cell center is visible.
    fn refined_path(
        &self,
        start: Point,
        target: Point,
        reached: impl Fn(Point) -> bool,
        partial: bool,
    ) -> VecDeque<Point> {
        let q = self.q;
        let bounds = q.map.bounds(q.radius);
        let mut xs = vec![start.x, target.x, bounds.min.x, bounds.max.x];
        let mut ys = vec![start.y, target.y, bounds.min.y, bounds.max.y];
        let gap = crate::space::CLEARANCE;
        for r in q.obstacles() {
            xs.extend([r.min.x - gap, r.max.x + gap]);
            ys.extend([r.min.y - gap, r.max.y + gap]);
        }
        for b in q.circles() {
            let r = q.radius + b.radius + gap;
            xs.extend([b.center.x - r, b.center.x + r]);
            ys.extend([b.center.y - r, b.center.y + r]);
        }
        for (axis, limit) in [(&mut xs, q.map.width), (&mut ys, q.map.height)] {
            axis.extend((0..(limit / CELL) as usize).map(|i| (i as f64 + 0.5) * CELL));
            axis.sort_by(f64::total_cmp);
            axis.dedup();
        }
        let first = (
            xs.binary_search_by(|v| v.total_cmp(&start.x)).unwrap(),
            ys.binary_search_by(|v| v.total_cmp(&start.y)).unwrap(),
        );
        let pos = |(x, y): Cell| Point::new(xs[x], ys[y]);
        let focus = self.approach(start, target);
        // A sealed bridge still requires both lateral alignment and forward
        // progress. A shorter diagonal to mid-river can end outside the mouth.
        let distance = |c: Cell| {
            let d = pos(c) - focus;
            if focus == target {
                d.length()
            } else {
                d.x.abs() + d.y.abs()
            }
        };
        path_search::search(
            (xs.len(), ys.len()),
            first,
            |c| reached(pos(c)),
            |c| ((pos(c) - target).length() * 10.) as i64,
            |a, b| {
                let (p, next) = (pos(a), pos(b));
                self.clear(p, next)
                    .then(|| ((p - next).length() * 10.).round().max(1.) as i64)
            },
            partial.then_some(&distance as &dyn Fn(Cell) -> f64),
        )
        .into_iter()
        .map(pos)
        .collect()
    }
}
