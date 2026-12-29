"""Air roster Wwise containers and selections that differ from the legacy mixes."""

from typing import NamedTuple


class ClipEdit(NamedTuple):
    start: int
    frames: int
    crossfade: int = 0


# Original container identity is shared between attack nodes, forms and
# members of the same squad. These attack groups all use Shuffle, avoid 0.
ATTACK_CONTAINERS = {
    "anivia": (None, 471369807),
    "belveth": (154656296, 756293116),
    "kayle": (636951055, 352263669),
    "kayle_ranged": (636951055, None),
    "malzahar": (9203, 9202),
    "voidling": (9213, 6323),
    "nocturne": (1052, 681824312),
    "pix": (None, 767897014),
    "pix_single": (None, 767897014),
    "sona": (855398078, 365088332),
}
SHUFFLES = {
    "anivia": {"attack_launch": (511772585, 0), "death:voice": (9686, 2)},
    "anivia_egg": {"death": (9686, 2)},
    "aurelionsol": {
        "active:impact": (342287895, 1), "active_strong:wave_hit": (667843370, 2),
        "continuous_attack:end": (804716813, 1), "continuous_attack:release": (438206187, 1),
        "death:voice": (479579081, 2),
    },
    "corki": {"active:start": (9126, 0), "active_big:start": (9126, 0),
              "active:hit": (9129, 0), "death": (9823, 2)},
    "kayle": {"active:cast": (822224701, 0), "deploy:voice": (719274286, 2)},
    "kayle_ranged": {"active:cast": (822224701, 0), "deploy:voice": (146257562, 2),
                     "attack_wave:launch": (471334443, 0)},
    "malzahar": {"attack_launch": (9201, 0)},
    "nocturne": {"effect_shield:start": (1085, 0), "empowered_swing": (1090, 0)},
    "pix": {"spawn:start": (603526211, 0), "attack_launch": (613590161, 0)},
    "sona": {"attack_launch": (617915092, 0), "crescendo:hit": (663176688, 0),
             "heal_aura:start": (407308802, 0)},
}

# The existing Sona WAV is six WEMs concatenated. A three-second aura never
# reaches the second. Keep three complete takes, including the original first.
# Offsets and lengths in frames at 44.1 kHz, validated against the source hash.
SONA_TAKES = (
    (326872501, 0, 585900),
    (1999352, 585900, 585900),
    (214415811, 3136350, 526050),
)


def air_audio(resolved, sources, provenance, local_audio, native_source):
    def clip(path, info, index=None):
        if index is None:
            index = len(sources)
            sources.append(path)
            provenance.append(info)
        else:
            sources[index] = path
            provenance[index] = info
        return index

    def event(unit, phase):
        return resolved[unit + "/0/0"]["events"][phase]

    # Skin0 ANM SoundEventData, already decoded with the complete Wwise gain.
    # Death has two simultaneous Play actions for Aurelion Sol, not a random pool.
    air_layers = {}
    for unit, phase, name, media, gain in (
        ("anivia", "death", "Anivia_Death3D_cast", 61081533, -9),
        ("aurelionsol", "death", "AurelionSol_Death3D_cast", 787230776, -12),
        ("aurelionsol", "death:layer", "AurelionSol_Death3D_cast", 228692433, -10),
        ("kayle", "deploy:start", "Kayle_Recall3D_winddown", 812122933, -18),
    ):
        path = f"units/{unit}/{name.removesuffix('_cast')}_{media}.flac"
        info = native_source(path, f"Play_sfx_{name}", f"WEM {media} · 原声层", gain)
        index = clip(local_audio / path, info)
        air_layers.setdefault(unit, {})[phase] = {"pool": [index], "bus": "Combat", "volume_db": 0}

    cuts = {}
    first = event("sona", "heal_aura:sustain")["pool"][0]
    path, origin = sources[first], provenance[first]
    aura = []
    for i, (wem, offset, length) in enumerate(SONA_TAKES):
        take = clip(path, {**origin, "edit": f"分出完整 WEM {wem}，起始样本 {offset}，共 {length} 个样本"},
                    first if i == 0 else None)
        cuts[take] = ClipEdit(offset, length)
        aura.append(take)

    # CAkRanSeqCntr 1053420699 overlaps its only child with itself.
    # Retain the dry intro on first play and skip it after each overlap.
    beam = event("aurelionsol", "continuous_attack:sustain")["pool"][0]
    overlap = 44100
    cuts[beam] = ClipEdit(0, 247916, overlap)
    provenance[beam]["edit"] = "按原容器 CrossFadeAmp 交叠首尾 1 秒，首次播放保留完整片头"

    # Reuse the original clip slots for layer one. The other independent
    # containers can now draw any combination, not just the diagonal mixes.
    split = {}
    for unit, phase, container, gain, ids, replace in (
        ("malzahar", "summon:start", 71092492, -18, (647101460, 382666983, 111976488), True),
        ("malzahar", "summon:layer", 157413235, -23, (584044127, 155184603, 195734212), False),
        ("malzahar", "summon:tail", 595972400, -21, (762369280,), False),
        ("voidling", "death", 937095624, -16, (294222425, 753400308, 851225672), True),
        ("voidling", "death:layer", 914763309, -18, (271035536, 750848027), False),
    ):
        slots = event(unit, phase)["pool"] if replace else [None] * len(ids)
        pool = []
        for wem, slot in zip(ids, slots, strict=True):
            name = f"units/{unit}/MalzaharVoidling_{wem}.flac"
            info = {"file": name, "wwise": f"WEM {wem} · 原版逐层独立选片"}
            if unit == "voidling":
                info["edit"] = "保留至多 1.5 秒，从 1 秒起线性淡出 0.5 秒"
            pool.append(clip(local_audio / name, info, slot))
        spec = {"bus": "Combat", "pool": pool, "volume_db": gain, "container": container}
        if unit == "malzahar":
            spec["owner"] = "result"
        if len(ids) > 1:
            spec["random_avoid"] = 1
        split.setdefault(unit, {})[phase] = spec

    for key, data in resolved.items():
        unit = key.split("/")[0]
        events = data.get("events", {})
        additions = air_layers.get("kayle" if unit == "kayle_ranged" else unit)
        if additions:
            if "death" in additions:
                events["death:voice"] = events["death"]
            events.update(additions)
        if unit in ATTACK_CONTAINERS:
            data["attack_shuffle_avoid"] = 0
            data["attack_containers"] = {
                name: [value] for name, value in zip(("attack_swing", "attack_hit"), ATTACK_CONTAINERS[unit])
                if value is not None
            }
        for phase, (container, avoid) in SHUFFLES.get("pix" if unit == "pix_single" else unit, {}).items():
            events[phase].update(container=container, shuffle_avoid=avoid)
        events.update(split.get(unit, {}))
        if unit == "anivia":
            events["attack_launch"].update(fade_in=.1)
        elif unit == "aurelionsol":
            events["continuous_attack:start"].update(initial_gain_db=-15, initial_seconds=1)
            events["continuous_attack:sustain"].update(
                loop_samples=[overlap, cuts[beam].frames], fade_in=.2, fade_in_curve="sine_recip",
                fade_out=.25, fade_out_curve="exp1",
            )
            events["active_strong:start"].update(delay=.5)
        elif unit == "corki":
            for phase in ("active:release", "active_big:release"):
                events[phase].update(owner="result")
        elif unit == "nocturne":
            data["attack_containers"]["empowered_hit"] = [1091]
            # The original full-scale stereo VO has independent left/right
            # content. Preserve its near channel instead of summing both.
            events["deploy:voice"]["stereo_balance"] = True
        elif unit == "malzahar":
            events["death"].update(random_avoid=1, container=712421541)
            events["channel:sustain"].update(fade_out=.3)
            events["channel:zone_sustain"].update(random_avoid=1, container=242601651)
        elif unit == "voidling":
            data["attack_swing_delays"] = [.04]
        elif unit == "sona":
            events["crescendo:release"].update(owner="result")
            events["heal_aura:sustain"].update(pool=aura, random_avoid=1, container=318482632, fade_out=.25)
    return cuts


def anivia_audio(variants, profiles, sources, provenance, local_audio, native_source):
    # Both buffactivate actions belong to the detached zone, starting together.
    # Reuse the former cut-up onset and sustain slots for the two complete layers.
    storm = {}
    for phase, stem, name, media, gain, slot, options in (
        ("frost_storm:zone_start", "GlacialStorm_start", "GlacialStorm_buffactivate",
         1072498615, -11, "frost_storm:start", dict(fade_out=.4, fade_out_curve="exp1")),
        ("frost_storm:zone_sustain", "GlacialStorm_wind", "GlacialStorm_buffactivate",
         654023714, -14, "frost_storm:zone_sustain", dict(fade_in=.6, fade_out=.5, fade_out_curve="exp1")),
        ("frost_storm:zone_full", "GlacialStorm_max", "GlacialStorm_max",
         150675687, -9, None, dict(delay=.4, pitch_cents=200)),
        ("revival:hatch", "Rebirth_cast", "Rebirth_cast", 930829679, -10, None, {}),
    ):
        path = f"units/anivia/{stem}_{media}.flac"
        info = native_source(path, f"Play_sfx_Anivia_{name}", f"WEM {media} · 容器", gain)
        if slot:
            index = profiles[variants["anivia/0/0"]]["events"][slot]["pool"][0]
            sources[index] = local_audio / path
            provenance[index] = info
        else:
            index = len(sources)
            sources.append(local_audio / path)
            provenance.append(info)
        storm[phase] = dict(bus="Combat", pool=[index], volume_db=0, **options)

    for index in {v for k, v in variants.items() if k.startswith("anivia/")}:
        events = profiles[index]["events"]
        events.pop("frost_storm:start")
        events.update(storm)
