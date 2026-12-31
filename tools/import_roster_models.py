"""Package the prepared reference scenes from export_roster_visuals.gd for the Three renderer."""

import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

from source_glb import Model, copy_tracks, pack_tracks
from import_event_surfaces import restore_event_surfaces

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "web/public/media/models"
DEPLOYMENT = json.loads((ROOT / "content/deployment_frames.json").read_text())
IDLE_PLACEMENTS = set(json.loads((ROOT / "web/src/motion/idle-placements.json").read_text()))
GNAR_GRAPH = ROOT / "web/src/gnar-animation-graph.json"
PACK = ROOT / "web/node_modules/.bin/gltfpack"
# Both Wallop clips reach the ground at 0.6 s at native speed (18/30).
CAST_MARKERS = {
    "gnar.rage-burst": 0.6, "pantheon.comet-spear": 0.25,
    "corki.missile-barrage": 5.17 / 30, "sona.crescendo": 8.5 / 30,
}

# SpellObject.mMissileSpec.movementComponent.mStartBoneName in attack-node order.
# SonaBasicAttack has no override. Attack3 uses the same spell as Attack1.
ATTACK_SOCKETS = {
    "malzahar": ["C_BUFFBONE_GLB_CHEST_LOC", "R_hand"],
    "sona": ["WEAPON", "L_hand", "WEAPON"],
}


# These profiles use the body's always-loaded clips. Keep the skill-only
# winged and weapon-swap packs separate from these permanent forms.
SHARED_BODIES = {
    "enraged_reksai": "reksai", "nest_reksai": "reksai",
    "jayce-alt": "jayce", "sion-alt": "sion",
}
SHARED_FORM_PACKS = {
    "aatrox-alt": ("aatrox", "aatrox.world-ender"),
    "jinx-alt": ("jinx", "jinx.switcheroo"),
    **{unit: (body, None) for unit, body in SHARED_BODIES.items()},
}


def shared_body(asset):
    return SHARED_FORM_PACKS[asset][0] if asset in SHARED_FORM_PACKS else asset


def pantheon_animations(legacy):
    """Keep the held attack pose and the return to idle on the same ANM."""
    from import_aatrox_animation_graph import directed_edges, node_id
    from import_attack_nodes import Source
    from lol_client import WAD_ROOT

    attacks = set(legacy["attack"])
    goals = {"Idle1": "idle", "Run_Base": "move", "Run_Passive": "full_resource_move"}
    # Only deployment needs a separate return to idle. Q goes straight to
    # Idle1, and the attacks already include their return on the same ANM.
    nodes = attacks | set(goals) | {
        "Death", "IdleIn", "IdleIn_To_Idle", "Spell4_Hit", "Spell4_Hit_ToIdle",
        "Spell1_Hit", "Spell1_Hit_Torun", "Spell1_Hit_To_Passiverun",
        "Attack1_To_PassiveRun", "Attack2_To_PassiveRun", "Attack3_To_PassiveRun",
    }
    with tempfile.TemporaryDirectory() as tmp:
        source = Source(WAD_ROOT, Path(tmp))
        graph = directed_edges(source.read("pantheon", graph=True), {node_id(n): n for n in nodes})
        _, tap = source.spell("pantheon", "PantheonQTap")
        assert 'mAnimationName: string = "spell1_hit"' in tap and "spellCastTime: f32 = 0.25" in tap
    bridges = {}
    for edge, clip in sorted(graph["bridges"].items()):
        origin, target = edge.split(">")
        # The deployment sequencer already plays Spell4_Hit_ToIdle.
        if target in goals and origin != "Spell4_Hit":
            bridges[origin + ">" + goals[target]] = clip
    blends = {}
    for edge, seconds in sorted(graph["seconds"].items()):
        origin, target = edge.split(">")
        if (target in attacks or target in goals or target in ("Spell1_Hit", "Death")
                or edge == "Spell4_Hit>Spell4_Hit_ToIdle"
                or any(bridges.get(origin + ">" + g) == target for g in goals.values())):
            blends[edge] = seconds
    # Keep the nine-frame pickup at native speed, then recover until ready.
    anim = dict(legacy, transitions=bridges, clip_blends=blends, deploy_durations=[0.3, 1.2])
    anim.pop("attack_clip_ranges", None)
    return anim


def clips(value):
    if isinstance(value, str):
        return [value.replace("/", "_")] if value else []
    if isinstance(value, dict):
        return clips(value.get("animation", []))
    if isinstance(value, list):
        return [clip for item in value for clip in clips(item)]
    return []


def reachable_bridges(edges, bound):
    # MotionSequence tests the last clip name only when the destination changes.
    # A transition can itself be interrupted, but never re-enter its own goal.
    outgoing = defaultdict(list)
    for edge, spec in edges.items():
        source, target = edge.split(">")
        outgoing[source].append((target, spec["clip"]))
    used = set()
    for names in bound.values():
        pending = [(clip, None) for clip in names]
        visited = set()
        while pending:
            source, goal = pending.pop()
            if (source, goal) in visited:
                continue
            visited.add((source, goal))
            for target, clip in outgoing[source]:
                if target != goal:
                    used.add(source + ">" + target)
                    names.add(clip)
                    pending.append((clip, target))
    return {edge: spec for edge, spec in edges.items() if edge in used}


def skill_owner(key, skills, role, action=False):
    for skill in skills:
        name, kind = skill.get("visual_action"), skill["kind"]
        if action and (binding := skill.get("cast_action")):
            variants = [binding["base"], binding.get("full"),
                        *binding.get("by_use", []), *binding.get("by_resource", [])]
            if role in variants:
                return skill["id"]
        if (
            action
            and name
            and (
                role == name
                or role.startswith(name + "_")
                or name == "active_0"
                and role.startswith("active_")
            )
        ):
            return skill["id"]
        if role.startswith("empowered_") and kind in (
            "empowered_attack",
            "bleeding_execute",
        ):
            return skill["id"]
        if role.startswith("active_buff_") and kind in (
            "buff",
            "attack_burst",
            "counter_strike",
        ):
            return skill["id"]
        if (role, kind) in {
            ("channel", "channeled_attack"),
            ("shield:explode", "explosive_shield"),
            ("effect_shield:start", "effect_shield"),
            ("charge_strike", "movement_strike"),
            ("control_immune_attack", "buff"),
        }:
            if role != "control_immune_attack" or skill.get("control_immunity"):
                return skill["id"]
        if (key, role) in {
            ("masteryi", "haste_move"),
            ("missfortune", "haste_move"),
            ("gnar", "transform_active"),
            ("aatrox", "revert"),
            ("aatrox", "transform_active"),
            ("jinx", "transform"),
        }:
            return skill["id"]
    return None


def profile(key, form, options):
    anim = form["visual_animations"]
    if clip := DEPLOYMENT["interruptible"].get(key):
        anim = dict(anim, deploy=clip)
    elif form["asset"] == key and (cut := DEPLOYMENT["cuts"].get(key)):
        # Sample the original take. Discard the prepared scene's legacy cut.
        fps = DEPLOYMENT["fps"]
        anim = dict(anim, deploy=cut["clip"], deploy_clip_ranges=[
            [cut["startFrame"] / fps, cut["endFrame"] / fps]
        ])
    elif key in IDLE_PLACEMENTS and (form["asset"] == key or key == "olaf_single"):
        # Use the regular idle in battle. Former deploy-only cuts stay in review.
        anim = dict(anim, deploy=anim["idle"])
    if key == "pantheon":
        anim = pantheon_animations(anim)
    skills = [
        {**s, **next(r for r in options if r["name"] == s["name"])}
        for s in form["skills"]
    ]
    for skill in skills:
        skill.setdefault("id", skill["name"])
        # The same battle rule selects the action at runtime. The source export
        # still supplies the actual clip, tracks, durations and transition graph.
        if binding := skill.get("cast_action"):
            skill["visual_action"] = binding["base"]
    bound = defaultdict(set)
    roles, actions, casts, bridges = {}, {}, {}, {}

    def bind(owner, names):
        bound[owner].update(names)

    for role, value in anim.items():
        if role in (
            "idle_enter",
            "attack_idle_enter",
            "visual_actions",
            "transitions",
            "clip_blends",
            "transition_blends",
        ) or role.startswith("death_followup"):
            continue
        if role == "deploy" and form["asset"] in ("aatrox-alt", "gnar-alt", "jinx-alt"):
            continue  # These forms are reached by changing stance after deployment.
        if role == "deploy" and key in ("imp", "voidling", "nest_reksai", "enraged_reksai"):
            continue  # All production, death and skill spawns of these units are instant.
        if role == "attack_loop" and key in ("scuttle_crab", "void_scuttle_crab"):
            role = "mend"  # The reference reuses attack_loop for the crab's self-heal.
        if key == "aatrox" and role == "empowered_idle":
            continue
        if key == "gnar" and role == "move_enter":
            continue  # Read the actual Run sequencer below for both forms.
        names = clips(value)
        if names:
            owner = skill_owner(key, skills, role)
            if key in SHARED_BODIES and role == "empowered_attack" and not owner:
                # The nest inherits Rek'Sai's animation dictionary, but neither summon casts Q.
                continue
            roles[role] = (
                [c.replace("/", "_") for c in value]
                if isinstance(value, list) and all(isinstance(c, str) for c in value)
                else names
            )
            bind(owner, names)
    if key == "gnar":
        graph = json.loads(GNAR_GRAPH.read_text())[form["asset"]]
        if entry := graph["run"][:-1]:
            roles["move_enter"] = entry
            bind(None, entry)
    if form["asset"] == "gnar-alt":
        roles["transform_stopped"] = ["gnar_runtime_Rage_Stop_Transform"]
        bind(None, roles["transform_stopped"])
    if key == "jinx":
        weapon = "launcher_spell1_weapon_anm" if form["asset"] == "jinx-alt" else "minigun_spell1_weapon_GunOnly_anm"
        roles["weapon_swap"] = [weapon]
        bind("jinx.switcheroo", [weapon])
    if form["asset"] == "aatrox":
        sword_roles = {
            "sheathed_idle": ["Aatrox_Idle1_anm"],
            "draw_sword": ["Aatrox_unsheath_anm"],
            "enter_passive": ["Unsheath_to_Passive", "Aatrox_Passive_Q1_INTO_Run1_anm"],
            "sheathe_idle": ["Idle_in_sheath", "Resheath_To_Idle"],
            "attack_to_move": ["Attack_INTO_Run", "Passive_Attack_out"],
            "sheathe_move": ["Aatrox_ReSheath_fullbody_anm"],
        }
        roles.update(sword_roles)
        for names in sword_roles.values():
            bind(None, names)
    for name, value in anim.get("visual_actions", {}).items():
        sequence = clips(value)
        if not sequence:
            continue
        if key == "jayce" and name == "transform":
            # Hammer joints are composed into the body tracks. The cannon's
            # Blank mask has no weighted joints and needs no pose clip.
            if form["asset"] == "jayce-alt":
                roles["hammer_pose"] = sequence
                bind(None, sequence)
            continue
        owner = skill_owner(key, skills, name, True)
        bind(owner, sequence)
        if key == "aatrox" and name == "revert":
            continue  # ULT_out belongs to the winged exit, timed by the authority.
        spec = value if isinstance(value, dict) else {}
        actions[name] = {
            "clips": sequence,
            **{
                k: spec[k]
                for k in (
                    "durations",
                    "clip_ranges",
                    "blend_in",
                    "blend_out",
                    "sequence_blend",
                )
                if k in spec and (key != "gnar" or k not in ("blend_in", "blend_out", "sequence_blend"))
            },
        }
        if owner:
            for s in skills:
                if s["id"] == owner and (s.get("visual_action") == name):
                    casts[owner] = {
                        "clip": sequence[0],
                        "action": name,
                        # Host impact_delay is not a sampling time in an ANM.
                        **({"marker": CAST_MARKERS[owner]} if owner in CAST_MARKERS else {}),
                    }
    idle_entries = {
        "IdleIn", "IdleIn_To_Idle", "Idle_In", "Kayle_IdleInPassive_anm",
        "Idle_Ult_In_anm", "Idle_Gun_IN_anm", "Idle_Sword_IN_anm",
    }
    # A hit or recovery role already owns its clip inside the attack clock.
    # Never play a second tail after the attack has finished or been cancelled.
    attack_clips = {
        name for role in ("attack", "empowered_attack", "active_buff_attack", "attack_hit")
        for name in roles.get(role, ())
    }
    for edge, value in ({} if key == "aatrox" else anim.get("transitions", {})).items():
        source, target = edge.split(">", 1)
        names = clips(value)
        if not names:
            continue
        # Only standalone idle entrances are omitted. Deployment, weapon
        # changes and spell endings can also have "idle" in their names.
        if names[0] == source or source in idle_entries:
            continue
        if target == "idle" and (names[0] in idle_entries or source in attack_clips):
            continue
        spec = value if isinstance(value, dict) else {}
        bridges[
            source.replace("/", "_") + ">" + ("run" if target == "move" else target)
        ] = {
            "clip": names[0],
            **({"blend": spec["blend_in"] * 20} if "blend_in" in spec else {}),
            **({"outBlend": spec["blend_out"] * 20} if "blend_out" in spec else {}),
        }
    idle = roles["idle"][0]
    result = {
        "asset": form["asset"],
        **({"body": shared_body(form["asset"])} if form["asset"] in SHARED_BODIES else {}),
        "idle": idle,
        "run": roles.get("move", [idle])[0],
        "attacks": [
            {"clip": c}
            for c in roles.get("attack", [])
        ],
        "death": {
            "clip": roles.get("death", [idle])[0],
            "ticks": 20 * anim.get("death_duration", 0),
            "blend": 0,
        },
        "roles": roles,
        "actions": actions,
        "casts": casts,
        "air": form.get("is_air", False),
    }
    if form["asset"] == "void_spawn":
        # The original proxy lives for the particle tail. Its mesh plays
        # Death at native speed and disappears after 0.35 s.
        result["death"].update(ticks=7, holdEnd=True)
    if "death_clip_end" in anim:
        result["death"]["clipEnd"] = anim["death_clip_end"]
    if "followup" in form:
        result["followup"] = {
            "asset": form["followup"],
            "clip": anim["death_followup_animation"],
            "immediate": anim.get("death_followup_immediate", False),
        }
        if "death_followup_duration" in anim:
            result["followup"]["ticks"] = 20 * anim["death_followup_duration"]
    for dest, role in [
        ("deploy", "deploy"),
        ("channel", "attack_loop"),
        ("channelEnter", "attack_enter"),
        ("dormant", "dormant_idle"),
    ]:
        if role in roles:
            result[dest] = roles[role][0]
    if hands := ATTACK_SOCKETS.get(form["asset"], form.get("hands")):
        result["hands"] = hands
    if form.get("visual_forward_yaw"):
        result["yaw"] = form["visual_forward_yaw"]
    if bridges := reachable_bridges(bridges, bound):
        result["transitions"] = bridges
    if anim.get("clip_blends") and key not in ("aatrox", "gnar"):
        result["clipBlends"] = {k: v * 20 for k, v in anim["clip_blends"].items()}
    if anim.get("idle_cycle"):
        result["idleCycle"] = anim["idle_cycle"]
    for field in (
        "attack_clip_ranges",
        "attack_hit_clip_ranges",
        "attack_hit_duration",
        "attack_stance_duration",
        "deploy_durations",
        "deploy_clip_ranges",
    ):
        if field in anim:
            result.setdefault("timing", {})[field] = anim[field]
    return result, bound


def split_gnar_rock(model):
    """The prepared mesh shares one material. The rock is rigidly skinned to Rock."""
    from array import array

    doc = model.doc
    primitive, = doc["meshes"][0]["primitives"]
    joints = doc["skins"][0]["joints"]
    rock = next(i for i, joint in enumerate(joints) if doc["nodes"][joint]["name"] == "Rock")

    def values(index, fmt):
        accessor = doc["accessors"][index]
        view = doc["bufferViews"][accessor["bufferView"]]
        start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        return memoryview(model.data)[start:start + view["byteLength"]].cast(fmt).tolist()

    attrs = primitive["attributes"]
    bindings = values(attrs["JOINTS_0"], "B")
    weights = values(attrs["WEIGHTS_0"], "f")
    is_rock = [bindings[i] == rock and weights[i] > 0.999 for i in range(0, len(weights), 4)]
    indices = values(primitive["indices"], "H")
    body_faces, rock_faces = [], []
    for i in range(0, len(indices), 3):
        triangle = indices[i:i + 3]
        assert len({is_rock[v] for v in triangle}) == 1, "rock shares body vertices"
        (rock_faces if is_rock[triangle[0]] else body_faces).extend(triangle)

    def index_accessor(faces):
        return model.add("accessors", {
            "bufferView": model.view(array("H", faces).tobytes()), "componentType": 5123,
            "count": len(faces), "type": "SCALAR", "min": [min(faces)], "max": [max(faces)],
        })

    material = {**doc["materials"][primitive["material"]], "name": "GnarBig_Rock"}
    primitive["indices"] = index_accessor(body_faces)
    doc["meshes"][0]["primitives"].append({
        **primitive, "material": model.add("materials", material), "indices": index_accessor(rock_faces),
    })

def restore_kayn_entrance(model, tmp):
    # The prepared base rig only includes the one-second bake. Use the same
    # full Skin0 take and skeleton conversion as the animation browser.
    from import_review_animations import native_sources, convert_missing, bind_native
    from lol_client import WAD_ROOT
    clip = DEPLOYMENT["interruptible"]["kayn"]
    if any(a["name"] == clip for a in model.doc["animations"]):
        return
    wad = WAD_ROOT / "Champions/Kayn.wad.client"
    files, skeleton = native_sources(wad, "kayn", 0, tmp)
    path, = [path for path, slots in files.items() if clip in slots]
    native = convert_missing(wad, tmp, skeleton, {path: clip})
    bind_native(native, model)
    copy_tracks(native, {clip}, model)


def build(folder):
    forms = json.loads((folder / "profiles.json").read_text())
    rules = json.loads((ROOT / "content/battle_rules.json").read_text())
    profiles = {}
    assets = defaultdict(lambda: defaultdict(set))
    for key, variants in forms.items():
        profiles[key] = []
        for variant in variants:
            entry, groups = profile(key, variant, rules[key].get("active_skills", []))
            profiles[key].append(entry)
            for owner, names in groups.items():
                assets[entry["asset"]][owner].update(names)
            followup = entry.get("followup")
            if followup:
                assets[followup["asset"]][None].add(followup["clip"])
        # Keep cross-form sources (e.g. Sion's Passive_Death) but no preview-only clips.
        available = {"*"} | {clip for p in profiles[key] for names in assets[p["asset"]].values() for clip in names}
        for entry in profiles[key]:
            if blends := entry.pop("clipBlends", None):
                edges = {edge: ticks for edge, ticks in blends.items() if set(edge.split(">")) <= available}
                if edges:
                    entry["clipBlends"] = edges
    for alternate, (body, skill) in SHARED_FORM_PACKS.items():
        for names in assets.pop(alternate, {}).values():
            assets[body][skill].update(names)
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        packed = tmp / "casts"
        packed.mkdir()
        shared = {}
        duplicates = []
        for asset, groups in sorted(assets.items()):
            # Skin0's winged export contains the ground mesh, identical ground
            # tracks and the complete skeleton. Package locomotion on one rig.
            source = "aatrox-alt" if asset == "aatrox" else asset
            model = Model(folder / (source + ".glb"))
            restore_event_surfaces(asset, model, tmp, folder)
            shrine = asset in ("scuttle_crab-death", "void_scuttle_crab-death")
            if shrine:
                # Reuse the original keys on the same named joints. The first
                # second has 32 intervals, the remaining segments use 30 Hz.
                sequence = Model(folder / (asset.removesuffix("-death") + "-burrow.glb"))
                model.doc["animations"] = []
                copy_tracks(sequence, groups[None], model)
                if {a["name"] for a in model.doc["animations"]} != groups[None]:
                    raise ValueError(("Missing shrine sequence", asset))
            if asset == "kayn":
                restore_kayn_entrance(model, tmp)
            if asset in ("gnar", "gnar-alt"):
                # The Godot view raises the entire rig above the native floor.
                rig = next(node for node in model.doc["nodes"] if node.get("name") == "Model")
                rig.pop("translation", None)
            if asset == "gnar-alt":
                rig["scale"] = [0.01] * 3
                split_gnar_rock(model)
            if asset == "pantheon":
                # Godot disambiguates the Head material from the Head bone.
                # Restore the skin's surface name without renaming the joint.
                for material in model.doc["materials"]:
                    if material.get("name") == "Head2":
                        material["name"] = "Head"
                parts = {m.get("name") for m in model.doc["materials"]}
                if missing := {"Head", "HeadHelmet", "Helmet"} - parts:
                    raise ValueError(("Re-export Pantheon with both death surfaces", missing))
            if asset == "aatrox":
                # Skin0 has two graph nodes for this ANM, with different snap and particle events.
                resheath = next(a for a in model.doc["animations"] if a["name"] == "Aatrox_ReSheath_fullbody_anm")
                model.doc["animations"].append({**resheath, "name": "Resheath_To_Idle"})
            native = {a["name"] for a in model.doc["animations"]}
            required = set.union(*groups.values())
            if required - native:
                raise ValueError((asset, required - native))
            packages = defaultdict(set)

            def package(owner):
                # Workbench-only single summons use the localized ability name in
                # the rules. Share the same file with the selectable card.
                name = next(
                    (
                        s["id"]
                        for s in rules.get(asset, {}).get("active_skills", [])
                        if s["name"] == owner and "id" in s
                    ),
                    owner,
                )
                return asset + "-" + name.split(".")[-1]

            for owner, names in groups.items():
                if owner and names - groups[None]:
                    packages[package(owner)].update(names - groups[None])
            files = {}
            for name, names in sorted(packages.items()):
                pack_tracks(model, names, name, tmp, PACK, packed)
                path = packed / (name + ".glb")
                data = path.read_bytes()
                canonical = shared.setdefault(hashlib.sha256(data).digest(), name)
                files[name] = canonical
                published = DEST / path.name
                if canonical == name:
                    published.write_bytes(data)
                elif published.is_file() and published.read_bytes() == data:
                    duplicates.append(published)
            for kind, variants in profiles.items():
                for entry in variants:
                    if shared_body(entry["asset"]) == asset:
                        entry["packs"] = {
                            owner: sorted(packages[name])
                            for owner in groups
                            if owner
                            and "body" not in entry
                            and (name := package(owner)) in packages
                            and owner
                            in {
                                s.get("id", s["name"])
                                for s in rules[kind].get("active_skills", [])
                            }
                        }
                        entry["packFiles"] = {
                            owner: files[package(owner)] for owner in entry["packs"]
                        }
            model.doc["animations"] = [
                a for a in model.doc["animations"] if a["name"] in groups[None]
            ]
            path = tmp / (asset + ".glb")
            model.write(path)
            subprocess.run(
                [
                    PACK,
                    "-i",
                    path,
                    "-o",
                    DEST / path.name,
                    "-kn",
                    "-km",
                    *(["-ke"] if asset == "gnar" else []),
                    *(["-af", "0"] if shrine else []),
                    "-ac",
                    "-cc",
                    "-ce",
                    "ext",
                    "-ar",
                    "16",
                ],
                check=True,
            )
    (ROOT / "web/src/roster-models.json").write_text(
        json.dumps(profiles, ensure_ascii=False, indent=2) + "\n"
    )
    for duplicate in duplicates:
        duplicate.unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    build(parser.parse_args().export)
