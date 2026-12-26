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
    for (key, v) in fields {
        if (key.ends_with("_duration")
            || key.ends_with("_delay")
            || key.ends_with("_interval")
            || matches!(
                key.as_str(),
                "cooldown"
                    | "spell_windup"
                    | "interval"
                    | "deploy_time"
                    | "range"
                    | "release_tolerance"
                    | "target_area_radius"
                    | "cleave_radius"
                    | "cleave_damage"
                    | "hit_heal"
                    | "heal_ratio"
                    | "sight"
                    | "alert_range"
                    | "dormant_decay_multiplier"
                    | "radius"
                    | "projectile_speed"
                    | "projectile_collision_radius"
                    | "length"
                    | "width"
                    | "near_width"
                    | "far_width"
                    | "skill_resource_max"
            ))
            && !nonnegative(v)
        {
            return Err(format!("{key} must be a nonnegative number"));
        }
        if matches!(
            key.as_str(),
            "attack_pattern" | "cost_by_use" | "attack_passive_multipliers"
        ) {
            let seq = v
                .as_array()
                .filter(|xs| !xs.is_empty())
                .ok_or_else(|| format!("{key} needs a sequence"))?;
            for item in seq {
                if !nonnegative(item)
                    || key == "attack_pattern" && item.as_f64() == Some(0.)
                    || key == "cost_by_use" && item.as_u64().is_none_or(|n| n > 10)
                {
                    return Err(format!("bad {key} entry {item}"));
                }
            }
        }
    }
    for (amount, when) in [
        (
            "resource_hit_damage_sequences",
            "resource_hit_delay_sequences",
        ),
        (
            "attack_extra_hit_damage_multipliers",
            "attack_extra_hit_delays",
        ),
    ] {
        if !fields.contains_key(amount) && !fields.contains_key(when) {
            continue;
        }
        let array = |key: &str| rule[key].as_array().ok_or_else(|| format!("missing {key}"));
        let amounts = array(amount)?;
        let times = array(when)?;
        if amounts.is_empty() || amounts.len() != times.len() {
            return Err(format!("different branch counts in {amount} and {when}"));
        }
        for (i, (amts, delays)) in amounts.iter().zip(times).enumerate() {
            let (Some(a), Some(d)) = (amts.as_array(), delays.as_array()) else {
                return Err(format!("invalid {amount}/{when} branch {i}"));
            };
            if a.len() != d.len()
                || !a.iter().chain(d).all(nonnegative)
                || d.windows(2).any(|pair| pair[0].as_f64() > pair[1].as_f64())
            {
                return Err(format!("invalid {amount}/{when} branch {i}"));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rule_schema::CastDefinition;
    use serde_json::json;
    #[test]
    fn invalid_sequences_and_time_units_fail_before_play() {
        for r in [
            json!({"cast_duration":-1}),
            json!({"impact_delay":"0.25"}),
            json!({"attack_pattern":[1.0,0]}),
            json!({"cost_by_use":[1,12]}),
            json!({"cast_action":{"base":"active","by_use":[]}}),
            json!({"cast_action":{"base":"active","full":"charged","by_use":["other"]}}),
            json!({"resource_hit_damage_sequences":[[12,34]],"resource_hit_delay_sequences":[[0.3]]}),
            json!({"attack_extra_hit_damage_multipliers":[[1,2]],"attack_extra_hit_delays":[[0.2,0.1]]}),
        ] {
            assert!(validate_fields(&r).is_err(), "{r}");
        }
        assert!(CastDefinition::parse(&json!({"cast_locks":["movemnet"]})).is_err());
        let d = CastDefinition::parse(&json!({"cast_duration":1.9,"impact_delay":2.25})).unwrap();
        assert_eq!((d.windows[1].duration, d.windows[1].impact), (38, 45));
    }
}
