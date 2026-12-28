"""Make V1 particle assets directly from the LoL install. No reference game is required."""

import argparse
import fcntl
from collections import defaultdict
from contextlib import contextmanager
import gzip
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
from troy_crystals import read_troy

from lol_client import CLIENT_ROOT

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "web/public/media/vfx"
REVISION = "712ddd1ecf725b6fc45aff7e629ee63e8137f13e"


def compact(data):
    return json.dumps(
        data, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


@contextmanager
def publishing_lock():
    lock = Path(tempfile.gettempdir()) / ("clash-vfx-" + sha(str(ROOT).encode())[:16] + ".lock")
    with lock.open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def replace_file(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        temporary = Path(f.name)
    temporary.chmod(0o644)
    temporary.replace(path)


def asset(data, extension):
    name = sha(data)[:24] + extension
    file = OUTPUT / name
    if not file.exists():
        replace_file(file, data)
    return name


def texture_key(data):
    from PIL import Image
    with Image.open(BytesIO(data)) as image:
        # Only compare plain eight-bit textures. Colour profiles, palettes and
        # animation metadata can change how the browser renders the same samples.
        if data[24] == 8 and image.mode in ("RGB", "RGBA") and not image.info and image.n_frames == 1:
            return image.size, sha(image.convert("RGBA").tobytes())
    return sha(data)


class PublishedTextures:
    def __init__(self):
        self.by_pixels = None

    def publish(self, png):
        data = png.read_bytes()
        name = sha(data)[:24] + ".png"
        if (OUTPUT / name).is_file():
            return name
        if self.by_pixels is None:
            self.by_pixels = {texture_key(f.read_bytes()): f.name for f in sorted(OUTPUT.glob("*.png"))}
        key = texture_key(data)
        if key not in self.by_pixels:
            self.by_pixels[key] = asset(data, ".png")
        return self.by_pixels[key]


def entry_hash(name):
    if name.startswith("0x"):
        return int(name, 16)
    h = 2166136261
    for c in name.lower().encode():
        h = ((h ^ c) * 16777619) & 0xFFFFFFFF
    return h


def bind_skin_transitions(header, names, wad_index):
    """Resolve reviewed material-only emitters against the source skin WAD."""
    def field(node, key):
        hashed = f"0x{entry_hash(key):08x}"
        return next((row["value"] for row in node["fields"] if row["hash"] == hashed), {})

    paths = {h: path for path, h in wad_index.items()}
    root = header["definition"]["root"]
    emitters = [item for key in ("complexEmitterDefinitionData", "simpleEmitterDefinitionData")
                for item in field(root, key).get("items", [])]
    for name in names:
        layer, = (l for l in header["layers"] if l["name"] == name)
        emitter, = (e for e in emitters if field(e, "emitterName").get("value") == name)
        override, = field(emitter, "materialOverrideDefinitions")["items"]
        if layer.get("texturePath") or not layer.get("colorPath"):
            raise ValueError(f"Unexpected skin transition inputs for {name}")
        layer.update(
            quadType=11, billboard=False, attachedMaterial=True,
            texturePath=paths[field(override, "baseTexture")["path"]],
            multPath=paths[field(override, "transitionTexture")["path"]],
            skinTransition=dict(
                sample=field(override, "transitionSample")["value"],
                seconds=field(field(emitter, "particleLifetime"), "constantValue")["value"],
            ),
        )


def remapped_paths(root, paths, wad_index):
    def field(node, key):
        hashed = f"0x{entry_hash(key):08x}"
        return next(row["value"] for row in node["fields"] if row["hash"] == hashed)

    sources = {wad_index[path.lower()]: path for path in paths if path.lower() in wad_index}
    archive_hashes = set(wad_index.values())
    replacements = {}
    for pair in field(root, "assetRemappingTable")["items"]:
        old = field(pair, "oldAsset")["path"]
        if old not in sources and old in archive_hashes:
            continue  # Native tables may also cover unused skin assets.
        if old not in sources:
            raise ValueError(f"Unresolved native asset remap {old}")
        replacements[sources[old]] = field(pair, "newAsset")["value"]
    return replacements


def command(*args, cwd=None):
    result = subprocess.run(list(map(str, args)), capture_output=True, cwd=cwd)
    if result.returncode:
        raise RuntimeError(
            result.stderr.decode()[-4000:] or result.stdout.decode()[-4000:]
        )
    return result.stdout


def colored_scb(path):
    """Expand SCB 3.2 face corners, retaining native vertex RGBA across UV seams."""
    data = path.read_bytes()
    # Earlier SCB layouts have no per-vertex RGBA block. Use their GLB geometry.
    if data[:12] == b"r3d2Mesh" + struct.pack("<HH", 2, 2):
        return None
    if data[:12] != b"r3d2Mesh" + struct.pack("<HH", 3, 2):
        raise ValueError(f"Expected a version 3.2 SCB: {path}")
    count, faces = struct.unpack_from("<II", data, 140)
    if not struct.unpack_from("<I", data, 176)[0]:
        return None
    positions = list(struct.iter_unpack("<3f", data[180:180 + 12 * count]))
    color_start = 180 + 12 * count
    face_start = color_start + 4 * count + 12  # object center precedes the faces
    vertices, uv, rgba = [], [], []
    # SCB can append a separate RGB face-corner table after its indexed faces.
    # The vertex alpha used by particle meshes lives before the face records.
    face_end = face_start + 100 * faces
    if len(data) < face_end:
        raise ValueError(f"Truncated SCB faces: {path}")
    for indices_and_uv in struct.iter_unpack("<3I64x6f", data[face_start:face_end]):
        indices = indices_and_uv[:3]
        for corner, index in enumerate(indices):
            vertices.extend(positions[index])
            uv.extend((indices_and_uv[3 + corner], indices_and_uv[6 + corner]))
            start = color_start + index * 4
            blue, green, red, alpha = data[start:start + 4]
            rgba.extend((red, green, blue, alpha))
    if len(vertices) != faces * 9:
        raise ValueError(f"Invalid SCB face count: {path}")
    return compact(dict(vertices=vertices, uv=uv, colors=rgba))


def mesh_json(glb):
    data = glb.read_bytes()
    size = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + size])
    blob = memoryview(data)[28 + size :]

    def values(index):
        a = doc["accessors"][index]
        view = doc["bufferViews"][a["bufferView"]]
        offset = view.get("byteOffset", 0) + a.get("byteOffset", 0)
        fmt = (
            "<"
            + {5121: "B", 5123: "H", 5125: "I", 5126: "f"}[a["componentType"]]
            * {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
        )
        stride = view.get("byteStride", struct.calcsize(fmt))
        return [
            struct.unpack_from(fmt, blob, offset + i * stride)
            for i in range(a["count"])
        ]

    positions, coords, colors = [], [], []
    for primitive in doc["meshes"][0]["primitives"]:
        attrs = primitive["attributes"]
        pts = values(attrs["POSITION"])
        uv = (
            values(attrs["TEXCOORD_0"])
            if "TEXCOORD_0" in attrs
            else [(0, 0)] * len(pts)
        )
        rgba = values(attrs["COLOR_0"]) if "COLOR_0" in attrs else None
        for (i,) in values(primitive["indices"]):
            positions.extend(pts[i])
            coords.extend(uv[i])
            color = rgba[i] if rgba else (1.0, 1.0, 1.0, 1.0)
            colors.extend(
                [round(v * 255) if isinstance(v, float) else v for v in color]
            )
            if len(color) == 3:
                colors.append(255)
    return compact(dict(vertices=positions, uv=coords, colors=colors))


WHITE_CUBEMAP = "assets/shared/particles/generic_white_cubemap.dds"
SKIN_CUBEMAPS = {"assets/shared/particles/test_drago_cubemap.dds",
                 "assets/shared/particles/generic_blue_cubemap.dds"}


def cube_strip(data):
    """Decode all six BC1 faces in DDS order (+X, -X, +Y, -Y, +Z, -Z)."""
    from PIL import Image
    height, width = struct.unpack_from("<II", data, 12)
    if (data[:4] != b"DDS " or data[84:88] != b"DXT1" or width != height or width % 4
            or struct.unpack_from("<I", data, 112)[0] & 0xfe00 != 0xfe00
            or struct.unpack_from("<I", data, 28)[0] > 1 or len(data) != 128 + width * height * 3):
        raise ValueError("Expected a complete single-level BC1 cubemap")
    strip = Image.new("RGBA", (width, height * 6))
    length = width * height // 2
    for face in range(6):
        start = 128 + face * length
        block = Image.frombytes("RGBA", (width, height), data[start:start + length], "bcn", 1)
        strip.paste(block, (0, face * height))
    return strip


class NativeAssets:
    def __init__(self, final, tools, scb, tmp):
        self.final, self.tools, self.scb, self.tmp = final, tools, scb, tmp
        self.indices, self.published = {}, {}
        self.textures = PublishedTextures()

    def index(self, wad):
        if wad not in self.indices:
            output = command(
                self.tools / "wadtools", "list", "-i", self.final / wad, "-F", "json"
            )
            items = json.JSONDecoder().raw_decode(
                output[output.index(b"{") :].decode()
            )[0]["chunks"]
            self.indices[wad] = {
                i["path"].lower(): i["hash"] for i in items if i.get("path")
            }
        return self.indices[wad]

    def publish(self, wad, names, mesh_colors=True, animated_meshes=()):
        resolved = {}
        todo = defaultdict(dict)
        # A shared SKN/SKL can be baked with different ANMs in different systems.
        # Cache all three dependencies under the clip that produced the poses.
        animated_meshes = set(animated_meshes)
        poses = {path: trio for trio in animated_meshes for path in trio}
        if len(poses) != sum(map(len, animated_meshes)):
            raise ValueError("Conflicting particle clips in a single system")
        for original in names:
            path = original.lower().replace("\\", "/")
            if (wad != "DATA.wad.client" and path != WHITE_CUBEMAP and path not in SKIN_CUBEMAPS
                    and Path(path).suffix in (".dds", ".tga", ".png")):
                path = str(Path(path).with_suffix(".tex"))
            for src in dict.fromkeys(
                [wad, "Global.wad.client", "Maps/Shipping/Map11.wad.client"]
            ):
                found = self.index(src).get(path)
                if found:
                    key = (src, path, mesh_colors and path.endswith(".scb"), poses.get(path))
                    resolved[original] = key
                    if key not in self.published:
                        todo[src][path] = found
                    break
            else:
                raise ValueError(f"{wad} missing native dependency {original}")
        for src, paths in todo.items():
            folder = self.tmp / "chunks" / Path(src).stem
            folder.mkdir(parents=True, exist_ok=True)
            command(
                self.tools / "wadtools",
                "extract",
                "-i",
                self.final / src,
                "-o",
                folder,
                "--hash",
                *paths.values(),
                "--stats=false",
            )
            models = [folder / p for p in paths if p.endswith(".scb")]
            if models:
                command("dotnet", self.scb, *models)
            animations = {}
            for skin, skeleton, clip in animated_meshes:
                if skin not in paths:
                    continue
                # Use only this emitter's clip, even if other ANMs share its WAD folder.
                with tempfile.TemporaryDirectory(dir=self.tmp) as temp:
                    work = Path(temp)
                    shutil.copyfile(folder / clip, work / Path(clip).name)
                    glb = work / "mesh.glb"
                    command(self.tools / "lol2gltf", "skn2gltf", "-m", folder / skin,
                            "-s", folder / skeleton, "-a", work, "-g", glb)
                    mesh = asset(command("node", ROOT / "tools/vfx/sample_particle_mesh.mjs", glb), ".mesh.json")
                animations.update(dict.fromkeys((skin, skeleton, clip), mesh))
            for p, h in paths.items():
                source = folder / p
                record = dict(wad=src, path=p, chunk=h, sha256=sha(source.read_bytes()))
                if p in animations:
                    record["file"] = animations[p]
                elif p.endswith(".dds"):
                    from PIL import Image
                    if p == WHITE_CUBEMAP:
                        # A single white sample replaces this cube in the shader.
                        # Verify all six 4x4 BC1 faces, not just the first PNG.
                        cube = source.read_bytes()
                        if (cube[:4] != b"DDS " or cube[84:88] != b"DXT1"
                                or struct.unpack_from("<II", cube, 12) != (4, 4)
                                or struct.unpack_from("<I", cube, 112)[0] & 0xfe00 != 0xfe00
                                or cube[128:] != b"\xff\xff\0\0\0\0\0\0" * 6):
                            raise ValueError("Expected the six solid white DDS faces")
                    png = source.with_suffix(".png")
                    if p in SKIN_CUBEMAPS:
                        cube_strip(source.read_bytes()).save(png)
                    else:
                        with Image.open(source) as texture:
                            texture.convert("RGBA").save(png)
                    record["file"] = self.textures.publish(png)
                elif p.endswith(".tex"):
                    png = source.with_suffix(".png")
                    command(self.tools / "ltk-tex-utils", "decode", source, "-o", png)
                    record["file"] = self.textures.publish(png)
                elif p.endswith(".scb"):
                    record["file"] = asset(
                        (colored_scb(source) if mesh_colors else None)
                        or mesh_json(source.with_suffix(".glb")), ".mesh.json"
                    )
                else:
                    raise ValueError("Unsupported source format " + p)
                self.published[src, p, mesh_colors and p.endswith(".scb"), poses.get(p)] = record
        return {original: self.published[key] for original, key in resolved.items()}


def build_live_runtime(ltk, tmp):
    # Ship a reproducible browser build of exactly the evaluator used at import time.
    bundle = tmp / "ltk-particles.js"
    command(ROOT / "web/node_modules/.bin/esbuild", ROOT / "tools/vfx/live.ts",
            "--bundle", "--platform=browser", "--format=esm", "--target=es2022",
            "--alias:@vfx=" + str(ltk / "src/modules/workshop/bin/vfx"),
            "--alias:@=" + str(ltk / "src"), "--alias:three=" + str(ROOT / "web/node_modules/three"),
            "--banner:js=/*! LTK Manager " + REVISION + ", GPL-3.0. See /play/licenses/ltk-manager.txt. Generated by tools/import_battle_effects.py. */",
            "--outfile=" + str(bundle), cwd=ltk)
    # esbuild labels an external entry with a checkout-relative path.
    entry_label = Path(os.path.relpath(ROOT / "tools/vfx", ltk)).as_posix()
    runtime = bundle.read_text().replace("// " + entry_label + "/", "// tools/vfx/")
    return runtime.encode()


def build(options, tmp):
    ltk = options.ltk.resolve()
    if command("git", "-C", ltk, "rev-parse", "HEAD").decode().strip() != REVISION:
        raise ValueError("Use LTK Manager revision " + REVISION)
    helper = ltk / "crates/ltk-manager-game/examples/clash_vfx.rs"
    if not options.reader:
        helper.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / "tools/vfx/read_systems.rs", helper)
        subprocess.run(
            [
                "cargo",
                "build",
                "--release",
                "--locked",
                "-p",
                "ltk-manager-game",
                "--example",
                "clash_vfx",
            ],
            cwd=ltk,
            check=True,
        )
    reader = options.reader or ltk / "target/release/examples/clash_vfx"
    compiler = tmp / "definition.mjs"
    command(
        ROOT / "web/node_modules/.bin/esbuild",
        ROOT / "tools/vfx/definition.ts",
        "--bundle",
        "--platform=node",
        "--format=esm",
        "--alias:@vfx=" + str(ltk / "src/modules/workshop/bin/vfx"),
        "--alias:@=" + str(ltk / "src"),
        "--alias:three=" + str(ROOT / "web/node_modules/three"),
        "--outfile=" + str(compiler),
    )
    version = json.loads((options.source / "Game/content-metadata.json").read_bytes())[
        "version"
    ]
    generator = sha(
        compiler.read_bytes()
        + Path(__file__).read_bytes()
        + (ROOT / "tools/vfx/read_systems.rs").read_bytes()
        + (ROOT / "tools/vfx/sample_particle_mesh.mjs").read_bytes()
    )
    final = options.source / "Game/DATA/FINAL"
    native = NativeAssets(final, options.tools, options.scb, tmp)
    recipes = json.loads((ROOT / "content/effect_recipes.json").read_bytes())
    groups = defaultdict(dict)
    for key, r in recipes.items():
        groups[r["wad"]][key] = r
    systems, provenance = {}, {}
    errors = []
    reader_digest = sha(reader.read_bytes())

    def stamp(path):
        stat = path.stat()
        return [str(path.resolve()), stat.st_size, stat.st_mtime_ns]

    for wad, group in groups.items():
        folder = tmp / Path(wad).stem
        folder.mkdir(exist_ok=True)
        requests = folder / "requests.json"
        entries = sorted({r["entry"] for r in group.values()})
        # The resolver names child links from the complete request set. Removing
        # a sibling entry can change the serialized tree of an existing recipe.
        requests.write_bytes(compact(entries))
        identity = dict(version=version, reader=reader_digest, wad=stamp(final / wad), entries=entries)
        if any("troy" in r for r in group.values()):
            identity.update(troy=sha((ROOT / "tools/troy_crystals.py").read_bytes()), recipes=group)
        tag = folder / "input.json"
        changed = not tag.exists() or json.loads(tag.read_bytes()) != identity
        if changed or not all(
            (folder / (f"{entry_hash(r['entry']):08x}.json")).exists()
            for r in group.values()
        ):
            if changed:
                for recipe in group.values():
                    (folder / (f"{entry_hash(recipe['entry']):08x}.json")).unlink(
                        missing_ok=True
                    )
            if all("troy" in r for r in group.values()):
                files = {r["troy"] for r in group.values()}
                chunks = native.index(wad)
                command(options.tools / "wadtools", "extract", "-i", final / wad, "-o", folder,
                        "--hash", *[chunks[p] for p in sorted(files)], "--stats=false")
                for r in group.values():
                    key = f"{entry_hash(r['entry']):08x}"
                    (folder / (key + ".json")).write_bytes(compact(read_troy(folder / r["troy"], r)))
                    (folder / (key + ".bin-hash")).write_text(chunks[r["troy"]])
            else:
                command(reader, final / wad, requests, folder)
            tag.write_bytes(compact(identity))
        for key, recipe in group.items():
            try:
                h = f"{entry_hash(recipe['entry']):08x}"
                tree = folder / (h + ".json")
                if not tree.exists():
                    raise ValueError(f"{key}: missing {recipe['entry']} in {wad}")
                marker = folder / (key.replace("/", "-") + ".built.json")
                if marker.exists():
                    saved = json.loads(marker.read_bytes())
                    deps = saved["source"]["dependencies"]
                    archives = {d["wad"] for d in deps}
                    valid_inputs = saved.get("inputs") == [
                        stamp(final / w) for w in sorted(archives)
                    ]
                    if (
                        not changed
                        and saved.get("generator") == generator
                        and valid_inputs
                        and saved["recipe"] == recipe
                        and (OUTPUT / saved["system"]["file"]).exists()
                        and all((OUTPUT / d["file"]).exists() for d in deps)
                    ):
                        systems[key] = saved["system"]
                        provenance[key] = saved["source"]
                        continue
                out = folder / "definition"
                command("node", compiler, tree, out, json.dumps(recipe))
                header = json.loads(out.with_suffix(".json").read_bytes())
                # Some Skin0 emitters omit the diffuse or even the mesh. Bind only
                # the reviewed draw slots and leave the original simulation tree intact.
                for name, slots in recipe.get("missingDrawAssets", {}).items():
                    matches = [layer for layer in header["layers"] if layer["name"] == name]
                    if len(matches) != 1:
                        raise ValueError(f"{key}/{name}: expected one emitter for missing draw assets")
                    layer = matches[0]
                    for slot, path in slots.items():
                        if slot not in ("texturePath", "meshPath") or layer.get(slot):
                            raise ValueError(f"{key}/{name}: unexpected fallback for {slot}")
                        layer[slot] = path
                        if slot == "meshPath":
                            layer["meshDraw"] = True
                if not header["layers"]:
                    raise ValueError(f"{key} contains no drawable native emitters")
                if recipe.get("skinTransitions"):
                    bind_skin_transitions(header, recipe["skinTransitions"], native.index(wad))
                paths = {
                    v
                    for layer in header["layers"]
                    for k, v in layer.items()
                    if k.endswith("Path") and v
                }
                replacements = remapped_paths(header["definition"]["root"], paths, native.index(wad)) if recipe.get("assetRemappingTable") else {}
                animated = [tuple(layer[k].lower() for k in ("meshPath", "skeletonPath", "animationPath"))
                            for layer in header["layers"] if layer.get("animationPath")]
                refs = native.publish(wad, sorted({replacements.get(p, p) for p in paths}),
                                      recipe.get("meshVertexColors", True), animated)
                for layer in header["layers"]:
                    if layer["name"] in recipe.get("meshPivotLayers", ()):
                        ref = refs[layer["meshPath"]]
                        source = tmp / "chunks" / Path(ref["wad"]).stem / ref["path"]
                        scb = source.read_bytes()
                        if scb[:12] != b"r3d2Mesh" + struct.pack("<HH", 3, 2):
                            raise ValueError(f"Expected SCB 3.2 center: {source}")
                        vertices = struct.unpack_from("<I", scb, 140)[0]
                        has_colors = struct.unpack_from("<I", scb, 176)[0]
                        offset = 180 + vertices * (16 if has_colors else 12)
                        layer["meshPivot"] = struct.unpack_from("<3f", scb, offset)
                    for k in list(layer):
                        if k.endswith("Path"):
                            path = layer.pop(k)
                            if path:
                                layer[k[:-4] + "File"] = refs[replacements.get(path, path)]["file"]
                    for uv in ("uv", "multUv"):
                        layer[uv] = {
                            k: v
                            for k, v in layer[uv].items()
                            if k in ("center", "flipU", "flipV", "addressMode")
                        }
                size_layers = header.pop("sizeLayers")
                head = compact(header)
                data = (
                    struct.pack("<4sII", b"CVFX", header["version"], len(head))
                    + head
                    + bytes(-len(head) % 4)
                )
                file = asset(gzip.compress(data, compresslevel=5, mtime=0), ".vfx.gz")
                systems[key] = dict(
                    file=file,
                    duration=header["duration"],
                    layers=len(header["layers"]),
                )
                if size_layers:
                    systems[key]["sizeLayers"] = size_layers
                provenance[key] = dict(
                    wad=wad,
                    entry=recipe["entry"],
                    entryHash=h,
                    binChunk=(folder / (h + ".bin-hash")).read_text(),
                    resolvedTreeSHA256=sha(tree.read_bytes()),
                    dependencies=list(refs.values()),
                )
                marker.write_bytes(
                    compact(
                        dict(
                            recipe=recipe,
                            system=systems[key],
                            source=provenance[key],
                            generator=generator,
                            inputs=[
                                stamp(final / w)
                                for w in sorted({d["wad"] for d in refs.values()})
                            ],
                        )
                    )
                )
            except (ValueError, RuntimeError) as e:
                errors.append(key + ": " + str(e))
                print(errors[-1], flush=True)
        print(wad, len(group), flush=True)
    if errors:
        raise ValueError("\n".join(errors))
    index = dict(version=1, sourceVersion=version, systems=systems)
    replace_file(ROOT / "web/src/generated/ltk-particles.js", build_live_runtime(ltk, tmp))
    replace_file(
        ROOT / "content/effect_provenance.json",
        compact(dict(toolRevision=REVISION, sourceVersion=version, systems=provenance))
        + b"\n",
    )
    replace_file(ROOT / "web/src/battle-effect-assets.json", compact(index) + b"\n")
    published = {s["file"] for s in systems.values()} | {
        d["file"] for origin in provenance.values() for d in origin["dependencies"]
    }
    for file in OUTPUT.iterdir():
        digest = file.name.split(".")[0]
        if (
            file.is_file()
            and file.name not in published
            and len(digest) == 24
            and sha(file.read_bytes()).startswith(digest)
        ):
            file.unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ltk", type=Path, required=True)
    parser.add_argument("--reader", type=Path)
    parser.add_argument(
        "--source", type=Path, default=CLIENT_ROOT
    )
    parser.add_argument(
        "--tools", type=Path, default=Path.home() / "Tools/lol-asset-tools/bin"
    )
    parser.add_argument(
        "--scb",
        type=Path,
        default=Path.home()
        / "Tools/lol-scb-export/bin/Debug/net10.0/lol-scb-export.dll",
    )
    parser.add_argument("--work", type=Path)
    options = parser.parse_args()
    OUTPUT.mkdir(exist_ok=True, parents=True)
    with publishing_lock():
        if options.work:
            options.work.mkdir(exist_ok=True, parents=True)
            build(options, options.work)
        else:
            with tempfile.TemporaryDirectory() as directory:
                build(options, Path(directory))
