"""Refresh the self-contained lobby catalog and WebP assets from local source projects.

Run with Python 3 and Pillow. The source checkouts are only read during import.
"""
import hashlib
import json
from pathlib import Path
import re

from card_damage_text import apply_damage_text
from PIL import Image, ImageOps


ROOT = Path(__file__).resolve().parents[1]
WEBSITE = ROOT.parent / "ClashLegendsWeb"
PROMO = ROOT.parent / "ClashLegends-promo-materials"
MEDIA = ROOT / "web/public/media"
CATALOG = ROOT / "content/catalog.json"

DEFAULT_DECK = ["garen", "freeze", "melee_minion_squad", "tombstone",
                "ashe", "xin", "teemo", "gnar"]


def save_art(source: Path, filename: str, bounds: tuple[int, int], quality: int) -> str:
    with Image.open(source) as image:
        image = ImageOps.exif_transpose(image)
        image.thumbnail(bounds, Image.Resampling.LANCZOS)
        image.save(MEDIA / filename, "WEBP", quality=quality, method=6)
    return "/play/media/" + filename


def public_card(card: dict, previous_skills: dict, rule: dict) -> dict:
    card_id = card["id"]
    skills = []
    for skill in card["skills"]:
        # Compiled legacy options are positional. Give each canonical ability an
        # explicit, card-scoped key which survives deck/option reordering.
        slug = re.sub(r"[^a-z0-9]+", "-", skill["name"]["en"].lower()).strip("-")
        key = card_id + "." + slug
        if card_id == "heal" and key != "heal.overheal":
            continue
        skills.append({
            "image": previous_skills.get(key, {}).get("image", "/play/media/battle/" + key + ".webp"),
            "id": key,
            "name": skill["name"]["zh"],
            "description": (
                "切换武器并重置旧普攻后摇，换枪时可以移动，不能攻击；机枪命中叠攻速，换武器清空层数。"
                if key == "jinx.switcheroo" else skill["description"]["zh"]
            ),
        })
    if len({skill["id"] for skill in skills}) != len(skills):
        raise ValueError(f"Duplicate skill key for {card_id}")
    image = WEBSITE / "public" / card["image"].lstrip("/")
    result = {
        "id": card_id,
        "name": card["name"]["zh"],
        "description": card["description"]["zh"],
        "type": rule["type"],
        "cost": rule["cost"],
        "image": save_art(image, card_id + ".webp", (300, 420), 80),
        "skills": skills,
    }
    if card_id == "pantheon":
        result["description"] = "可在河道外的全图合法地面部署，飞矛落地和滑行各造成一次范围伤害，普攻积攒红怒强化长枪。"
    if card_id == "inhibitor":
        ability = rule["active_skills"][0]
        skills[0]["description"] = (
            f"施放时消耗{ability['cost']}金币，{ability['impact_delay']:g}秒后召唤1个可立即行动的超级兵。"
            "眩晕期间召唤继续，冰冻或凝滞会打断召唤，已花费的金币不返还。主动召唤不推进被动波次。"
        )
    if card_id == "heal":
        amount = rule["heal_amount"]
        ability = rule["active_skills"][0]
        result["description"] = f"标记目标区域，{rule['spell_windup']:g}秒后为圈内友方部队各回复{amount}点生命。"
        skills[0]["image"] = previous_skills.get("heal.overheal", {}).get("image", "/play/media/battle/heal_1.webp")
        skills[0]["description"] = (
            f"治疗量提高至{amount * ability['heal_multiplier']:g}点，每个目标溢出的治疗量全额转为护盾，"
            f"持续{ability['shield_duration']:g}秒。"
        )
    if rule.get("spell_kind") == "mirror":
        result["costLabel"] = "随上张牌"
    return result


def main():
    raw = json.loads((WEBSITE / "content/catalog.json").read_text())
    MEDIA.mkdir(parents=True, exist_ok=True)
    previous = json.loads(CATALOG.read_text()) if CATALOG.exists() else {"cards": []}
    previous_skills = {s["id"]: s for c in previous["cards"] for s in c["skills"]}
    rules = json.loads((ROOT / "content/battle_rules.json").read_text())
    sources = {card["id"]: card for card in raw["cards"]}
    published = {card["id"]: card for card in previous["cards"]}
    cards = []
    # Preserve V1's published order, skill IDs, descriptions and V1-only cards.
    # The reference site supplies artwork and initial copy for new cards.
    for key in dict.fromkeys([*published, *rules]):
        if key not in rules or rules[key].get("selectable") is False:
            continue
        rule = rules[key]
        if key in published:
            card = published[key]
            card.update(cost=rule["cost"], type=rule["type"])
            if key in sources:
                image = WEBSITE / "public" / sources[key]["image"].lstrip("/")
                card["image"] = save_art(image, key + ".webp", (300, 420), 80)
        else:
            card = public_card(sources[key], previous_skills, rule)
        if {s["id"] for s in card["skills"]} != {s["id"] for s in rule.get("active_skills", [])}:
            raise ValueError(f"Review skill migration for {key}")
        apply_damage_text(card, key, rules)
        cards.append(card)
    ids = {card["id"] for card in cards}
    if len(cards) != len(ids) or not set(DEFAULT_DECK) <= ids:
        raise ValueError("Invalid card IDs or default deck")

    # Existing released skill IDs can be referenced by saved presets. Changes
    # require an explicit migration, even if they arose from copy edits.
    new = {s["id"] for c in cards for s in c["skills"]}
    # room_deck maps the retired global heal to the surviving overheal choice.
    removed = previous_skills.keys() - new - {"heal.empowered-heal"}
    if removed:
        raise ValueError(f"Skill migration required: {sorted(removed)}")

    shared = PROMO / "00-公共素材"
    rift = save_art(shared / "竞技场与建筑图片/arena_cinematic_concept_16x9.png",
                    "rift.webp", (960, 540), 82)
    save_art(PROMO / "Video03-技能介绍/02-原始素材/sett_haymaker_skill_cover_16x9.png",
             "lobby.webp", (1500, 844), 85)
    save_art(shared / "Logo与品牌/ClashLegends-App图标-水晶王冠.png",
             "crest.webp", (136, 136), 86)

    content = {
        "cards": cards,
        "modes": [{"id": "classic", "name": "经典模式", "mapIds": ["rift"]}],
        "maps": [{"id": "rift", "name": "晴昼峡谷", "image": rift}],
        "defaultDeck": DEFAULT_DECK,
    }
    digest = hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()
    version = f"{raw['sourceCommit'][:8]}-{digest[:12]}"
    CATALOG.parent.mkdir(parents=True, exist_ok=True)
    CATALOG.write_text(json.dumps({"version": version, **content},
                                  ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
