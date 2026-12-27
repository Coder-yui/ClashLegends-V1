"""Calibrate shipped attack clips against local League property bins and published GLBs."""
import argparse
import csv
import hashlib
import json
from math import ceil
from pathlib import Path
import re
import struct
import subprocess
import tempfile
from attack_slots import AttackSlots
from card_attack_timing import enrich_card_timings

from lol_client import WAD_ROOT

ROOT = Path(__file__).resolve().parents[1]
CONTENT = ROOT / "content"
MODELS = ROOT / "web/public/media/models"
ROLES = ("attack", "empowered_attack", "active_buff_attack", "control_immune_attack",
         "attack_structure", "first_strike_attack")
# Character BIN owner where it differs from the model asset.
OWNERS = {
    "aatrox-alt": "aatrox", "apex_turret": "heimertblue", "daisy": "ivernminion",
    "evolution_turret": "heimertyellow", "gnar-alt": "gnarbig", "imp": "yorickghoulmelee",
    "jack_in_the_box": "shaco", "jayce-alt": "jayce", "jinx-alt": "jinx",
    "kayle_ranged": "kayle", "kayn_assassin": "kayn", "kayn_slayer": "kayn",
    "enraged_reksai": "reksai", "nest_reksai": "reksai", "rift_herald": "sru_riftherald",
    "sand_soldier": "azirsoldier", "sion-alt": "sion", "sun_disc": "azirsundisc",
    "thorn_spitter": "zyra", "tibbers": "annietibbers",
    "twisted_fate": "twistedfate", "vine_lasher": "zyra", "voidfish": "belvethvoidling",
    "voidfish_ranged": "belvethvoidling", "voidling": "malzaharvoidling",
    "voidmite": "sru_horde_mini", "xin": "xinzhao", "soul_tentacle": "illaoiminion",
    "pix": "lulufaerie",
}
PACKS = {
    "heimertblue": "Heimerdinger", "heimertyellow": "Heimerdinger", "ivernminion": "Ivern",
    "gnarbig": "Gnar", "yorickghoulmelee": "Yorick", "azirsoldier": "Azir",
    "azirsundisc": "Azir", "annietibbers": "Annie", "belvethvoidling": "Belveth",
    "turret": "Map11", "jade_voidspawn": "Map12", "shacobox": "Shaco",
    "zyrathornplant": "Zyra", "zyragraspingplant": "Zyra",
    "malzaharvoidling": "Malzahar", "illaoiminion": "Illaoi", "lulufaerie": "Lulu",
}
# Explicit bindings for renamed, shared, repurposed and empowered clips.
# A bare number selects the owner's BasicAttack variant (1 is the default slot).
BINDINGS = {
    "aatrox": "1 2 3 AatroxPassiveAttack",
    "aatrox-alt": "AatroxPassiveAttack AatroxRAttack1 AatroxRAttack2",
    "belveth": "1 2", "blitzcrank/empowered_attack": "PowerFistAttack",
    "darius/empowered_attack": "DariusExecute", "ekko": "EkkoBasicAttackP1 EkkoBasicAttackP2 EkkoBasicAttackP3",
    "enraged_reksai": "RekSaiQAttack RekSaiQAttack2",
    "reksai/empowered_attack": "RekSaiQAttack RekSaiQAttack2 RekSaiQAttack3",
    "garen/empowered_attack": "GarenQAttack", "gnar-alt/attack_structure": "gnar:GnarBigAttackTower",
    "hecarim": "HecarimRapidSlash", "ivern": "IvernBasicAttackRanged IvernBasicAttackRanged2",
    "jack_in_the_box": "ShacoBoxSpell", "jax/active_buff_attack": "1 2 1",
    "jayce": "JayceRangedAttack JayceRangedAttack2",
    "jayce/first_strike_attack": "JaycePassiveRangedAttack",
    "jayce/active_buff_attack": "JayceHyperChargeRangedAttack JayceHyperChargeRangedAttack",
    "jayce-alt/first_strike_attack": "JaycePassiveMeleeAttack",
    "jinx": "JinxQAttack JinxQAttack2", "kayle_ranged": "3 4",
    "masteryi": "1 2 MasterYiDoubleStrike", "nocturne/empowered_attack": "NocturneUmbraBladesAttack",
    "olaf/control_immune_attack": "3 3", "pantheon": "1 2 3 2",
    "samira": "1 2 SamiraBasicAttackMelee SamiraBasicAttackMelee2",
    "sand_soldier": "1 1 1", "sion": "SionBasicAttackTower2 SionBasicAttackTower",
    "sion-alt": "SionBasicAttackPassive SionBasicAttackPassive2", "sivir": "SivirQMissile",
    "sona": "1 2 1", "teemo/empowered_attack": "TeemoQ",
    "thorn_spitter": "ZyraQPlantMissile", "tryndamere": "1 2 TryndamereCritAttack",
    "twisted_fate": "1 2 3 4 TwistedFateCritAttack", "twitch/active_buff_attack": "TwitchSprayAndPrayAttack",
    "vine_lasher": "ZyraEPlantAttack ZyraEPlantAttack2",
    "voidfish": "BelvethVoidlingMeleeAttack", "voidfish_ranged": "BelvethVoidlingRangedAttack",
    "xin": "1 2 XinZhaoPassiveCritAttack", "yorick": "1 2 1",
    "yorick/empowered_attack": "YorickQAttack", "ziggs/empowered_attack": "ZiggsQ",
    "sun_disc": "1 1",
}

MODEL_ATTACKS = {
    "ashe": ["Attack1", "Attack2"], "apex_turret": ["Attack1"],
    "evolution_turret": ["Attack1", "Attack2"], "jack_in_the_box": ["Attack1"],
    "soul_tentacle": ["illaoiminion_attack1"], "thorn_spitter": ["Attack1"],
    "vine_lasher": ["Attack1", "Attack2"],
    "sun_disc": ["Attack1_BASE", "Attack2_BASE"],
}
for side in ("order", "chaos"):
    for unit in ("melee", "ranged", "siege", "super"):
        asset = unit + "-" + side
        OWNERS[asset] = "sru_" + side + "minion" + unit
        MODEL_ATTACKS[asset] = ["Attack1_BASE", "Attack2_BASE"] if unit == "siege" else ["Attack1", "Attack2"]
        if unit == "siege":
            BINDINGS[asset] = "1 1"

# Preserve intentionally authored split windows. The source mark in a start
# segment and the start of its separate hit clip have different local times.
SPLIT = {"azir", "belveth", "ekko", "malzahar", "samira", "sett", "teemo", "xin"}
FPS = {"blitzcrank": 31, "malzahar": 61, "voidling": 60, "thorn_spitter": 31, "vine_lasher": 31}


class Source:
    def __init__(self, final, cache):
        self.cache = cache
        self.final = final
        self.wads = {p.stem.split(".")[0].lower(): p for p in (final / "Champions").glob("*.wad.client") if p.name.count(".") == 2}
        for name in ("Map11", "Map12"):
            self.wads[name.lower()] = final / "Maps/Shipping" / (name + ".wad.client")
        self.texts = {}
        self.spells = {}
        self.paths = {}
        self.slots = {}
        self.evidence = {}

    def read(self, owner, graph=False):
        key = (owner, graph)
        if key not in self.texts:
            pack = PACKS.get(owner, "Map11" if owner.startswith("sru_") else owner).lower()
            wad = self.wads[pack]
            rel = "data/characters/" + owner + "/" + ("animations/skin0" if graph else owner) + ".bin"
            source = self.cache / wad.name / rel
            if not source.exists():
                subprocess.run(["wadtools", "extract", "-i", wad, "-o", self.cache / wad.name,
                                "-x", "^" + re.escape(rel) + "$", "--stats=false"], check=True, stdout=subprocess.DEVNULL)
            self.paths[str(wad.relative_to(self.final)) + " / " + rel] = hashlib.sha256(source.read_bytes()).hexdigest()
            output = source.with_suffix(".rito")
            if not output.exists():
                subprocess.run(["ritobin-tools", "convert", source, "-o", output], check=True, stdout=subprocess.DEVNULL)
            self.texts[key] = output.read_text()
        return self.texts[key]

    def spell(self, owner, name):
        if owner not in self.spells:
            spells = {}
            for block in re.findall(r'^    [^\n]+ = SpellObject \{\n(.*?)^    \}', self.read(owner), re.M | re.S):
                match = re.search(r'ObjectName: string = "([^"]+)"', block)
                if match:
                    spells[match[1].lower()] = (match[1], block)
            self.spells[owner] = spells
        return self.spells[owner][name.lower()]


def clip_lengths(profile):
    lengths = {}
    asset = profile["asset"]
    for stem in [profile.get("body", asset), *profile.get("packFiles", {}).values(), *(asset + "-" + k.split(".")[-1] for k in profile.get("packs", {}))]:
        path = MODELS / (stem + ".glb")
        if not path.is_file():
            continue
        with path.open("rb") as f:
            f.seek(12)
            length = struct.unpack("<I", f.read(4))[0]
            f.read(4)
            doc = json.loads(f.read(length))
        for anim in doc.get("animations", []):
            lengths[anim["name"]] = max(doc["accessors"][s["input"]]["max"][0] for s in anim["samplers"])
    return lengths


GRAPH_OWNERS = {"jack_in_the_box": "shacobox", "thorn_spitter": "zyrathornplant",
                "vine_lasher": "zyragraspingplant"}
# Some game actions reuse a common slot, or use an ability's animation for a
# basic attack. Record that evidence separately from independently named slots.
SHARED = {
    ("aatrox-alt", "Passive_Attack_Ult"), ("jax", "Spell3_Attack1"),
    ("jax", "Spell3_Attack2"), ("jax", "Spell3_Attack3"),
    ("jayce", "Ranged_Spell2_Attack1"), ("jayce", "Ranged_Spell2_Attack2"),
    ("sand_soldier", "Attack2_BASE"), ("sand_soldier", "AzirSoldier_Attack3_anm"),
    ("sona", "Attack3"), ("yorick", "Attack3"), ("sun_disc", "Attack2_BASE"),
    ("siege-order", "Attack2_BASE"),
    ("siege-chaos", "Attack2_BASE"), ("voidmite", "Ranged_Attack1"),
}


def sample(source, owner, asset, binding, graph, clip):
    if ":" in binding:
        owner, binding = binding.split(":")
    if binding.isdigit():
        binding = owner + "BasicAttack" + (binding if binding != "1" else "")
    name, block = source.spell(owner, binding)
    frame = re.search(r'\bcastFrame: f32 = ([\d.]+)', block)
    if not frame:
        assert binding == "ZyraEPlantAttack"
        seconds = float(re.search(r'spellCastTime: f32 = ([\d.]+)', block)[1])
        return name, seconds, name + " spellCastTime", block
    fps = FPS.get(asset, 30)
    if "useAnimatorFramerate: bool = true" in block:
        anim = re.search(r'mAnimationName: string = "([^"]+)"', block)
        for label in (clip, anim[1] if anim else "Attack1"):
            entry = re.search(r'^            "' + re.escape(label)
                              + r'" = \w+ \{(.*?)^            \}', graph, re.M | re.S | re.I)
            if entry:
                duration = re.search(r'mTickDuration: f32 = ([\d.]+)', entry[1])
                if duration:
                    fps = round(1 / float(duration[1]), 3)
                break
    ref = f"{name} {frame[1]}/{fps:g}"
    if (asset, clip) in SHARED:
        ref += " / shared reference"
    return name, float(frame[1]) / fps, ref, block


def validate_pantheon(source):
    for suffix in ("", "2", "3"):
        name, spell = source.spell("pantheon", "PantheonBasicAttack" + suffix)
        if ("useAnimatorFramerate: bool = true" in spell
                or re.search(r"\bmAnimation(?:Winddown|LeadOut|Loop)Name:", spell)):
            raise ValueError(f"{name} animation playback changed, review rate and transitions")


def windup(source, asset, role, index, name, spell):
    owner = GRAPH_OWNERS.get(asset, OWNERS.get(asset, "turret" if asset == "princess_tower" else asset))
    if owner not in source.slots:
        source.slots[owner] = AttackSlots(owner, source.read(owner))
    ratio, evidence = source.slots[owner].windup(name, spell)
    ppm = round(ratio * 1_000_000)
    if not 0 < ppm <= 1_000_000:
        raise ValueError((asset, role, name, ratio))
    source.evidence[asset, role, index] = evidence
    return ppm


def calibrate(source, profile):
    asset = profile["asset"]
    owner = OWNERS.get(asset, asset)
    graph = source.read(GRAPH_OWNERS.get(asset, owner), graph=True)
    lengths = clip_lengths(profile)
    if asset == "pantheon":
        validate_pantheon(source)
    result = {}
    for role in ROLES:
        clips = profile["roles"].get(role, [])
        if not clips:
            continue
        key = asset if role == "attack" else asset + "/" + role
        bindings = BINDINGS.get(key, " ".join(str(i + 1) for i in range(len(clips)))).split()
        nodes = []
        for i, (clip, binding) in enumerate(zip(clips, bindings, strict=True)):
            window = lengths[clip]
            spell = ""
            if asset == "pix":
                source.read(owner)
                assert f'"{clip}" = AtomicClipData' in graph
                # Faerie attacks have no per-clip castFrame. LuluPassiveMissile
                # belongs to the champion Spell1 and cannot identify either clip.
                name, marker, ref = "LuluFaerie", 0.4 * window, "LuluFaerie / project pose 40%"
            elif asset == "soul_tentacle":
                attack = graph.split('"Attack1_BASE" = AtomicClipData {', 1)[1].split("mAnimationResourceData:", 1)[0]
                assert "mStartFrame: f32 = 22" in attack and "IllaoiTentacleAttack_Ground_Hit" in attack
                # Frame 22 schedules audio while the tip is still behind the base.
                # At frame 28 Tentacle7 and Tentacle10 first lie along the strike.
                name, marker, ref = "IllaoiMinion", 28 / 30, "IllaoiMinion Attack1_BASE sound 22/30 / project contact pose 28/30"
            else:
                name, marker, ref, spell = sample(source, owner, asset, binding, graph, clip)
            if asset == "tryndamere":
                marker = 0.4 + marker * 1.07 / (32 / 30)
            if asset in SPLIT:
                ranges = profile.get("timing", {}).get("attack_clip_ranges", [])
                end = ranges[i][1] if i < len(ranges) and ranges[i] else window
                # Separate start/hit clips have an authored handoff. A
                # castFrame later than this exported start (e.g. Teemo Q)
                # cannot be sampled as an offset into that short clip.
                if abs(marker - end) > 0.001:
                    ref += " / project split"
                marker = end
            if not 0 <= marker <= window + 0.001:
                raise ValueError((asset, role, clip, marker, window))
            ppm = windup(source, asset, role, i, name, spell)
            nodes.append(dict(clip=clip, markerUs=round(marker * 1e6), windupPpm=ppm, source=ref))
        result[role] = nodes
    return result


def rhythm(nodes):
    """Store a shared cost once. The host cycles mixed costs by segment."""
    costs = [node["windupPpm"] for node in nodes]
    return costs[:1] if len(set(costs)) == 1 else costs


def generate(source):
    roster = json.loads((ROOT / "web/src/roster-models.json").read_text())
    rules = json.loads((CONTENT / "battle_rules.json").read_text())
    profiles, units = {}, {}
    for key, forms in roster.items():
        for form, profile in enumerate(forms):
            asset = profile["asset"]
            if not profile.get("roles", {}).get("attack") or asset == "void_spawn":
                continue
            units.setdefault(key, {})["alternate" if form else "base"] = asset
            if asset not in profiles:
                profiles[asset] = calibrate(source, profile)
    for asset, clips in MODEL_ATTACKS.items():
        key, _, side = asset.partition("-")
        if side in ("order", "chaos"):
            key += "_minion"
        units.setdefault(key, {})["red" if side in ("red", "chaos") else "base"] = asset
        profiles[asset] = calibrate(source, {"asset": asset, "roles": {"attack": clips}})
    # This tower fires from a static body. Keep all four native launch slots
    # for the simulation without injecting an attack clip into its damage poses.
    tower = []
    tower_graph = source.read("turret", graph=True)
    for variant in range(1, 5):
        name, marker, ref, spell = sample(source, "turret", "princess_tower", str(variant), tower_graph, "")
        tower.append(dict(clip="", markerUs=round(marker * 1e6),
                          windupPpm=windup(source, "princess_tower", "attack", variant - 1, name, spell), source=ref))
    units["princess_tower"] = {"base": "princess_tower"}
    profiles["princess_tower"] = {"attack": tower}
    # The self-sacrificing model explodes during its independent jump.
    graph = source.read("jade_voidspawn", graph=True)
    assert re.search(r'mStartFrame: f32 = 23\s+mEffectKey: hash = "Jade_VoidSpawn_TurretDeath"', graph)
    for k in ("void_spawn", "void_spawn_single"):
        assert rules[k]["sacrifice_delay"] == 16 / 20
    # Fail closed when a new damaging discrete attacker has no mapping.
    for key, stats in rules.items():
        if stats.get("type") not in ("unit", "building"):
            continue
        for form, body in (("base", stats), ("alternate", stats.get("transformed_stats", {}))):
            if (body.get("damage", 0)
                    and not body.get("is_continuous_attack") and not body.get("sacrifice_damage")
                    and form not in units.get(key, {})):
                raise ValueError(f"Unreviewed attacker: {key}/{form}")
    # Only gameplay forms get separate timings. Both teams use the base form's
    # calibration, even when their own clips have different lengths or castFrames.
    timings = {}
    for key, forms in units.items():
        if "red" in forms:
            for role, nodes in profiles[forms["base"]].items():
                red = profiles[forms["red"]][role]
                if [n["windupPpm"] for n in nodes] != [n["windupPpm"] for n in red]:
                    raise ValueError(f"{key}/{role}: review faction timing before sharing")
        timings[key] = {
            form: {
                role: rhythm(nodes)
                for role, nodes in profiles[forms[form]].items()
            }
            for form in ("base", "alternate") if form in forms
        }
    for roles in profiles.values():
        for nodes in roles.values():
            for node in nodes:
                del node["windupPpm"]
    return timings, {"units": units, "profiles": profiles, "sourceFiles": dict(sorted(source.paths.items()))}


def report(path, source, data, timings):
    path.mkdir(parents=True, exist_ok=True)
    rules = json.loads((CONTENT / "battle_rules.json").read_text())
    metadata = source.final.parents[1] / "content-metadata.json"
    (path / metadata.name).write_bytes(metadata.read_bytes())
    with (path / "前摇依据.csv").open("w", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(["单位", "形态", "模型", "类型", "段", "动作", "原片依据", "采样微秒",
                         "前摇百万分比", "时序依据", "基础间隔步", "0.5倍出手步", "1倍出手步", "1.5倍出手步", "2倍出手步"])
        for unit, forms in data["units"].items():
            for form, asset in forms.items():
                timing = timings[unit]["base" if form == "red" else form]
                stats = rules[unit] if unit != "princess_tower" else {"interval": 0.8}
                if form == "alternate":
                    stats = stats["transformed_stats"]
                pattern = stats.get("attack_pattern") or [stats["interval"]]
                for role, nodes in data["profiles"][asset].items():
                    for i, node in enumerate(nodes):
                        interval = ceil(pattern[i % len(pattern)] * 20)
                        ppm = timing[role][i % len(timing[role])]
                        cost = (interval * ppm + 500) // 1000
                        writer.writerow([unit, form, asset, role, i + 1, node["clip"], node["source"],
                                         node["markerUs"], ppm, source.evidence[asset, role, i],
                                         interval, *(ceil(cost / rate) for rate in (500, 1000, 1500, 2000))])


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--final", type=Path, default=WAD_ROOT)
    p.add_argument("--check", action="store_true")
    p.add_argument("--report", type=Path, help="Write a per-segment audit with the client build")
    args = p.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        source = Source(args.final, Path(tmp))
        timings, data = generate(source)
    # One complete, reviewable record per line.
    formatted = json.dumps(data, ensure_ascii=False, indent=2)
    formatted = re.sub(r'\{\n\s+"clip": [^}]+\}', lambda m: json.dumps(json.loads(m[0]), ensure_ascii=False), formatted) + "\n"
    prep = ROOT / "web/src/preparation-data.json"
    cards = enrich_card_timings(json.loads(prep.read_text()),
                                json.loads((CONTENT / "battle_rules.json").read_text()), timings)
    for output, contents in [(CONTENT / "attack_nodes.json", formatted),
                             (CONTENT / "attack_timing.json", json.dumps(timings, indent=2) + "\n"),
                             (prep, json.dumps(cards, ensure_ascii=False, separators=(",", ":")) + "\n")]:
        if args.check:
            if output.read_text() != contents:
                raise SystemExit(f"{output.name} differs from the calibrated data")
        else:
            output.write_text(contents)
    if args.report:
        report(args.report, source, data, timings)
    print(sum(len(role) for p in data["profiles"].values() for role in p.values()), "calibrated attack segments")


if __name__ == "__main__":
    main()
