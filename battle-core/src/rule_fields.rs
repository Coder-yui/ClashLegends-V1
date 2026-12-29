//! Closed vocabulary for battle_rules.json. Group by mechanism, never by card ID.
//! Each row lists required and optional keys. Zero is a value, not a missing key.
//! Numbers are nonnegative by default. Structured values have additional checks.
use serde_json::Value;
type Fields = (&'static str, &'static str);

const BODY: &str = "building_only can_attack_air damage hp is_air name radius range speed";

const TRAITS: &str = "interval active_skills assist_conversion_building_id
    assist_conversion_unit_id assist_conversion_window attack_all_in_range
    attack_damage_multipliers attack_extra_hit_damage_multipliers attack_extra_hit_delays
    attack_knockback_max_mass attack_lifesteal_ratios attack_passive_multipliers attack_pattern
    attack_pellet_arc attack_pellet_distance attack_pellets attack_recovery_cancel_every_hits
    attack_recovery_cancel_window attack_self_radius attack_stun_durations attack_wave_damage
    release_tolerance strike_type
    attack_wave_delay attack_wave_max_scale attack_wave_near_width attack_wave_speed
    attack_wave_tail_distance auto_pull_break_range auto_pull_duration auto_pull_flight
    auto_pull_min_range auto_pull_range auto_pull_windup ballistic_attack bleed_damage_per_second
    bleed_duration bleed_max_stacks blood_rage_damage_multiplier blood_rage_duration
    charge_attack_range charge_dash_speed charge_distance
    charge_follow_distance charge_follow_duration charge_knockback charge_knockback_duration
    charge_speed_multiplier charge_stun_duration
    close_attack_damage_multiplier close_attack_hit_gain close_attack_range
    close_attack_speed_multiplier cost death_burst_damage death_burst_radius death_burst_reward
    death_enemy_elixir death_form_decay_duration death_form_delay death_heal_delay
    death_heal_duration death_heal_per_second death_heal_radius death_owner_elixir
    death_replacement_charges death_replacement_id death_shrine_delay death_spawn_count
    death_spawn_deploy_time death_spawn_duration death_spawn_id death_spawn_side
    death_spawn_spread death_transition_delay debuff_aura_active_radius
    debuff_aura_attack_multiplier debuff_aura_move_multiplier debuff_aura_radius defer_during
    deploy_formation_requires_in_bounds deploy_pocket_requires_both_towers deploy_sweep_damage
    deploy_sweep_delay deploy_sweep_duration deploy_sweep_knockback deploy_sweep_mass_factor_max
    deploy_sweep_radius deploy_time deploy_zone deployment_count deployment_formation
    deployment_shield deployment_shield_reduction deployment_spacing deployment_upgrade_id
    alert_range sleep_delay fold_duration wake_duration dormant_decay_multiplier drain_duration drain_pause elixir_amount elixir_interval
    first_strike_damage_multiplier fixed_attack_length
    fixed_attack_width footprint_tiles form_burst_delay form_cycle_interval
    form_first_attack_damage form_first_attack_health_ratio form_first_attack_structure_damage
    form_kill_extension form_lifetime form_lifetime_after_transition form_speed_boost_duration
    form_speed_boost_multiplier growth_melee_hits growth_melee_id growth_ranged_hits growth_ranged_threshold
    growth_ranged_id haste_aura_multiplier haste_aura_radius heal_amount heal_aura_amount
    heal_aura_duration heal_aura_initial_delay heal_aura_pulse_interval heal_aura_radius
    heal_aura_trigger_interval heal_every_hits hit_haste_duration
    hit_haste_max_stacks hit_haste_per_stack innate_lifesteal_ratio
    is_continuous_attack isolated_attack_multiplier knockback lifespan lifespan_hp_decay
    magazine_size mass motion on_hit_max_health_ratio on_hit_slow_duration
    on_hit_slow_multiplier on_hit_structure_damage permanent_unit_phasing
    pre_deploy_burrow_speed pre_deploy_sweep_damage
    pre_deploy_sweep_deceleration pre_deploy_sweep_distance pre_deploy_sweep_flat_rear
    pre_deploy_sweep_radius pre_deploy_sweep_speed
    pre_deploy_sweep_start pre_deploy_time projectile_collision_radius projectile_spawn_at_edge
    projectile_spawn_offset projectile_speed proximity_reveal_stun rage_crit_multiplier
    reload_duration repeat_hit_count repeat_hit_haste_duration repeat_hit_multiplier
    repeat_hit_speed_multiplier returning_attack_distance revert_after_hits revert_duration
    river_traversal rush_building_damage rush_distance rush_path_damage rush_prepare_time
    rush_push_distance rush_push_duration rush_push_mass_factor_max rush_recovery_time rush_self_health_ratio rush_spawn_count rush_spawn_id
    rush_spawn_spread rush_speed sacrifice_damage sacrifice_delay selectable sight
    skill_resource_attack_gain skill_resource_block_during_cast
    skill_resource_damage_gain_multiplier skill_resource_decay_delay skill_resource_decay_rate
    skill_resource_duration skill_resource_full_move_bonus skill_resource_hit_gain
    skill_resource_kill_gain skill_resource_max skill_resource_move_per_stack
    skill_resource_passive spawn_count spawn_deploy_time spawn_distance spawn_flight_duration
    spawn_id spawn_initial_delay spawn_interval spawn_sequence_interval spawn_side spawn_waves
    splash_on_release splash_radius stealth_delay structure_assist_window structure_attack_multiplier
    structure_execute_ratio structure_haste_attack_speed structure_haste_duration
    structure_haste_speed_bonus structure_mend_per_second
    team_attack_boost_flight_delay team_attack_boost_flight_speed team_attack_boost_flight_max_duration
    team_attack_boost_first_delay team_attack_boost_forge_duration team_attack_boost_interval
    team_attack_boost_multiplier team_attack_boost_release_time terrain_entry_heal
    terrain_entry_speed_multiplier terrain_traversal
    timed_revival_delay timed_revival_id timed_revival_unstoppable tower_execute_ratio tower_ruin_foundation
    transform_after_hits transform_duration transformed_stats type";

const SPELL: &str = "cost name spell_kind type";

// A spell pays for its enhancement on play. There is no unit-style cooldown
// or charge counter. Accept only the timings used by its delivery mechanism.
fn spell_fields(kind: &str) -> Result<&'static str, String> {
    Ok(match kind {
        "airdrop_bear" => "damage duration objective_damage spawn_deploy_time spawn_id spell_windup",
        "convergent_pulse" => "damage duration objective_damage pull_distance spell_windup",
        "corrosion" => "damage duration interval objective_damage slow_multiplier spell_windup",
        "event_horizon" => "duration spell_windup stun_duration",
        "explosive_cask" => "damage flight_min_duration flight_speed knockback objective_damage",
        "final_spark" => "damage objective_damage range spell_windup wave_width",
        "freeze" => "duration",
        "heal" => "heal_amount spell_windup",
        "lightning" | "zap" => "damage objective_damage strike_count strike_interval stun_duration",
        "medium_lightning" => "damage objective_damage spell_windup stun_duration",
        "mega_inferno_bomb" => "damage flight_min_duration flight_speed inner_damage inner_objective_damage inner_radius objective_damage",
        "mirror" => "spell_windup",
        "pool_of_reflection" => "duration shield_duration shield_per_second",
        "severing_bolt" => "controlled_damage_multiplier damage duration isolated_damage_multiplier objective_damage spell_windup",
        "solar_flare" => "duration inner_radius slow_multiplier spell_windup",
        "stasis" => "duration flight_min_duration flight_speed",
        "stellar_convergence" => "damage damage_interval duration inner_radius objective_damage pull_speed",
        "tidal_wave" => "damage duration knockback objective_damage range speed spell_windup wave_width",
        "void_summoning" => "duration interval spawn_count spawn_deploy_time spawn_id spawn_initial_delay spawn_radius_ratio",
        _ => return Err(format!("unknown spell_kind {kind}")),
    })
}

const FORMATION: &str = "active_skills cost name spawn_plan type";

const ABILITY: &str = "cooldown cost kind max_uses name";

const CAST: &str = "cast_action cast_locks cast_while_controlled id motion uninterruptible_by";

fn mechanism(kind: &str) -> Option<Fields> {
    Some(match kind {
        "aftershock" => ("damage duration radius", "damage_reduction ground_only"),
        "area_shield" => ("radius shield shield_duration", "slow_duration slow_multiplier"),
        "attack_burst" => ("attack_count duration", "attack_speed_multiplier alternate_kind damage radius tick_interval pulse_owner"),
        "attack_lifesteal" => ("", "heal_ratio max_health_ratio"),
        "bleeding_execute" => ("damage strike_type", "execute_damage_per_stack"),
        "blink_nova" => ("cast_duration impact_delay length radius", "damage cost_by_use damage_by_use ground_only landing_extension unlimited_uses"),
        "buff" => ("", "attack_speed_multiplier body_scale_multiplier cast_duration cleanse_controls control_immunity
    damage_multiplier duration heal_amount heal_ratio health_bonus_ratio dodge slow_immunity
    impact_delay pause_lifespan permanent piercing_attacks piercing_distance
    projectile_explosion_radius projectile_speed_multiplier range_bonus shield shield_duration
    speed_multiplier untargetable"),
        "channeled_attack" => ("duration radius strike_type", "zone_damage zone_duration zone_tick_interval"),
        "continuous_area" => ("cast_duration damage duration impact_delay radius tick_interval pulse_owner", "cast_move_forward ground_only heal_ratio requires_full_resource unlimited_uses
    uses_skill_resource"),
        "counter_strike" => ("damage duration radius", "damage_per_dodge dodge ground_only max_dodges stun_duration"),
        "dash" => ("cast_duration impact_delay length", "ammo_restore dash_backward landing_extension"),
        "dash_strike" => ("cast_duration damage dash_duration impact_delay length", "dash_reference_speed ground_only hit_heal on_hit_max_health_ratio
    on_hit_structure_damage radius spin_delay width"),
        "death_spawn" => ("duration spawn_id", ""),
        "detonate" => ("cast_duration", "execute_health_ratio"),
        "dual_form" => ("cast_duration damage impact_delay length", "from_center ground_only stun_duration width"),
        "effect_shield" => ("cast_duration duration impact_delay", "block_attack_speed_multiplier block_haste_duration block_heal"),
        "empowered_attack" => ("strike_type", "attack_count blind_charges bounce_count bounce_distance cast_duration cleave_damage
    cleave_radius empowered_damage_multiplier empowered_speed_multiplier heal_ratio hit_heal target_area_radius
    damage impact_delay length projectile_piercing projectile_speed radius stun_duration width"),
        "explosive_shield" => ("cast_duration damage impact_delay radius shield shield_duration", "ground_only"),
        "forward_area" => ("cast_duration damage impact_delay radius", "forward_distance full_resource_cast_duration full_resource_impact_delay
    full_resource_result_creation_delay independent_on_creation resource_full_damage_multiplier
    resource_full_stun_multiplier result_creation_delay shockwave_damage shockwave_duration
    shockwave_end_radius shockwave_slow_duration shockwave_slow_multiplier
    slow_duration slow_multiplier stun_duration uses_skill_resource zone_damage zone_duration
    zone_slow_duration zone_slow_multiplier zone_tick_interval zone_growth_duration"),
        "frontal" => ("cast_duration length", "damage impact_delay shape applies_on_hit_passive applies_on_hit_slow arc_degrees center_damage_multiplier center_width
    damage_by_use far_width full_resource_first_hit_heal from_center ground_only near_width
    projectile_count projectile_collision_radius projectile_explosion_radius projectile_flight_duration
    projectile_piercing projectile_spawn_offset projectile_stop_on_hit
    resource_consume_only_full resource_damage_scale_max resource_full_damage_multiplier
    resource_hit_damage_sequences resource_hit_delay_sequences resource_nonfull_cast_gain
    resource_shield_max shield_decay shield_duration shield_on_cast_start stun_duration
    uses_skill_resource"),
        "movement_strike" => ("cast_duration duration impact_delay strike_type", "attack_speed_multiplier charge_attack_range charge_dash_speed charge_impact_radius"),
        "nova" => ("cast_duration", "damage radius attack_slow_multiplier ground_only impact_delay knockback knockback_duration
    knockback_mass_factor_max radius_from_attack_range slow_duration slow_multiplier stun_duration"),
        "permanent_growth" => ("cast_duration impact_delay radius", "body_scale_multiplier health_bonus_ratio knockback knockback_duration knockback_radius"),
        "restoration_shield" => ("shield shield_duration", ""),
        "rewind_nova" => ("cast_duration damage impact_delay radius rewind_seconds", "ground_only"),
        "sacrifice_empower" => ("", "body_scale_multiplier damage_multiplier health_bonus_ratio speed_multiplier"),
        "sanctuary" => ("cast_duration duration impact_delay radius", ""),
        "self_sacrifice" => ("cast_duration", ""),
        "self_stasis" => ("duration", ""),
        "summon" => ("spawn_count spawn_id", "cast_duration impact_delay sacrifice_source spawn_deploy_time spawn_forward_distance
    spawn_sequence_interval spawn_side transform_source"),
        "terrain_charge" => ("cast_duration damage length radius", " charge_prepare_time charge_end_animation_duration fixed_speed stun_duration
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
    can_attack_air cast_move_forward cleanse_controls control_immunity
    dash_backward deploy_formation_requires_in_bounds
    deploy_pocket_requires_both_towers
    execute_buildings form_lifetime_after_transition from_center ground_only
    cast_while_controlled dodge slow_immunity independent_on_creation is_air
    is_continuous_attack lifespan_hp_decay pause_lifespan permanent
    permanent_unit_phasing piercing_attacks projectile_piercing
    projectile_spawn_at_edge projectile_stop_on_hit radius_from_attack_range
    requires_full_resource resource_consume_only_full river_traversal sacrifice_source selectable
    shield_decay shield_on_cast_start skill_resource_block_during_cast
    skill_resource_passive splash_on_release terrain_traversal tower_ruin_foundation
    timed_revival_unstoppable transform_source unlimited_uses untargetable uses_skill_resource";

const NAMES: &str = " alternate_kind assist_conversion_building_id assist_conversion_unit_id
    death_replacement_id death_spawn_id death_spawn_side deploy_zone
    deployment_formation deployment_upgrade_id growth_melee_id growth_ranged_id
    id kind name pulse_owner rush_spawn_id shape
    spawn_id spawn_side spell_kind timed_revival_id type";

const ARRAYS: &str = "active_skills attack_damage_multipliers attack_extra_hit_damage_multipliers
    attack_extra_hit_delays attack_lifesteal_ratios attack_passive_multipliers attack_pattern
    attack_stun_durations cast_locks cost_by_use damage_by_use footprint_tiles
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
                "members" => !xs.is_empty() && xs.iter().all(Value::is_string),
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
                "bleed_max_stacks" | "death_replacement_charges" => {
                    value.as_u64().is_some_and(|n| (1..=255).contains(&n))
                }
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
        return check(v, &[("id cost kind name", ""), fields]);
    }
    if kind.starts_with("spell_") {
        return Err(format!("unexpected {kind} on unit"));
    }
    if formation {
        if kind != "buff" {
            return Err(format!("unsupported formation skill {kind}"));
        }
        check(v, &[(ABILITY, ""), ("member_skills id", "")])?;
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
    if v.get("zone_growth_duration").is_some() {
        require_positive(
            v,
            &[
                "zone_growth_duration",
                "zone_duration",
                "zone_tick_interval",
                "zone_damage",
            ],
        )?;
        let ticks = |k: &str| crate::time::ceil_ticks(v[k].as_f64().unwrap());
        let growth = ticks("zone_growth_duration");
        let total = ticks("zone_duration");
        let period = ticks("zone_tick_interval");
        if growth >= total
            || !growth.is_multiple_of(period)
            || !total.is_multiple_of(period)
            || v.get("result_creation_delay").is_some()
            || v.get("shockwave_duration").is_some()
        {
            return Err("growing zone must reach full size and end on separate pulse boundaries at a fixed location".into());
        }
    }
    if matches!(kind, "frontal" | "blink_nova") {
        let per_hit = v.get("resource_hit_damage_sequences").is_some();
        if [
            v.get("damage").is_some(),
            v.get("damage_by_use").is_some(),
            per_hit,
        ]
        .into_iter()
        .filter(|x| *x)
        .count()
            != 1
        {
            return Err("choose one source of damage, per-use damage or per-hit damage".into());
        }
        if per_hit != v.get("resource_hit_delay_sequences").is_some()
            || per_hit == v.get("impact_delay").is_some()
        {
            return Err("each attack needs one impact_delay or a matching per-hit timeline".into());
        }
        if let Some(costs) = v["cost_by_use"].as_array() {
            if costs.first() != Some(&v["cost"])
                || costs.iter().any(|v| !v.as_u64().is_some_and(|n| n <= 10))
            {
                return Err("cost_by_use must begin at the base cost and fit the wallet".into());
            }
        }
        if let Some(amounts) = v["damage_by_use"].as_array() {
            if v["unlimited_uses"] != true && Some(amounts.len() as u64) != v["max_uses"].as_u64() {
                return Err("damage_by_use must cover every use".into());
            }
        }
    }
    if kind == "frontal" {
        frontal_shape(v)?;
    }
    if kind == "nova" {
        if v["radius_from_attack_range"] == true {
            require_positive(v, &["stun_duration"])?;
            if [
                "damage",
                "radius",
                "attack_slow_multiplier",
                "ground_only",
                "knockback",
                "knockback_duration",
                "knockback_mass_factor_max",
                "slow_duration",
                "slow_multiplier",
            ]
            .iter()
            .any(|k| v.get(k).is_some())
            {
                return Err("fright only uses attack range and stun_duration".into());
            }
        } else {
            require_positive(v, &["radius"])?;
            if v.get("damage").is_none() {
                return Err("missing damage".into());
            }
        }
    }
    if kind == "permanent_growth" {
        require_positive(v, &["knockback", "knockback_radius"])?;
    }
    if kind == "nova"
        && (v.get("knockback_duration").is_some() || v.get("knockback_mass_factor_max").is_some())
    {
        require_positive(v, &["knockback"])?;
    }
    if kind == "terrain_charge" {
        require_positive(v, &["fixed_speed", "charge_end_animation_duration"])?;
    }
    if kind == "dash_strike" {
        if v.get("spin_delay").is_some() || v.get("radius").is_some() {
            require_positive(v, &["spin_delay", "radius"])?;
        }
        require_positive(v, &["dash_duration"])?;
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
/// in units::from_stats, Attack::area or Attack::deliver. A drain already
/// targets all enemies and cannot also be a volley.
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
    if v["is_continuous_attack"] == true
        && (strip
            || around
            || union
            || scatter
            || returns
            || ground
            || volley
            || has("strike_type"))
    {
        return Err(
            "continuous connections use skill hits without discrete attack delivery".into(),
        );
    }
    if scatter
        && [
            "projectile_speed",
            "projectile_spawn_at_edge",
            "projectile_spawn_offset",
        ]
        .iter()
        .any(|k| has(k))
    {
        return Err("instant pellets cannot configure projectile flight or muzzle offsets".into());
    }
    if ground || returns || volley {
        require_positive(v, &["projectile_speed"])?;
    }
    Ok(())
}

fn frontal_shape(v: &Value) -> Result<(), String> {
    let stop = v["projectile_stop_on_hit"] == true;
    let pierce = v["projectile_piercing"] == true;
    if stop || pierce {
        if stop == pierce
            || v.get("shape").is_some()
            || v.get("near_width").is_some()
            || v.get("far_width").is_some()
        {
            return Err("projectiles take a collision radius and a single hit policy".into());
        }
        require_positive(
            v,
            &[
                "projectile_count",
                "projectile_collision_radius",
                "projectile_flight_duration",
            ],
        )?;
        if v["projectile_count"] == 1 {
            if v.get("arc_degrees").is_some() {
                return Err("a single projectile has no arc_degrees".into());
            }
        } else {
            require_positive(v, &["arc_degrees"])?;
        }
    } else {
        if v.as_object()
            .unwrap()
            .keys()
            .any(|k| k.starts_with("projectile_"))
        {
            return Err("projectile fields require a hit policy".into());
        }
        match v["shape"].as_str() {
            Some("fan") => require_positive(v, &["arc_degrees"])?,
            Some("trapezoid") => require_positive(v, &["near_width", "far_width"])?,
            _ => return Err("invalid frontal shape".into()),
        }
    }
    Ok(())
}

fn spell_card(v: &Value) -> Result<(), String> {
    let kind = v["spell_kind"].as_str().ok_or("missing spell_kind")?;
    let area = if kind == "mirror" {
        ("", "")
    } else {
        ("radius deploy_zone", "active_skills")
    };
    check(v, &[(SPELL, ""), area, (spell_fields(kind)?, "")])?;
    if kind == "mirror" {
        require_positive(v, &["spell_windup"])?;
    }
    if kind == "mirror" && (v["cost"] != 0 || v.get("active_skills").is_some()) {
        return Err("mirror takes cost and skills from its copied card".into());
    }
    for name in [
        "interval",
        "strike_interval",
        "strike_count",
        "damage_interval",
        "flight_speed",
        "spawn_count",
    ] {
        if v.get(name).is_some() {
            require_positive(v, &[name])?;
        }
    }
    Ok(())
}

fn production(v: &Value) -> Result<(), String> {
    for key in ["spawn_side", "death_spawn_side"] {
        if let Some(value) = v.get(key) {
            if !matches!(
                value.as_str(),
                Some("map_side" | "bilateral" | "below" | "center" | "ring")
            ) {
                return Err(format!("invalid {key}"));
            }
        }
    }
    if v.get("elixir_interval").is_some() {
        require_positive(v, &["elixir_interval"])?;
        if !v["elixir_amount"]
            .as_f64()
            .is_some_and(|n| n.fract() == 0. && (1.0..=10.0).contains(&n))
        {
            return Err("elixir_amount must be between 1 and 10 whole coins".into());
        }
    }
    if v.get("death_heal_per_second").is_some() {
        require_positive(v, &["death_heal_per_second"])?;
    }
    if v.get("spawn_interval").is_some() {
        require_positive(v, &["spawn_interval"])?;
        if v.get("spawn_waves").is_none() && v.get("spawn_id").is_none() {
            return Err("production requires spawn_id or spawn_waves".into());
        }
        if v.get("spawn_flight_duration").is_some() {
            require_positive(v, &["spawn_flight_duration"])?;
        }
    }
    Ok(())
}

fn body_traits(v: &Value) -> Result<(), String> {
    for group in [
        &[
            "team_attack_boost_first_delay",
            "team_attack_boost_forge_duration",
            "team_attack_boost_interval",
            "team_attack_boost_release_time",
            "team_attack_boost_multiplier",
            "team_attack_boost_flight_speed",
            "team_attack_boost_flight_max_duration",
        ][..],
        &[
            "rush_push_distance",
            "rush_push_duration",
            "rush_push_mass_factor_max",
        ],
        &["charge_follow_distance", "charge_follow_duration"],
        &["attack_knockback_max_mass", "knockback"],
        &["death_form_delay", "death_form_decay_duration"],
    ] {
        if group.iter().any(|k| v.get(k).is_some()) {
            require_positive(v, group)?;
        }
    }
    if v.get("team_attack_boost_flight_speed").is_some()
        || v.get("team_attack_boost_flight_delay").is_some()
    {
        let delay = v["team_attack_boost_flight_delay"]
            .as_f64()
            .ok_or("missing team_attack_boost_flight_delay")?;
        if !v["team_attack_boost_flight_max_duration"]
            .as_f64()
            .is_some_and(|limit| limit >= delay)
        {
            return Err("team_attack_boost_flight_max_duration must cover flight delay".into());
        }
    }
    let growth = [
        "growth_melee_hits",
        "growth_ranged_hits",
        "growth_ranged_threshold",
        "growth_melee_id",
        "growth_ranged_id",
    ];
    if growth.iter().any(|k| v.get(k).is_some()) {
        for k in growth {
            if v.get(k).is_none() {
                return Err(format!("missing {k}"));
            }
        }
        require_positive(v, &growth[..3])?;
    }
    if v.get("death_form_delay").is_some() && !v["transformed_stats"].is_object() {
        return Err("death form requires transformed_stats".into());
    }
    let bleeding = [
        "bleed_max_stacks",
        "bleed_duration",
        "bleed_damage_per_second",
        "blood_rage_duration",
        "blood_rage_damage_multiplier",
    ];
    if bleeding.iter().any(|k| v.get(k).is_some()) {
        require_positive(v, &bleeding)?;
        if v["blood_rage_damage_multiplier"].as_f64().unwrap() < 1. {
            return Err("blood_rage_damage_multiplier must be at least 1".into());
        }
    }
    if v.get("death_replacement_id").is_some() != v.get("death_replacement_charges").is_some() {
        return Err("death_replacement_id and death_replacement_charges must be paired".into());
    }
    if [
        "timed_revival_id",
        "timed_revival_delay",
        "timed_revival_unstoppable",
    ]
    .iter()
    .any(|k| v.get(k).is_some())
    {
        require_positive(v, &["timed_revival_delay"])?;
        if v.get("timed_revival_id").is_none() {
            return Err("missing timed_revival_id".into());
        }
    }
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
    Ok(())
}

fn unit_body(v: &Value, alternate: bool) -> Result<(), String> {
    check(
        v,
        &[
            (BODY, TRAITS),
            (if alternate { "" } else { "type cost" }, ""),
        ],
    )?;
    attack_delivery(v)?;
    match v.get("attack_pattern") {
        Some(pattern) => {
            if v.get("interval").is_some()
                || pattern
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|n| n.as_f64().unwrap() <= 0.)
            {
                return Err("attack_pattern replaces interval and needs positive durations".into());
            }
        }
        None if v.get("interval").is_none() => return Err("missing interval".into()),
        _ => (),
    }
    body_traits(v)?;
    production(v)?;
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
    Ok(())
}

fn skill_context(v: &Value, s: &Value) -> Result<(), String> {
    if matches!(s["kind"].as_str(), Some("dual_form" | "timed_form"))
        && !v["transformed_stats"].is_object()
    {
        return Err("form skill requires transformed_stats".into());
    }
    if let Some(rows) = s["resource_hit_damage_sequences"].as_array() {
        let delays = s["resource_hit_delay_sequences"]
            .as_array()
            .ok_or("missing resource_hit_delay_sequences")?;
        if s["uses_skill_resource"] != true
            || rows.len() != delays.len()
            || Some(rows.len() as f64 - 1.) != v["skill_resource_max"].as_f64()
        {
            return Err("damage and timing rows must cover zero through skill_resource_max".into());
        }
        for (amounts, times) in rows.iter().zip(delays) {
            let hits = amounts.as_array().ok_or("missing hits")?;
            let steps = times.as_array().ok_or("missing timings")?;
            if hits.is_empty()
                || hits.len() != steps.len()
                || hits
                    .iter()
                    .any(|n| !n.as_u64().is_some_and(|v| v <= i32::MAX as u64))
                || steps.iter().any(|n| {
                    !n.as_f64()
                        .is_some_and(|t| t > 0. && t <= s["cast_duration"].as_f64().unwrap_or(0.))
                })
                || steps.windows(2).any(|p| p[0].as_f64() > p[1].as_f64())
            {
                return Err("each hit needs damage and a time in cast order".into());
            }
        }
    }
    if s["kind"] == "continuous_area" || s["alternate_kind"] == "continuous_area" {
        require_positive(s, &["duration", "tick_interval"])?;
        let cast = crate::rule_schema::CastDefinition::parse(s).map_err(|e| e.to_string())?;
        let owner = cast
            .pulse_owner
            .ok_or("continuous_area requires pulse_owner")?;
        let duration = crate::time::ceil_ticks(s["duration"].as_f64().unwrap());
        if duration < crate::time::ceil_ticks(s["tick_interval"].as_f64().unwrap()) {
            return Err("continuous_area must have at least one pulse".into());
        }
        if owner == crate::rule_schema::PulseOwner::Cast
            && cast
                .windows
                .iter()
                .any(|w| w.duration.saturating_sub(w.impact) < duration)
        {
            return Err("cast must cover its continuous_area pulses".into());
        }
    }
    if s["kind"] == "attack_burst" {
        if let Some(kind) = s.get("alternate_kind") {
            if !v["transformed_stats"].is_object() || kind != "continuous_area" {
                return Err(
                    "attack_burst requires a valid alternate form for continuous_area".into(),
                );
            }
            require_positive(s, &["tick_interval", "radius", "damage"])?;
        } else if ["tick_interval", "radius", "damage", "pulse_owner"]
            .iter()
            .any(|k| s.get(k).is_some())
        {
            return Err("area parameters require alternate_kind".into());
        }
    }
    if s["kind"] == "rewind_nova" {
        require_positive(s, &["rewind_seconds"])?;
    }
    Ok(())
}

pub(crate) fn validate(v: &Value) -> Result<(), String> {
    validate_entry(v, false)
}

fn validate_entry(v: &Value, alternate: bool) -> Result<(), String> {
    let formation = v.get("spawn_plan").is_some();
    let spell = v["type"] == "spell";
    if let Some(zone) = v.get("deploy_zone") {
        if !matches!(zone.as_str(), Some("own_side" | "global")) {
            return Err("invalid deploy_zone".into());
        }
    }
    if spell {
        spell_card(v)?;
    } else if formation {
        check(v, &[(FORMATION, "")])?;
        check(&v["spawn_plan"], &[("formation members spacing", "")])
            .map_err(|e| format!("spawn_plan.{e}"))?;
    } else {
        unit_body(v, alternate)?;
    }
    if !spell
        && (!alternate || v.get("type").is_some())
        && !matches!(v["type"].as_str(), Some("unit" | "building"))
    {
        return Err("expected unit, building or spell type".into());
    }
    crate::rule_validation::validate_fields(v)?;
    for (i, s) in v["active_skills"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        skill(s, v["spell_kind"].as_str(), formation)
            .and_then(|_| skill_context(v, s))
            .and_then(|_| crate::rule_validation::validate_cast(s, spell))
            .map_err(|e| {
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
        let members = wave.as_array().unwrap();
        if members.is_empty() {
            return Err(format!("empty spawn_waves[{i}]"));
        }
        for (j, member) in members.iter().enumerate() {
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

// Resurrection restores the original actor and equipped skill. Arbitrary one-way
// changes use the separate death form or death spawn mechanisms.
pub(crate) fn validate_revival(rules: &Value, id: &str) -> Result<(), String> {
    for (outward, back) in [
        ("death_replacement_id", "timed_revival_id"),
        ("timed_revival_id", "death_replacement_id"),
    ] {
        if let Some(other) = rules[id][outward].as_str() {
            if other == id || rules[other][back] != id {
                return Err(format!("{outward}: {other}.{back} must reference {id}"));
            }
        }
    }
    Ok(())
}

// Resolve nested spawn, replacement and transformation edges before creating units.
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
            if let Some(plan) = rule.get("spawn_plan") {
                let members = plan["members"].as_array().ok_or("invalid members")?;
                for spec in rule["active_skills"].as_array().into_iter().flatten() {
                    let skills = spec["member_skills"]
                        .as_object()
                        .ok_or("missing member_skills")?;
                    if members
                        .iter()
                        .any(|m| !m.as_str().is_some_and(|k| skills.contains_key(k)))
                    {
                        return Err("member_skills must cover every member".into());
                    }
                    for (key, skill) in skills {
                        if !members.iter().any(|m| m == key)
                            || !rules[key]["active_skills"].as_array().is_some_and(|list| {
                                list.iter()
                                    .any(|s| s["kind"] == "buff" && s["id"] == *skill)
                            })
                        {
                            return Err(format!(
                                "member_skills.{key}: missing member or buff {skill}"
                            ));
                        }
                    }
                }
            }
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
    fn every_continuous_area_must_declare_a_valid_owner_and_clock() {
        let rules: Value =
            serde_json::from_str(include_str!("../../content/battle_rules.json")).unwrap();
        for (key, i) in [("hecarim", 0), ("jayce", 0), ("garen", 1), ("samira", 0)] {
            let mut unit = rules[key].clone();
            validate(&unit).unwrap();
            unit["active_skills"][i]
                .as_object_mut()
                .unwrap()
                .remove("pulse_owner");
            assert!(validate(&unit).is_err(), "{key}");
            for owner in ["unknown", "cast", "status"] {
                unit["active_skills"][i]["pulse_owner"] = json!(owner);
                let short_cast = matches!(key, "jayce" | "hecarim");
                assert_eq!(
                    validate(&unit).is_ok(),
                    owner == "status" || (owner == "cast" && !short_cast),
                    "{key} {owner}"
                );
            }
            unit["active_skills"][i]["tick_interval"] = json!(100.);
            assert!(validate(&unit).is_err(), "{key}");
        }
    }

    #[test]
    fn revival_edges_and_formation_member_bindings_are_checked_in_both_directions() {
        let mut rules: Value =
            serde_json::from_str(include_str!("../../content/battle_rules.json")).unwrap();
        for id in ["anivia", "anivia_egg"] {
            validate_revival(&rules, id).unwrap();
        }
        let mut invalid = rules["anivia"].clone();
        invalid["timed_revival_unstoppable"] = json!(true);
        assert!(validate(&invalid).is_err());
        invalid = rules["anivia_egg"].clone();
        invalid["timed_revival_unstoppable"] = json!(1);
        assert!(validate(&invalid).is_err());
        rules["anivia_egg"]["timed_revival_id"] = json!("melee_minion");
        for id in ["anivia", "anivia_egg"] {
            assert!(validate_revival(&rules, id).is_err());
        }
        let mut squad = rules["minion_squad"].clone();
        validate_references(&rules, &squad).unwrap();
        let path = "member_skills";
        squad["active_skills"][0][path]
            .as_object_mut()
            .unwrap()
            .remove("melee_minion");
        assert!(validate_references(&rules, &squad)
            .unwrap_err()
            .contains(path));
        squad["active_skills"][0][path]["melee_minion"] = json!("ranged_minion.hand-of-baron");
        assert!(validate_references(&rules, &squad)
            .unwrap_err()
            .contains(path));
    }

    #[test]
    fn shadow_parameters_are_rejected_instead_of_silently_ignored() {
        let rules: Value =
            serde_json::from_str(include_str!("../../content/battle_rules.json")).unwrap();
        for (key, field, value) in [
            ("gnar", "transform_cast_duration", json!(1.)),
            ("ashe", "projectile_launch_delay", json!(1.)),
            ("ashe", "projectile_piercing", json!(true)),
            ("corki", "damage", json!(200)),
            ("gwen", "impact_delay", json!(1.)),
            ("gwen", "resource_hit_delay_sequences", json!([[0.1]])),
            ("minion_squad", "damage_multiplier", json!(2.)),
            ("jayce", "alternate_kind", json!("nova")),
            ("lightning", "cooldown", json!(1.)),
        ] {
            let mut v = rules[key].clone();
            validate(&v).unwrap();
            v["active_skills"][0][field] = value;
            assert!(validate(&v).is_err(), "{key} accepted {field}");
        }
        for (key, field) in [
            ("ekko", "position_history_duration"),
            ("aatrox", "size_tier"),
            ("mirror", "deploy_zone"),
            ("lightning", "duration"),
            ("anivia_egg", "timed_revival_death_replacement_charges"),
            ("void_summoning", "deploy_ignore_structures"),
        ] {
            let mut v = rules[key].clone();
            v[field] = json!(1);
            assert!(validate(&v).is_err(), "{key} accepted {field}");
        }
    }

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
