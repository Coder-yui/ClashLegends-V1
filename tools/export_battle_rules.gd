extends SceneTree
## Run against the reference Godot project. Only its evaluated gameplay domain
## is exported. The standalone Rust match server reads the checked-in result.
func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 2:
		quit(1)
		return
	# Last argument is V1's public catalog. Resolve legacy names once at import.
	var ids := {}
	var catalog: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(args[-1]))
	for card in catalog.cards:
		ids[card.id] = {}
		for skill in card.skills:
			ids[card.id][skill.name] = skill.id
	var cards := {}
	for script in CardDB.DEFINITIONS:
		var key := String(script.resource_path).get_file().get_basename()
		var rules: Dictionary = script.definition().gameplay.duplicate(true)
		rules.erase("description")
		if key == "heal":
			rules.active_skills = rules.active_skills.filter(func(s): return s.name == "过量治疗")
			rules.active_skills[0].erase("global_heal")
			rules.active_skills[0].overheal_shield_ratio = 1.0
			rules.erase("duration")
			rules.spell_windup = 2.5
		for skill in rules.get("active_skills", []):
			skill.erase("description")
			if skill.name == "男爵之力":
				skill.erase("duration")
				skill.erase("shield_duration")
				skill.permanent = true
			if ids.has(key):
				if not ids[key].has(skill.name):
					push_error("No catalog skill ID for %s / %s" % [key, skill.name])
					quit(1)
					return
				skill.id = ids[key][skill.name]
		cards[key] = portable(rules)
	for card in cards.values():
		for skill in card.get("active_skills", []):
			if skill.get("kind") == "buff" and skill.get("target_scope") == "deployment_group" and card.has("spawn_plan"):
				skill.member_skills = {}
				for member in card.spawn_plan.members:
					skill.member_skills[member] = ids[member][skill.name]
	# These alternate deployments carry their parent card’s chosen ability.
	for pair in [["kayle_ranged","kayle"],["kayn_assassin","kayn"],["kayn_slayer","kayn"]]:
		for skill in cards[pair[0]].active_skills:
			skill.id = ids[pair[1]][skill.name]
	cards.tryndamere.skill_resource_hit_gain = 1.0
	cards.rift_herald.motion = {"dash": {"unstoppable": true, "suppress_movement_slow": true, "suppress_attraction": true}}
	cards.hecarim.motion = {"dash": {"interrupt_on": ["freeze", "stasis", "knockback", "other_motion"]}}
	for key in ["olaf", "olaf_single", "tryndamere", "masteryi", "jax", "xin"]:
		for skill in cards[key].active_skills:
			match skill.name:
				"诸神黄昏", "无尽怒火":
					skill.cast_while_controlled = true
				"高原血统":
					skill.erase("ignore_attack_speed_slow")
					skill.erase("ignore_movement_slow")
					skill.slow_immunity = true
				"反击风暴":
					skill.dodge = true
				"无畏冲锋":
					skill.erase("ignore_blind")
					skill.strike_type = "skill"
	cards.lulu.defer_during = {"summon": ["freeze", "stasis", "stun", "knockback"]}
	cards.gnar.defer_during = {"hit_form": ["freeze", "stasis"]}
	cards.jayce.defer_during = {"timed_form": ["stun", "knockback", "freeze", "stasis", "other_motion"]}
	cards.aatrox.defer_during = {"timed_form": []}
	# Preserve the browser rules for Hand of Baron when rebuilding from Godot.
	cards.melee_minion.active_skills[0].body_scale_multiplier = 1.3
	cards.siege_minion.active_skills[0].body_scale_multiplier = 1.3
	cards.super_minion.active_skills[0].body_scale_multiplier = 1.15
	cards.siege_minion.active_skills[0].projectile_explosion_radius = 60.0
	var evolution: Dictionary = cards.evolution_turret
	evolution.erase("dormant_without_targets")
	evolution.alert_range = 260.0
	evolution.sleep_delay = 0.5
	evolution.fold_duration = 1.0
	evolution.wake_duration = 1.0
	evolution.dormant_decay_multiplier = 0.5
	cards.apex_turret.splash_radius = 40.0
	var beam: Dictionary = cards.apex_turret.active_skills[0]
	cards.apex_turret.active_skills[0] = {
		"id": beam.id, "name": beam.name, "cost": beam.cost, "cooldown": beam.cooldown,
		"max_uses": beam.max_uses, "damage": beam.damage, "kind": "empowered_attack",
		"attack_count": 1, "cast_duration": 0.0, "cast_locks": [], "projectile_piercing": true,
		"length": 400.0, "width": 80.0, "projectile_speed": 900.0,
	}
	cards.inhibitor.active_skills[0].cast_duration = 1.5
	cards.inhibitor.active_skills[0].impact_delay = cards.inhibitor.active_skills[0].cast_duration
	# World Ender extends its remaining duration on kills in the browser battle.
	var aatrox: Dictionary = cards.aatrox
	aatrox.form_lifetime = 10.0
	aatrox.form_kill_extension = 5.0
	aatrox.form_speed_boost_duration = 3.0
	aatrox.form_burst_delay = 0.25
	aatrox.revert_duration = 0.75
	aatrox.erase("form_refresh_on_kill")
	for card in cards.values():
		var blocks: Array = [card] + card.get("active_skills", [])
		if card.has("transformed_stats"):
			blocks.append(card.transformed_stats)
		for block in blocks:
			for pair in [["on_hit_tower_damage", "on_hit_structure_damage"], ["form_first_attack_tower_damage", "form_first_attack_structure_damage"]]:
				if block.has(pair[0]):
					block[pair[1]] = block[pair[0]]
					block.erase(pair[0])
			if block.get("kind") == "empowered_attack" and not block.has("strike_type"):
				block.strike_type = "attack"
			if block.get("kind") == "terrain_charge":
				block.motion = {"dash": {"cross_obstacles": false}}
			if card.get("type") == "spell":
				for pair in [["damage", "objective_damage"], ["inner_damage", "inner_objective_damage"]]:
					if block.has(pair[0]) and not block.has(pair[1]):
						block[pair[1]] = roundf(block[pair[0]] * block.get("tower_damage_multiplier", 0.3) * 1000000.0) / 1000000.0
				block.erase("tower_damage_multiplier")
	# The browser battle uses a target-specific basic attack for Mega Gnar.
	cards.gnar.transformed_stats.structure_attack_multiplier = 1.5
	cards.gnar.radius = 16.0
	cards.gnar.transformed_stats.radius = 30.0
	cards.aatrox.radius = 24.0
	cards.aatrox.transformed_stats.radius = 24.0
	# Attack delivery and the defense check are independent.
	for key in ["hecarim", "soul_tentacle", "sivir", "void_spawn", "void_spawn_single", "ziggs", "scarecrow", "fiddlesticks", "aurelionsol"]:
		cards[key].strike_type = "skill"
	for key in ["apex_turret", "ziggs"]:
		cards[key].active_skills[0].strike_type = "skill"
	for key in ["kayle", "kayle_ranged", "hecarim"]:
		cards[key].active_skills[0].cast_locks = []
	cards.hecarim.active_skills[0].impact_delay = 0.0
	cards.malzahar.active_skills[1].cast_locks = ["attack"]
	cards.yorick.active_skills[0].erase("target_area_radius")
	cards.reksai.splash_on_release = true
	cards.reksai.active_skills[0].radius = 80.0
	cards.enraged_reksai.splash_radius = cards.reksai.active_skills[0].radius
	cards.enraged_reksai.splash_on_release = true
	cards.nest_reksai.deploy_time = 0.0
	cards.queen_nest.transformed_stats.description = "雷克塞沉睡的洞穴。持续25秒，未唤醒时被摧毁或寿命耗尽，雷克塞直接出巢并可立即行动。"
	cards.pantheon.radius = 22.0
	cards.pantheon.cost = 5
	# The spear and sweep have independent hits timed from the same warning.
	var arrival: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(args[-1].get_base_dir().path_join("pantheon_arrival.json")))
	cards.pantheon.pre_deploy_sweep_distance = 240.0
	var sweep_scale: float = cards.pantheon.pre_deploy_sweep_distance / arrival.sweepRange
	cards.pantheon.deploy_sweep_delay = arrival.spearLaunchSeconds + arrival.spearFlightSeconds
	cards.pantheon.deploy_sweep_radius = 36.0
	cards.pantheon.pre_deploy_sweep_radius = arrival.sweepRadius * sweep_scale
	cards.pantheon.pre_deploy_sweep_speed = arrival.sweepSpeed * sweep_scale
	cards.pantheon.pre_deploy_sweep_deceleration = arrival.sweepDeceleration * sweep_scale
	cards.pantheon.pre_deploy_sweep_start = arrival.sweepStartSeconds
	cards.pantheon.pre_deploy_time = arrival.revealSeconds
	cards.pantheon.deploy_time = 1.5
	cards.tibbers.radius = 25.0
	cards.sun_disc.radius = 50.0
	cards.sun_disc.cost = 7
	cards.sun_disc.interval = 1.5
	cards.sun_disc.deploy_time = 3.0
	cards.sun_disc.range = 400.0
	for fish in ["voidfish", "voidfish_ranged", "voidfish_ranged_army", "voidfish_ranged_single"]:
		cards[fish].radius = 17.0
	# Keep V1 body radii when re-exporting the reference gameplay definitions.
	var body_radii := {
		12.0: ["pix", "pix_single"],
		13.0: ["voidmite"],
		14.0: ["anivia_egg", "imp", "voidling"],
		15.0: ["void_spawn", "void_spawn_single"],
		16.0: ["teemo", "ziggs"],
		17.0: ["lulu", "tristana"],
		18.0: ["ashe", "demacian_standard", "ivern", "malzahar", "missfortune", "samira", "twisted_fate", "twitch"],
		19.0: ["jayce", "kayle", "kayle_ranged", "kayn", "masteryi"],
		20.0: ["corki", "ekko", "graves", "gwen", "kassadin", "olaf", "olaf_single", "sand_soldier", "shurima_guard", "sivir"],
		21.0: ["blitzcrank", "kayn_assassin"],
		22.0: ["anivia", "aurelionsol", "gold_ward", "scuttle_crab", "xin"],
		23.0: ["hecarim", "jack_in_the_box", "nocturne", "target_dummy"],
		24.0: ["azir", "enraged_reksai", "fiddlesticks", "jax", "kayn_slayer", "nest_reksai", "reksai", "scarecrow", "sett", "sona", "soul_tentacle", "thorn_spitter", "tryndamere", "vine_lasher", "yorick"],
		25.0: ["darius", "evolution_turret"],
		26.0: ["belveth", "void_scuttle_crab"],
		27.0: ["malphite"],
		28.0: ["garen", "powder_keg", "sion"],
		29.0: ["ornn"],
		30.0: ["daisy", "pillar_of_ice", "void_gate"],
		32.0: ["rift_herald"],
		40.0: ["apex_turret", "queen_nest", "tombstone"],
	}
	for radius in body_radii:
		for key in body_radii[radius]:
			cards[key].radius = radius
			if cards[key].has("transformed_stats"):
				cards[key].transformed_stats.radius = radius
	cards.enraged_reksai.range = cards.enraged_reksai.splash_radius - cards.enraged_reksai.radius
	var tiers: Array = JSON.parse_string(FileAccess.get_file_as_string(args[-1].get_base_dir().path_join("unit_size_tiers.json")))
	for card in cards.values():
		for form in [card, card.get("transformed_stats", {})]:
			# Discrete attacks use attack_timing.json, sacrifices use sacrifice_delay.
			for field in ["first_hit", "passive_first_hit", "empowered_first_hit"]:
				form.erase(field)
			var kind: String = form.get("type", card.type)
			if kind == "building":
				form.erase("size_tier")
			elif kind == "unit" and form.has("radius"):
				for tier in tiers:
					if form.radius >= tier.min:
						form.size_tier = tier.id
	# GnarW MegaLength / MegaWidth in LoL units, at A = 0.01 × 40.
	for skill in cards.gnar.active_skills:
		if skill.id == "gnar.rage-burst":
			skill.cast_action = {"base": "active"}
			skill.cast_locks = ["movement", "attack", "contact", "facing"]
			# Play both 30 fps clips at native speed through GnarBigW.mCastTime.
			skill.impact_delay = 0.6
			skill.transform_impact_delay = skill.impact_delay
			skill.from_center = true  # Impact-step centre, independent of collision radius.
			skill.length = 220
			skill.width = 80
	# PantheonQTap.spellCastTime. Keep the total action lock at 0.4 s.
	for skill in cards.pantheon.active_skills:
		if skill.id == "pantheon.comet-spear":
			cards.pantheon.deploy_sweep_damage = skill.damage
			skill.cast_action = {"base": "spear_tap", "full": "spear_tap_empowered"}
			skill.impact_delay = 0.25
			# Both thrusts reach five tiles forward from the centre, one tile wide.
			skill.from_center = true
			skill.length = 200.0
			skill.near_width = 40.0
			skill.far_width = skill.near_width
	for skill in cards.sett.active_skills:
		if skill.id == "sett.haymaker":
			skill.uninterruptible_by = ["stun", "knockback"]
	var file := FileAccess.open(args[0], FileAccess.WRITE)
	if file == null:
		quit(1)
		return
	file.store_string(JSON.stringify(cards, "\t", true, true) + "\n")
	print("Exported ", cards.size(), " evaluated gameplay definitions")
	quit()

func portable(value: Variant) -> Variant:
	match typeof(value):
		TYPE_DICTIONARY:
			var out := {}
			for key in value: out[key] = portable(value[key])
			return out
		TYPE_ARRAY:
			var out := []
			for item in value: out.append(portable(item))
			return out
		TYPE_VECTOR2, TYPE_VECTOR2I:
			return [value.x, value.y]
		_: return value
