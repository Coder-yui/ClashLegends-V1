//! Shared by build.rs and the runtime. Tags belonging to individual abilities
//! remain with their owners. Common timing and lock fields have one decoder.
use serde::Deserialize;
use serde_json::Value;

/// What sustains the pulses after release, independent of the opening pose.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PulseOwner {
    Cast,
    Status,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Lock {
    Attack,
    Movement,
    Facing,
    Contact,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct CastFields {
    cast_duration: f64,
    impact_delay: f64,
    result_creation_delay: f64,
    full_resource_cast_duration: Option<f64>,
    full_resource_impact_delay: Option<f64>,
    full_resource_result_creation_delay: f64,
    independent_on_creation: bool,
    cast_move_forward: bool,
    cast_while_controlled: bool,
    cast_locks: Option<Vec<Lock>>,
    pulse_owner: Option<PulseOwner>,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct CastWindow {
    pub duration: u32,
    pub impact: u32,
    pub creation: u32,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct CastDefinition {
    pub pulse_owner: Option<PulseOwner>,
    pub windows: [CastWindow; 2],
    pub lock_attack: bool,
    pub lock_move: bool,
    pub anchor: bool,
    pub move_forward: bool,
    pub while_controlled: bool,
}

impl CastDefinition {
    pub fn parse(spec: &Value) -> Result<Self, serde_json::Error> {
        let fields = CastFields::deserialize(spec)?;
        let locked = |key| fields.cast_locks.as_ref().is_none_or(|v| v.contains(&key));
        let window = |duration, delay, creation| {
            let impact = crate::time::ceil_ticks(delay);
            CastWindow {
                duration: crate::time::ceil_ticks(duration),
                impact,
                creation: if fields.independent_on_creation {
                    crate::time::ceil_ticks(creation)
                } else {
                    impact
                },
            }
        };
        Ok(Self {
            pulse_owner: fields.pulse_owner,
            windows: [
                window(
                    fields.cast_duration,
                    fields.impact_delay,
                    fields.result_creation_delay,
                ),
                window(
                    fields
                        .full_resource_cast_duration
                        .unwrap_or(fields.cast_duration),
                    fields
                        .full_resource_impact_delay
                        .unwrap_or(fields.impact_delay),
                    fields.full_resource_result_creation_delay,
                ),
            ],
            lock_attack: locked(Lock::Attack),
            lock_move: locked(Lock::Movement),
            anchor: fields
                .cast_locks
                .as_ref()
                .is_some_and(|v| v.contains(&Lock::Contact)),
            move_forward: fields.cast_move_forward,
            while_controlled: fields.cast_while_controlled,
        })
    }
}

/// Shared required body stats, checked by the build and decoded once per spawn.
/// Attack-less units still declare zero damage and interval explicitly.
#[derive(Deserialize)]
pub(crate) struct BodyFields {
    pub hp: i32,
    pub radius: f64,
    pub range: f64,
    pub speed: f64,
    pub damage: f64,
    #[serde(default)]
    pub interval: f64,
    pub is_air: bool,
    pub building_only: bool,
    pub can_attack_air: bool,
    pub sight: Option<f64>,
    pub mass: Option<f64>,
    #[serde(default)]
    pub projectile_speed: f64,
}

impl BodyFields {
    pub fn parse(v: &Value) -> Result<Self, serde_json::Error> {
        let mut body = Self::deserialize(v)?;
        // A cycle has no independent base interval. The mean is used by
        // generic action metadata. Each swing uses its own entry.
        if let Some(pattern) = v["attack_pattern"].as_array() {
            body.interval =
                pattern.iter().filter_map(Value::as_f64).sum::<f64>() / pattern.len() as f64;
        }
        Ok(body)
    }
}
