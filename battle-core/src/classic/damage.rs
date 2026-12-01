use crate::{Actor, Role};
use serde_json::Value;

/// The source supplies an absolute bonus against every structure, including placed buildings.
pub(super) fn health_damage(source: &Value, target: &Actor, ratio: &str, fixed: &str) -> f64 {
    if target.def.role.structure() {
        source[fixed].as_f64().unwrap_or(0.)
    } else {
        source[ratio].as_f64().unwrap_or(0.) * f64::from(target.def.hp)
    }
}

pub(super) fn on_hit(source: &Value, target: &Actor) -> f64 {
    health_damage(
        source,
        target,
        "on_hit_max_health_ratio",
        "on_hit_structure_damage",
    )
}

/// Resolve the chosen damage component before strike multipliers and fractional accumulation.
pub(super) fn spell(source: &Value, normal: &str, objective: &str, role: Role) -> f64 {
    let amount = source[normal].as_f64().unwrap_or(0.);
    if matches!(role, Role::LaneTower | Role::Nexus) {
        source[objective].as_f64().unwrap_or(amount * 0.3)
    } else {
        amount
    }
}

/// An enhancement can override the objective hit alone or replace the whole damage component.
pub(super) fn enhanced_spell(base: &Value, skill: &Value, role: Role) -> f64 {
    if matches!(role, Role::LaneTower | Role::Nexus) {
        if let Some(amount) = skill["objective_damage"].as_f64() {
            return amount;
        }
    }
    let component = if skill.get("damage").is_some() {
        skill
    } else {
        base
    };
    spell(component, "damage", "objective_damage", role)
}
