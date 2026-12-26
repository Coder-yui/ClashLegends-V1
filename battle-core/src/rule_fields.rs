//! Closed vocabulary for battle_rules.json. Group by mechanism, never by card ID.
//! Each row lists required and optional keys. Zero is a value, not a missing key.
//! Numbers are nonnegative by default. Structured values have additional checks.
use serde_json::Value;
type Fields = (&'static str, &'static str);

const BODY: &str = "building_only can_attack_air damage hp interval is_air name radius range speed";

const TRAITS: &str = "active_skills active_transform_duration assist_conversion_building_id
    assist_conversion_unit_id assist_conversion_window attack_all_in_range
    attack_damage_multipliers attack_extra_hit_damage_multipliers attack_extra_hit_delays
    attack_knockback_max_mass attack_lifesteal_ratios attack_passive_multipliers attack_pattern
    attack_pellet_arc attack_pellet_distance attack_pellets attack_recovery_cancel_every_hits
    attack_recovery_cancel_window attack_self_radius attack_stun_durations attack_wave_damage
    release_tolerance strike_type
    attack_wave_delay attack_wave_max_scale attack_wave_near_width attack_wave_speed
    attack_wave_tail_distance auto_pull_break_range auto_pull_duration auto_pull_flight
    auto_pull_min_range auto_pull_range auto_pull_windup ballistic_attack bleed_damage_per_second
    bleed_duration bleed_max_stacks blood_rage_damage_multiplier blood_rage_duration can_attack
    charge_attack_range charge_contact_duration charge_dash_speed charge_distance
    charge_follow_distance charge_follow_duration charge_knockback charge_knockback_duration
    charge_landing_side charge_speed_multiplier charge_stun_duration
    close_attack_damage_multiplier close_attack_hit_gain close_attack_range
    close_attack_speed_multiplier cost death_burst_damage death_burst_radius death_burst_reward
    death_enemy_elixir death_form_decay_duration death_form_delay death_heal_delay
    death_heal_duration death_heal_per_second death_heal_radius death_owner_elixir
    death_replacement_charges death_replacement_id death_shrine_delay death_spawn_count
    death_spawn_deploy_time death_spawn_duration death_spawn_id death_spawn_side
    death_spawn_spread death_transition_delay debuff_aura_active_radius
    debuff_aura_attack_multiplier debuff_aura_move_multiplier debuff_aura_radius defer_during
    deploy_formation_requires_in_bounds deploy_pocket_requires_both_towers deploy_sweep_damage
    deploy_sweep_delay deploy_sweep_duration deploy_sweep_knockback deploy_sweep_mass_factor_max deploy_sweep_name
    deploy_sweep_radius deploy_time deploy_zone deployment_count deployment_formation
    deployment_shield deployment_shield_reduction deployment_spacing deployment_upgrade_id
    description alert_range sleep_delay fold_duration wake_duration dormant_decay_multiplier drain_duration drain_pause elixir_amount elixir_interval
    first_strike_damage_multiplier fixed_attack_length
    fixed_attack_width footprint_tiles form_burst_delay form_cycle_interval
    form_first_attack_damage form_first_attack_health_ratio form_first_attack_structure_damage
    form_kill_extension form_lifetime form_lifetime_after_transition form_speed_boost_duration
    form_speed_boost_multiplier growth_melee_hits growth_melee_id growth_ranged_hits
    growth_ranged_id haste_aura_multiplier haste_aura_radius heal_amount heal_aura_amount
    heal_aura_duration heal_aura_initial_delay heal_aura_pulse_interval heal_aura_radius
    heal_aura_trigger_interval heal_every_hits heal_on_hit_name hit_haste_duration
    hit_haste_max_stacks hit_haste_name hit_haste_per_stack innate_lifesteal_ratio is_building
    is_continuous_attack isolated_attack_multiplier knockback lifespan lifespan_hp_decay
    magazine_size mass motion on_hit_max_health_ratio on_hit_passive_name on_hit_slow_duration
    on_hit_slow_multiplier on_hit_structure_damage permanent_unit_phasing
    position_history_duration pre_deploy_burrow_speed pre_deploy_sweep_damage
    pre_deploy_sweep_deceleration pre_deploy_sweep_distance pre_deploy_sweep_flat_rear
    pre_deploy_sweep_radius pre_deploy_sweep_speed
    pre_deploy_sweep_start pre_deploy_time projectile_collision_radius projectile_spawn_at_edge
    projectile_spawn_offset projectile_speed proximity_reveal_stun rage_crit_multiplier
    reload_duration repeat_hit_count repeat_hit_haste_duration repeat_hit_multiplier
    repeat_hit_speed_multiplier returning_attack_distance revert_after_hits revert_duration
    river_traversal rush_building_damage rush_distance rush_path_damage rush_prepare_time
    rush_push_distance rush_recovery_time rush_self_health_ratio rush_spawn_count rush_spawn_id
    rush_spawn_spread rush_speed sacrifice_damage sacrifice_delay selectable sight size_tier
    skill_resource_attack_gain skill_resource_block_during_cast
    skill_resource_damage_gain_multiplier skill_resource_decay_delay skill_resource_decay_rate
    skill_resource_duration skill_resource_full_move_bonus skill_resource_hit_gain
    skill_resource_kill_gain skill_resource_max skill_resource_move_per_stack
    skill_resource_passive spawn_count spawn_deploy_time spawn_distance spawn_flight_duration
    spawn_id spawn_initial_delay spawn_interval spawn_sequence_interval spawn_side spawn_waves
    splash_on_release splash_radius stealth_delay structure_assist_window structure_attack_multiplier
    structure_execute_ratio structure_haste_attack_speed structure_haste_duration
    structure_haste_speed_bonus structure_mend_per_second summon_prefer_outward
    team_attack_boost_first_delay team_attack_boost_forge_duration team_attack_boost_interval
    team_attack_boost_multiplier team_attack_boost_release_time terrain_entry_heal
    terrain_entry_speed_multiplier terrain_traversal timed_revival_death_replacement_charges
    timed_revival_delay timed_revival_id tower_execute_ratio tower_ruin_foundation
    transform_after_hits transform_duration transformed_stats type";

const SPELL: &str = "cost deploy_ignore_structures deploy_zone name radius spell_kind type";

const SPELL_FIELDS: &str =
    "active_name active_skills controlled_damage_multiplier damage damage_interval deploy_half_only
    duration flight_min_duration flight_speed heal_amount inner_damage inner_objective_damage
    inner_radius interval isolated_damage_multiplier knockback objective_damage pull_distance
    pull_speed range shield_duration shield_per_second slow_multiplier spawn_count
    spawn_deploy_time spawn_id spawn_initial_delay speed spell_windup strike_count strike_interval
    stun_duration wave_width";

const FORMATION: &str = "active_skills cost name selectable spawn_plan type";

const FORMATION_FIELDS: &str =
    "attack_speed_multiplier copy_member_buff damage_multiplier id member_skills permanent shield
    speed_multiplier target_scope";

const ABILITY: &str = "cooldown cost kind max_uses name";

const CAST: &str = "cast_action cast_locks cast_while_controlled id motion uninterruptible_by";

fn mechanism(kind: &str) -> Option<Fields> {
    Some(match kind {
        "aftershock" => ("damage duration radius", "damage_reduction ground_only"),
        "area_shield" => ("radius shield shield_duration", "slow_duration slow_multiplier"),
        "attack_burst" => ("attack_count damage duration radius tick_interval", "attack_speed_multiplier form_kinds persistent_area"),
        "attack_lifesteal" => ("", "heal_ratio max_health_ratio target_scope"),
        "bleeding_execute" => ("damage strike_type", "execute_damage_per_stack"),
        "blink_nova" => ("cast_duration damage impact_delay length radius", "cost_by_use damage_by_use ground_only landing_extension unlimited_uses"),
        "buff" => ("", "attack_speed_multiplier body_scale_multiplier cast_duration cleanse_controls control_immunity
    damage_multiplier duration heal_amount heal_ratio health_bonus_ratio dodge slow_immunity
    impact_delay pause_lifespan permanent piercing_attacks piercing_distance
    projectile_explosion_radius projectile_speed_multiplier range_bonus shield shield_duration
    speed_multiplier target_scope untargetable"),
        "channeled_attack" => ("duration radius strike_type", "zone_damage zone_duration zone_tick_interval"),
        "continuous_area" => ("cast_duration damage duration impact_delay radius tick_interval", "cast_move_forward ground_only heal_ratio requires_full_resource unlimited_uses
    uses_skill_resource"),
        "counter_strike" => ("damage duration radius", "damage_per_dodge dodge ground_only max_dodges stun_duration"),
        "dash" => ("cast_duration impact_delay length", "ammo_restore dash_backward landing_extension"),
        "dash_strike" => ("cast_duration damage dash_duration impact_delay length", "dash_reference_speed dash_spin ground_only hit_heal on_hit_max_health_ratio
    on_hit_structure_damage radius spin_delay width"),
        "death_spawn" => ("duration spawn_id", "target_scope"),
        "detonate" => ("cast_duration", "execute_health_ratio"),
        "dual_form" => ("cast_duration damage impact_delay length transform_cast_duration transform_impact_delay", "from_center ground_only stun_duration width"),
        "effect_shield" => ("cast_duration duration impact_delay", "block_attack_speed_multiplier block_haste_duration block_heal"),
        "empowered_attack" => ("strike_type", "attack_count blind_charges bounce_count bounce_distance cast_duration cleave_damage
    cleave_radius empowered_damage_multiplier empowered_speed_multiplier heal_ratio hit_heal target_area_radius
    damage impact_delay length projectile_piercing projectile_speed radius stun_duration width"),
        "explosive_shield" => ("cast_duration damage impact_delay radius shield shield_duration", "ground_only"),
        "forward_area" => ("cast_duration damage impact_delay radius", "forward_distance full_resource_cast_duration full_resource_impact_delay
    full_resource_result_creation_delay independent_on_creation resource_full_damage_multiplier
    resource_full_stun_multiplier result_creation_delay shockwave_damage shockwave_duration
    shockwave_end_radius shockwave_full_only shockwave_slow_duration shockwave_slow_multiplier
    slow_duration slow_multiplier stun_duration uses_skill_resource zone_damage zone_duration
    zone_slow_duration zone_slow_multiplier zone_tick_interval"),
        "frontal" => ("cast_duration damage impact_delay length shape", "applies_on_hit_passive applies_on_hit_slow arc_degrees center_damage_multiplier center_width
    damage_by_use fan_inner_arc far_width full_resource_first_hit_heal from_center ground_only near_width
    projectile_count projectile_explosion_radius projectile_flight_duration
    projectile_launch_delay projectile_piercing projectile_spawn_offset projectile_stop_on_hit
    resource_consume_only_full resource_damage_scale_max resource_full_damage_multiplier
    resource_hit_damage_sequences resource_hit_delay_sequences resource_nonfull_cast_gain
    resource_shield_max shield_decay shield_duration shield_on_cast_start stun_duration
    uses_skill_resource"),
        "movement_strike" => ("cast_duration duration impact_delay strike_type", "attack_speed_multiplier charge_attack_range charge_dash_speed charge_impact_radius
    charge_visual_duration"),
        "nova" => ("cast_duration damage radius", "attack_slow_multiplier ground_only impact_delay knockback knockback_duration
    knockback_mass_factor_max radius_from_attack_range slow_duration slow_multiplier stun_duration"),
        "permanent_growth" => ("cast_duration impact_delay radius", "body_scale_multiplier health_bonus_ratio knockback knockback_duration knockback_radius"),
        "restoration_shield" => ("shield shield_duration", "target_scope"),
        "rewind_nova" => ("cast_duration damage impact_delay radius", "ground_only rewind_seconds"),
        "sacrifice_empower" => ("", "body_scale_multiplier damage_multiplier health_bonus_ratio speed_multiplier target_scope"),
        "sanctuary" => ("cast_duration duration impact_delay radius", ""),
        "self_sacrifice" => ("cast_duration", ""),
        "self_stasis" => ("duration", ""),
        "summon" => ("spawn_count spawn_id", "cast_duration impact_delay sacrifice_source spawn_deploy_time spawn_forward_distance
    spawn_sequence_interval spawn_side transform_source"),
        "terrain_charge" => ("cast_duration damage length radius", "charge_miss_recovery_time charge_prepare_time charge_recovery_time fixed_speed stun_duration
    trail_damage width"),
        "timed_form" => ("cast_duration impact_delay", ""),
        "toggle_form" => ("", "cast_duration impact_delay"),
        "undying_rage" => ("duration", ""),
        "spell_airdrop_bear" => ("", "attack_speed_multiplier damage duration objective_damage radius stun_duration tick_interval"),
        "spell_convergent_pulse" => ("", "damage duration objective_damage pull_distance radius"),
        "spell_corrosion" => ("", "damage objective_damage"),
        "spell_event_horizon" => ("", "damage dark_matter_delay objective_damage radius"),
        "spell_explosive_cask" => ("", "damage objective_damage"),
        "spell_final_spark" => ("", "blind_charges"),
        "spell_freeze" => ("", "attack_speed_multiplier radius slow_duration slow_multiplier"),
        "spell_heal" => ("", "heal_multiplier overheal_shield_ratio shield_duration"),
        "spell_lightning" => ("", "strike_count strike_damage_multiplier"),
        "spell_medium_lightning" => ("", "shield shield_duration slow_duration slow_multiplier"),
        "spell_mega_inferno_bomb" => ("", ""),
        "spell_pool_of_reflection" => ("", "shield"),
        "spell_severing_bolt" => ("", "controlled_damage_multiplier isolated_damage_multiplier"),
        "spell_solar_flare" => ("", "damage duration objective_damage"),
        "spell_stasis" => ("", "duration"),
        "spell_stellar_convergence" => ("", "execute_buildings execute_health_ratio"),
        "spell_tidal_wave" => ("", "duration speed_multiplier"),
        "spell_void_summoning" => ("", ""),
        _ => return None,
    })
}

const FLAGS: &str =
    "applies_on_hit_passive applies_on_hit_slow attack_all_in_range ballistic_attack building_only
    can_attack can_attack_air cast_move_forward cleanse_controls control_immunity copy_member_buff
    dash_backward dash_spin deploy_formation_requires_in_bounds deploy_half_only
    deploy_ignore_structures deploy_pocket_requires_both_towers
    execute_buildings fan_inner_arc form_lifetime_after_transition from_center ground_only
    cast_while_controlled dodge slow_immunity independent_on_creation is_air
    is_building is_continuous_attack lifespan_hp_decay pause_lifespan permanent
    permanent_unit_phasing persistent_area piercing_attacks projectile_piercing
    projectile_spawn_at_edge projectile_stop_on_hit radius_from_attack_range
    requires_full_resource resource_consume_only_full river_traversal sacrifice_source selectable
    shield_decay shield_on_cast_start shockwave_full_only skill_resource_block_during_cast
    skill_resource_passive splash_on_release summon_prefer_outward terrain_traversal tower_ruin_foundation
    transform_source unlimited_uses untargetable uses_skill_resource";

const NAMES: &str =
    "active_name assist_conversion_building_id assist_conversion_unit_id charge_landing_side
    death_replacement_id death_spawn_id death_spawn_side deploy_sweep_name deploy_zone
    deployment_formation deployment_upgrade_id description growth_melee_id growth_ranged_id
    heal_on_hit_name hit_haste_name id kind name on_hit_passive_name rush_spawn_id shape size_tier
    spawn_id spawn_side spell_kind target_scope timed_revival_id type";

const ARRAYS: &str = "active_skills attack_damage_multipliers attack_extra_hit_damage_multipliers
    attack_extra_hit_delays attack_lifesteal_ratios attack_passive_multipliers attack_pattern
    attack_stun_durations cast_locks cost_by_use damage_by_use footprint_tiles form_kinds
    resource_hit_damage_sequences resource_hit_delay_sequences spawn_waves uninterruptible_by";

const OBJECTS: &str = "cast_action defer_during member_skills motion spawn_plan transformed_stats";

fn listed(list: &str, key: &str) -> bool {
    list.split_ascii_whitespace().any(|s| s == key)
}

fn distance(key: &str, word: &str) -> usize {
    let mut row: Vec<_> = (0..=word.len()).collect();
    for (i, a) in key.bytes().enumerate() {
        let mut prev = i;
        row[0] = i + 1;
        for (j, b) in word.bytes().enumerate() {
            let next = (prev + usize::from(a != b)).min(row[j].min(row[j + 1]) + 1);
            prev = row[j + 1];
            row[j + 1] = next;
        }
    }
    row[word.len()]
}

fn check(v: &Value, scopes: &[Fields]) -> Result<(), String> {
    let obj = v.as_object().ok_or("expected object")?;
    for (key, value) in obj {
        if !scopes
            .iter()
            .any(|(req, opt)| listed(req, key) || listed(opt, key))
        {
            let best = scopes
                .iter()
                .flat_map(|(req, opt)| [req, opt])
                .flat_map(|s| s.split_ascii_whitespace())
                .map(|s| (distance(key, s), s))
                .min();
            let hint = best
                .filter(|(n, _)| *n <= 3)
                .map_or(String::new(), |(_, s)| format!("; did you mean {s}?"));
            return Err(format!("unknown field {key}{hint}"));
        }
        let valid = if listed(FLAGS, key) {
            value.is_boolean()
        } else if key == "strike_type" {
            matches!(value.as_str(), Some("skill" | "attack"))
        } else if listed(NAMES, key) || key == "formation" {
            value.as_str().is_some_and(|s| !s.trim().is_empty())
        } else if listed(OBJECTS, key) {
            value.is_object()
        } else if listed(ARRAYS, key) || key == "members" {
            value.as_array().is_some_and(|xs| match key.as_str() {
                "cast_locks" | "uninterruptible_by" => xs.iter().all(Value::is_string),
                "members" | "form_kinds" => !xs.is_empty() && xs.iter().all(Value::is_string),
                "active_skills" => xs.iter().all(Value::is_object),
                "spawn_waves"
                | "attack_extra_hit_damage_multipliers"
                | "attack_extra_hit_delays"
                | "resource_hit_damage_sequences"
                | "resource_hit_delay_sequences" => {
                    !xs.is_empty() && xs.iter().all(Value::is_array)
                }
                "footprint_tiles" => {
                    xs.len() == 2
                        && xs[0] == xs[1]
                        && xs[0].as_u64().is_some_and(|n| (1..=255).contains(&n))
                }
                _ => !xs.is_empty() && xs.iter().all(|x| x.as_f64().is_some_and(|v| v >= 0.)),
            })
        } else {
            match key.as_str() {
                "cost" => value.as_u64().is_some_and(|n| n <= 10),
                "heal_every_hits" => value.as_u64().is_some_and(|n| n > 0),
                "projectile_count" => value.as_u64().is_some_and(|n| n <= 255),
                "max_uses"
                | "attack_count"
                | "bounce_count"
                | "attack_pellets"
                | "magazine_size"
                | "deployment_count"
                | "spawn_count"
                | "strike_count"
                | "attack_recovery_cancel_every_hits" => {
                    value.as_u64().is_some_and(|n| (1..=255).contains(&n))
                }
                _ => value.as_f64().is_some_and(|n| n.is_finite() && n >= 0.),
            }
        };
        if !valid {
            return Err(format!("invalid {key}: {value}"));
        }
    }
    for key in scopes.iter().flat_map(|(s, _)| s.split_ascii_whitespace()) {
        if !obj.contains_key(key) {
            return Err(format!("missing {key}"));
        }
    }
    Ok(())
}

fn skill(v: &Value, spell: Option<&str>, formation: bool) -> Result<(), String> {
    let kind = v["kind"].as_str().ok_or("missing kind")?;
    let fields = mechanism(kind).ok_or_else(|| format!("unknown skill kind {kind}"))?;
    if let Some(spell) = spell {
        let expected = if spell == "zap" { "lightning" } else { spell };
        if kind.strip_prefix("spell_") != Some(expected) {
            return Err(format!("invalid kind {kind} for {spell}"));
        }
        return check(v, &[(ABILITY, ""), ("id", ""), fields]);
    }
    if kind.starts_with("spell_") {
        return Err(format!("unexpected {kind} on unit"));
    }
    if formation {
        if kind != "buff" {
            return Err(format!("unsupported formation skill {kind}"));
        }
        check(v, &[(ABILITY, FORMATION_FIELDS), ("member_skills id", "")])?;
        if !v["member_skills"]
            .as_object()
            .unwrap()
            .values()
            .all(Value::is_string)
        {
            return Err("invalid member_skills".into());
        }
    } else {
        check(v, &[(ABILITY, CAST), fields])?;
    }
    if (v.get("impact_delay").is_some() || v.get("cast_action").is_some())
        && v.get("cast_duration").is_none()
    {
        return Err("missing cast_duration".into());
    }
    if v["independent_on_creation"] == true && v.get("result_creation_delay").is_none() {
        return Err("missing result_creation_delay".into());
    }
    if kind == "empowered_attack" {
        let area = v.get("target_area_radius").is_some();
        let cleave = v.get("cleave_radius").is_some();
        let pierce = v["projectile_piercing"] == true;
        let bounce = v.get("bounce_count").is_some();
        if [area, cleave, pierce, bounce]
            .into_iter()
            .filter(|&x| x)
            .count()
            > 1
        {
            return Err("conflicting empowered attack shapes".into());
        }
        if !cleave && v.get("cleave_damage").is_some() {
            return Err("missing cleave_radius".into());
        }
        if pierce {
            require_positive(v, &["length", "width", "projectile_speed", "damage"])?;
        }
        if bounce || v.get("bounce_distance").is_some() {
            require_positive(v, &["bounce_count", "radius", "bounce_distance"])?;
        }
    }
    Ok(())
}

fn require_positive(v: &Value, keys: &[&str]) -> Result<(), String> {
    for key in keys {
        if !v[*key].as_f64().is_some_and(|x| x > 0.) {
            return Err(format!("missing or nonpositive {key}"));
        }
    }
    Ok(())
}

/// Reject combinations where one delivery would silently shadow another
/// in units::from_stats, Attack::area or Attack::deliver. A continuous drain may
/// target all enemies without firing a volley.
fn attack_delivery(v: &Value) -> Result<(), String> {
    let has = |key: &str| v.get(key).is_some();
    let strip = has("fixed_attack_length") || has("fixed_attack_width");
    let around = has("attack_self_radius");
    let union = v["splash_on_release"] == true;
    let scatter = has("attack_pellets");
    let returns = has("returning_attack_distance");
    let ground = v["ballistic_attack"] == true;
    let volley = v["attack_all_in_range"] == true;
    if [strip, around, union, scatter, returns, ground, volley]
        .into_iter()
        .filter(|&x| x)
        .count()
        > 1
    {
        return Err("conflicting attack deliveries".into());
    }
    if strip {
        require_positive(v, &["fixed_attack_length", "fixed_attack_width"])?;
    }
    if around {
        require_positive(v, &["attack_self_radius"])?;
    }
    if (strip || around) && v["splash_radius"].as_f64().is_some_and(|n| n > 0.) {
        return Err("splash_radius is ignored by a fixed strip or self area".into());
    }
    if union
        && !v["active_skills"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|s| {
                s["kind"] == "empowered_attack" && s["radius"].as_f64().is_some_and(|r| r > 0.)
            })
    {
        require_positive(v, &["splash_radius"])?;
    }
    if scatter || has("attack_pellet_arc") || has("attack_pellet_distance") {
        require_positive(v, &["attack_pellets", "attack_pellet_distance"])?;
        if v["attack_pellet_arc"].as_f64().is_some_and(|n| n > 360.) {
            return Err("attack_pellet_arc exceeds 360 degrees".into());
        }
    }
    if returns {
        require_positive(v, &["returning_attack_distance"])?;
    }
    if ground || scatter || returns || (volley && v["is_continuous_attack"] != true) {
        require_positive(v, &["projectile_speed"])?;
    }
    Ok(())
}

pub(crate) fn validate(v: &Value) -> Result<(), String> {
    validate_entry(v, false)
}
fn validate_entry(v: &Value, alternate: bool) -> Result<(), String> {
    let formation = v.get("spawn_plan").is_some();
    let spell = v["type"] == "spell";
    if spell {
        check(v, &[(SPELL, SPELL_FIELDS)])?;
    } else if formation {
        check(v, &[(FORMATION, "")])?;
        check(&v["spawn_plan"], &[("formation members spacing", "")])
            .map_err(|e| format!("spawn_plan.{e}"))?;
    } else {
        check(
            v,
            &[
                (BODY, TRAITS),
                (if alternate { "" } else { "type cost" }, ""),
            ],
        )?;
        attack_delivery(v)?;
        if v.get("rage_crit_multiplier").is_some() {
            require_positive(
                v,
                &[
                    "rage_crit_multiplier",
                    "skill_resource_max",
                    "skill_resource_hit_gain",
                ],
            )?;
            if v["skill_resource_attack_gain"]
                .as_f64()
                .is_some_and(|n| n > 0.)
            {
                return Err("rage requires a hit, not skill_resource_attack_gain".into());
            }
        }
        if v.get("close_attack_speed_multiplier").is_some() {
            require_positive(v, &["close_attack_range", "close_attack_speed_multiplier"])?;
        }
        let body = crate::rule_schema::BodyFields::parse(v).map_err(|e| e.to_string())?;
        if body.hp <= 0 {
            return Err("hp must be positive".into());
        }
        if body.radius <= 0. {
            return Err("radius must be positive".into());
        }
        if body.mass.is_some_and(|mass| mass <= 0.) {
            return Err("mass must be positive".into());
        }
    }
    if !spell
        && (!alternate || v.get("type").is_some())
        && !matches!(v["type"].as_str(), Some("unit" | "building"))
    {
        return Err("expected unit, building or spell type".into());
    }
    for (i, s) in v["active_skills"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        skill(s, v["spell_kind"].as_str(), formation).map_err(|e| {
            format!(
                "active_skills[{i}] ({}): {e}",
                s["id"].as_str().unwrap_or("internal")
            )
        })?;
    }
    for (i, wave) in v["spawn_waves"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        for (j, member) in wave.as_array().unwrap().iter().enumerate() {
            check(member, &[("spawn_id", "spawn_count")])
                .map_err(|e| format!("spawn_waves[{i}][{j}].{e}"))?;
        }
    }
    if let Some(alt) = v.get("transformed_stats") {
        if alternate {
            return Err("nested transformed_stats".into());
        }
        validate_entry(alt, true).map_err(|e| format!("transformed_stats.{e}"))?;
    }
    Ok(())
}

// Resolve every spawning, replacement and transformation edge, including
// nested abilities and production waves, before runtime constructs a UnitDef.
pub(crate) fn validate_references(rules: &Value, rule: &Value) -> Result<(), String> {
    let body = |key: &str| {
        matches!(rules[key]["type"].as_str(), Some("unit" | "building"))
            && rules[key].get("spawn_plan").is_none()
    };
    match rule {
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                validate_references(rules, item).map_err(|e| {
                    if item.is_array() {
                        format!("[{i}]{e}")
                    } else {
                        format!("[{i}].{e}")
                    }
                })?;
            }
        }
        Value::Object(fields) => {
            for (field, child) in fields {
                if field.ends_with("_id") && !child.as_str().is_some_and(body) {
                    return Err(format!("{field}: expected a unit or building, got {child}"));
                }
                if field == "members" {
                    for (i, member) in child
                        .as_array()
                        .ok_or("invalid members")?
                        .iter()
                        .enumerate()
                    {
                        if !member.as_str().is_some_and(body) {
                            return Err(format!(
                                "members[{i}]: expected a unit or building, got {member}"
                            ));
                        }
                    }
                }
                validate_references(rules, child).map_err(|e| {
                    if child.is_array() {
                        format!("{field}{e}")
                    } else {
                        format!("{field}.{e}")
                    }
                })?;
            }
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn spawn_references_require_a_body_at_every_depth() {
        let rules = json!({
            "troop":{"type":"unit"}, "spell":{"type":"spell"},
            "squad":{"type":"unit","spawn_plan":{"members":["troop"]}}
        });
        validate_references(&rules, &rules["squad"]).unwrap();
        for invalid in ["spell", "squad", "unknown"] {
            for (value, path) in [
                (
                    json!({"spawn_plan":{"members":[invalid]}}),
                    "spawn_plan.members[0]",
                ),
                (
                    json!({"active_skills":[{"spawn_id":invalid}]}),
                    "active_skills[0].spawn_id",
                ),
                (
                    json!({"spawn_waves":[[{"spawn_id":invalid}]]}),
                    "spawn_waves[0][0].spawn_id",
                ),
                (
                    json!({"transformed_stats":{"death_replacement_id":invalid}}),
                    "transformed_stats.death_replacement_id",
                ),
            ] {
                let error = validate_references(&rules, &value).unwrap_err();
                assert!(error.contains(path), "{error}");
            }
        }
    }

    #[test]
    fn ambiguous_deliveries_and_incomplete_shapes_fail_at_import() {
        let catalog: Value =
            serde_json::from_str(include_str!("../../content/battle_rules.json")).unwrap();
        for (card, field, value) in [
            ("soul_tentacle", "fixed_attack_width", json!(0)),
            ("soul_tentacle", "attack_self_radius", json!(80)),
            ("hecarim", "splash_radius", json!(80)),
            ("enraged_reksai", "splash_radius", json!(0)),
            ("graves", "attack_pellet_distance", json!(0)),
            ("graves", "returning_attack_distance", json!(80)),
            ("ziggs", "attack_all_in_range", json!(true)),
            ("sivir", "ballistic_attack", json!(true)),
            ("samira", "close_attack_speed_multiplier", json!(0)),
            ("tryndamere", "skill_resource_attack_gain", json!(1)),
            ("tryndamere", "skill_resource_hit_gain", json!(0)),
            ("tryndamere", "skill_resource_max", json!(0)),
        ] {
            let mut rule = catalog[card].clone();
            rule[field] = value;
            assert!(validate(&rule).is_err(), "{card}.{field}");
        }
        for (key, value) in [
            ("bounce_count", json!(256)),
            ("bounce_count", json!(1.5)),
            ("bounce_distance", json!(0)),
            ("attack_count", json!(0)),
            ("cleave_radius", json!(10)),
        ] {
            let mut rule = catalog["ziggs"].clone();
            rule["active_skills"][0][key] = value;
            assert!(
                validate(&rule).unwrap_err().contains("active_skills[0]"),
                "{key}"
            );
        }
    }

    #[test]
    fn catalog_rejects_unknown_or_misplaced_fields_with_a_path() {
        let catalog: Value =
            serde_json::from_str(include_str!("../../content/battle_rules.json")).unwrap();
        for (key, rule) in catalog.as_object().unwrap() {
            validate(rule).unwrap_or_else(|e| panic!("{key}: {e}"));
        }
        for (card, index) in [
            ("darius", 0),
            ("malzahar", 0),
            ("xin", 1),
            ("blitzcrank", 0),
        ] {
            let mut unit = catalog[card].clone();
            unit["active_skills"][index]["strike_type"] = json!("unknown");
            assert!(validate(&unit).unwrap_err().contains("strike_type"));
            unit["active_skills"][index]
                .as_object_mut()
                .unwrap()
                .remove("strike_type");
            assert!(validate(&unit).unwrap_err().contains("missing strike_type"));
        }
        for key in ["hp", "radius", "mass", "heal_every_hits"] {
            let mut invalid = catalog["aatrox"].clone();
            invalid[key] = json!(0);
            assert!(validate(&invalid).unwrap_err().contains(key));
        }
        let mut unit = catalog["aatrox"].clone();
        let skill = &mut unit["active_skills"][0];
        let duration = skill
            .as_object_mut()
            .unwrap()
            .remove("cast_duration")
            .unwrap();
        skill["cast_duraton"] = duration;
        let error = validate(&unit).unwrap_err();
        for part in [
            "active_skills[0]",
            "aatrox.world-ender",
            "cast_duraton",
            "did you mean cast_duration",
        ] {
            assert!(error.contains(part), "{error}");
        }
        unit["active_skills"][0]
            .as_object_mut()
            .unwrap()
            .remove("cast_duraton");
        assert!(validate(&unit)
            .unwrap_err()
            .contains("missing cast_duration"));
        unit["active_skills"][0]["cast_duration"] = json!(0);
        validate(&unit).unwrap();
        unit["active_skills"][0]["dash_duration"] = json!(0.5);
        assert!(validate(&unit)
            .unwrap_err()
            .contains("unknown field dash_duration"));
        for (field, value) in [
            ("is_air", json!(0)),
            ("attack_pattern", json!("1")),
            ("range", json!(-1)),
            ("speed", json!(null)),
            ("deploy_tim", json!(0)),
            ("magazine_size", json!(256)),
        ] {
            let mut bad = catalog["ashe"].clone();
            bad[field] = value;
            assert!(validate(&bad).unwrap_err().contains(field));
        }
        let mut bad = catalog["minion_squad"].clone();
        bad["spawn_plan"]["spacng"] = json!(5);
        assert!(validate(&bad).unwrap_err().contains("spawn_plan"));
        let mut bad = catalog["aatrox"].clone();
        bad["transformed_stats"]["speeed"] = json!(50);
        assert!(validate(&bad).unwrap_err().contains("transformed_stats"));
    }
}
