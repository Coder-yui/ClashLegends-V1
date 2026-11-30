"""Export Gnar's battle locomotion and directed body blends from decoded Skin0 graphs."""
import argparse
from collections import defaultdict
import json
import re
import subprocess
from pathlib import Path

from import_aatrox_animation_graph import node_id

OUTPUT = Path(__file__).resolve().parents[1] / "web/src/gnar-animation-graph.json"
# Bake parallel body + scale tracks together. Blend by the body node, since
# a zero-time edge on an additive scale track does not cut a body crossfade.
ALIASES = {
    "gnar": {
        "Attack1_BASE": "Gnar_Attack1_anm", "Attack2_BASE": "Gnar_Attack2_anm",
        "0xb47fa921": "gnar_runtime_Revert_Transform", "0xf72de0b": "Gnar_Idle1_ALT_D_anm",
    },
    "gnarbig": {
        "Attack1_BASE": "GnarBig_Attack1_anm", "Attack2_BASE": "GnarBig_Attack2_anm",
        "0x4de41080": "GnarBig_Turret_Attack01_anm", "0x294ee418": "GnarBig_Death_anm",
        "Rage_Move": "gnar_runtime_Rage_Transform", "Rage_Stop": "gnar_runtime_Rage_Stop_Transform",
        "Spell2_BASE": "GnarBig_Spell2_anm", "0x3c537b25": "gnar_runtime_Rage_Spell2_Transform",
    },
}


def extract(source, character, paths):
    nodes = {name.strip('"'): (kind, body) for name, kind, body in re.findall(
        r'^            (\S+) = (\w+)ClipData \{(.*?)^            \}', source, re.M | re.S)}
    aliases = ALIASES[character]
    used = set(aliases)

    def children(body):
        array = re.search(r'mClipNameList: list\[hash\] = \{([^}]*)\}', body)[1]
        return [name.strip('"') for name in re.findall(r'"[^"]+"|0x\w+', array)]

    def sequence(name):
        kind, body = nodes[name]
        if kind == "Sequencer":
            return [clip for child in children(body) for clip in sequence(child)]
        if kind == "Parallel":
            # Idle variant D has one ANM on two tracks, the Default is the body.
            return sequence(next(c for c in children(body) if 'hash = "Default"' in nodes[c][1]))
        if kind == "Selector":
            pairs = choices(body)
            if len(pairs) != 1 or pairs[0]["weight"] != 100:
                raise ValueError("unexpected nested selector " + name)
            return pairs[0]["clips"]
        if kind != "Atomic":
            raise ValueError((name, kind))
        used.add(name)
        return [aliases.get(name, name)]

    def choices(body):
        return [{"weight": int(weight), "clips": sequence(name.strip('"'))}
                for name, weight in re.findall(r'mClipName: hash = (\S+)\s+mProbability: f32 = (\d+)', body)]

    *entry, selector = children(nodes["Idle1"][1])
    idle = {"entry": [clip for node in entry for clip in sequence(node)],
            "choices": choices(nodes[selector][1])}
    run = sequence("Run")
    if character == "gnar":
        used.update(["Death", "Respawn"])
    if not used <= nodes.keys() or sum(p["weight"] for p in idle["choices"]) != 100:
        raise ValueError("incomplete Skin0 nodes")
    # Keep all atomic nodes for manual clip-to-clip playback in the workbench.
    # A raw ANM can back multiple tracks. Prefer the Default body node for
    # the filename alias and preserve explicitly selected graph node names.
    atomic = {node: body for node, (kind, body) in nodes.items() if kind == "Atomic"}
    names = {node_id(node): node for node in atomic}
    clip_nodes = {}
    for node, body in sorted(atomic.items(), key=lambda pair: 'mTrackDataName: hash = "Default"' in pair[1]):
        ref = re.search(r'mAnimationFilePath: file = 0x(\w+)', body)
        if ref:
            stem = Path(paths[ref[1].zfill(16)]).stem
            clip_nodes[stem.lower()] = node
    clip_nodes.update({node.lower(): node for node in atomic if not node.startswith("0x")})
    clip_nodes.update({clip.lower().removesuffix("_anm"): node for node, clip in aliases.items()})
    edges = defaultdict(lambda: defaultdict(list))
    for key, body in re.findall(r'^            (\d+) = TimeBlendData \{([^}]*)\}', source, re.M):
        a, b = divmod(int(key), 2**32)
        value = re.search(r'mTime: f32 = (\S+)', body)
        if a in names and b in names and value:
            edges[float(value[1])][names[a]].append(names[b])
    # Many sources have identical outgoing edges; keep the shipped table small.
    blends = []
    for seconds, by_source in sorted(edges.items()):
        groups = defaultdict(list)
        for origin, targets in by_source.items():
            groups[tuple(sorted(targets))].append(origin)
        for targets, origins in groups.items():
            blends.append({"from": sorted(origins), "to": targets, "seconds": seconds})
    return {"run": run, "idle": idle, "clipNodes": dict(sorted(clip_nodes.items())), "blends": blends}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("characters", type=Path, help="decoded data/characters directory")
    parser.add_argument("--wad", type=Path, default=Path.home() / "Downloads/LOL_Asset_Source/Game/DATA/FINAL/Champions/Gnar.wad.client")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    raw = subprocess.check_output(["wadtools", "list", "-i", args.wad, "-F", "json"], text=True)
    chunks = json.JSONDecoder().raw_decode(raw[raw.index("{"):])[0]["chunks"]
    paths = {c["hash"]: c["path"] for c in chunks if c.get("path")}
    graphs = {asset: extract((args.characters / character / "animations/skin0.txt").read_text(), character, paths)
              for asset, character in [("gnar", "gnar"), ("gnar-alt", "gnarbig")]}
    data = json.dumps(graphs, indent=2) + "\n"
    if args.check:
        if OUTPUT.read_text() != data:
            raise SystemExit("Gnar Skin0 graphs differ")
    else:
        OUTPUT.write_text(data)
