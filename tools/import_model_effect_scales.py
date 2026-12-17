"""Measure shipped model units against the matching original skin and skeleton."""
import argparse
from functools import lru_cache
import json
import math
from pathlib import Path
import re
import statistics
import struct
import subprocess
import tempfile

from lol_client import WAD_ROOT

from import_roster_models import shared_body
from import_review_animations import ORIGINS
from import_battle_effects import replace_file

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"


def run(*args):
    subprocess.run(list(map(str, args)), check=True, stdout=subprocess.DEVNULL)


def decoded(path):
    output = path.with_suffix(".txt")
    run("ritobin-tools", "convert", path, "-o", output)
    return output.read_text()


def native_bones(skl):
    data = skl.read_bytes()
    if data[4:8] != struct.pack("<I", 0x22FD4FC3):
        return {}
    count = struct.unpack_from("<H", data, 14)[0]
    start = struct.unpack_from("<I", data, 20)[0]
    bones = []
    for i in range(count):
        pos = start + i * 100
        parent = struct.unpack_from("<h", data, pos + 4)[0]
        namepos = pos + 96 + struct.unpack_from("<i", data, pos + 96)[0]
        name = data[namepos:data.index(0, namepos)].decode().lower()
        bones.append((name, parent, math.hypot(*struct.unpack_from("<3f", data, pos + 16))))
    return {(bones[parent][0], name): length for name, parent, length in bones if parent >= 0 and length > 1}


def glb_ratio(asset, lengths):
    with (WEB / "public/media/models" / (asset + ".glb")).open("rb") as f:
        f.seek(12)
        length, _ = struct.unpack("<II", f.read(8))
        doc = json.loads(f.read(length))
    ratios = []

    def visit(idx, parent, scale):
        node = doc["nodes"][idx]
        name = node.get("name", "").lower()
        native = lengths.get((parent, name))
        if native and "translation" in node:
            length = math.hypot(*node["translation"]) * scale
            if length > 0:
                ratios.append(length / native)
        scale *= abs(math.prod(node.get("scale", [1, 1, 1]))) ** (1 / 3)
        for child in node.get("children", []):
            visit(child, name, scale)

    for idx in doc["scenes"][doc.get("scene", 0)]["nodes"]:
        visit(idx, None, 1)
    if len(ratios) >= 3:
        ratio = statistics.median(ratios)
        if sum(abs(v / ratio - 1) < 0.04 for v in ratios) >= 0.6 * len(ratios):
            return ratio


def model_scales(final, work):
    wads = {p.name.split(".")[0].lower(): p for p in (final / "Champions").glob("*.wad.client") if p.name.count(".") == 2}
    wads.update({n.lower(): final / f"Maps/Shipping/{n}.wad.client" for n in ("Map11", "Map12")})

    @lru_cache(None)
    def source(package, owner, skin_index=0):
        wad = wads.get(package.lower())
        if not wad:
            return
        folder = work / package / owner
        skin = f"data/characters/{owner}/skins/skin{skin_index}.bin"
        run("wadtools", "extract", "-i", wad, "-o", folder, "-x", "^" + re.escape(skin) + "$", "--stats=false")
        if not (folder / skin).is_file():
            return
        text = decoded(folder / skin)
        skeleton = re.search(r'skeleton: string = "([^"]+)"', text)
        if not skeleton:
            return
        path = skeleton[1].lower()
        run("wadtools", "extract", "-i", wad, "-o", folder, "-x", "^" + re.escape(path) + "$", "--stats=false")
        if (folder / path).is_file():
            skin_scale = re.search(r'skinScale: f32 = (\S+)', text)
            return native_bones(folder / path), float(skin_scale[1]) if skin_scale else 1

    assets = json.loads((WEB / "src/model-review.json").read_text())
    result = {}
    for asset in sorted(assets):
        body = shared_body(asset)
        if not (WEB / "public/media/models" / (body + ".glb")).is_file():
            continue
        info = source(*ORIGINS.get(asset, (asset, asset)))
        if info and info[0]:
            ratio = glb_ratio(body, info[0])
            if ratio:
                # GLB scene units per source skin unit; the actor supplies profile.scale.
                result[asset] = float(f"{ratio / info[1]:.7g}")
    if not result:
        return result
    # Too few long bone pairs for a median. The egg GLB retains its Model
    # node's 0.012 scale. The flag and keg use the unscaled source meshes.
    # The pillar is copied directly from the VFX mesh without a skin.
    boxes = json.loads((WEB / "src/native-unit-boxes.json").read_text())
    for asset, baked in {"anivia_egg": 0.012, "demacian_standard": 1, "powder_keg": 1}.items():
        result.setdefault(asset, baked / boxes[asset][3])
    result["pillar_of_ice"] = 1.0
    return result


def generate(final):
    if not (final / "Champions").is_dir():
        raise SystemExit(f"Missing champion WAD directory under {final}")
    with tempfile.TemporaryDirectory() as tmp:
        models = model_scales(final, Path(tmp))
    if not models:
        raise SystemExit("No matching model skeletons found")
    output = WEB / "src/model-effect-scales.json"
    replace_file(output, (json.dumps(models, sort_keys=True, indent=2) + "\n").encode())
    print(f"{len(models)} measured model profiles")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--final", type=Path, default=WAD_ROOT)
    generate(parser.parse_args().final)
