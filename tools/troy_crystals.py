"""Translate the classic SRU crystal and minion TROY emitters to evaluator fields."""
import configparser
import re
from pathlib import Path
import subprocess
import sys


def hashed(name):
    h = 2166136261
    for byte in name.lower().encode():
        h = ((h ^ byte) * 16777619) & 0xffffffff
    return f"0x{h:08x}"


def struct(name, **fields):
    return dict(type="struct", classHash=hashed(name), **{"class": None}, object=None,
                fields=[dict(hash=hashed(k), name=None, value=v) for k, v in fields.items()])


def array(items):
    return dict(type="container", items=list(items))


def value(numbers):
    if len(numbers) == 1:
        return dict(type="number", value=numbers[0])
    return dict(type="vector", values=numbers)


def numbers(text):
    return list(map(float, text.split()))


def curve(part, key, divisor=1):
    base = [n / divisor for n in numbers(part[key])]
    keys = [numbers(part[key + str(i)]) for i in range(1, 10) if key + str(i) in part]
    dyn = {}
    if keys:
        dyn["times"] = array(value(row[:1]) for row in keys)
        dyn["values"] = array(value([a*b for a, b in zip(base, row[1:])]) for row in keys)
    tables = []
    lanes = "xyza" if key != "e-rgba" else "rgba"
    for ch in range(len(base)):
        prefix = key + (lanes[ch] if len(base) > 1 else "") + "p"
        if len(base) == 1 and prefix + "1" not in part and key + "xp1" in part:
            prefix = key + "xp"
        # Rotation angle keys are named e-rotation1P1, etc.
        rows = [numbers(part[prefix + str(i)]) for i in range(1, 10) if prefix + str(i) in part]
        tables.append(struct("VfxProbabilityTableData", keyTimes=array(value(r[:1]) for r in rows),
                             keyValues=array(value(r[1:]) for r in rows)))
    if any(f["value"]["items"] for t in tables for f in t["fields"]):
        dyn["probabilityTables"] = array(tables)
    typ = {1: "Float", 2: "Vector2", 3: "Vector3", 4: "Color"}[len(base)]
    return struct("Value" + typ, constantValue=value(base),
                  **({"dynamics": struct("VfxAnimated" + typ + "VariableData", **dyn)} if dyn else {}))


def emitter(name, part, remaps, extended):
    # Legacy Troy permits keyed values without a base multiplier.
    if extended:
        part = dict(part)
        # Troy's -1 emitter life means "while attached"; the BIN model uses an absent end.
        if part.get("e-life") is not None and float(part["e-life"]) < 0:
            del part["e-life"]
        for key, default in (("p-xrgba", "1 1 1 1"), ("p-xscale", "1 1 1")):
            if key + "1" in part:
                part.setdefault(key, default)
        if "p-offset" in part:
            part.setdefault("p-postoffset", "0 0 0")

    def asset(key):
        path = part[key].strip('"').lower()
        return dict(type="asset", path=remaps.get(path, path), asset=None)

    fields = dict(emitterName=dict(type="string", value=name))
    for src, dst in {
        "e-life": "lifetime", "e-timeoffset": "timeBeforeFirstEmission", "e-linger": "emitterLinger",
        "rendermode": "blendMode", "pass": "pass", "flag-disable-z": "miscRenderFlags",
    }.items():
        if src in part:
            fields[dst] = value(numbers(part[src]))
    for src, dst in {"single-particle": "isSingleParticle", "uniformscale": "isUniformScale",
                     "e-local-orient": "isLocalOrientation", "p-backfaceon": "disableBackfaceCull"}.items():
        if src in part:
            fields[dst] = dict(type="bool", value=bool(int(part[src])))
    for src, dst in {
        "e-rate": "rate", "p-life": "particleLifetime", "p-scale": "birthScale0",
        "p-quadrot": "birthRotation0", "p-xscale": "scale0", "p-xrgba": "Color",
        "p-vel": "birthVelocity", "p-accel": "birthAcceleration", "p-drag": "birthDrag",
        "p-orbitvel": "birthOrbitalVelocity", "p-worldaccel": "worldAcceleration",
        "p-bindtoemitter": "bindWeight", "e-uvoffset": "birthUVOffset",
        "p-uvscroll-rgb": "particleUVScrollRate", "e-rgba": "birthColor",
    }.items():
        if src in part:
            fields[dst] = curve(part, src, 255 if src == "e-rgba" else 1)
    if extended:
        for key, field in (("p-texdiv", "texDiv"), ("p-texdiv-mult", "texDivMult"),
                           ("p-startframe", "startFrame"), ("p-numframes", "numFrames"),
                           ("p-framerate", "frameRate"), ("p-coloroffset", "colorLookUpOffsets"),
                           ("p-colorscale", "colorLookUpScales"), ("p-linger", "particleLinger"),
                           ("e-color-modulate", "modulationFactor"), ("e-alpharef", "alphaRef"),
                           ("p-uvmode", "uvMode")):
            if key in part:
                fields[field] = value(numbers(part[key]))
        if part.get("p-uvscroll-no-alpha") == "1":
            fields["uvMode"] = value([2])
        if part.get("p-vecalign") == "1":
            fields["isDirectionOriented"] = dict(type="bool", value=True)
        if "p-vec-velocity-scale" in part:
            fields["directionVelocityScale"] = value(numbers(part["p-vec-velocity-scale"]))
        for key, field in (("p-randomstartframe", "isRandomStartFrame"), ("p-local-orient", "particleIsLocalOrientation")):
            if key in part:
                fields[field] = dict(type="bool", value=bool(int(part[key])))
        for key, field in (("p-rgba", "particleColorTexture"), ("p-meshtex-mult", "textureMult")):
            if key in part:
                fields[field] = asset(key)
        for key, field in (("p-uvscroll-rgb-mult", "ParticleIntegratedUvScrollMult"), ("p-rotvel", "birthRotationalVelocity0")):
            if key in part:
                fields[field] = curve(part, key)
        if "p-colortype" in part:
            x, y = numbers(part["p-colortype"])
            fields.update(colorLookUpTypeX=value([x]), colorLookUpTypeY=value([y]))
        flex = {field: value(numbers(part[key])) for key, field in
                (("p-flexscale", "scaleBirthScaleByBoundObjectSize"), ("p-flexoffset", "scaleEmitOffsetByBoundObjectSize"))
                if key in part}
        if flex:
            fields["FlexShapeDefinition"] = struct("VfxFlexShapeDefinitionData", **flex)
    if "p-quadrot" in part:
        fields["isRotationEnabled"] = dict(type="bool", value=True)
    if part.get("p-texture-mode") == '"clamp"':
        fields["texAddressModeBase"] = value([2])
    if "p-offset" in part:
        rotations = [f"e-rotation{i}" for i in (1, 2) if f"e-rotation{i}" in part]
        fields["SpawnShape"] = struct("VfxShapeLegacy", emitOffset=curve(part, "p-offset"),
            birthTranslation=curve(part, "p-postoffset"), emitRotationAngles=array(curve(part, k) for k in rotations),
            emitRotationAxes=array(value(numbers(part[k+"-axis"])) for k in rotations))
    if "e-shape-name" in part:
        fields["emissionMeshName"] = asset("e-shape-name")
    kind = int(part.get("p-type", 0))
    mesh = {}
    if kind == 3:
        mesh["mMesh"] = struct("VfxMeshDefinitionData", mSimpleMeshName=asset("p-mesh"))
    fields["primitive"] = struct("VfxPrimitive" + {0: "CameraQuad", 1: "ArbitraryQuad", 2: "Ray", 3: "Mesh", 11: "AttachedMesh"}[kind], **mesh)
    fields["texture"] = asset("p-meshtex" if kind in (3, 11) else "p-texture")
    return struct("VfxEmitterDefinitionData", **fields)


def read_troy(path, recipe):
    decoder = Path.home() / "Tools/lolpytools/troybin2troy.py"
    config = configparser.ConfigParser(interpolation=None)
    config.read_string(subprocess.check_output([sys.executable, decoder, path], text=True))
    remaps = {}
    if recipe.get("teamRecolor"):
        for row in config["UNKNOWN_HASHES"].values():
            parts = row.strip('"').lower().split(", ")
            if len(parts) == 3 and parts[0] == "teamrecolor":
                remaps[parts[1]] = parts[2]
    names = [v.strip('"') for k, v in config["System"].items() if re.fullmatch(r"grouppart[0-9]+", k)]
    root = struct("VfxSystemDefinitionData", complexEmitterDefinitionData=array(
        emitter(name, config[name], remaps, recipe.get("minionCombat", False)) for name in names))
    return dict(entry=hashed(recipe["entry"]), name=recipe["entry"], classHash=root["classHash"],
                **{"class": None}, root=root, materials=[])
