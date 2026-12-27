//! Only round the corners of the original ground route. The host shares the
//! same sampled path and arrival deadline with the moving sound and particles.
use crate::space::{Point, Query};

fn clear(q: &Query, points: &[Point]) -> bool {
    points.windows(2).all(|p| q.clear(p[0], p[1]))
}

// Collapse grid stair-steps within a narrow corridor of the original route.
// Keep the most significant turn if a shortcut deviates or cuts through cover.
fn corners(q: &Query, path: &[Point], out: &mut Vec<Point>) {
    let last = path.len() - 1;
    if last < 2 {
        return;
    }
    let start = path[0];
    let chord = path[last] - start;
    let len2 = chord.dot(chord).max(1e-12);
    let mut split = 1;
    let mut widest = 0.;
    for (i, &p) in path.iter().enumerate().take(last).skip(1) {
        let v = p - start;
        let offset = v - chord * (v.dot(chord) / len2).clamp(0., 1.);
        if offset.dot(offset) > widest {
            widest = offset.dot(offset);
            split = i;
        }
    }
    if widest <= (0.6 * q.radius).powi(2) && q.clear(start, path[last]) {
        return;
    }
    corners(q, &path[..=split], out);
    out.push(path[split]);
    corners(q, &path[split..], out);
}

pub(super) fn curve(q: &Query, route: impl Iterator<Item = Point>) -> (Vec<Point>, f64) {
    let path: Vec<_> = route.collect();
    if path.len() < 2 {
        return (path, 0.);
    }
    let mut turns = vec![path[0]];
    corners(q, &path, &mut turns);
    turns.push(*path.last().unwrap());

    let mut out = vec![path[0]];
    for w in turns.windows(3) {
        let corner = w[1];
        let back = w[0] - corner;
        let ahead = w[2] - corner;
        // Each quadratic Bézier can use half of each adjacent leg. Its
        // tangents match the original directions without adding lateral bends.
        let mut span = 0.5 * back.length().min(ahead.length());
        while span > 0.5 {
            let a = back * (span / back.length());
            let b = ahead * (span / ahead.length());
            let arc: [Point; 17] = std::array::from_fn(|i| {
                let t = i as f64 / 16.;
                corner + a * ((1. - t) * (1. - t)) + b * (t * t)
            });
            if q.clear(*out.last().unwrap(), arc[0]) && clear(q, &arc) {
                out.extend(arc);
                break;
            }
            // Tighten only the obstructed corner at a bridge mouth or building.
            span *= 0.75;
        }
        if span <= 0.5 {
            out.push(corner);
        }
    }
    out.push(*path.last().unwrap());
    out.dedup_by(|a, b| (*a - *b).length() < 1e-8);
    if !clear(q, &out) {
        out = turns;
    }
    let distance = out.windows(2).map(|p| (p[1] - p[0]).length()).sum();
    (out, distance)
}
