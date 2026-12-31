"""Skin0 action sounds. All source FLACs have the complete Wwise TXTP gain."""
import json
from pathlib import Path

# These seven death events are independent of the Chinese voice containers.
# Tristana's Respawn node explicitly calls Recall_winddown.
ACTION_SOUNDS = (
    ("gwen", "death", "Gwen_Death3D_buffactivate", 1004738873),
    ("ornn", "death", "Ornn_Death3D_cast", 592299272),
    ("sett", "death", "Sett_Death3D_cast", 935421806),
    ("teemo", "death", "Teemo_Death3D_cast", 681817783),
    ("tristana", "death", "Tristana_Base_Death3D_body", 712423320),
    ("twitch", "death", "Twitch_Death3D_cast", 833497116),
    ("xin", "death", "XinZhao_Death3D_cast", 521769870),
    ("tristana", "deploy:start", "Tristana_Base_Recall_winddown", 561084431),
    ("ivern", "idle:flourish", "Ivern_Idle_buffactivate", 348840574),
    ("samira", "sheath:gun", "Samira_SheathGun_buffactivate", 319127300),
    ("samira", "sheath:sword", "Samira_SheathSword_buffactivate", 751038163),
)


# Ground movement uses the Wwise default switch (the board has no LoL
# surface switches). Retain three takes per container, never the Stop targets.
MOVEMENT_SOUNDS = (
    ("daisy", "footstep", "Ivern_IvernR_Daisy_FS", (573589963, 344496398, 938086463),
     dict(container=772975660, shuffle_avoid=2, pitch_range_cents=100)),
    ("daisy", "slam:roar", "Ivern_IvernR_Daisy_Vox_Rage", (643865156, 522841271, 156375641),
     dict(container=320572139, random_avoid=1)),
    ("rift_herald", "footstep", "SRU_RiftHerald_FS", (911826125, 569908692, 228438286),
     dict(container=150675487, random_avoid=1, pitch_cents=-200)),
    ("rift_herald", "rush:step", "SRU_RiftHerald_dash_run_fs", (468426812, 106955380, 40469899),
     dict(container=553633595, random_avoid=1)),
    ("rift_herald", "idle:roar", "SRU_RiftHerald_idle_base_vox", (432471772, 22439503, 484807569),
     dict(container=905560935, shuffle_avoid=2, pitch_range_cents=200)),
    ("rift_herald", "rush:ground", "SRU_RiftHerald_dash_ground_hit", (921041937,), dict(pitch_cents=-200)),
    ("rift_herald", "rush:roar", "SRU_RiftHerald_dash_hit_vox", (643172817,), {}),
    ("rift_herald", "deploy:roar", "SRU_RiftHerald_spawn_vox", (495621595,), {}),
    ("rift_herald", "deploy:echo", "SRU_RiftHerald_spawn_vox", (592846879,), {}),
)


# Some ParticleEventData nodes exist only to play their soundOnCreateDefault.
# These are independent Play actions, including the gun and body in Death.
PARTICLE_SOUNDS = (
    ("shurima_guard", "attack_swing#3", "Azir_AzirBasicAttackSoldier_cast3", (110252982, 19012163), {}),
    ("samira", "attack_missile_cast", "Samira_SamiraBasicAttack_missilecast", (218166557, 529331082, 814243558), {}),
    ("sett", "resource_full", "Sett_SettW_maxed_oba", (240374130,), {}),
    ("tristana", "death:layer", "Tristana_Base_Death3D_gun", (886022141,), {}),
)


def ground_audio(variants, profiles, sources, provenance, local_audio):
    # The second spoken line was from the Base branch of Attack2DGeneral.
    # Replace just that slot with a Slayer take from the same zh_CN event.
    second = "units/kayn/kayn_slayer_deploy_voice_2.wav"
    slot, = (i for i, source in enumerate(provenance) if source["file"] == second)
    file = "units/kayn/Kayn_Attack2DGeneral_208828642_zh_CN.flac"
    sources[slot] = local_audio / file
    provenance[slot] = {"file": file, "wwise": (
        "Play_vo_Kayn_Attack2DGeneral · 2350895348=2491259115 · WEM 208828642 · 中文语音 -17 dB"
    )}
    # The second and third items in the original RapidSlash shuffle contain
    # identical WEM bytes. Keep its three distinct sounds in the existing slots.
    duplicate = "units/hecarim/play_sfx_hecarim_hecarimrapidslash_oncast_r3.wav"
    slot, = (i for i, source in enumerate(provenance) if source["file"] == duplicate)
    file = "units/hecarim/Hecarim_HecarimRapidSlash_OnCast_174942357.flac"
    sources[slot] = local_audio / file
    provenance[slot] = {"file": file, "wwise": (
        "Play_sfx_Hecarim_HecarimRapidSlash_OnCast · WEM 174942357 · 原版第 4 项"
    )}

    actions = [(kind, phase, event, (wem,), {}) for kind, phase, event, wem in ACTION_SOUNDS]
    for kind, phase, event, media, options in [*actions, *MOVEMENT_SOUNDS, *PARTICLE_SOUNDS]:
        pool = []
        for wem in media:
            file = f"units/{kind}/{event}_{wem}.flac"
            pool.append(len(sources))
            sources.append(local_audio / file)
            provenance.append({"file": file, "wwise": f"Play_sfx_{event} · WEM {wem} · 原片完整事件增益"})
        for index in {i for name, i in variants.items() if name.startswith(kind + "/")}:
            if phase == "attack_swing#3":
                swings = profiles[index]["attack_swing"]
                if len(swings) != 3 or swings[1] != swings[2]:
                    raise ValueError("Recheck Sand Soldier cast3 in the source roster")
                swings[2] = pool
                continue
            events = profiles[index]["events"]
            if phase == "death":
                if events[phase]["bus"] != "Voice" or "death:voice" in events:
                    raise ValueError(f"Unexpected death layers for {kind}")
                events["death:voice"] = events.pop("death")
            if phase in events:
                raise ValueError(f"Duplicate {phase} for {kind}")
            events[phase] = {"pool": pool, "bus": "Combat", "volume_db": 0, **options}

    # Forge starts at 3.1 s. Keep the two zh_CN takes with a complete
    # audible ending inside the excerpt. No replay of the preceding phrase.
    pool = []
    for wem in (1265029368, 829971590):
        file = f"units/ornn/OrnnP_ForgeItem_humming_{wem}_zh_CN.flac"
        pool.append(len(sources))
        sources.append(local_audio / file)
        provenance.append({"file": file,
                           "wwise": f"Play_vo_OrnnP_ForgeItem_humming · WEM {wem} · 中文语音 −13 dB",
                           "edit": "从 Forge 第 93 帧（3.1 秒）取至片尾，首尾各淡变 220 个采样点"})
    for index in {i for name, i in variants.items() if name.startswith("ornn/")}:
        profiles[index]["events"]["ornn_forge:voice"] = {"pool": pool, "bus": "Voice", "volume_db": 0}


def ground_playback(variants, profiles, provenance):
    """Use the selected Play branch, not every child of a Switch Container."""
    controls = json.loads(Path(__file__).with_name("ground_audio_events.json").read_text())
    # Separate edits of the same WEM list share the original shuffle history.
    # The order of the takes was checked against the selected switch branch.
    originals = {}
    used = set()

    def options(kind, pool):
        if not pool:
            return {}
        events = {tuple(provenance[i]["native"].get("events", ())) for i in pool}
        if len(events) != 1:
            return {}  # e.g. curated deployment dialogue from several events
        ids = events.pop()
        if len(ids) != 1 or str(ids[0]) not in controls[kind]:
            return {}
        key = str(ids[0])
        used.add((kind, key))
        spec = controls[kind][key].copy()
        if "container" in spec:
            if max(spec.get("random_avoid", -1), spec.get("shuffle_avoid", -1)) >= len(pool):
                raise ValueError(f"Invalid repeat window for {kind} event {key}")
            takes = originals.setdefault(spec["container"], pool)
            if pool != takes:
                if len(pool) != len(takes):
                    raise ValueError(f"Recheck shared takes for {kind} event {key}")
                spec["source_pool"] = takes
        return spec

    # The same phase can use different containers, pitches and Play delays
    # per segment. Preserve empty launch slots, e.g. Samira's sword attacks.
    attacks = ("attack_swing", "attack_hit", "attack_launch_by_segment", "attack_hit_by_segment",
               "empowered_hit", "empowered_hit_by_segment", "empowered_swing_by_segment", "first_strike_hit")
    for kind in controls:
        names = {"olaf", "olaf_single"} if kind == "olaf" else {kind}
        indices = {i for name, i in variants.items() if name.split("/")[0] in names}
        for idx in sorted(indices):
            profile = profiles[idx]
            for event in profile["events"].values():
                event.update(options(kind, event["pool"]))
            if kind == "ekko":
                # Skin0 Death calls Play_sfx_Ekko_Death3D_cast at F5.
                # Only the first 45 frames play, fitted into 16 battle ticks.
                # Keep the WEM's own pitch and fade after the marker.
                profile["events"]["death"]["delay"] = 5 / 45 * (16 / 20)
            for name in attacks:
                pools = profile.get(name)
                if not pools:
                    continue
                groups = pools if isinstance(pools[0], list) else [pools]
                specs = [options(kind, pool) for pool in groups]
                if any(specs):
                    if all(s == specs[0] for s in specs):
                        specs = specs[:1]
                    profile.setdefault("attack_options", {})[name.removesuffix("_by_segment")] = specs
    unused = {(kind, key) for kind, entries in controls.items() for key in entries} - used
    if unused:
        raise ValueError(f"Recheck ground audio selection for {sorted(unused)}")
