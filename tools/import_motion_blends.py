"""Resolve directed TimeBlendData for the clips used in battle, without re-exporting models."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re
import tempfile

from import_aatrox_animation_graph import node_id
from import_review_animations import ORIGINS, command, extract, key, wad_index
from lol_client import CLIENT_ROOT, WAD_ROOT

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "web/src/motion-blends.json"

# A name in the GLB may identify a cropped clip or an ANM with several callers.
# Resolve the actual body node, not the crit slot, additive layer or recall.
BINDINGS = {
    "aurelionsol": {
        # Spell1 -> 0x3523eead selects these two equivalent loop nodes.
        "AurelionSol_Spell1_loop_anm": ("0x53fa2579", "0x50fa20c0"),
        "AurelionSol_Spell4_base_anm": "0xebaa1536",  # full clip, not startFrame 24
    },
    "azir": {"Azir_Attack1_anm": "0x3362f8de", "Azir_Attack2_anm": "0xb7fea5f3",
             "Azir_Spell2_anm": "0x8bc9eaf"},
    "belveth": {"AttackSwipe1_anm": "0x91e28b5c", "AttackSwipe2_anm": "0xb54b9d4f",
                "Idle_Ult_anm": "0x9dbe63dd"},
    "demacian_standard": {"summonerbeacon_idle": "Idle1"},
    "gold_ward": {"sightward_base_idle": "Idle1"},
    "graves": {"graves_attack1_anm": ("0x9fe0c9de", "0xb73686eb"),
               "graves_reload_anm": "0x84b644f6", "ReloadMove": "Run"},
    "hecarim": {"Hecarim_Spell1_anm": "0xa67275e8", "Hecarim_Spell2_anm": "0xd21c71fb"},
    "jinx": {"Jinx_Rlauncher_death_anm": "Rlauncher_Death"},
    "kayle": {"kayle_attack1_anm": "0x3ee785b1"},
    "kayn": {"Deploy_Base": "Idle1_In2"},
    "kayn_assassin": {"Deploy_Assassin": "Idle1_In_Assassin"},
    "kayn_slayer": {"Deploy_Slayer": "Idle1_In_Slayer"},
    "masteryi": {"masteryi_2013_attack1_anm": "0xd5c55cfd", "masteryi_2013_attack2_anm": "0xd6139b0",
                 "masteryi_2013_passive_anm": "0x85dac0b3"},
    "missfortune": {"Run": "Run_Base"},
    "samira": {"Idle_anm": "0x86ecbbf9", "Spell4": "Spell4_Loop"},
    "scarecrow": {"fiddlesticks_respawn": "Respawn"},
    "soul_tentacle": {"illaoiminion_idleangry": "Idle1", "illaoiminion_spawn": "Spawn",
                      "illaoiminion_attack1": "Attack1_BASE"},
    "teemo": {"Attack1_ASU_Teemo_anm": "0xafb03da9", "Run_In_ASU_Teemo_anm": "0x873063aa",
              "Spawn_toIdle_ASU_Teemo_anm": "0x68538d8e"},
    "tryndamere": {"HeldAttack1": "Attack1", "HeldAttack2": "Attack2", "HeldCrit": "Crit",
                   "DeployIdle": "Idle1"},
    "void_spawn": {"VoidSpawn_TurretAttack1_anm": "0x79ddcdcd", "VoidSpawn_Spawn_anm": "0xa17752e9"},
    "xin": {"Passive_AA_01_XinZhaoRework_anm": "0x9ae3e840", "PassiveAA_to_Run_XinZhaoRework_anm": "0xba836ecf",
            "Attack_AA_01_settle_XinZhaoRework_anm": "0x96162dae", "Attack_AA_03_settle_XinZhaoRework_anm": "0x60a99a69"},
}


def resolve(asset, clips, source, files):
    atomic = {}
    for name, body in re.findall(r'^            ("[^"]+"|0x\w+) = AtomicClipData \{(.*?)^            \}', source, re.M | re.S):
        ref = re.search(r'mAnimationFilePath: file = 0x(\w+)', body)
        if ref:
            atomic[node_id(name)] = (name.strip('"'), Path(files[ref[1].zfill(16)]).stem)
    nodes = {}
    for clip in sorted(clips):
        binding = BINDINGS.get(asset, {}).get(clip)
        if binding:
            ids = [node_id(n) for n in (binding if isinstance(binding, tuple) else [binding])]
        elif node_id(clip) in atomic:
            ids = [node_id(clip)]
        else:
            ids = [i for i, (_, stem) in atomic.items() if key(stem) == key(clip)]
        if not ids or any(i not in atomic for i in ids):
            raise ValueError((asset, clip, ids))
        nodes[clip] = ids

    times = {}
    for number, body in re.findall(r'^            (\d+) = TimeBlendData \{([^}]*)\}', source, re.M):
        # Empty data has no explicit time. Do not infer a hard cut.
        if time := re.search(r'mTime: f32 = (\S+)', body):
            times[divmod(int(number), 2**32)] = float(time[1])
    # Keep an ambiguous ANM only where every matching caller declares the same time.
    # A TransitionClipBlendData is a dedicated animation, never a duration.
    groups = defaultdict(list)
    for origin, starts in nodes.items():
        for target, ends in nodes.items():
            values = {times.get((a, b)) for a in starts for b in ends}
            if None not in values and len(values) == 1:
                groups[values.pop(), target].append(origin)
    rows = [[seconds, target, origins] for (seconds, target), origins in sorted(groups.items())]
    return rows, {c: [atomic[i] for i in ids] for c, ids in nodes.items()}


def generate(folder):
    wads = {p.name.split(".")[0].lower(): p for path in ("Champions", "Maps/Shipping")
            for p in (WAD_ROOT / path).glob("*.wad.client") if p.name.count(".") == 2}
    profiles = json.loads(command("node", ROOT / "tools/model-resources.mjs", "--clips"))
    data = {"version": json.loads((CLIENT_ROOT / "Game/content-metadata.json").read_text())["version"], "assets": {}}
    for asset, profile in sorted(profiles.items()):
        # Dedicated graphs, particle-only pillar and independent debris rigs.
        if asset in {"aatrox", "aatrox-alt", "gnar", "gnar-alt", "pillar_of_ice"}:
            continue
        package, character, *skin = ORIGINS.get(asset, (asset, asset))
        wad = wads[package.lower()]
        graph = f"data/characters/{character}/animations/skin{skin[0] if skin else 0}.bin"
        index = wad_index(wad)
        if graph not in index:
            graph = f"data/characters/{character}/animations/skin0.bin"
        extract(wad, folder, [graph])
        output = folder / "graph.txt"
        command("ritobin-tools", "convert", folder / graph, "-o", output)
        clips = {c for c in profile["clips"] if not c.startswith("NativeBreak")}
        rows, nodes = resolve(asset, clips, output.read_text(), {v: k for k, v in index.items()})
        data["assets"][asset] = rows
    return data


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as stage:
        result = generate(Path(stage))
    text = json.dumps(result, indent=2) + "\n"
    if args.check:
        if OUTPUT.read_text() != text:
            raise SystemExit("Battle blend tables differ")
    else:
        OUTPUT.write_text(text)
    print(len(result["assets"]), "assets,", sum(len(row[2]) for rows in result["assets"].values() for row in rows), "edges")
