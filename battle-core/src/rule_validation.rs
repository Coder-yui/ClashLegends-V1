//! Rules across fields. Types, bounds and ownership are checked by rule_fields
//! before each body, form or skill reaches this module.
use crate::{control_rules, rule_schema};
use serde_json::Value;
pub(crate) fn validate_fields(rule: &Value) -> Result<(), String> {
    let fields = rule.as_object().ok_or("expected a rule object")?;
    let nonnegative = |v: &Value| v.as_f64().is_some_and(|n| n.is_finite() && n >= 0.);
    if fields.contains_key("pre_deploy_sweep_damage") {
        let value = |key: &str| {
            fields
                .get(key)
                .filter(|v| nonnegative(v))
                .and_then(Value::as_f64)
                .ok_or_else(|| format!("invalid {key}"))
        };
        let distance = value("pre_deploy_sweep_distance")?;
        let speed = value("pre_deploy_sweep_speed")?;
        let brake = value("pre_deploy_sweep_deceleration")?;
        let start = value("pre_deploy_sweep_start")?;
        let remaining = speed * speed - 2. * brake * distance;
        if distance <= 0.
            || speed <= 0.
            || remaining < 0.
            || start + 2. * distance / (speed + remaining.sqrt()) > value("pre_deploy_time")?
        {
            return Err("deployment sweep must reach the mark before reveal".into());
        }
    }
    if let Some(action) = fields.get("cast_action") {
        let name = |value: &Value| value.as_str().is_some_and(|s| !s.trim().is_empty());
        if !name(&action["base"]) {
            return Err("cast_action needs a base action".into());
        }
        let mut variants = 0;
        for (field, value) in action.as_object().unwrap() {
            match field.as_str() {
                "base" => (),
                "full" if name(value) => variants += 1,
                "by_use" | "by_resource"
                    if value
                        .as_array()
                        .is_some_and(|v| !v.is_empty() && v.iter().all(name)) =>
                {
                    variants += 1
                }
                _ => return Err(format!("invalid cast_action.{field}")),
            }
        }
        if variants > 1 {
            return Err("ambiguous cast_action".into());
        }
    }
    for (ratio, fixed) in [
        ("on_hit_max_health_ratio", "on_hit_structure_damage"),
        (
            "form_first_attack_health_ratio",
            "form_first_attack_structure_damage",
        ),
    ] {
        if rule.get(ratio).is_some() && rule.get(fixed).is_none() {
            return Err(format!("{ratio} needs its own {fixed}"));
        }
    }
    if rule.get("tick_interval").is_some_and(|v| {
        !v.as_f64()
            .is_some_and(|n| crate::time::nearest_ticks(n) >= 1)
    }) {
        return Err("tick_interval must span at least one tick".into());
    }
    if let Some(policy) = rule.get("motion") {
        for (kind, options) in policy.as_object().ok_or("motion expects a map")? {
            if !matches!(
                kind.as_str(),
                "dash" | "blink" | "knockback" | "pull" | "forced"
            ) {
                return Err(format!("unknown motion {kind}"));
            }
            for (key, value) in options.as_object().ok_or("invalid motion options")? {
                match key.as_str() {
                    "cross_obstacles" if value.is_boolean() => (),
                    "unstoppable" | "suppress_movement_slow" | "suppress_attraction"
                        if kind == "dash" && value.is_boolean() =>
                    {
                        ()
                    }
                    "interrupt_on" if kind != "blink" => {
                        control_rules::Blockers::parse(value, false)?;
                    }
                    _ => return Err(format!("invalid {kind} motion setting {key}")),
                }
            }
        }
    }
    if let Some(triggers) = rule.get("defer_during") {
        for (name, list) in triggers.as_object().ok_or("expected a trigger map")? {
            if !matches!(
                name.as_str(),
                "summon"
                    | "income"
                    | "basic_production"
                    | "timed_form"
                    | "hit_form"
                    | "forge"
                    | "heal_aura"
            ) {
                return Err(format!("unknown trigger {name}"));
            }
            control_rules::Blockers::parse(list, false).map_err(|e| format!("{name}: {e}"))?;
        }
    }
    if fields.contains_key("attack_extra_hit_damage_multipliers")
        || fields.contains_key("attack_extra_hit_delays")
    {
        let amounts = rule["attack_extra_hit_damage_multipliers"]
            .as_array()
            .ok_or("missing attack_extra_hit_damage_multipliers")?;
        let times = rule["attack_extra_hit_delays"]
            .as_array()
            .ok_or("missing attack_extra_hit_delays")?;
        if amounts.len() != times.len() {
            return Err("different extra hit branch counts".into());
        }
        for (i, (amts, delays)) in amounts.iter().zip(times).enumerate() {
            let a = amts.as_array().ok_or("invalid extra hit multipliers")?;
            let d = delays.as_array().ok_or("invalid extra hit delays")?;
            if a.len() != d.len()
                || !a.iter().chain(d).all(nonnegative)
                || d.windows(2).any(|pair| pair[0].as_f64() > pair[1].as_f64())
            {
                return Err(format!("invalid extra hit branch {i}"));
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_cast(skill: &Value, spell: bool) -> Result<(), String> {
    use control_rules::SkillPhase;
    if !spell {
        rule_schema::CastDefinition::parse(skill).map_err(|e| e.to_string())?;
        serde_json::from_value::<crate::classic::SkillKind>(skill["kind"].clone())
            .map_err(|e| e.to_string())?;
    }
    for phase in [SkillPhase::Cast, SkillPhase::Traversal, SkillPhase::Channel] {
        control_rules::Blockers::cast_interrupts(skill, phase)?;
    }
    validate_fields(skill)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rule_schema::CastDefinition;
    use serde_json::json;
    #[test]
    fn malformed_body_production_and_nested_fields_use_the_same_validator() {
        let rules: Value =
            serde_json::from_str(include_str!("../../content/battle_rules.json")).unwrap();
        for (key, path, value) in [
            ("aatrox", "/hp", json!(0)),
            ("aatrox", "/transformed_stats/speed", json!(-1)),
            ("aatrox", "/active_skills/0/cost", json!(11)),
            ("aatrox", "/active_skills/0/max_uses", json!(0)),
            ("inhibitor", "/spawn_waves/0", json!([])),
            (
                "inhibitor",
                "/spawn_waves/0/0",
                json!({"spawn_id":"melee_minion","spawn_count":0}),
            ),
            ("inhibitor", "/spawn_waves/0/0", json!({"spawn_count":2})),
            ("tombstone", "/spawn_interval", json!(0)),
            ("lightning", "/objective_damage", json!(-1)),
        ] {
            let mut rule = rules[key].clone();
            *rule.pointer_mut(path).unwrap() = value;
            assert!(crate::rule_fields::validate(&rule).is_err(), "{key}{path}");
        }
    }

    #[test]
    fn invalid_sequences_and_time_units_fail_before_play() {
        let roster: Value =
            serde_json::from_str(include_str!("../../content/battle_rules.json")).unwrap();
        for (key, changes) in [
            ("aatrox", json!({"cast_duration": -1})),
            ("aatrox", json!({"impact_delay":"0.25"})),
            ("kassadin", json!({"cost_by_use":[0,12,2]})),
            (
                "aatrox",
                json!({"cast_action":{"base":"active","by_use":[]}}),
            ),
            (
                "aatrox",
                json!({"cast_action":{"base":"active","full":"charged","by_use":["other"]}}),
            ),
            (
                "gwen",
                json!({"resource_hit_damage_sequences":[[12,34]],"resource_hit_delay_sequences":[[0.3]]}),
            ),
        ] {
            let mut rule = roster[key].clone();
            rule["active_skills"][0]
                .as_object_mut()
                .unwrap()
                .extend(changes.as_object().unwrap().clone());
            assert!(
                crate::rule_fields::validate(&rule).is_err(),
                "{key} accepted {changes}"
            );
        }
        let mut unit = roster["sett"].clone();
        unit["attack_pattern"] = json!([1.0, 0]);
        assert!(crate::rule_fields::validate(&unit).is_err());
        let mut unit = roster["masteryi"].clone();
        assert!(unit.is_object());
        unit["attack_extra_hit_damage_multipliers"] = json!([[1, 2]]);
        unit["attack_extra_hit_delays"] = json!([[0.2, 0.1]]);
        assert!(crate::rule_fields::validate(&unit)
            .unwrap_err()
            .contains("extra hit"));
        assert!(CastDefinition::parse(&json!({"cast_locks":["movemnet"]})).is_err());
        let d = CastDefinition::parse(&json!({"cast_duration":1.9,"impact_delay":2.25})).unwrap();
        assert_eq!((d.windows[1].duration, d.windows[1].impact), (38, 45));
    }
}
