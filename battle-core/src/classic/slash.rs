//! Reaping Slash uses distance for Dash, then wall time for Stop and Circle.
//! The unused fraction of the landing tick already belongs to Stop.
use super::state::CastState;
use crate::{model::Flight, motion::MotionKind, space::Query, Actor, TICKS_PER_SECOND};
use serde_json::Value;

impl CastState {
    fn sync_slash(&mut self, s: &Value, elapsed: f64, traveled: f64, left: f64, speed: f64) {
        let length = s["length"].as_f64().unwrap();
        let dash = s["dash_duration"].as_f64().unwrap();
        let landing = elapsed + left / speed.max(1e-6);
        let deadline = |phase: &str| {
            let tail = s[phase].as_f64().unwrap() - dash;
            self.start + crate::time::flight_ticks(landing / TICKS_PER_SECOND as f64 + tail)
        };
        self.impact_tick = deadline("spin_delay");
        self.end = deadline("cast_duration");
        // Keep the same clip origin across speed changes. Quantize only the
        // visual parameters so unchanged strides don't create history entries.
        self.slash = Some(
            [
                (traveled - elapsed * speed) / length,
                speed / length,
                landing,
            ]
            .map(|v| (v * 1e9).round() / 1e9),
        );
    }
}

impl Actor {
    pub(super) fn start_slash_clock(&mut self, s: &Value) {
        let (left, speed) = self.flight.map_or((0., 0.), |f| {
            let rate = f64::from(self.rates().0) / f64::from(crate::status::NORMAL);
            ((f.end - self.pos).length(), f.step * rate)
        });
        self.card_state.cast.sync_slash(s, 0., 0., left, speed);
    }

    /// Return this tick's stride without modifying the base velocity of the
    /// flight. An ordinary dash or an intervening knockback keeps its own clock.
    pub(crate) fn slash_stride(
        &mut self,
        q: &Query,
        flight: &mut Flight,
        tick: u64,
    ) -> Option<f64> {
        if flight.kind != MotionKind::Dash || self.card_state.cast.slash.is_none() {
            return None;
        }
        let sweep = self.card_state.mobility.sweep.as_ref()?;
        let age = tick - self.card_state.cast.start;
        if age == 0 {
            // Commands can arrive before or after movement in the launch tick.
            return Some(0.);
        }
        let delta = flight.end - self.pos;
        let dir = delta.unit().unwrap_or_default();
        let mut left = delta.length();
        let ordinary = q.ordinary();
        let mut speed = 0.;
        let mut distance = 0.;
        let mut time = 1.;
        while time > 1e-9 && left > 1e-8 {
            let pos = self.pos + dir * distance;
            // Terrain bonuses can start or end partway through a stride.
            // Only the speed is sampled here. Entry healing stays on the
            // normal terrain-transition path.
            let inside = q.legal(pos) && !ordinary.legal(pos);
            let rate = self.rates_in_terrain(inside).0;
            speed = flight.step * f64::from(rate) / f64::from(crate::status::NORMAL);
            if speed <= 0. {
                time = 0.;
                break;
            }
            let part = left.min(4.).min(speed * time);
            let end = q.clip_travel(pos, pos + dir * part);
            let moved = (end - pos).length();
            time = (time - moved / speed).max(0.);
            distance += moved;
            left = (left - moved).max(0.);
            if moved == 0. || moved + 1e-8 < part {
                // A new stasis blocker can appear after launch.
                flight.end = end;
                left = 0.;
            }
        }
        self.card_state.cast.sync_slash(
            sweep.rules,
            age as f64 - time,
            sweep.traveled + distance,
            left,
            speed,
        );
        Some(distance)
    }
}
