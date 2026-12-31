"""Build lossless web banks from the audio definitions evaluated by the reference game."""
import argparse
from array import array
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import wave
from collections import defaultdict
from audio_provenance import add_gain_evidence, build_provenance
from air_audio import ClipEdit, air_audio, anivia_audio
from ground_audio import ground_audio, ground_playback

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT.parent / "ClashLegends"
OUT = ROOT / "web/public/media/audio"
MANIFEST = ROOT / "web/src/battle-audio-banks.json"
PROVENANCE = ROOT / "web/src/workbench-audio-sources.json"
RATE = 44100


DISC_TIMING = json.loads((ROOT / "content/sun_disc_timing.json").read_text())
DISC = DISC_TIMING["deployment"]
RULES = json.loads((ROOT / "content/battle_rules.json").read_text())
DISC_SECONDS = RULES["sun_disc"]["deploy_time"]
DISC_TEMPO = DISC["endFrame"] / DISC["fps"] / DISC_SECONDS
DISC_DEATH = DISC_TIMING["death"]
DEATH_TEMPO = DISC_DEATH["sourceSeconds"] / DISC_DEATH["modelSeconds"]
DISC_RISE = {"AzirObelisk_cast_224742912", "AzirObelisk_cast_133971770"}


def tempo_pcm(pcm, channels, tempo):
    # FFmpeg skips samples above 2x. Split fast actions into overlapping
    # stages to keep pitch, transients and the complete reverb tail.
    stages = max(1, math.ceil(math.log2(tempo)))
    filters = ",".join([f"atempo={tempo ** (1 / stages)}"] * stages)
    return subprocess.check_output([
        "ffmpeg", "-v", "error", "-f", "s16le", "-ar", str(RATE), "-ac", str(channels),
        "-i", "pipe:0", "-af", filters, "-f", "s16le", "-"
    ], input=pcm)


def obelisk_pcm(pcm, rise):
    # The source FLACs preserve the Wwise delay as leading silence. Map it
    # exactly, outside the time stretcher, so transient alignment is stable.
    delay = round(RATE * DISC["riseDelayMs"] / 1000) if rise else 0
    if pcm[:2 * delay] != bytes(2 * delay):
        raise ValueError("Unexpected audio before the obelisk rise action")
    body = tempo_pcm(pcm[2 * delay:], 1, DISC_TEMPO)
    return bytes(2 * round(delay / DISC_TEMPO)) + body


def disc_death_pcm(pcm):
    compressed = tempo_pcm(pcm, 1, DEATH_TEMPO)
    keep = round(RATE * DISC_DEATH["audioSeconds"])
    if len(compressed) <= 2 * keep:
        return compressed
    # Use the project's linear amplitude envelope. Both endpoints are exact.
    samples = array("h", compressed[:2 * keep])
    if sys.byteorder != "little":
        samples.byteswap()
    start = keep - round(RATE * DISC_DEATH["fadeSeconds"])
    for i in range(start, keep):
        samples[i] = round(samples[i] * (keep - 1 - i) / (keep - 1 - start))
    if sys.byteorder != "little":
        samples.byteswap()
    return samples.tobytes()


# The missile and slide stops are deterministic relative to their launches.
# Bake only the envelope so a seek resumes inside the original tail.
def arrival_pcm(pcm, stem):
    t = json.loads((ROOT / "content/pantheon_arrival.json").read_text())
    spear = stem == "PantheonRMissile3_1013463044"
    if spear:
        delay = t["spearFlightSeconds"]
        seconds = t["spearFadeSeconds"]
    elif stem == "PantheonRMissile_67580815":
        delay = t["diveRange"] / t["diveSpeed"] + 0.5
        seconds = 1.0
    else:
        delay, seconds = t["sweepReleaseSeconds"], t["slideFadeSeconds"]
    start, fade = round(RATE * delay), round(RATE * seconds)
    samples = array("h", pcm[:2 * (start + fade)])
    if len(samples) <= start or fade <= 1:
        raise ValueError(f"Invalid arrival time or source length: {stem}")
    if sys.byteorder != "little":
        samples.byteswap()
    for i in range(len(samples) - start):
        u = i / (fade - 1)
        samples[start + i] = round(samples[start + i] * (1 - ((u + 1) * u / 2 if spear else u)))
    if sys.byteorder != "little":
        samples.byteswap()
    return samples.tobytes()


def read_pcm(path):
    try:
        with wave.open(str(path)) as audio:
            if (audio.getframerate(), audio.getsampwidth()) == (RATE, 2):
                return audio.getnchannels(), audio.readframes(audio.getnframes())
    except wave.Error:
        pass
    channels = int(subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
        "stream=channels", "-of", "csv=p=0", str(path)
    ]))
    pcm = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path), "-ar", str(RATE), "-f", "s16le", "-"
    ])
    if path.stem in {"PantheonRMissile3_1013463044", "PantheonRMissile_67580815", "PantheonR_buffactivate_685244675"}:
        if channels != 1:
            raise ValueError(f"Expected mono Pantheon arrival layer: {path}")
        pcm = arrival_pcm(pcm, path.stem)
    if path.parent.name == "sun_disc" and path.stem.startswith(("AzirObelisk_cast_", "AzirObelisk_end_")):
        if channels != 1:
            raise ValueError(f"Expected mono obelisk source: {path}")
        if path.stem.startswith("AzirObelisk_end_"):
            pcm = disc_death_pcm(pcm)
        else:
            pcm = obelisk_pcm(pcm, path.stem in DISC_RISE)
    return channels, pcm


def reksai_audio(kind, data):
    # Keep the Wwise container identity across forms. Basic and Q hits use
    # identical samples but have independent histories. Cap avoidance at N-1.
    events = data["events"]
    events["death"].update(delay=0.4)
    events["death:voice"].update(delay=0.5, shuffle_avoid=1, container=486951186)
    data["attack_shuffle_avoid"] = 2
    swings = [403552160, 900760662, 358459874]
    if kind == "enraged_reksai":
        data["attack_containers"] = {"attack_swing": swings[:2], "attack_hit": [931153303]}
        return
    data["attack_containers"] = {"attack_swing": [745980992], "attack_hit": [1002948472]}
    if kind == "nest_reksai":
        events.pop("deploy:start", None)
        return
    events["deploy:start"].update(shuffle_avoid=0, container=579076244)
    if kind == "reksai":
        data["attack_containers"].update(empowered_swing=swings, empowered_hit=[931153303])
        events["deploy:hit"].update(shuffle_avoid=0, container=1066956571)
        events["active:cast"].update(random_avoid=2, container=648643755)
        events["empowered_buff:start"].update(shuffle_avoid=2, container=690319908)
        events["pre_deploy:sustain"].update(fade_out=1.0, fade_out_curve="sine_recip")


def event_index(variants, profiles):
    # The host schedules native phase boundaries; only the browser needs PCM pools.
    groups = {}
    for key, index in variants.items():
        card, form, team = key.split("/")
        groups.setdefault(card, {}).setdefault(form, {})[team] = index
    events = [{key: spec.get("action_time") for key, spec in p.get("events", {}).items()}
              for p in profiles]
    return {"variants": groups, "profiles": events}


def world_ender_clips(variants, profiles):
    ids = set()
    for form, event in ((0, "revert:start"), (1, "transform_active:start"), (1, "form:refresh")):
        ids.update(profiles[variants[f"aatrox/{form}/0"]]["events"][event]["pool"])
    return ids


def skill_banks(variants, profiles, clips):
    cannon = profiles[variants["siege_minion/0/0"]]["events"]
    skills = {
        "aatrox.world-ender": world_ender_clips(variants, profiles),
        "siege_minion.hand-of-baron": {
            i for name, event in cannon.items() if name.startswith("baron:") for i in event["pool"]
        },
    }
    result = {}
    for skill, ids in skills.items():
        banks = {clips[i][0] for i in ids}
        if any(bank in banks and i not in ids for i, (bank, _, _) in enumerate(clips)):
            raise ValueError(f"Shared audio in a skill-only bank: {skill}")
        result.update({str(bank): skill for bank in sorted(banks)})
    return result


def separate_turret_entrance(variants, profiles, sources, provenance):
    # Repair and wake use the same three WEMs at normal speed.
    copies = {}
    for name, index in variants.items():
        if not name.startswith("evolution_turret/"):
            continue
        spec = profiles[index]["events"]["deploy:start"]
        if "source_pool" in spec:
            continue
        spec["source_pool"] = spec["pool"]
        for clip in spec["source_pool"]:
            if clip not in copies:
                copies[clip] = len(sources)
                sources.append(sources[clip])
                provenance.append(provenance[clip].copy())
        spec["pool"] = [copies[i] for i in spec["source_pool"]]


def deployment_tempos(variants, profiles, sources, provenance):
    # Only complete one-shots with a linked SFX. Sun Disc handles its own
    # leading silence above. Dialogue, ambient loops and skill sounds stay native.
    timing = json.loads((ROOT / "content/deployment_frames.json").read_text())
    tempos = {}
    for name, index in variants.items():
        kind = name.split("/")[0]
        body = "void_spawn" if kind == "void_spawn_single" else kind
        approved = timing["approved"].get(body)
        if not approved and body not in timing["endFrame"]:
            continue
        seconds = RULES[kind].get("deploy_time", 1)
        frames = approved["endFrame"] if approved else timing["endFrame"][body]
        rate = frames / timing["fps"] / seconds
        if approved:
            # Approval covers this full clip and deployment window only.
            if seconds != approved["seconds"] or rate < 2:
                raise ValueError(f"Review changed deployment for {kind}: {rate}")
            if approved["audio"] in ("voiceOnly", "preTimed"):
                continue
            if approved["audio"] != "fit":
                raise ValueError(f"Unknown deployment audio for {kind}")
        elif not 1 < rate < 2:
            raise ValueError(f"Review deployment tempo for {kind}: {rate}")
        events = profiles[index]["events"]
        phases = ["deploy:start"]
        if body == "void_spawn":
            phases.append("deploy:land")
        if body == "rift_herald":
            # Spawn f10 and f30. The second action of spawn_vox adds
            # 2000 ms on the original clock, inside the same tempo change.
            phases.extend(("deploy:roar", "deploy:echo"))
            for phase, frame in zip(phases, (10, 30, 30 + timing["fps"] * 2), strict=True):
                events[phase]["delay"] = seconds * frame / frames
        for phase in phases:
            spec = events[phase]
            if spec["bus"] != "Combat":
                raise ValueError(f"Review deployment sound for {kind}: {phase}")
            if kind == "daisy":
                # IvernMinion Spawn starts DaisySpawn_cast on frame 1.
                spec["delay"] = seconds / frames
            for clip in spec["pool"]:
                if tempos.setdefault(clip, rate) != rate:
                    raise ValueError(f"Conflicting deployment tempos: {sources[clip]}")
                provenance[clip]["edit"] = f"部署动作同步，保留音高，{rate:.4f} 倍速，保留完整尾音"
    for profile in profiles:
        for phase, spec in profile.get("events", {}).items():
            if phase not in ("deploy:start", "deploy:land", "deploy:roar", "deploy:echo") and tempos.keys() & set(spec["pool"]):
                raise ValueError(f"Deployment edit reused by {phase}")
    return tempos


def deployment_slices(variants, profiles, sources, provenance, cuts, tempos, sounds):
    # The original sounds start at frame zero. Intersect with the selected
    # pose before changing speed. Samira's WEM ends before the pose does.
    timing = json.loads((ROOT / "content/deployment_frames.json").read_text())
    for kind, clip_name, event, stem, wem in sounds:
        region = timing["cuts"][kind]
        first, last = region["startFrame"], region["endFrame"]
        rate = (last - first) / timing["fps"] / RULES[kind].get("deploy_time", 1)
        file = f"units/{kind.split('_')[0]}/{stem}_{wem}.flac"
        path = ROOT / "content/audio" / file
        channels, pcm = read_pcm(path)
        # Idle1_In_Assassin posts at F0. Its Play action 913697658
        # starts the raw WEM 200 ms later. Keep the delay on the original clock.
        delay = round(.2 * RATE) if kind == "kayn_assassin" else 0
        start = round(first * RATE / timing["fps"]) - delay
        end = min(len(pcm) // (2 * channels), round(last * RATE / timing["fps"]) - delay)
        if region["clip"] != clip_name or start < 0 or start >= end or rate < 1:
            raise ValueError(f"Review deployment sound for {kind}")
        source = {"file": file, "wwise": f"Play_sfx_{event} · WEM {wem} · 动作声 · 原片完整事件增益"}
        source["edit"] = (
            f"部署原片 f{first}–f{last}，取样本 {start}–{end}，保留音高，{rate:.4f} 倍速，截口淡化 5 毫秒"
        )
        clip = len(sources)
        sources.append(path)
        provenance.append(source)
        cuts[clip] = ClipEdit(start, end - start)
        tempos[clip] = rate
        # TXTP already includes the shared bus. Keep dialogue independent.
        for index in {idx for name, idx in variants.items() if name.split("/")[0] == kind}:
            events = profiles[index]["events"]
            if "deploy:start" in events:
                raise ValueError(f"Duplicate deployment sound for {kind}")
            events["deploy:start"] = {"bus": "Combat", "pool": [clip], "volume_db": 0}


def interruptible_audio(variants, profiles, sources, provenance):
    # Keep the entire sound. Only the live action can tell when to fade it.
    # The original Sett slot held an irreversible, one-second intro edit.
    for kind, event, stem, wem, frame in (
        ("sett", "Sett_Respawn3D_buffactivate", "Sett_Respawn3D", 564986862, 0),
        ("kayn_slayer", "Kayn_Idle1_buffactivate_Slayer", "Kayn_Idle1_Slayer", 657221798, 0),
        ("yorick", "Yorick_Base_idle", "Yorick_Base_idle", 680359513, 131),
    ):
        folder = kind.split("_")[0]
        file = f"units/{folder}/{stem}_{wem}.flac"
        source = ROOT / "content/audio" / file
        info = {"file": file, "wwise": f"Play_sfx_{event} · WEM {wem} · f{frame} · 原片完整事件增益"}
        clip = len(sources)
        if kind == "sett":
            clip, = profiles[variants["sett/0/0"]]["events"]["deploy:start"]["pool"]
            sources[clip], provenance[clip] = source, info
        else:
            sources.append(source)
            provenance.append(info)
        spec = {"bus": "Combat", "pool": [clip], "volume_db": 0}
        if frame:
            spec["delay"] = frame / 30
        for index in {idx for name, idx in variants.items() if name.split("/")[0] == kind}:
            profiles[index]["events"]["deploy:start"] = spec


def clip_pcm(path, cut, tempo):
    channels, pcm = read_pcm(path)
    if cut is not None:
        start, count, overlap = cut
        stride = 2 * channels
        if start < 0 or count <= 0 or (start + count) * stride > len(pcm):
            raise ValueError(f"Invalid source clip: {path} {cut}")
        truncated = (start + count) * stride < len(pcm)
        pcm = pcm[start * stride:(start + count) * stride]
        if tempo:
            # De-click only the newly exposed edges, after time stretching.
            frames = round(count / tempo)
            if tempo != 1:
                pcm = tempo_pcm(pcm, channels, tempo)[:frames * stride]
            samples = array("h", pcm)
            if sys.byteorder != "little":
                samples.byteswap()
            fade = min(round(.005 * RATE), len(pcm) // stride // 2)
            for i in range(fade * channels):
                factor = (i // channels) / fade
                if start:
                    samples[i] = round(samples[i] * factor)
                if truncated:
                    samples[-1-i] = round(samples[-1-i] * factor)
            if sys.byteorder != "little":
                samples.byteswap()
            return channels, samples.tobytes()
        if overlap:
            if not 0 < 2 * overlap <= count:
                raise ValueError(f"Invalid loop crossfade: {path} {cut}")
            samples = array("h", pcm)
            if sys.byteorder != "little":
                samples.byteswap()
            for i in range(overlap * channels):
                tail = (count - overlap) * channels + i
                t = (i // channels) / overlap
                samples[tail] = round(samples[tail] * (1 - t) + samples[i] * t)
            if sys.byteorder != "little":
                samples.byteswap()
            pcm = samples.tobytes()
    return channels, tempo_pcm(pcm, channels, tempo) if tempo else pcm


def verify_banks(manifest, sources, cuts, tempos):
    if len(manifest["clips"]) != len(sources):
        raise ValueError("Clip count differs from the reference project")
    groups = defaultdict(list)
    for index, source in enumerate(sources):
        bank, offset, length = manifest["clips"][index]
        groups[bank].append((index, source, offset, length))
    if set(groups) != set(range(len(manifest["files"]))):
        raise ValueError("Bank references disagree with the manifest")
    for bank, entries in groups.items():
        file = OUT / manifest["files"][bank]
        data = file.read_bytes()
        if not file.stem.endswith(hashlib.sha256(data).hexdigest()[:12]):
            raise ValueError(f"Bank hash mismatch: {file}")
        # The lower 36 bits of this FLAC STREAMINFO field give the frame count.
        frames = int.from_bytes(data[21:26], "big") & ((1 << 36) - 1)
        if frames < max(offset + length for _, _, offset, length in entries):
            raise ValueError(f"Incomplete FLAC sample count: {file}")
        pcm = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(file), "-f", "s16le", "-"])
        for index, source, offset, length in entries:
            channels, expected = clip_pcm(source, cuts.get(index), tempos.get(index))
            stride = 2 * channels
            if expected != pcm[offset*stride:(offset+length)*stride]:
                raise ValueError(f"PCM mismatch: {source}")
    print(f"Verified {len(sources)} source clips in {len(groups)} FLAC banks")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="compare the existing project data and packed PCM without rewriting them")
    args=parser.parse_args()
    godot = os.getenv("GODOT") or shutil.which("godot") or "/Applications/Godot.app/Contents/MacOS/Godot"
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "profiles.json"
        subprocess.run([godot, "--headless", "--path", str(SOURCE), "--log-file",
                        str(Path(tmp) / "export.log"), "--script", str(ROOT / "tools/export_battle_audio.gd"),
                        "--", str(output)], check=True)
        export = json.loads(output.read_text())
        legacy = export["profiles"]
    old = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {}
    old_files = set(old["files"] if "files" in old else (b["file"] for b in old.values()))
    paths = {}
    def resolve(value):
        if isinstance(value, str) and value.startswith("res://"):
            return paths.setdefault(value, len(paths))
        if isinstance(value, list):
            return [resolve(item) for item in value]
        if isinstance(value, dict):
            return {resolve(key): resolve(item) for key, item in value.items()}
        return value

    # Lux's three longitudinal anchors share one stereo position. Keep the
    # complete cast only, before allocating clip IDs and packing the bank.
    for name, profile in legacy.items():
        if name.split("/")[0] == "final_spark":
            profile["events"] = {"spell:cast": profile["events"]["spell:cast"]}
    resolved = {name: resolve(profile) for name, profile in sorted(legacy.items())}
    provenance = build_provenance(SOURCE, paths)
    sources = [SOURCE / uri.removeprefix("res://") for uri in paths]
    # Append V1's Skin0 death event after the imported clips to preserve their IDs.
    local_audio = ROOT / "content/audio"
    # The selected Jinx, Bard, Leona, Aurelion Sol and Redemption events receive -4 dB from init.bnk.
    native_bus_db = -4

    def native_source(path, event, node, gain):
        return {"file": str(path), "wwise": (
            f"{event} · {node} {gain} dB · 共享总线 {native_bus_db} dB"
        )}

    death_file = "units/jinx/Jinx_Death3D_cast_809865623.flac"
    death_clip = len(sources)
    sources.append(local_audio / death_file)
    provenance.append(native_source(death_file, "Play_sfx_Jinx_Death3D_cast", "声音层", -12))
    shield_events = {}
    for phase, filename in [
        ("sustain", "VolibearEShield_OnBuffActivate_339842560.flac"),
        ("end", "VolibearEShield_OnBuffDeactivate_844167127.flac"),
    ]:
        path = Path("spells/medium_lightning") / filename
        event = {"pool": [len(sources)], "bus": "Combat", "volume_db": 0.0, "owner": "target"}
        if phase == "sustain":
            # Stop_E_O targets the activate container with a 200 ms delay and no transition.
            event["stop_delay"] = 0.2
        shield_events["lightning_shield:" + phase] = event
        sources.append(local_audio / path)
        provenance.append({"file": path.as_posix()})
    # BardR_statisfull_hit layers a stereo onset with a random mono swell.
    # Keep the WEMs separate so each target's swell can meet its actual release.
    stasis_clips = []
    for media in (542368823, 15148679, 396053792):
        path = Path("spells/stasis") / f"BardR_statisfull_hit_{media}.flac"
        stasis_clips.append(len(sources))
        sources.append(local_audio / path)
        provenance.append(native_source(path, "Play_sfx_Bard_BardR_statisfull_hit", "声音层",
                                        -11 if media == 542368823 else -9))
    # Reuse the old Summoner Heal clip slots so other cards retain their replay IDs.
    old_heal = resolved["heal/0/0"]["events"]["spell:cast"]["pool"]
    heal_events = {}
    for phase, media, index, container_db in (
        ("warning", "cast_63915315", old_heal[0], -5),
        ("descent", "descent_549324909", old_heal[1], -5),
        ("impact", "impact_717090744", old_heal[2], 0),
    ):
        path = Path("spells/heal") / f"Redemption_{media}.flac"
        sources[index] = local_audio / path
        provenance[index] = native_source(path, "Play_sfx_ItemRedemption_cast", "容器", container_db)
        event = {"pool": [index], "bus": "Combat", "volume_db": container_db + native_bus_db}
        if phase != "impact":
            event["natural_tail"] = True
        heal_events["spell:" + phase] = event
    hits = []
    for media in (1026123370, 195208605, 325892621):
        path = Path("spells/heal") / f"Redemption_hit_{media}.flac"
        hits.append(len(sources))
        sources.append(local_audio / path)
        provenance.append(native_source(path, "Play_sfx_ItemRedemptionAlly_hit", "容器", -5))
    heal_events["spell:hit"] = {
        "pool": hits, "bus": "Combat", "volume_db": -5 + native_bus_db, "pitch_range_cents": 50,
    }
    activation_clip = len(sources)
    activation_file = "units/inhibitor/activation_883199149.flac"
    sources.append(local_audio / activation_file)
    provenance.append({"file": activation_file, "wwise": "Play_sfx_Env_sruap_chaos_inhibitor_activation_cast · 原声层 -17 dB"})
    baron_cannon = {}
    for phase, callback, gain, media_ids in (
        ("cast", "OnCast", -41, (708352330, 720926161)),
        ("release", "OnMissileCast", -33, (943813193, 607678778)),
        ("hit", "OnHit", -31, (746677523, 368453159, 768630950)),
    ):
        pool = []
        for media in media_ids:
            path = f"units/siege_minion/baron/{phase}_{media}.flac"
            pool.append(len(sources))
            sources.append(local_audio / path)
            provenance.append({"file": path, "wwise": f"Play_sfx_S5_BaronMinionSiegeAttack_{callback}"})
        baron_cannon["baron:" + phase] = {
            "pool": pool, "bus": "Combat", "volume_db": gain,
            "owner": "unit" if phase == "cast" else "projectile",
        }
    # Both warning variants carry the same soundOnCreateDefault.
    solar_warning = len(sources)
    path = Path("spells/solar_flare/LeonaSolarFlare_buffactivate_909451855.flac")
    sources.append(local_audio / path)
    provenance.append(native_source(path, "Play_sfx_Leona_LeonaSolarFlare_buffactivate", "声音层", -5))
    suction_clip = len(sources)
    path = Path("units/stellar_convergence/AurelionSolEDebuff_hit_loop_309403831.flac")
    sources.append(local_audio / path)
    provenance.append(native_source(path, "Play_sfx_AurelionSol_AurelionSolEDebuff_hit_loop", "容器", -17))

    # Replace the two legacy 1.65s excerpts in place so other clip IDs stay stable.
    wave = next(p["events"]["spell:launch"]["pool"] for name, p in resolved.items()
                if name.split("/")[0] == "tidal_wave")
    for i, wem in zip(wave, (38207683, 105304883), strict=True):
        path = Path("spells/tidal_wave") / f"NamiR_missilelaunch_{wem}.flac"
        sources[i] = local_audio / path
        provenance[i] = native_source(path, "Play_sfx_Nami_NamiR_missilelaunch", "容器", -10)

    # Hwei WW has two Play actions with independent stops. Reuse the premix
    # slot for the looping bed and append the three one-shot variants.
    bed, = resolved["pool_of_reflection/0/0"]["events"]["spell:zone_sustain"]["pool"]
    onset = []
    for media in (82312596, 1069930793, 959023424, 484442950):
        path = Path("units/pool_of_reflection") / f"HweiWW_AoE_buffactivate_{media}.flac"
        loop = media == 82312596
        source = native_source(path, "Play_sfx_Hwei_HweiWW_AoE_buffactivate",
                               "循环层" if loop else "起音层", -15 if loop else -6)
        if loop:
            sources[bed] = local_audio / path
            provenance[bed] = source
        else:
            onset.append(len(sources))
            sources.append(local_audio / path)
            provenance.append(source)

    # Keep the old clip indices occupied by their original phases. Azir's two
    # independent Play actions have different gains and a 3500 ms onset gap.
    disc = resolved["sun_disc/0/0"]["events"]

    def disc_clip(name, event, index=None):
        path = Path("units/sun_disc") / f"{name}.flac"
        source = {"file": str(path), "wwise": f"Play_sfx_{event}"}
        if index is None:
            index = len(sources)
            sources.append(local_audio / path)
            provenance.append(source)
        else:
            sources[index] = local_audio / path
            provenance[index] = source
        return index

    disc_clip("3190Active_87343910", "3190Active_OnCast", disc["shield:cast"]["pool"][0])
    # Random with one exclusion and two choices alternates AB or BA indefinitely.
    solar_beds = [disc_clip(f"3190Shield_{order}", "3190Shield_OnBuffActivate")
                  for order in ("986578957_420581881", "420581881_986578957")]
    obelisk = [disc_clip(f"AzirObelisk_cast_{wem}", "Azir_AzirObeliskSound_OnBuffCast",
                         disc["deploy:start"]["pool"][0] if i == 0 else None)
               for i, wem in enumerate((500711240, 1014960885, 224742912, 133971770))]
    for i in obelisk:
        edit = f"建立动作同步，保留音高，{DISC_TEMPO:.4f} 倍速，保留完整尾音"
        if sources[i].stem in DISC_RISE:
            edit += f"，第二层原延迟 {DISC['riseDelayMs']} ms 映射至 {DISC['riseDelayMs'] / DISC_TEMPO:.1f} ms"
        provenance[i]["edit"] = edit
    for i, wem in zip(disc["death"]["pool"], (1023804576, 527385256), strict=True):
        disc_clip(f"AzirObelisk_end_{wem}", "Azir_AzirObeliskSound_OnBuffDeactivate", i)
        provenance[i]["edit"] = (
            f"随死亡动作保调加速 {DEATH_TEMPO:g} 倍，取前 {DISC_DEATH['audioSeconds']:g} 秒，"
            f"末尾 {DISC_DEATH['fadeSeconds']:g} 秒按振幅线性淡出"
        )

    solar_end = disc_clip("3190Shield_end_368697889", "3190Shield_OnBuffDeactivate")
    # Skin0 uses the same three WEMs for both bursts. The shared bus gain
    # is baked before quantization, and RQ's fixed pitch before bank packing.
    mirror = {}
    for phase, node, db, avoid, media in (
        ("mark", "QMark", -16, 1, (127197078, 337466154, 727287106)),
        ("mark_enhanced", "RQMark", -13, 1, (46713655, 668310499)),
        ("burst", "QDetonate", -8.5, 2, (384716067, 487575468, 1009323411)),
        ("burst_enhanced", "RQDetonate", -7.5, 2, (1009323411, 384716067, 487575468)),
    ):
        pool = []
        for wem in media:
            path = Path("spells/mirror") / f"{node}_{wem}.flac"
            pool.append(len(sources))
            sources.append(local_audio / path)
            origin = native_source(path, f"Play_sfx_Leblanc_Leblanc{node}_buffactivate", "容器", db)
            origin["edit"] = "共享总线 -4 dB 已计入文件" + ("，升调 200 音分" if node == "RQDetonate" else "")
            provenance.append(origin)
        mirror["mirror:" + phase] = {"pool": pool, "volume_db": db, "bus": "Combat", "random_avoid": avoid}
    # Reuse the legacy mix slot for the dive to keep unrelated clip IDs stable.
    arrival = resolved["pantheon/0/0"]["events"]["pre_deploy:start"]["pool"][0]
    arrival_events = {}
    for phase, name, media, stop in (
        ("arrival:dive", "PantheonRMissile_OnMissileLaunch", 67580815, "撞地后延迟 500 毫秒，Stop 593940657 线性淡出 1 秒"),
        ("arrival_spear:flight", "PantheonRMissile3_OnMissileLaunch", 1013463044, "插地时 Stop 3846421031 用 Exp1 淡出 500 毫秒"),
        ("arrival_spear:impact", "PantheonR_land_vfx", 931137241, ""),
        ("arrival:slide", "PantheonR_buffactivate_vfx", 685244675, "余震事件 Stop 138631268 线性淡出 300 毫秒"),
        ("arrival:impact", "PantheonR_impact_vfx", 427591306, ""),
        ("arrival:shock", "PantheonR_shockwave_vfx", 962091735, ""),
        ("arrival:indicator", "PantheonR_indicator_vfx", 38915562, ""),
    ):
        stem = name.removesuffix("_OnMissileLaunch").removesuffix("_vfx")
        path = f"units/pantheon/{stem}_{media}.flac"
        index = arrival if phase == "arrival:dive" else len(sources)
        arrival_events[phase] = {"pool": [index], "bus": "Combat", "volume_db": 0, "natural_tail": True}
        origin = {"file": path, "wwise": f"Play_sfx_Pantheon_{name} · WEM {media}"}
        if stop:
            origin["edit"] = stop
        if index == arrival:
            sources[index], provenance[index] = local_audio / path, origin
        else:
            sources.append(local_audio / path)
            provenance.append(origin)

    engine = len(sources)
    path = "units/evolution_turret/HeimerdingerEngineAudio_567747790.flac"
    sources.append(local_audio / path)
    provenance.append(native_source(path, "Play_sfx_HeimerTYellow_HeimerdingerEngineAudio_OnBuffActivate", "声音层", -25))

    golden = {}
    for phase, command, media in [("sustain", "Play", 443847257), ("end", "Stop", 751734805)]:
        path = f"units/demacian_standard/JarvanIVGoldenAegis_{media}.flac"
        golden[phase] = len(sources)
        sources.append(local_audio / path)
        event = f"{command}_sfx_JarvanIV_JarvanIVGoldenAegis_OnBuffActivate"
        provenance.append(native_source(path, event, f"WEM {media} · 容器", -20))

    standard_loop = len(sources)
    path = "units/demacian_standard/JarvanIVDemacianStandard_253084284.flac"
    sources.append(local_audio / path)
    provenance.append(native_source(path, "Play_sfx_JarvanIV_JarvanIVDemacianStandard_buffactivate",
                                    "WEM 253084284 · 声音层", -26))

    cuts = air_audio(resolved, sources, provenance, local_audio, native_source)
    # The live rig uses the first Spawn clip only. Root carries the common
    # spit at frame 0 and its separate landing marker at frame 23 of 34.
    void_land = len(sources)
    land_path = "units/void_spawn/VoidSpawn_spawn1_land_746464675.flac"
    sources.append(local_audio / land_path)
    provenance.append({"file": land_path, "wwise": (
        "Play_sfx_S5_VoidSpawn_spawn1_land · WEM 746464675 · 容器 -25 dB · 总线合计 -11 dB"
    )})
    cast = resolved["void_spawn/0/0"]["events"]["deploy:start"]["pool"][0]
    provenance[cast]["wwise"] = "Play_sfx_S5_VoidSpawn_spawn_cast · WEM 241170627 · 出生起始"
    variants, profiles, unique = {}, [], {}
    for name, data in resolved.items():
        if name.split("/")[0] in ("void_spawn", "void_spawn_single"):
            events = data["events"]
            events["deploy:start"].pop("action_time", None)
            events["deploy:start"].update(pitch_cents=200, pitch_range_cents=300)
            deploy_seconds = RULES[name.split("/")[0]]["deploy_time"]
            events["deploy:land"] = {
                "action_time": deploy_seconds * 23 / 34, "pool": [void_land],
                "bus": "Combat", "volume_db": -36, "pitch_cents": 100, "pitch_range_cents": 100,
            }
            # The jumper dies on takeoff. Both voices belong to the detached
            # jump and survive the unit's same-step cancellation.
            for phase in ("sacrifice:start", "sacrifice:impact"):
                data["events"][phase]["owner"] = "result"
        if name.split("/")[0] == "mirror":
            data["events"] = mirror
        if name.split("/")[0] == "pantheon":
            events = data["events"]
            events.pop("pre_deploy:start", None)
            events.update(arrival_events)
            data["attack_shuffle_avoid"] = 0
            for phase in ("spear_tap:start", "spear_tap_empowered:start", "spear_tap:hit"):
                events[phase]["shuffle_avoid"] = 0
            # Q_Tap_Hit_Empowered declares QMissile_hit_empowered_vfx. The
            # three existing clips are the same WEMs in another order at -11 dB.
            hit = events["spear_tap_empowered:hit"]
            first, second, third = hit["pool"]
            hit.update(pool=[third, first, second], volume_db=-1, random_avoid=1)
            for clip, wem in zip(hit["pool"], (28829235, 1035332353, 524410692), strict=True):
                provenance[clip]["wwise"] = (
                    f"Play_sfx_Pantheon_PantheonQMissile_hit_empowered_vfx · WEM {wem}"
                )
        if name.split("/")[0] == "demacian_standard":
            events = data["events"]
            for phase, container in (("deploy:start", 674080604), ("deploy:release", 261285378),
                                     ("shield:cast", 119186431)):
                events[phase].update(shuffle_avoid=0, container=container)
            # Stop_OnBuffActivate plays its own one-shot while stopping the loop.
            events["golden_aegis:sustain"] = {
                "pool": [golden["sustain"]], "bus": "Combat", "volume_db": -20 + native_bus_db,
                "container": 480550035, "loop_samples": [0, 296162],
                "fade_out": 0.5, "fade_out_curve": "log3",
            }
            events["golden_aegis:end"] = {
                "pool": [golden["end"]], "bus": "Combat", "volume_db": -20 + native_bus_db,
                "container": 848283297,
            }
            # E Play and Stop both target sound 218137414. Stop has no release clip.
            events["haste_aura:sustain"] = {
                "pool": [standard_loop], "bus": "Combat", "volume_db": -26 + native_bus_db,
                "loop_samples": [0, 158244], "fade_in": 0.25, "fade_out": 0.25,
            }
        if name.split("/")[0] == "jack_in_the_box":
            # BuffActivate shares one global shuffle between reveal and fright.
            data["attack_shuffle_avoid"] = 0
            data["attack_containers"] = {"attack_hit": [127]}
            data["attack_launch_until_impact"] = True
            events = data["events"]
            for stage, container in (("deploy:start", 9176), ("stealth:exit", 9174),
                                     ("active:impact", 9174), ("attack_launch", 126), ("death", 9175)):
                events[stage].update(shuffle_avoid=0, container=container)
            events["attack_launch"].update(fade_out=0.1)  # Stop 64288556, linear
        if name.split("/")[0] in ("reksai", "nest_reksai", "enraged_reksai"):
            reksai_audio(name.split("/")[0], data)
        if name.split("/")[0] == "evolution_turret":
            events = data["events"]
            # Both attacks use the same WEMs but six different shuffle containers.
            data["attack_shuffle_avoid"] = 0
            data["attack_containers"] = {
                "attack_swing": [4018, 505325266],
                "attack_launch": [4019, 950607283],
                "attack_hit": [4020, 487443988],
            }
            data["attack_swing_delays"] = [0.1, 0]  # Play 200846064 only
            for stage in ("deploy:start", "active:cast"):
                events[stage].update(random_avoid=1, container=491348721)
            events["death"].update(random_avoid=1, delay=0.06)
            # Shutdown Off uses the same 5681745/266734436/14511344 as QSpawn
            # at -15 instead of -9 dB. Keep the shared files and separate selectors.
            events["fold:sustain"] = events.pop("dormant:enter")
            events["fold:sustain"].update(random_avoid=1, natural_tail=True, container=339343730)
            events["wake:sustain"] = events.pop("dormant:exit")
            events["wake:sustain"].update(random_avoid=1, natural_tail=True, container=1012314737)
            events["engine:sustain"] = {
                "pool": [engine], "volume_db": 0, "fade_in": 0.25, "fade_out": 0.25,
                "loop_samples": [0, 529200],
            }
        if name.split("/")[0] == "apex_turret":
            events = data["events"]
            # HeimerTBlue BasicAttack containers 2939–2941 each shuffle separately.
            data["attack_shuffle_avoid"] = 0
            events["attack_launch"]["shuffle_avoid"] = 0
            events["deploy:start"]["random_avoid"] = 1
            events["death"].update(random_avoid=1, delay=0.06)
            # Wwise Play/Stop on engine 480407793 and Stop on missile 501682371.
            events["idle:sustain"].update(fade_in=0.25, fade_out=0.25)
            events["laser:release"].update(fade_out=0.5, fade_out_curve="exp1")
        if name.split("/")[0] == "sun_disc":
            events = data["events"]
            # env_global_buildings_sfx: 1944436656 stops container 8422 over 400 ms.
            events["attack_launch"].update(shuffle_avoid=0, fade_out=0.4)
            data["attack_shuffle_avoid"] = 0
            events["shield:cast"]["volume_db"] = -11
            events["solar_aegis:end"] = {"pool": [solar_end], "bus": "Combat", "volume_db": -22}
            events["solar_aegis:sustain"] = {
                "pool": solar_beds, "bus": "Combat", "volume_db": -24,
                "fade_in": 0.075, "fade_out": 0.5, "fade_out_curve": "exp1",
            }
            events["deploy:start"].update(pool=obelisk[:2], volume_db=-11.5, shuffle_avoid=0)
            events["deploy:rise"] = {"pool": obelisk[2:], "bus": "Combat", "volume_db": -12,
                                     "shuffle_avoid": 0, "owner": "unit"}
            events["death"].update(volume_db=-17, shuffle_avoid=0)
            data["attack_launch_until_impact"] = True
        if name.split("/")[0] == "severing_bolt":
            for phase in ("spell:launch", "spell:warning", "spell:impact"):
                data["events"][phase]["random_avoid"] = 2
        if name.split("/")[0] == "pool_of_reflection":
            events = data["events"]
            events["spell:cast"].update(pitch_cents=-180, random_avoid=2)
            events["spell:zone_start"] = {
                "pool": onset, "bus": "Combat", "volume_db": -6 + native_bus_db,
                "random_avoid": 2, "fade_out": 0.5, "fade_out_curve": "exp1",
            }
            # Seek 950622025 covers 0–100% of the source. Loop points are WEM samples.
            events["spell:zone_sustain"].update(volume_db=-15 + native_bus_db,
                loop_samples=[24986, 225451], random_seek=True, fade_out=0.75, fade_out_curve="exp1")
            events["spell:zone_end"]["random_avoid"] = 2
            events["pool_shield:sustain"].update(random_avoid=1, fade_out=0.75, fade_out_curve="exp1")
            # WW shield release HPF 12, Mac 16.24.8451217 at 0x101c9ad50.
            events["spell:shield_end"].update(random_avoid=1, pitch_cents=350, highpass_hz=47.299)
        if name.split("/")[0] == "event_horizon":
            events = data["events"]
            events["spell:cast"].update(pitch_range_cents=100, shuffle_avoid=1)
            events["spell:hit"]["pitch_cents"] = 630
            # Stop_sfx_Veigar_VeigarEventHorizon_loop, action 549593241.
            events["spell:zone_sustain"].update(fade_out=0.5, fade_out_curve="exp1", shuffle_avoid=0)
        if name.split("/")[0] == "convergent_pulse":
            for phase in ("spell:cast", "spell:charge", "spell:hit"):
                data["events"][phase]["shuffle_avoid"] = 0
        if name.split("/")[0] == "tidal_wave":
            events = data["events"]
            # The emitter owns the full non-looping stream. No additional launch one-shot.
            events["spell:wave"] = {**events.pop("spell:launch"), "volume_db": -10 + native_bus_db,
                                    "fade_in": 0.25, "fade_out": 1.75}
            events["spell:hit"].update(pitch_cents=200, pitch_range_cents=200)
            for phase in ("spell:cast", "spell:wave", "spell:hit"):
                events[phase]["shuffle_avoid"] = len(events[phase]["pool"]) - 1
        if name.split("/")[0] == "stellar_convergence":
            # AurelionSolE_buffdeactivate stops the continuous container without a transition.
            data["events"]["spell:suction"] = {
                "pool": [suction_clip], "bus": "Combat", "volume_db": -17 + native_bus_db,
                "stop_delay": 0,
            }
        if name.split("/")[0] == "solar_flare":
            data["events"]["spell:warning"] = {
                "pool": [solar_warning], "bus": "Combat", "volume_db": -5 + native_bus_db,
            }
        if name.split("/")[0] == "heal":
            data["events"] = heal_events
        if name.split("/")[0] == "stasis":
            # BardR_explo stops the missile container with a 500 ms linear transition.
            data["events"]["spell:flight"]["fade_out"] = 0.5
            events = data["events"]
            events["spell:landing"] = events["stasis_target:sustain"]
            events["stasis_target:sustain"] = {
                "pool": stasis_clips[:1], "bus": "Combat", "volume_db": -11 + native_bus_db, "natural_tail": True,
            }
            events["stasis_target:resonance"] = {
                # The 20 ms RMS maxima are at 2.442 and 2.425 s. Use one shared 20 Hz marker.
                "pool": stasis_clips[1:], "bus": "Combat", "volume_db": -9 + native_bus_db, "natural_tail": True, "release_peak": 2.45,
            }
        if name.split("/")[0] == "inhibitor":
            data["events"]["activation"] = {"pool": [activation_clip], "bus": "Combat", "volume_db": 0}
        if name.split("/")[0] == "siege_minion":
            data.setdefault("events", {}).update(baron_cannon)
        if name.split("/")[0] == "nexus":
            # Both skins use the Order missile-launch sound in the fragment Troy.
            data["events"]["fragment:trail"] = resolved["princess_tower/0/0"]["events"]["attack:launch"]
        if name.split("/")[0] == "medium_lightning":
            data["events"].update(shield_events)
        if name.split("/")[0] == "jinx":
            events = data["events"]
            events["death:voice"] = events["death"]
            # The published FLAC includes the voice gain (-12 dB). Only the bus remains.
            events["death"] = {"bus": "Combat", "pool": [death_clip], "volume_db": native_bus_db}
        for event, spec in data.get("events", {}).items():
            if max(spec.get("random_avoid", -1), spec.get("shuffle_avoid", -1)) >= len(spec.get("pool", [])):
                raise ValueError(f"{name} {event}: repeat window leaves no selectable clip")
            if len(spec.get("pool", [])) > 3:
                raise ValueError(f"{name} {event}: select at most three audio variants")
        signature = json.dumps(data, sort_keys=True)
        if signature not in unique:
            unique[signature] = len(profiles)
            profiles.append(data)
        variants[name] = unique[signature]
    separate_turret_entrance(variants, profiles, sources, provenance)
    tempos = {}
    deployment_slices(variants, profiles, sources, provenance, cuts, tempos, (
        ("azir", "Respawn", "Azir_Respawn3D_buffactivate", "Azir_Respawn3D", 353653098),
        ("samira", "Respawn", "Samira_Respawn3D_buffactivate", "Samira_Respawn3D", 776199022),
    ))
    interruptible_audio(variants, profiles, sources, provenance)
    # Append new media after existing clips. Their indices seed random containers.
    anivia_audio(variants, profiles, sources, provenance, local_audio, native_source)
    deployment_slices(variants, profiles, sources, provenance, cuts, tempos, (
        ("gwen", "Respawn", "Gwen_Respawn3D_buffactivate", "Gwen_Respawn3D_buffactivate", 623068303),
        ("kayn_assassin", "Idle1_In_Assassin", "Kayn_Idle1_buffactivate_Assassin",
         "Kayn_Idle1_buffactivate_Assassin", 942132746),
    ))
    ground_audio(variants, profiles, sources, provenance, local_audio)
    tempos.update(deployment_tempos(variants, profiles, sources, provenance))
    add_gain_evidence(provenance, sources)
    ground_playback(variants, profiles, provenance)
    events = event_index(variants, profiles)
    events_file = ROOT / "content/audio_events.json"
    if args.verify:
        if old.get("variants") != variants or old.get("profiles") != json.loads(json.dumps(profiles)):
            raise ValueError("Web profiles differ from the reference configuration")
        if json.loads(events_file.read_text()) != events:
            raise ValueError("Host indices differ from the reference configuration")
        if json.loads(PROVENANCE.read_text()) != provenance:
            raise ValueError("Workbench labels differ from the reference production records")
        if old.get("skillBanks") != skill_banks(variants, profiles, old["clips"]):
            raise ValueError("Incorrect skill-only bank assignments")
        verify_banks(old, sources, cuts, tempos)
        return
    events_file.write_text(json.dumps(events, separators=(",", ":")) + "\n")
    skill_clips = world_ender_clips(variants, profiles)
    groups = defaultdict(list)
    for index, path in enumerate(sources):
        root = local_audio if path.is_relative_to(local_audio) else SOURCE / "assets/audio"
        folder = path.parent.relative_to(root)
        groups[(folder, "world-ender" if index in skill_clips else "")].append((path, index))
    files, clips = [], [None] * len(sources)
    OUT.mkdir(parents=True, exist_ok=True)
    for (folder, skill), entries in sorted(groups.items()):
        buffers = {}
        for path, index in entries:
            channels, pcm = clip_pcm(path, cuts.get(index), tempos.get(index))
            if channels not in (1, 2) or not pcm:
                raise ValueError(f"Invalid audio: {path}")
            buf, offsets = buffers.setdefault(channels, (bytearray(), []))
            stride = 2 * channels
            offsets.append((index, len(buf) // stride, len(pcm) // stride))
            buf.extend(pcm)
            buf.extend(bytes(441 * stride))
        for channels, (pcm, offsets) in buffers.items():
            # A seekable output lets FFmpeg finalize STREAMINFO. WebKit needs
            # the total sample count when decoding a bank with decodeAudioData.
            with tempfile.TemporaryDirectory() as tmp:
                bank = Path(tmp) / "bank.flac"
                subprocess.run([
                    "ffmpeg", "-loglevel", "error", "-f", "s16le", "-ar", str(RATE),
                    "-ac", str(channels), "-i", "pipe:0", str(bank)
                ], input=pcm, check=True)
                encoded = bank.read_bytes()
            digest = hashlib.sha256(encoded).hexdigest()[:12]
            label = "-".join(folder.parts[-2:])
            if skill:
                label += "-" + skill
            name = f"{label}-{digest}.flac"
            (OUT / name).write_bytes(encoded)
            for index, start, length in offsets:
                clips[index] = [len(files), start, length]
            files.append(name)
    manifest = dict(files=files, clips=clips, variants=variants, profiles=profiles,
                    skillBanks=skill_banks(variants, profiles, clips))
    MANIFEST.write_text(json.dumps(manifest, separators=(",", ":"), ensure_ascii=False) + "\n")
    PROVENANCE.write_text(json.dumps(provenance, ensure_ascii=False, indent=2) + "\n")
    for filename in old_files - set(files):
        previous = OUT / filename
        if previous.exists() and hashlib.sha256(previous.read_bytes()).hexdigest()[:12] in previous.name:
            previous.unlink()
    print(f"{len(variants)} configurations, {len(profiles)} unique profiles, {len(clips)} clips, {len(files)} banks")


if __name__ == "__main__":
    main()
