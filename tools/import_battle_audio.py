"""Build lossless web banks from the audio definitions evaluated by the reference game."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import wave
from collections import defaultdict
from audio_provenance import add_gain_evidence, build_provenance

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT.parent / "ClashLegends"
OUT = ROOT / "web/public/media/audio"
MANIFEST = ROOT / "web/src/battle-audio-banks.json"
PROVENANCE = ROOT / "web/src/workbench-audio-sources.json"
RATE = 44100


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
    return channels, subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path), "-ar", str(RATE), "-f", "s16le", "-"
    ])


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


def verify_banks(manifest, sources):
    if len(manifest["clips"]) != len(sources):
        raise ValueError("Clip count differs from the reference project")
    groups = defaultdict(list)
    for index, source in enumerate(sources):
        bank, offset, length = manifest["clips"][index]
        groups[bank].append((source, offset, length))
    if set(groups) != set(range(len(manifest["files"]))):
        raise ValueError("Bank references disagree with the manifest")
    for bank, entries in groups.items():
        file = OUT / manifest["files"][bank]
        data = file.read_bytes()
        if not file.stem.endswith(hashlib.sha256(data).hexdigest()[:12]):
            raise ValueError(f"Bank hash mismatch: {file}")
        # The lower 36 bits of this FLAC STREAMINFO field give the frame count.
        frames = int.from_bytes(data[21:26], "big") & ((1 << 36) - 1)
        if frames < max(offset + length for _, offset, length in entries):
            raise ValueError(f"Incomplete FLAC sample count: {file}")
        pcm = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(file), "-f", "s16le", "-"])
        for source, offset, length in entries:
            channels, expected = read_pcm(source)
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
    rules = json.loads((ROOT / "content/battle_rules.json").read_text())
    actions = {}
    for name, action in export["actions"].items():
        card, form, skill_name = name.split("/", 2)
        for skill in rules[card].get("active_skills", []):
            if skill.get("name") == skill_name:
                actions[f"{card}/{form}/{skill_name}"] = action
                if skill.get("id"):
                    actions[f"{card}/{form}/{skill['id']}"] = action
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
    # The selected Jinx, Bard, Leona and Redemption events each receive -4 dB from init.bnk.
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

    variants, profiles, unique = {}, [], {}
    for name, data in resolved.items():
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
        signature = json.dumps(data, sort_keys=True)
        if signature not in unique:
            unique[signature] = len(profiles)
            profiles.append(data)
        variants[name] = unique[signature]
    events = event_index(variants, profiles)
    actions_file = ROOT / "content/audio_actions.json"
    events_file = ROOT / "content/audio_events.json"
    add_gain_evidence(provenance, sources)
    if args.verify:
        if old.get("variants") != variants or old.get("profiles") != json.loads(json.dumps(profiles)):
            raise ValueError("Web profiles differ from the reference configuration")
        if json.loads(actions_file.read_text()) != actions or json.loads(events_file.read_text()) != events:
            raise ValueError("Host indices differ from the reference configuration")
        if json.loads(PROVENANCE.read_text()) != provenance:
            raise ValueError("Workbench labels differ from the reference production records")
        if old.get("skillBanks") != skill_banks(variants, profiles, old["clips"]):
            raise ValueError("Incorrect skill-only bank assignments")
        verify_banks(old, sources)
        return
    actions_file.write_text(json.dumps(actions, ensure_ascii=False, indent=2) + "\n")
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
            channels, pcm = read_pcm(path)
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
