extends SceneTree
## Run with --path pointing to the reference game; pass the output JSON, portrait output directory and V1 catalog JSON after --.
func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 3:
		quit(1)
		return
	# Last argument is V1's public catalog. Resolve legacy names once at import.
	var ids := {}
	var heal: Dictionary
	var catalog: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(args[-1]))
	var rules: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(args[-1].get_base_dir().path_join("battle_rules.json")))
	for card in catalog.cards:
		if card.id == "heal": heal = card
		ids[card.id] = {}
		for skill in card.skills:
			ids[card.id][skill.name] = skill.id
	# Existing copy and choices are maintained in V1. Only seed missing cards.
	var path := args[-1].get_base_dir().path_join("../web/src/preparation-data.json").simplify_path()
	var source := FileAccess.get_file_as_string(path)
	var cards: Dictionary = JSON.parse_string(source)
	var changed := false
	for key in CardDB.selectable_ids():
		if not ids.has(key):
			continue
		var stats := CardDB.get_card(key)
		if cards.has(key):
			var prior: Variant = cards[key].get("portrait")
			if not export_portrait(stats, key, cards[key], args[1]):
				quit(1)
				return
			changed = changed or prior != cards[key].get("portrait")
			continue
		changed = true
		var sections := [{"title": "属性", "attributes": CardDetails.attributes(stats)}]
		for member in CardDetails.deployment_member_sections(stats):
			sections.append({"title": "%s ×%d（每只）" % [member.name, member.count], "attributes": member.attributes})
		var upgrade := CardDB.get_unit_stats(String(stats.get("deployment_upgrade_id", "")))
		if not upgrade.is_empty():
			sections.append({"title": "%s（%d金币部署）" % [upgrade.name, upgrade.cost], "attributes": CardDetails.attributes(upgrade)})
		var transformed: Dictionary = stats.get("transformed_stats", {})
		if not transformed.is_empty() and not preload("res://scripts/ui/workbench/card_catalog.gd").is_summon_spent_state(stats):
			sections.append({"title": "%s（变形后）" % transformed.name, "attributes": CardDetails.attributes(transformed)})
		var spawn := CardDB.get_unit_stats(String(stats.get("spawn_id", "")))
		if float(stats.get("spawn_interval", 0)) > 0 and not spawn.is_empty():
			var count := int(stats.get("spawn_count", 1))
			sections.append({"title": "召唤物：%s（每批 %d 只）" % [spawn.name,count], "attributes": CardDetails.attributes(spawn, "%d /批" % count)})
		var choices := []
		var spec: Dictionary = rules[key]
		var by_id := {}
		for option in spec.get("active_skills", []):
			by_id[option.id] = option
		var active_skills := CardDB.active_skills_for(key)
		for index in active_skills.size():
			var skill: Dictionary = active_skills[index]
			if key == "heal" and not ids[key].has(skill.name): continue
			if not ids.get(key, {}).has(skill.name):
				push_error("No catalog skill ID for %s / %s" % [key, skill.name])
				quit(1)
				return
			var current: Dictionary = by_id[ids[key][skill.name]]
			choices.append({
				"id": current.id,
				"description": CardDetails.active_choice_description(key, index),
				"cost": current.cost, "costByUse": current.get("cost_by_use", []),
				"uses": current.get("max_uses", 1), "unlimited": current.get("unlimited_uses", false),
				"group": spec.has("spawn_plan") or spec.get("deployment_count", 1) > 1,
				"cooldown": current.get("cooldown", 0)
			})
		var color: Color = stats.get("color", CardArt.DEFAULT_ACCENT)
		cards[key] = {"type": CardDetails.type_name(stats.type, stats), "air": stats.get("is_air",false),
			"color": "#" + color.to_html(false), "brief": CardDetails.brief_description(stats),
			"sections": sections, "passives": CardDetails.passives(stats), "skills": choices}
		if choices.is_empty():
			cards[key].activeDescription = CardDetails.active_choice_description(key)
		if key == "heal":
			cards[key].brief = heal.description
			choices[0].description = heal.skills[0].description
			for attr in sections[0].attributes:
				if attr.name == "持续时间":
					attr.name = "落地延迟"
					attr.value = "%.2f秒" % spec.spell_windup
		if stats.has("skill_resource_full_color"):
			var full_color: Color = stats.skill_resource_full_color
			cards[key].resourceColor = "#" + full_color.to_html()
		if not export_portrait(stats, key, cards[key], args[1]):
			quit(1)
			return
	var file := FileAccess.open(args[0], FileAccess.WRITE)
	if file == null:
		quit(1)
		return
	file.store_string(JSON.stringify(cards) + "\n" if changed else source)
	quit()

func export_portrait(stats: Dictionary, key: String, card: Dictionary, directory: String) -> bool:
	var art_path := String(stats.get("card_art", {}).get("path", ""))
	if art_path.ends_with(".tres"):
		var atlas := load(art_path) as AtlasTexture
		if atlas != null:
			var image := Image.load_from_file(atlas.atlas.resource_path)
			var filename := key + ".webp"
			if image.is_empty() or image.get_region(Rect2i(atlas.region)).save_webp(directory.path_join(filename), true, 0.86) != OK:
				return false
			card.portrait = "/play/media/preparation/" + filename
	return true
