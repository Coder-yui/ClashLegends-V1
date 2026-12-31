extends SceneTree
## Resolve native animations, runtime-composed clips and visible form meshes in the reference checkout.
const EXISTING := ["ashe", "melee_minion", "ranged_minion", "siege_minion", "super_minion", "apex_turret", "evolution_turret", "demacian_standard", "gold_ward", "jack_in_the_box", "inhibitor", "pillar_of_ice", "powder_keg", "queen_nest", "scarecrow", "fiddlesticks", "soul_tentacle", "sun_disc", "target_dummy", "thorn_spitter", "vine_lasher", "tombstone", "void_gate"]
var folder: String
var exported := {}
var launch_bones := {}

func _initialize() -> void:
	call_deferred("run")

func run() -> void:
	folder = OS.get_cmdline_user_args()[0]
	DirAccess.make_dir_recursive_absolute(folder)
	var result := {}
	for key in CardDB.all():
		var stats := CardDB.get_unit_stats(key)
		if stats.is_empty() or key in EXISTING: continue
		var forms := [describe(key, stats, false)]
		if not stats.get("transformed_stats", {}).is_empty():
			var alternate := stats.duplicate()
			alternate.merge(stats.transformed_stats, true)
			forms.append(describe(key, alternate, true))
		result[key] = forms
	var file := FileAccess.open(folder.path_join("profiles.json"), FileAccess.WRITE)
	file.store_string(JSON.stringify(result, "\t", true, true))
	quit()

func describe(key: String, stats: Dictionary, alternate: bool) -> Dictionary:
	var scene: String = stats.visual_scene_path
	var result := {}
	for field in ["visual_forward_yaw", "visual_animations", "is_air", "first_hit", "attack_hit_times", "projectile_launch_bone"]:
		if stats.has(field): result[field] = stats[field]
	var skills := []
	for skill in stats.get("active_skills", []):
		var entry := {}
		for field in ["name", "kind", "visual_action", "resource_dependencies", "cast_duration", "impact_delay"]:
			if skill.has(field): entry[field] = skill[field]
		skills.append(entry)
	result.skills = skills
	result.asset = bake(scene, key + ("-alt" if alternate else ""), int(alternate), result.visual_animations.idle)
	if launch_bones.has(result.asset): result.hands = launch_bones[result.asset]
	var anim: Dictionary = result.visual_animations
	if anim.has("death_followup_scene_path"):
		result.followup = bake(anim.death_followup_scene_path, key + "-death", 0, anim.death_followup_animation)
		if key in ["scuttle_crab", "void_scuttle_crab"]:
			# Godot simplifies the rapid burrow stride during import. Carry the
			# registered sequence alongside the exported display rig.
			var source := str(anim.death_followup_scene_path).get_base_dir()
			var manifest = JSON.parse_string(FileAccess.get_file_as_string(source.path_join("burrow_source_manifest.json")))
			var path := source.path_join("source/burrow.glb")
			var target := folder.path_join(key + "-burrow.glb")
			if not manifest or FileAccess.get_sha256(path) != manifest.sha256 or DirAccess.copy_absolute(path, target) != OK:
				push_error("Missing or mismatched shrine animation for " + key)
				quit(1)
	return result

# Both Skin0 graphs put local additive transforms on the Scale track.
# The Root mask selects skeleton indices 0..1 on Mini and only 0 on Mega.
func bake_gnar_layer(player: AnimationPlayer, clip: StringName, layer_name: StringName, output: StringName, mask: Array) -> void:
	var pose := player.get_animation(clip)
	var layer := player.get_animation(layer_name)
	var result := pose.duplicate() as Animation
	result.length = maxf(pose.length, layer.length)
	for track in pose.get_track_count():
		var path := pose.track_get_path(track)
		if path.get_subname_count() == 0 or path.get_subname(0) not in mask:
			continue
		var kind := pose.track_get_type(track)
		var overlay := layer.find_track(path, kind)
		if overlay < 0: continue
		var times := {0.0: true}
		for key in pose.track_get_key_count(track):
			times[pose.track_get_key_time(track, key)] = true
		for key in layer.track_get_key_count(overlay):
			times[layer.track_get_key_time(overlay, key)] = true
		for key in range(result.track_get_key_count(track) - 1, -1, -1):
			result.track_remove_key(track, key)
		for time: float in times:
			match kind:
				Animation.TYPE_POSITION_3D:
					result.position_track_insert_key(track, time, pose.position_track_interpolate(track, time) + layer.position_track_interpolate(overlay, time))
				Animation.TYPE_ROTATION_3D:
					result.rotation_track_insert_key(track, time, (pose.rotation_track_interpolate(track, time) * layer.rotation_track_interpolate(overlay, time)).normalized())
				Animation.TYPE_SCALE_3D:
					result.scale_track_insert_key(track, time, pose.scale_track_interpolate(track, time) * layer.scale_track_interpolate(overlay, time))
	var library := player.get_animation_library("gnar_runtime")
	if library.has_animation(output): library.remove_animation(output)
	library.add_animation(output, result)

func bake(path: String, key: String, form: int, idle: String) -> String:
	var cache_key := path + "#" + str(form)
	if exported.has(cache_key): return exported[cache_key]
	var node: Node3D = load(path).instantiate()
	# PantheonView replaces the source mesh with a living-only mesh in _ready.
	var pantheon_source: ArrayMesh
	if key == "pantheon":
		pantheon_source = node.find_child("Meshes", true, false).mesh
	# Preserve the Skin0 additive curve on the receiving rig.
	if key in ["gnar", "gnar-alt"]: node.additive_scale_start_overrides = {}
	root.add_child(node)
	if key in ["gnar", "gnar-alt"]:
		var player := node.find_children("*", "AnimationPlayer", true, false)[0] as AnimationPlayer
		if key == "gnar":
			bake_gnar_layer(player, "Gnar_Revert_anm", "Revert_Scale", "Revert_Transform", [&"Root_Upper", &"Root"])
		else:
			bake_gnar_layer(player, "Rage_Move", "Rage_Scale", "Rage_Transform", [&"Root"])
			bake_gnar_layer(player, "Rage_Stop", "Rage_Scale", "Rage_Stop_Transform", [&"Root"])
			bake_gnar_layer(player, "GnarBig_Spell2_Tran_anm", "Rage_Scale", "Rage_Spell2_Transform", [&"Root"])
	if node.has_method("prepare_visual_animations"): node.prepare_visual_animations()
	if node.has_method("set_visual_form"): node.set_visual_form(form)
	if node.has_method("set_visual_clip"): node.set_visual_clip(idle)
	# GnarBasicAttack and GnarBasicAttack2 use different missile start bones.
	if key == "gnar":
		launch_bones[key] = ["L_Buffbone_Glb_Hand_Loc", "R_Buffbone_Glb_Hand_Loc"]
	elif node.has_method("get_attack_launch_bones") and not node.get_attack_launch_bones().is_empty():
		launch_bones[key] = Array(node.get_attack_launch_bones())
	elif node.has_method("create_projectile_anchor"):
		var anchor = node.create_projectile_anchor()
		if anchor is BoneAttachment3D:
			var bone: String = anchor.bone_name
			if bone.is_empty() and anchor.bone_idx >= 0 and anchor.get_parent() is Skeleton3D:
				bone = anchor.get_parent().get_bone_name(anchor.bone_idx)
			if not bone.is_empty(): launch_bones[key] = [bone]
			anchor.free()
	if "--metadata" in OS.get_cmdline_user_args() and FileAccess.file_exists(folder.path_join(key + ".glb")):
		node.free()
		exported[cache_key] = key
		return key
	if key == "pantheon":
		# Keep the second head on the same skin. The Death event switches
		# visibility in the renderer, while Helmet stays independently skinned.
		var body: ArrayMesh = node.find_child("Meshes", true, false).mesh
		for index in pantheon_source.get_surface_count():
			var part := pantheon_source.surface_get_material(index)
			if part == null or part.resource_name.to_lower() != "head": continue
			body.add_surface_from_arrays(pantheon_source.surface_get_primitive_type(index), pantheon_source.surface_get_arrays(index))
			body.surface_set_material(body.get_surface_count() - 1, part)
			body.surface_set_name(body.get_surface_count() - 1, "head")
			break
		if body.surface_find_by_name("head") < 0:
			push_error("Pantheon Death requires the Head surface")
			quit(1)
			return key
	for mesh: MeshInstance3D in node.find_children("*", "MeshInstance3D", true, false):
		if not mesh.is_visible_in_tree() or mesh.mesh == null:
			mesh.free()
			continue
		for i in mesh.mesh.get_surface_count():
			var material := mesh.get_active_material(i) as ShaderMaterial
			if material == null: continue
			var base := StandardMaterial3D.new()
			for uniform in material.shader.get_shader_uniform_list():
				if uniform.name in ["base_texture","albedo_texture","diffuse_texture"]:
					base.albedo_texture = material.get_shader_parameter(uniform.name)
					break
			if material.shader.resource_path.ends_with("cape.gdshader"):
				var flow := Image.load_from_file("res://assets/units/yorick/cape_flow.png")
				var color := Image.load_from_file("res://assets/units/yorick/cape_color.png")
				color.resize(flow.get_width(), flow.get_height(), Image.INTERPOLATE_BILINEAR)
				for y in flow.get_height():
					for x in flow.get_width(): flow.set_pixel(x, y, flow.get_pixel(x,y) * color.get_pixel(x,y))
				base.albedo_texture = ImageTexture.create_from_image(flow)
				base.resource_name = "Yorick_Cape"
			elif material.shader.resource_path.ends_with("exalted_wings.gdshader"):
				var wing := base.albedo_texture.get_image()
				if wing.is_compressed(): wing.decompress()
				wing.convert(Image.FORMAT_RGBA8)
				var gradient := Image.load_from_file("res://assets/units/kayle/source/wing_16_gradient.png")
				for y in wing.get_height():
					for x in wing.get_width():
						var pixel := wing.get_pixel(x,y)
						var gold := gradient.get_pixel(clampi(roundi((1.0-pixel.get_luminance())*(gradient.get_width()-1)),0,gradient.get_width()-1), floori(gradient.get_height()*0.0625))
						gold.a = pixel.a
						wing.set_pixel(x,y,gold)
				base.albedo_texture = ImageTexture.create_from_image(wing)
			base.cull_mode = BaseMaterial3D.CULL_DISABLED
			base.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
			base.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR
			if base.resource_name == "Yorick_Cape": base.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
			mesh.set_surface_override_material(i, base)
	var state := GLTFState.new()
	var document := GLTFDocument.new()
	var err := document.append_from_scene(node, state)
	if err == OK: err = document.write_to_filesystem(state, folder.path_join(key + ".glb"))
	if err != OK:
		push_error("Cannot export " + path)
		quit(1)
	node.free()
	exported[cache_key] = key
	return key
