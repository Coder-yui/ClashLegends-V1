"""Resolve gameplay windups independently of animation length and castFrame."""
from decimal import Decimal
import re

# Common and all 16 Map11 GameModeConstants objects, Taiwan 16.24.8451217.
# See docs/battle/复核证据/2026-12-13/潘森/原版普攻时序.md.
DEFAULT_CAST = Decimal("0.30")
TOTAL = "mAttackTotalTime"
CAST = "mAttackCastTime"
OFFSET = "mAttackDelayCastOffsetPercent"
SCALE = "mAttackDelayCastOffsetPercentAttackSpeedRatio"
TIMING = {TOTAL, CAST, OFFSET, SCALE}


def parse_slots(text):
    """Preserve absent fields and explicit zeroes until the slot is resolved."""
    result = []
    for key in ("basicAttack", "extraAttacks", "critAttacks"):
        section = re.search(r"^        " + key + r": (?:embed|list\[embed\]) = "
                            r"((?:AttackSlotData )?\{(?: \}|.*?^        \}))", text, re.M | re.S)
        if not section:
            if key == "basicAttack":
                raise ValueError("Missing basicAttack")
            continue
        for block in re.findall(r"AttackSlotData \{((?: \}|.*?^ +\}))", section[1], re.M | re.S):
            fields = dict(re.findall(r'(\w+): option\[\w+\] = \{ "?([^"} ]+)"? \}', block))
            unknown = set(re.findall(r"^ +(\w+):", block, re.M)) - set(fields)
            unknown |= fields.keys() - TIMING - {"mAttackName", "mAttackProbability"}
            if unknown:
                raise ValueError(f"Review AttackSlotData {unknown}")
            timing = {k: Decimal(v) for k, v in fields.items() if k in TIMING}
            result.append((key, fields.get("mAttackName"), timing))
    if not result or result[0][0] != "basicAttack":
        raise ValueError("Missing AttackSlotData")
    return result


# Named animations without their own timing slot. The projectile/spell owner may
# differ from the attacking body. New names must be reviewed before importing.
USE_BODY = {
    "EkkoBasicAttackP1", "EkkoBasicAttackP2", "EkkoBasicAttackP3",
    "GnarBigAttackTower", "JayceRangedAttack", "JayceRangedAttack2",
    "SamiraBasicAttackMelee", "SamiraBasicAttackMelee2",
    "SionBasicAttackTower", "SionBasicAttackTower2",
    "BelvethVoidlingMeleeAttack", "BelvethVoidlingRangedAttack", "LuluFaerie",
    "ShacoBoxSpell", "ZyraQPlantMissile", "ZyraEPlantAttack", "ZyraEPlantAttack2",
    "TwitchSprayAndPrayAttack",
    "JaycePassiveMeleeAttack", "JaycePassiveRangedAttack", "JayceHyperChargeRangedAttack",
    "PowerFistAttack", "GarenQAttack", "RekSaiQAttack", "RekSaiQAttack2", "RekSaiQAttack3",
    "YorickQAttack", "SionBasicAttackPassive", "SionBasicAttackPassive2",
    "HecarimRapidSlash", "DariusExecute", "SivirQMissile", "TeemoQ", "ZiggsQ", "IllaoiMinion",
}


def resolve_slot(fields, inherited=None):
    """Resolve a slot against its parent's computed values, never its raw fields."""
    if fields.get(TOTAL, 0) > 0 and fields.get(CAST, 0) > 0:
        # A complete pair also resets an omitted speed modifier to one.
        return (fields[CAST] / fields[TOTAL], fields.get(SCALE, Decimal(1)),
                f"{fields[CAST]}/{fields[TOTAL]}")
    ratio, scale, formula = inherited or (DEFAULT_CAST, Decimal(1), str(DEFAULT_CAST))
    if OFFSET in fields:
        ratio = max(Decimal(0), DEFAULT_CAST + fields[OFFSET])
        formula = f"{DEFAULT_CAST}{fields[OFFSET]:+}"
    return ratio, fields.get(SCALE, scale), formula


class AttackSlots:
    def __init__(self, owner, text):
        self.owner = owner
        self.slots = parse_slots(text)
        self.base = resolve_slot(self.slots[0][2])

    def windup(self, name, spell):
        # A crit slot can repeat a non-crit name (Xin Zhao). Prefer the
        # ordinary slot unless the reference is exclusively a crit entry.
        matches = [(kind, data) for kind, key, data in self.slots
                   if key and key.lower() == name.lower()]
        kind, own = matches[0] if matches else ("basicAttack", {})
        if not matches:
            if name in USE_BODY:
                kind = "项目映射本体基础槽"
            elif not re.fullmatch(self.owner + r"BasicAttack\d*", name, re.I):
                raise ValueError(f"Unreviewed attack {self.owner}/{name}")
            elif name[-1].isdigit():
                kind = "同类动作共用基础槽"

        # Only an explicit attack override on the selected spell can replace
        # its slot. Generic spell cast times and animation markers cannot.
        if "mOverrideAttackTime:" in spell:
            override = re.search(r"mOverrideAttackTime: pointer = OverrideAttackTimeData \{"
                                 r"(.*?)^            \}", spell, re.M | re.S)
            value = override and re.search(r"^                mCastTimePercent: f32 = (\S+)", override[1], re.M)
            if not value or not 0 < Decimal(value[1]) <= 1:
                raise ValueError(f"Review attack override {self.owner}/{name}")
            return Decimal(value[1]), f"{name} mOverrideAttackTime.mCastTimePercent {value[1]}"

        ratio, scale, formula = self.base
        if kind in ("extraAttacks", "critAttacks"):
            ratio, scale, formula = resolve_slot(own, self.base)
            if own.get(TOTAL, 0) <= 0 or own.get(CAST, 0) <= 0:
                if CAST in own or TOTAL in own:
                    kind += " 时间对无效"
                if OFFSET not in own:
                    kind += " 继承基础槽"
        if scale != 1:
            formula += f"（原攻速修正 {scale}）"
        return ratio, f"{self.owner} {kind} {formula}"
