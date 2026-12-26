extends SceneTree
## Export an import candidate with the existing V1 roster plus new definitions.
## Run with the reference project and pass <output.json> <V1 content/catalog.json>.
## Existing definitions belong to V1, including derived bodies and rule overrides.
## Preserve their original JSON text (Godot parses JSON integers as floats).
func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 2:
		quit(1)
		return
	var catalog_path := args[1]
	var rules_path := catalog_path.get_base_dir().path_join("battle_rules.json")
	var source := FileAccess.get_file_as_string(rules_path)
	var roster: Variant = JSON.parse_string(source)
	var catalog: Variant = JSON.parse_string(FileAccess.get_file_as_string(catalog_path))
	if not roster is Dictionary or not catalog is Dictionary or not catalog.has("cards"):
		push_error("Expected V1 catalog.json and battle_rules.json")
		quit(1)
		return
	var ids := {}
	for card in catalog.cards:
		ids[card.id] = {}
		for skill in card.skills:
			ids[card.id][skill.name] = skill.id
	var additions := {}
	for script in CardDB.DEFINITIONS:
		var key := String(script.resource_path).get_file().get_basename()
		if roster.has(key):
			continue
		var rules: Dictionary = script.definition().gameplay.duplicate(true)
		rules.erase("description")
		for skill in rules.get("active_skills", []):
			skill.erase("description")
			if ids.has(key):
				if not ids[key].has(skill.name):
					push_error("No catalog skill ID for %s / %s" % [key, skill.name])
					quit(1)
					return
				skill.id = ids[key][skill.name]
		additions[key] = portable(rules)
	if not additions.is_empty():
		var extra := JSON.stringify(additions, "\t", true, true)
		var before := source.left(source.rfind("}")).strip_edges()
		var separator := "" if roster.is_empty() else ","
		source = before + separator + extra.substr(1) + "\n"
	elif args[0].simplify_path() == rules_path.simplify_path():
		print("All definitions already belong to V1.")
		quit()
		return
	var file := FileAccess.open(args[0], FileAccess.WRITE)
	if file == null:
		quit(1)
		return
	file.store_string(source)
	print("Preserved ", roster.size(), " V1 definitions. New candidates to review: ", additions.keys())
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
