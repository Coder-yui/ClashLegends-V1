"""Restore Skin0 parts omitted by the idle-pose export but used by battle clips."""
from copy import deepcopy
import struct

from lol_client import CLIENT_ROOT, WAD_ROOT
from source_glb import Model


# Material overrides in the four Skin0.bin files. Use an existing texture slot
# where two parts share one skin texture. No new model or animation pack.
PARTS = {
    "gwen": {"Doll": "gwen_base_main_doll_tx_cm.tex", "Needle": "Scissors"},
    "ivern": {
        "Ivern_Wall_Of_Grass_Mat": "ivernwallofgrass.tex",
        "IvernSquirrel_mat": "ivernsquirrel_tx_cm.tex",
    },
    "samira": {"Pistol_Blur": "Pistol2", "Revolver_Blur": "Revolver2"},
    "teemo": {"Mushroom": "teemo_base_mushroom_tx_cm.tex"},
}


def read(model, index):
    a = model.doc["accessors"][index]
    v = model.doc["bufferViews"][a["bufferView"]]
    start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
    size = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
    row = struct.Struct("<" + {5121: "B", 5123: "H", 5125: "I", 5126: "f"}[a["componentType"]] * size)
    return [row.unpack_from(model.data, start + i * v.get("byteStride", row.size)) for i in range(a["count"])]


def append(body, native, part, material, scale):
    """Bind just the selected primitive to the existing skeleton by joint name."""
    def joints(model):
        skin, = model.doc["skins"]
        return [model.doc["nodes"][i]["name"].lower() for i in skin["joints"]]

    # The prepared Ivern rig uses the earlier names for the same two
    # consecutive torso joints between Sqr_Root and Sqr_Head.
    aliases = {"sqr_spine1": "sqr_spine", "sqr_spine2": "sqr_chest"}
    source, target = joints(native), joints(body)
    bones = {name: i for i, name in enumerate(target)}
    attrs = part["attributes"]
    positions = read(native, attrs["POSITION"])
    xyz = [value * factor for point in positions for value, factor in zip(point, scale)]
    uv = [value for pair in read(native, attrs["TEXCOORD_0"]) for value in pair]
    weights = read(native, attrs["WEIGHTS_0"])
    ids = read(native, attrs["JOINTS_0"])
    indices = [i for i, in read(native, part["indices"])]
    if max(indices) >= len(positions) or not len(ids) == len(weights) == len(positions):
        raise ValueError("Invalid event surface " + material["name"])
    if scale[0] < 0:
        indices[1::3], indices[2::3] = indices[2::3], indices[1::3]

    def add(values, component, format, shape, count):
        data = struct.pack("<" + format * len(values), *values)
        return body.add("accessors", dict(bufferView=body.view(data), componentType=component, type=shape, count=count))

    remapped = [
        bones[aliases.get(source[i], source[i])] if weight else 0
        for row, factors in zip(ids, weights) for i, weight in zip(row, factors)
    ]
    body.doc["meshes"][0]["primitives"].append({
        "attributes": {
            "POSITION": body.accessor(xyz, 3),
            "TEXCOORD_0": body.accessor(uv, 2),
            "WEIGHTS_0": add([w for row in weights for w in row], 5126, "f", "VEC4", len(ids)),
            "JOINTS_0": add(remapped, 5123, "H", "VEC4", len(ids)),
        },
        "indices": add(indices, 5123, "H", "SCALAR", len(indices)),
        "material": body.add("materials", material),
    })


def restore(asset, body, work):
    from import_review_animations import command, extract

    parts = PARTS[asset]
    work.mkdir(parents=True, exist_ok=True)
    base = f"assets/characters/{asset}/skins/base/"
    mesh = base + asset + "_base"
    wad = WAD_ROOT / "Champions" / (asset.title() + ".wad.client")
    textures = {base + t for t in parts.values() if t.endswith(".tex")}
    extract(wad, work, [mesh + ".skn", mesh + ".skl", *textures])
    command("lol2gltf", "skn2gltf", "-m", work / (mesh + ".skn"), "-s", work / (mesh + ".skl"),
            "-g", work / "raw.glb")
    native = Model(work / "raw.glb")
    surfaces = {native.doc["materials"][p["material"]]["name"]: p for p in native.doc["meshes"][0]["primitives"]}
    materials = {m["name"]: m for m in body.doc["materials"]}
    # Same unit and axis conversion as bind_native in import_review_animations.
    scale = (-.0085, .0085, .0085) if asset == "samira" else (1, 1, 1)
    if asset == "gwen":
        materials["Scissors_A_Smear"]["alphaMode"] = "BLEND"
    for name, texture in parts.items():
        if name in materials:
            raise ValueError(f"{asset} already includes {name}, check the source export")
        if texture.endswith(".tex"):
            png = work / (name + ".png")
            command("ltk-tex-utils", "decode", work / (base + texture), "-o", png)
            image = body.add("images", dict(bufferView=body.view(png.read_bytes()), mimeType="image/png"))
            slot = body.add("textures", {"source": image})
            material = {"extensions": {"KHR_materials_unlit": {}}, "doubleSided": True,
                        "pbrMetallicRoughness": {"baseColorTexture": {"index": slot}, "metallicFactor": 0}}
        else:
            material = deepcopy(materials[texture])
        if name.endswith("_Blur"):
            material.update(alphaMode="BLEND", doubleSided=True)
        material["name"] = name
        append(body, native, surfaces[name], material, scale)


def restore_event_surfaces(asset, body, work, export):
    if asset in PARTS:
        (export / "content-metadata.json").write_bytes((CLIENT_ROOT / "Game/content-metadata.json").read_bytes())
        restore(asset, body, work / "event-surfaces" / asset)
