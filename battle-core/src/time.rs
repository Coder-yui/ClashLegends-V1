//! Host deadlines are integer ticks. Do not change the rounding policy of an
//! existing mechanism without a rules revision and new replay checkpoints.
pub const TICKS_PER_SECOND: u64 = 20;
pub const TICK_MS: u64 = 1000 / TICKS_PER_SECOND;

/// Unit actions cannot complete before their configured duration.
pub(crate) fn ceil_ticks(seconds: f64) -> u32 {
    (seconds * TICKS_PER_SECOND as f64).ceil() as u32
}

/// Spell-card schedules historically snap to the closest simulation tick.
pub(crate) fn nearest_ticks(seconds: f64) -> u64 {
    (seconds * TICKS_PER_SECOND as f64).round() as u64
}

/// Distances projected onto a ray can contain a tiny rounding error.
pub(crate) fn flight_ticks(seconds: f64) -> u64 {
    (seconds * TICKS_PER_SECOND as f64 - 1e-8).ceil() as u64
}

pub(crate) fn per_tick(rate: f64) -> f64 {
    rate / TICKS_PER_SECOND as f64
}

#[test]
fn time_policies_are_explicit_at_and_between_steps() {
    assert_eq!(ceil_ticks(0.16), 4);
    assert_eq!(nearest_ticks(0.16), 3);
    assert_eq!(flight_ticks(0.15000000000000002), 3);
    assert_eq!(flight_ticks(0.15001), 4);
    assert_eq!(per_tick(420.), 21.);
    assert_eq!(TICKS_PER_SECOND * TICK_MS, 1000);
}
