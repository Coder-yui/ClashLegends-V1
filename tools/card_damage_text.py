"""Keep target-specific damage in imported Chinese card descriptions aligned with V1 rules."""
import re


def apply_damage_text(card, key, rules):
    for skill in card.get("skills", []):
        if skill.get("id") != key + ".hand-of-baron":
            continue
        text = skill["description"].split("强化炮车发射的炮弹")[0]
        text = re.sub(r"持续\s*[45]\s*秒", "持续至该单位离场", text)
        if "离场" not in text:
            text += "强化持续至该单位离场。"
        if key in ("siege_minion", "siege_minion_squad", "heavy_minion_squad"):
            radius = rules["siege_minion"]["active_skills"][0]["projectile_explosion_radius"]
            text += f"强化炮车发射的炮弹对主目标及半径 {radius:g} 内的其他敌人造成同额伤害。"
        skill["description"] = text
    if key == "apex_turret":
        s = rules[key]["active_skills"][0]
        text = (f"下一次普攻发射穿透激光，沿出弹方向扫过长 {s['length']:g}（{s['length']/40:g}格）、"
                f"宽 {s['width']:g}（{s['width']/40:g}格）的矩形区域。每个地面敌人只受一次 {s['damage']} 点伤害。激光不追踪、不爆炸。")
        for skill in card.get("skills", []):
            if skill["id"] == s["id"]:
                skill["description"] = f"{s['name']}：{text}" if "brief" in card else text
        card["brief" if "brief" in card else "description"] = (
            f"地面防守炮台，火焰炮弹命中时对半径 {rules[key]['splash_radius']:g} 内的地面敌人造成范围伤害。可将下一次普攻强化为穿透激光。")
    if key == "sun_disc":
        rule = rules[key]
        s = rule["active_skills"][0]
        text = (f"为半径 {rule['radius'] + s['radius']:g} 内的友方部队提供 {s['shield']} 点护盾，"
                f"持续 {s['shield_duration']:g} 秒。对建筑无效。")
        for skill in card.get("skills", []):
            if skill["id"] == s["id"]:
                skill["description"] = text if "brief" not in card else f"日耀庇护：{text}每个圆盘只能使用 1 次。"
        summary = (f"部署需要 {rule['deploy_time']:g} 秒，可远程攻击空中和地面目标。"
                   "选中敌我任一塔墟的九格之一，圆盘自动建在塔心，生命不随时间衰减。其他落点的占地不能与塔墟重叠。")
        if "brief" in card:
            card["brief"] = summary + "日耀庇护可为周围的友方部队提供护盾。"
        else:
            card.update(cost=rule["cost"], description=summary)
        values = {
            "碰撞半径": f"{rule['radius']:g}",
            "攻击间隔": f"{rule['interval']:.2f}秒",
            "每秒伤害": f"{rule['damage'] / rule['interval']:g}",
            "攻击距离": f"{rule['range']:g}（{rule['range'] / 40:.2f}格）",
            "部署时间": f"{rule['deploy_time']:g}秒",
        }
        for section in card.get("sections", []):
            attrs = section["attributes"]
            if not any(a["name"] == "部署时间" for a in attrs):
                attrs.append({"name": "部署时间"})
            for attr in attrs:
                if attr["name"] in values:
                    attr["value"] = values[attr["name"]]
    elif key == "jayce":
        fixed = rules[key]["transformed_stats"]["form_first_attack_structure_damage"]
        for field in ("description", "brief"):
            if field in card:
                card[field] = re.sub(r"对(?:塔与水晶|所有建筑)改为\d+", f"对所有建筑改为{fixed:g}", card[field])
    elif key == "gwen":
        rule = rules[key]
        text = (f"普攻与每次剪切附加目标最大生命值的 {rule['on_hit_max_health_ratio']:.0%}，"
                f"对所有建筑固定附加 {rule['on_hit_structure_damage']:g} 点。")
        if "brief" in card:
            card["brief"] = text
        if "description" in card:
            card["description"] = text + "可选连续剪切或阻挡圈外敌人的圣霭。"
        for passive in card.get("passives", []):
            if passive["name"] == "千穿百孔":
                passive["description"] = text
    elif key == "medium_lightning":
        duration = f"{rules[key]['stun_duration']:g}秒"
        for field in ("description", "brief"):
            if field in card:
                disabled = f"命中的防御塔与太阳圆盘失效{duration}"
                if field == "brief":
                    disabled += "，复用眩晕规则"
                card[field] = re.sub(r"命中的防御塔(?:与太阳圆盘)?失效[^。]*", disabled, card[field])
        for section in card.get("sections", []):
            for attr in section["attributes"]:
                if attr["name"] in ("防御塔失效", "防御塔 / 太阳圆盘失效"):
                    attr.update(name="防御塔 / 太阳圆盘失效", value=duration)
    elif key == "airdrop_bear":
        pulse = rules[key]["active_skills"][0]
        for skill in card["skills"]:
            skill["description"] = re.sub(r"灼烧对空中与建筑有效(?:，对防御塔与水晶每次造成 [\d.]+ 点伤害)?",
                                         f"灼烧对空中与建筑有效，对防御塔与水晶每次造成 {pulse['objective_damage']:g} 点伤害",
                                         skill["description"])
    elif key == "kayn":
        slash = rules["kayn_slayer"]["active_skills"][0]
        for skill in card["skills"]:
            if skill["id"] == slash["id"]:
                base = skill["description"].split("拉亚斯特的每段攻击")[0]
                skill["description"] = (base + f"拉亚斯特的每段攻击对单位附加 {slash['on_hit_max_health_ratio']:.0%} "
                                        f"最大生命值伤害，对所有建筑固定附加 {slash['on_hit_structure_damage']:g} 点。")
