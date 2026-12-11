"""Check published native definitions, dependency hashes and optional original WAD contents."""

import argparse
from collections import defaultdict
from fnmatch import fnmatchcase
import gzip
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tempfile

from lol_client import CLIENT_ROOT
from import_battle_effects import texture_key

ROOT = Path(__file__).resolve().parents[1]
MEDIA = ROOT / "web/public/media/vfx"


def check(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    return json.loads(path.read_bytes())


def bin_field(node, name):
    hashed = 2166136261
    for byte in name.lower().encode():
        hashed = ((hashed ^ byte) * 16777619) & 0xffffffff
    key = f"0x{hashed:08x}"
    return next((f["value"] for f in node.get("fields", ()) if f["hash"] == key), {})


def native_size_fields(root, emitter_key):
    # Each parent segment encodes the emitter index and its child slot.
    path = emitter_key.split(":")
    for depth, part in enumerate(path):
        emitters = [e for name in ("complexEmitterDefinitionData", "simpleEmitterDefinitionData")
                    for e in bin_field(root, name).get("items", ()) if e["type"] == "struct"]
        index, *slot = map(int, part.split("."))
        emitter = emitters[index]
        if depth + 1 == len(path):
            flex = bin_field(emitter, "FlexShapeDefinition")
            return {key: value for key, field in (("size", "scaleBirthScaleByBoundObjectSize"),
                                                  ("offset", "scaleEmitOffsetByBoundObjectSize"))
                    if (value := bin_field(flex, field).get("value"))}
        children = bin_field(bin_field(emitter, "childParticleSetDefinition"), "childrenIdentifiers")
        child = children["items"][slot[0]]
        root = bin_field(child, "effect")
        if root.get("type") != "struct":
            root = bin_field(child, "effectKey")


def verify(source, wadtools, reader=None, patterns=()):
    index = read_json(ROOT / "web/src/battle-effect-assets.json")
    recipes = read_json(ROOT / "content/effect_recipes.json")
    history = read_json(ROOT / "content/effect_provenance.json")
    systems = index["systems"]
    check(
        systems.keys() == recipes.keys() == history["systems"].keys(),
        "Different system lists",
    )
    selected = set(systems)
    if patterns:
        check(source and reader, "--system requires --source and --reader")
        selected = set()
        for pattern in patterns:
            matches = {name for name in systems if fnmatchcase(name, pattern)}
            check(matches, f"No published systems match {pattern}")
            selected.update(matches)
    if source:
        version = read_json(source / "Game/content-metadata.json")["version"]
        check(index["sourceVersion"] == history["sourceVersion"], "Published version differs from provenance")
        check(version == index["sourceVersion"] or reader,
              f"Client {version} differs from publication {index['sourceVersion']}. Supply --reader to compare definitions and dependencies.")
    files = set()
    inputs = defaultdict(dict)
    layers = 0
    published_trees = {}
    for key, system in systems.items():
        origin = history["systems"][key]
        check(
            origin["wad"] == recipes[key]["wad"]
            and origin["entry"] == recipes[key]["entry"],
            key,
        )
        dependencies = {d["file"] for d in origin["dependencies"]}
        if key in selected:
            for record in origin["dependencies"]:
                inputs[record["wad"]][record["chunk"]] = record
        files.add(system["file"])
        files.update(dependencies)
        with gzip.open(MEDIA / system["file"], "rb") as stream:
            magic, format_version, size = struct.unpack("<4sII", stream.read(12))
            check(magic == b"CVFX" and format_version == 2, key + " invalid native definition")
            header = json.loads(stream.read(size))
            stream.read(-size % 4)
            check(header["definition"]["root"]["type"] == "struct", key + " missing BIN tree")
            check(header["duration"] == system["duration"] and header["liveHz"] > 0, key + " invalid clock")
            if reader and key in selected:
                # Restore the reader's native JSON shape. The importer adds an asset URL
                # to resolved paths so the evaluator can bind their runtime textures.
                definition = header["definition"]
                pending = [definition]
                while pending:
                    node = pending.pop()
                    if isinstance(node, dict):
                        if node.get("type") == "asset" and node.get("path"):
                            check(node["asset"] == {"standaloneUrl": node["path"]}, key + " invalid asset reference")
                            node["asset"] = None
                        pending.extend(node.values())
                    elif isinstance(node, list):
                        pending.extend(node)
                published_trees[key] = definition
            keys = [layer["emitterKey"] for layer in header["layers"]]
            check(len(keys) == len(set(keys)), key + " duplicate emitter keys")
            check(not stream.read(1), key + " unexpected trailing payload")
        check(header["width"] == 40 and len(header["layers"]) == system["layers"], key)
        for layer_index, rule in system.get("sizeLayers", {}).items():
            check(0 <= int(layer_index) < len(header["layers"]), key + " unbound size rule")
            check(rule and rule.keys() <= {"size", "offset"}
                  and all(isinstance(v, (float, int)) and v > 0 for v in rule.values()),
                  key + " invalid size response")
        for i, layer in enumerate(header["layers"]):
            expected = native_size_fields(header["definition"]["root"], layer["emitterKey"])
            check(expected == system.get("sizeLayers", {}).get(str(i), {}),
                  f"{key}/{layer['name']} native size or offset differs")
        for layer in header["layers"]:
            bias = layer["depthBias"]
            check(len(bias) == 2 and all(isinstance(x, (int, float)) for x in bias),
                  key + " invalid polygon offset")
            check(isinstance(layer["pass"], int) and isinstance(layer["depthPushPull"], (int, float)),
                  key + " invalid depth priority or push")
            check(layer["groundLayer"] == (layer["rank"] < 0), key + " wrong ground phase")
            phases = layer["phases"]
            check(phases["colour"] in (None, "under", "over") and
                  (phases["colour"] is not None or phases["warpsEarly"] or phases["warpsLate"]),
                  key + " missing render phase")
            if layer["soft"]:
                check(set(layer["soft"]) == {"beginIn", "deltaIn", "beginOut", "deltaOut", "target"},
                      key + " incomplete soft depth")
            for field, value in layer.items():
                if field.endswith("File"):
                    check(value in dependencies, key + " untraced " + value)
        layers += len(header["layers"])
    texture_files = {}
    for file in files:
        data = (MEDIA / file).read_bytes()
        check(
            hashlib.sha256(data).hexdigest()[:24]
            == file.split(".")[0],
            file,
        )
        if file.endswith(".png"):
            key = texture_key(data)
            prior = texture_files.setdefault(key, file)
            check(prior == file, f"Duplicate published texture: {prior} and {file}")
    check(
        files == {f.name for f in MEDIA.iterdir() if f.is_file()},
        "Unreferenced published files",
    )
    companions = {}
    for manifest in ["pantheon-arrival-assets.json", "reksai-rock-assets.json"]:
        data = read_json(ROOT / "web/src" / manifest)
        if not patterns:
            for record in data["inputs"].values():
                inputs[data["wad"]][record["chunk"]] = record
        for file in data["files"].values():
            path = Path(file)
            if path.parent == Path("vfx"):
                check(path.name in files, str(path))
                continue
            companions[path.name] = MEDIA.parent / "arrival" / path.name
    check(set(companions.values()) == set((MEDIA.parent / "arrival").glob("*")), "Unreferenced companion files")
    for name, path in companions.items():
        check(hashlib.sha256(path.read_bytes()).hexdigest().startswith(name.split(".")[0]), name)
    if reader and not source:
        raise ValueError("--reader requires --source")
    if reader:
        # Re-resolve the named system inside the original BIN, including its
        # local links. Matching TEX bytes alone cannot detect a wrong emitter.
        groups = defaultdict(list)
        for name, origin in history["systems"].items():
            if recipe := recipes[name].get("troy"):
                if name not in selected:
                    continue
                from troy_crystals import read_troy
                with tempfile.TemporaryDirectory() as tmp:
                    subprocess.run([wadtools, "extract", "-i", source / "Game/DATA/FINAL" / origin["wad"],
                                    "-o", tmp, "--hash", origin["binChunk"], "--stats=false"], check=True,
                                   stdout=subprocess.DEVNULL)
                    expected = read_troy(Path(tmp) / recipe, recipes[name])
                    check(expected == published_trees.pop(name), name + " published TROY differs from WAD")
            else:
                groups[origin["wad"]].append((name, origin))
        with tempfile.TemporaryDirectory() as tmp:
            for wad, group in groups.items():
                if not any(name in selected for name, _ in group):
                    continue
                folder = Path(tmp) / Path(wad).stem
                folder.mkdir()
                request = folder / "requests.json"
                request.write_text(json.dumps([s["entry"] for _, s in group]))
                subprocess.run([reader, source / "Game/DATA/FINAL" / wad, request, folder], check=True)
                for name, origin in group:
                    if name not in selected:
                        continue
                    key = origin["entryHash"]
                    # A later client can move the same entry into a different merged BIN.
                    if version == origin.get("sourceVersion", history["sourceVersion"]):
                        check((folder / (key + ".bin-hash")).read_text() == origin["binChunk"], origin["entry"])
                    tree = (folder / (key + ".json")).read_bytes()
                    check(json.loads(tree) == published_trees.pop(name), name + " published BIN differs from WAD")
                    check(hashlib.sha256(tree).hexdigest() == origin["resolvedTreeSHA256"], origin["entry"])
        print(f"{len(selected)} original WAD system definitions verified against {version}")
    if source:
        with tempfile.TemporaryDirectory() as folder:
            for wad, records in inputs.items():
                output = Path(folder) / Path(wad).stem
                output.mkdir(exist_ok=True)
                subprocess.run(
                    [
                        wadtools,
                        "extract",
                        "-i",
                        source / "Game/DATA/FINAL" / wad,
                        "-o",
                        output,
                        "--hash",
                        *records.keys(),
                        "--stats=false",
                    ],
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
                for record in records.values():
                    raw = output / record["path"]
                    check(
                        hashlib.sha256(raw.read_bytes()).hexdigest()
                        == record["sha256"],
                        str(raw),
                    )
    print(
        f"{len(systems)} systems, {layers} emitters, {len(files)} published files verified"
    )
    if source:
        print(
            f"{sum(map(len, inputs.values()))} original WAD dependency chunks verified"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, nargs="?", const=CLIENT_ROOT, help="Compare with the installed client or the specified matching source build")
    parser.add_argument(
        "--wadtools",
        type=Path,
        default=Path.home() / "Tools/lol-asset-tools/bin/wadtools",
    )
    parser.add_argument("--reader", type=Path, help="Re-resolve every BIN system with the import reader")
    parser.add_argument("--system", action="append", default=[], metavar="PATTERN",
                        help="Compare matching system definitions and dependencies against the source (repeatable)")
    args = parser.parse_args()
    verify(args.source, args.wadtools, args.reader, args.system)
