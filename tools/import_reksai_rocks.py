"""Rebuild Rek'Sai's skinned rock shard from its native emitter."""
import argparse
import json
from pathlib import Path
import tempfile

from lol_client import CLIENT_ROOT

from import_battle_effects import ROOT, NativeAssets, command, entry_hash, sha

ENTRY = "Characters/RekSai/Skins/Skin0/Particles/RekSai_Base_Burrowed_W_cas_knockup"


def build(source, tools, work, tmp):
    wad = "Champions/RekSai.wad.client"
    final = source / "Game/DATA/FINAL"
    folder = work / "RekSai.wad"
    tree = folder / f"{entry_hash(ENTRY):08x}.json"
    descriptor = tmp / "shard"
    command("node", work / "definition.mjs", tree, descriptor, json.dumps({
        "only": ["rockShard_Spike"]
    }))
    track = json.loads(descriptor.with_suffix(".json").read_bytes())
    layer, = track["layers"]
    base = Path(layer["meshPath"].lower())
    names = {"mesh": str(base), "rig": str(base.with_suffix(".skl")),
             "clip": str(base.with_suffix(".anm")), "texture": layer["texturePath"].lower()}
    index = NativeAssets(final, tools, None, tmp).index(wad)
    command(tools / "wadtools", "extract", "-i", final / wad, "-o", tmp,
            "--hash", *(index[name] for name in names.values()), "--stats=false")
    command(tools / "lol2gltf", "skn2gltf", "-m", tmp / names["mesh"], "-s", tmp / names["rig"],
            "-a", (tmp / names["clip"]).parent, "-g", tmp / "rock.glb")
    command(tools / "ltk-tex-utils", "decode", tmp / names["texture"], "-o", tmp / "stone.png")
    dest = ROOT / "web/public/media/arrival"
    dest.mkdir(parents=True, exist_ok=True)
    sources = {"mesh": ("glb", (tmp / "rock.glb").read_bytes()),
               "texture": ("png", (tmp / "stone.png").read_bytes())}
    files = {}
    for key,(extension, data) in sources.items():
        files[key] = sha(data)[:24]+"."+extension
        (dest / files[key]).write_bytes(data)
    archive = {"wad": wad, "entry": ENTRY, "layer": layer["name"], "treeSHA256": sha(tree.read_bytes()),
               "inputs": {k: {"path": v, "chunk":index[v],"sha256":sha((tmp/v).read_bytes())}
                    for k,v in names.items()}, "files":files}
    (ROOT/"web/src/reksai-rock-assets.json").write_text(json.dumps(archive,indent=2)+"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source",type=Path,default=CLIENT_ROOT)
    parser.add_argument("--tools",type=Path,default=Path.home()/"Tools/lol-asset-tools/bin")
    parser.add_argument("--work",type=Path,required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        build(args.source,args.tools,args.work,Path(tmp))
