"""Export the battle subset of Characters/Aatrox/Animations/Skin0 (ritobin text)."""
import argparse
import json
import re
from pathlib import Path

OUTPUT = Path(__file__).resolve().parents[1] / "web/src/aatrox-animation-graph.json"
# Some atomic nodes have no recovered name. Resolve the graph node, since multiple
# nodes can reference the same ANM with different events and directed edges.
HASHED = {
    "Aatrox_Idle1_anm": 0x86446416,
    "Aatrox_sheath_run01_anm": 0x15D251F3,
    "Aatrox_unsheath_anm": 0x8DFB9419,
    "Aatrox_Passive_Q1_INTO_Run1_anm": 0xE03D739A,
    "Aatrox_ReSheath_fullbody_anm": 0xD6A20BE5,
    "Resheath_To_Idle": 0x9CD7F5FB,
    "Aatrox_ULT_Idle_anm": 0x6BDDF209,
}
NAMED = """Idle1 Attack1 Attack2 Attack3 Run_Base Unsheath_to_Passive Passive_Run
Passive_Attack Attack_INTO_Run Passive_Attack_out Idle_in_sheath Spell4 Run_Ult
Attack1_Ult Attack2_Ult ULT_out Death Respawn""".split()


def node_id(name):
    if name.startswith("0x"):
        return int(name, 16)
    value = 2166136261
    for byte in name.strip('"').lower().encode():
        value = (value ^ byte) * 16777619 & 0xffffffff
    return value


def directed_edges(source, names):
    declared = {node_id(key) for key in re.findall(
        r'^            ("[^"]+"|0x\w+) = \w+ClipData \{', source, re.M)}
    if missing := names.keys() - declared:
        raise ValueError([names[key] for key in missing])
    times, bridges = {}, {}
    for key, kind, body in re.findall(
        r'^            (\d+) = (Time|TransitionClip)BlendData \{(.*?)^            \}',
        source, re.M | re.S,
    ):
        key = int(key)
        start, end = names.get(key >> 32), names.get(key & 0xffffffff)
        if not start or not end:
            continue
        edge = f"{start}>{end}"
        if kind == "Time":
            times[edge] = float(re.search(r'mTime: f32 = (\S+)', body)[1])
        elif clip := names.get(node_id(re.search(r'mClipName: hash = (\S+)', body)[1])):
            bridges[edge] = clip
    if not times or not bridges:
        raise ValueError("missing Skin0 blend data")
    return {"seconds": times, "bridges": bridges}


def extract(source):
    names = {value: name for name, value in HASHED.items()}
    names.update({node_id(name): name for name in NAMED})
    return directed_edges(source, names)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("skin0", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    data = json.dumps(extract(args.skin0.read_text()), indent=2, sort_keys=True) + "\n"
    if args.check:
        if OUTPUT.read_text() != data:
            raise SystemExit("Skin0 graph differs from the checked-in table")
    else:
        OUTPUT.write_text(data)
