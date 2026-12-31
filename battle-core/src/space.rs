use std::ops::{Add, Mul, Sub};

/// Step just outside a closed obstacle when projecting centers or finding paths.
pub(crate) const CLEARANCE: f64 = 0.00001;

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}
impl Point {
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
    pub fn length(self) -> f64 {
        self.x.hypot(self.y)
    }
    pub fn dot(self, other: Self) -> f64 {
        self.x * other.x + self.y * other.y
    }
    pub fn unit(self) -> Option<Self> {
        let n = self.length();
        (n.is_finite() && n > 1e-9).then(|| self * (1.0 / n))
    }
    pub fn finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}
impl Add for Point {
    type Output = Self;
    fn add(self, p: Self) -> Self {
        Self::new(self.x + p.x, self.y + p.y)
    }
}
impl Sub for Point {
    type Output = Self;
    fn sub(self, p: Self) -> Self {
        Self::new(self.x - p.x, self.y - p.y)
    }
}
impl Mul<f64> for Point {
    type Output = Self;
    fn mul(self, k: f64) -> Self {
        Self::new(self.x * k, self.y * k)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Rect {
    pub min: Point,
    pub max: Point,
}
impl Rect {
    fn expand(self, r: f64) -> Self {
        let d = Point::new(r, r);
        Self {
            min: self.min - d,
            max: self.max + d,
        }
    }
    pub(crate) fn contains(self, p: Point) -> bool {
        p.x >= self.min.x && p.x <= self.max.x && p.y >= self.min.y && p.y <= self.max.y
    }
    // Slab intersection along a ray. A stationary axis must lie in its slab.
    pub(crate) fn interval(self, p: Point, d: Point) -> Option<(f64, f64)> {
        let (mut lo, mut hi) = (f64::NEG_INFINITY, f64::INFINITY);
        for (v, s, min, max) in [
            (p.x, d.x, self.min.x, self.max.x),
            (p.y, d.y, self.min.y, self.max.y),
        ] {
            if s.abs() < 1e-12 {
                if v < min || v > max {
                    return None;
                }
            } else {
                let (a, b) = ((min - v) / s, (max - v) / s);
                lo = lo.max(a.min(b));
                hi = hi.min(a.max(b));
            }
        }
        (lo <= hi).then_some((lo, hi))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layer {
    Ground,
    Air,
}

#[derive(Clone, Debug)]
pub struct Arena {
    pub width: f64,
    pub height: f64,
    pub ground_obstacles: Vec<Rect>,
    pub land_obstacles: Vec<Rect>,
}
impl Arena {
    pub fn classic() -> Self {
        crate::classic::MatchMap::rift().arena
    }
    pub(crate) fn bounds(&self, r: f64) -> Rect {
        Rect {
            min: Point::new(r, r),
            max: Point::new(self.width - r, self.height - r),
        }
    }
    pub fn contains(&self, p: Point) -> bool {
        p.finite() && self.bounds(0.).contains(p)
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Block {
    pub id: u64,
    pub center: Point,
    pub radius: f64,
    pub layer: Layer,
    pub stasis: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TerrainPassage {
    Ordinary,
    River,
    All,
}
impl crate::UnitDef {
    pub(crate) fn terrain_passage(&self) -> TerrainPassage {
        if self.rules.is_some_and(|r| r["terrain_traversal"] == true) {
            TerrainPassage::All
        } else if self.rules.is_some_and(|r| r["river_traversal"] == true) {
            TerrainPassage::River
        } else {
            TerrainPassage::Ordinary
        }
    }
}
#[derive(Clone, Copy)]
pub(crate) struct Query<'a> {
    pub terrain: TerrainPassage,
    pub pass_structures: bool,
    pub map: &'a Arena,
    pub blocks: &'a [Block],
    pub id: u64,
    pub layer: Layer,
    pub radius: f64,
}
impl Query<'_> {
    /// Test the same position with normal terrain and structure collision.
    pub(crate) fn ordinary(self) -> Self {
        Self {
            terrain: TerrainPassage::Ordinary,
            pass_structures: false,
            ..self
        }
    }
    pub(crate) fn needs_bridge(&self) -> bool {
        self.layer == Layer::Ground && self.terrain == TerrainPassage::Ordinary
    }
    pub(crate) fn obstacles(&self) -> impl Iterator<Item = Rect> + '_ {
        self.map
            .ground_obstacles
            .iter()
            .filter(|_| self.needs_bridge())
            .chain(
                self.map
                    .land_obstacles
                    .iter()
                    .filter(|_| self.layer == Layer::Ground && self.terrain != TerrainPassage::All),
            )
            .map(|r| r.expand(self.radius))
    }
    pub(crate) fn circles(&self) -> impl Iterator<Item = &Block> {
        self.blocks.iter().filter(|b| {
            b.id != self.id && b.layer == self.layer && (!self.pass_structures || b.stasis)
        })
    }
    pub(crate) fn overlaps_block(&self, p: Point) -> bool {
        self.circles()
            .any(|b| (p - b.center).length() < self.radius + b.radius)
    }
    pub fn legal(&self, p: Point) -> bool {
        p.finite()
            && self.map.bounds(self.radius).contains(p)
            && !self.obstacles().any(|r| r.contains(p))
            && !self.overlaps_block(p)
    }
    pub fn clear(&self, a: Point, b: Point) -> bool {
        if !self.legal(b) {
            return false;
        }
        let d = b - a;
        if self.obstacles().any(|r| {
            r.interval(a, d)
                .is_some_and(|(lo, hi)| hi >= 0. && lo <= 1.)
        }) {
            return false;
        }
        let len = d.dot(d);
        self.circles().all(|c| {
            let t = if len > 0. {
                ((c.center - a).dot(d) / len).clamp(0., 1.)
            } else {
                0.
            };
            (a + d * t - c.center).length() >= self.radius + c.radius
        })
    }
    /// Contact motion can slide, unlike a charge or a knockback. Sweep the
    /// full segment even if its endpoint happens to be legal beyond a corner.
    pub(crate) fn slide(&self, start: Point, delta: Point) -> Point {
        let end = start + delta;
        if self.clear(start, end) {
            return end;
        }
        let len = delta.length();
        if len < 1e-9 {
            return start;
        }
        let mut at = 1.;
        let mut normal = Point::default();
        let mut hit = |t: f64, n: Point| {
            if t >= -1e-9 && t <= at && n.dot(delta) < 0. {
                at = t.max(0.);
                normal = n;
            }
        };
        let x = Point::new(1., 0.);
        let y = Point::new(0., 1.);
        let bounds = self.map.bounds(self.radius);
        for (p, d, lo, hi, axis) in [
            (start.x, delta.x, bounds.min.x, bounds.max.x, x),
            (start.y, delta.y, bounds.min.y, bounds.max.y, y),
        ] {
            if d < 0. {
                hit((lo - p) / d, axis)
            }
            if d > 0. {
                hit((hi - p) / d, axis * -1.)
            }
        }
        for r in self.obstacles() {
            if let Some((t, _)) = r.interval(start, delta) {
                if !(0. ..=1.).contains(&t) {
                    continue;
                }
                let p = start + delta * t;
                let normal =
                    if (p.x - r.min.x).abs().min((p.x - r.max.x).abs()) < 1e-8 && delta.x != 0. {
                        x * -delta.x.signum()
                    } else {
                        y * -delta.y.signum()
                    };
                hit(t, normal)
            }
        }
        for b in self.circles() {
            let rel = start - b.center;
            let dot = rel.dot(delta);
            let d2 = delta.dot(delta);
            let disc = dot * dot - d2 * (rel.dot(rel) - (b.radius + self.radius).powi(2));
            if dot < 0. && disc >= 0. {
                let t = (-dot - disc.sqrt()) / d2;
                if let Some(n) = (rel + delta * t).unit() {
                    hit(t, n)
                }
            }
        }
        let stop = start + delta * (at - 1e-6 / len).max(0.);
        if normal == Point::default() || !self.clear(start, stop) {
            return self.clip_travel(start, end);
        }
        let tangent = (delta - normal * normal.dot(delta)) * (1. - at);
        if tangent.dot(tangent) < 1e-16 {
            stop
        } else {
            self.clip_travel(stop, stop + tangent)
        }
    }

    /// Growth may shift a center locally, but must not relocate it through a
    /// wall to an unrelated free pocket. The old body must clear the path.
    pub(crate) fn fit_growth(
        &self,
        start: Point,
        old: f64,
        forward: f64,
        fixed: bool,
    ) -> Option<Point> {
        if self.legal(start) {
            return Some(start);
        }
        if fixed {
            return None;
        }
        let prior = Query {
            radius: old,
            ..*self
        };
        let limit = 2. * (self.radius - old).max(0.) + 0.0001;
        self.nearest_if(start, forward, |p| {
            (p - start).length() <= limit && prior.clear(start, p)
        })
    }

    /// Last reachable point on the segment before terrain, a blocking body, or the map edge.
    pub(crate) fn clip_travel(&self, start: Point, end: Point) -> Point {
        start + (end - start) * self.travel_fraction(start, end)
    }
    pub(crate) fn travel_fraction(&self, start: Point, end: Point) -> f64 {
        if self.clear(start, end) {
            return 1.;
        }
        let delta = end - start;
        let (mut lo, mut hi) = (0., 1.);
        for _ in 0..30 {
            let mid = (lo + hi) * 0.5;
            if self.clear(start, start + delta * mid) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        lo
    }
    // Obstacles can be crossed in flight. Pick the first legal boundary forward
    // within the one-time extension budget, then the nearest legal point back.
    pub fn landing(&self, start: Point, dir: Point, distance: f64, extra: f64) -> Option<Point> {
        let max = distance + extra;
        let mut edges = vec![distance, 0., max];
        for rect in self.obstacles().chain([self.map.bounds(self.radius)]) {
            if let Some((a, b)) = rect.interval(start, dir) {
                edges.extend([a, b]);
            }
        }
        for b in self.circles() {
            let v = b.center - start;
            let along = v.dot(dir);
            let disc = (self.radius + b.radius).powi(2) - (v.dot(v) - along * along);
            if disc >= 0. {
                edges.extend([along - disc.sqrt(), along + disc.sqrt()]);
            }
        }
        edges
            .into_iter()
            .flat_map(|t| [t, t + CLEARANCE, t - CLEARANCE])
            .filter(|t| t.is_finite() && *t >= 0. && *t <= max && self.legal(start + dir * *t))
            .min_by(|a, b| {
                (*a < distance)
                    .cmp(&(*b < distance))
                    .then_with(|| (a - distance).abs().total_cmp(&(b - distance).abs()))
            })
            .map(|t| start + dir * t)
    }
}

/// Continuous placement and building grid relocation share the same ranking.
/// Fix the lane at the requested center, even if a candidate crosses midfield.
pub(crate) struct Landing {
    desired: Point,
    line: Option<f64>,
    forward: f64,
    best: Option<(f64, Point)>,
}
impl Landing {
    pub fn new(desired: Point, forward: f64, crossings: &crate::bridges::Crossings) -> Self {
        let line = crossings.nearest(desired.x, forward).map(|b| b.center.x);
        Self {
            desired,
            line,
            forward,
            best: None,
        }
    }
    pub fn consider(&mut self, p: Point, legal: impl FnOnce() -> bool) {
        const EPS: f64 = 1e-8;
        let d = (p - self.desired).length();
        if let Some((dist, prev)) = self.best {
            let rank = |c: Point| {
                (
                    self.line.map_or(0., |x| (c.x - x).abs()),
                    -c.y * self.forward,
                    -c.x * self.forward,
                )
            };
            if d > dist + EPS || ((d - dist).abs() <= EPS && rank(p) >= rank(prev)) {
                return;
            }
        }
        if legal() {
            self.best = Some((d, p));
        }
    }
    pub fn point(&self) -> Option<Point> {
        self.best.map(|(_, p)| p)
    }
}

impl Query<'_> {
    /// Closest legal center after interruption or arrival. The nearest point
    /// outside the excluded shapes is either a projection or an intersection
    /// of two boundaries. Include a tiny separation at excluded boundaries.
    pub fn nearest(&self, desired: Point, forward: f64) -> Option<Point> {
        self.nearest_if(desired, forward, |_| true)
    }
    pub(crate) fn nearest_if(
        &self,
        desired: Point,
        forward: f64,
        accept: impl Fn(Point) -> bool,
    ) -> Option<Point> {
        if self.legal(desired) && accept(desired) {
            return Some(desired);
        }
        let field = self.map.bounds(self.radius);
        if field.min.x > field.max.x || field.min.y > field.max.y {
            return None;
        }
        let mut xs = vec![field.min.x, field.max.x];
        let mut ys = vec![field.min.y, field.max.y];
        for r in self.obstacles() {
            let r = r.expand(CLEARANCE);
            xs.extend([r.min.x, r.max.x]);
            ys.extend([r.min.y, r.max.y]);
        }
        if !self.map.land_obstacles.is_empty() {
            // Test local boundary projections before distant facility and river strips.
            xs.sort_by(|a, b| {
                (a - desired.x)
                    .abs()
                    .total_cmp(&(b - desired.x).abs())
                    .then(a.total_cmp(b))
            });
            ys.sort_by(|a, b| {
                (a - desired.y)
                    .abs()
                    .total_cmp(&(b - desired.y).abs())
                    .then(a.total_cmp(b))
            });
            xs.dedup();
            ys.dedup();
        }
        let circles: Vec<_> = self
            .circles()
            .map(|b| (b.center, self.radius + b.radius + CLEARANCE))
            .collect();
        let mut best = Landing::new(desired, forward, &crate::bridges::Crossings::new(self.map));
        let line = best.line;
        let mut consider = |p: Point| best.consider(p, || accept(p) && self.legal(p));
        for &x in &xs {
            consider(Point::new(x, desired.y));
            for &y in &ys {
                consider(Point::new(x, y));
            }
        }
        for &y in &ys {
            consider(Point::new(desired.x, y));
        }
        for (i, &(c, r)) in circles.iter().enumerate() {
            if let Some(dir) = (desired - c).unit() {
                consider(c + dir * r);
            } else {
                // At a coincident center the entire circumference is equally near.
                let dx = (line.unwrap_or(c.x) - c.x).clamp(-r, r);
                let dy = (r * r - dx * dx).max(0.).sqrt();
                consider(c + Point::new(dx, dy));
                consider(c + Point::new(dx, -dy));
            }
            for &x in &xs {
                let h = r * r - (x - c.x).powi(2);
                if h >= 0. {
                    consider(Point::new(x, c.y + h.sqrt()));
                    consider(Point::new(x, c.y - h.sqrt()));
                }
            }
            for &y in &ys {
                let h = r * r - (y - c.y).powi(2);
                if h >= 0. {
                    consider(Point::new(c.x + h.sqrt(), y));
                    consider(Point::new(c.x - h.sqrt(), y));
                }
            }
            for &(other, r2) in &circles[i + 1..] {
                let v = other - c;
                let distance = v.length();
                if distance < 1e-9 || distance > r + r2 || distance < (r - r2).abs() {
                    continue;
                }
                let axis = v * (1. / distance);
                let along = (r * r - r2 * r2 + distance * distance) / (2. * distance);
                let foot = c + axis * along;
                let side = Point::new(-axis.y, axis.x) * (r * r - along * along).max(0.).sqrt();
                consider(foot + side);
                consider(foot - side);
            }
        }
        best.point()
    }
}
