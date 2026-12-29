"""Derive the card information shown in preparation and the workbench from combat rules."""
from card_damage_text import apply_damage_text
from math import ceil, lcm
import json
from pathlib import Path

LABEL = "前摇 / 后摇"


def seconds(value):
    if 0 < value < 0.005:
        return "<0.01"
    return f"{value:.2f}"


def rotation(stats, nodes, *, speed=1, close=False):
    """At constant speed the time after release i is interval i minus windup i+1."""
    intervals = stats.get("attack_pattern") or [stats["interval"]]
    count = lcm(len(intervals), len(nodes))
    windows = [max(1, ceil(intervals[i % len(intervals)] * 20)) for i in range(count)]
    # Match the core's fixed-point cost (1000 clock units per base tick).
    before = [((t * nodes[i % len(nodes)] + 500) // 1000) / 20000 for i, t in enumerate(windows)]
    cadence = stats["close_attack_speed_multiplier"] if close else 1
    return [(w / speed, max(0, t / 20 / cadence - before[(i + 1) % count]) / speed)
            for i, (w, t) in enumerate(zip(before, windows))]


def pairs(phases, labels=()):
    values = [f"{seconds(w)} / {seconds(r)} 秒" for w, r in phases]
    if len(set(values)) == 1:
        return values[0]
    return "；".join(f"{labels[i] if labels else f'第{i + 1}击'} {v}" for i, v in enumerate(values))


def basic_text(key, stats, roles, *, speed=1):
    nodes = roles["attack"]
    if key == "samira":
        return ("远程 " + pairs(rotation(stats, nodes[:2], speed=speed)) +
                "；近战 " + pairs(rotation(stats, nodes[2:] or nodes, speed=speed, close=True)))
    if key == "sivir":
        return f"{seconds(rotation(stats, nodes)[0][0])} 秒 / 等待回旋镖接回"
    if key == "sett":
        return pairs(rotation(stats, nodes, speed=speed)[:2], ["左拳", "右拳"])
    text = pairs(rotation(stats, nodes, speed=speed))
    if "attack_structure" in roles:
        text = "对单位 " + text + "；对建筑 " + pairs(rotation(stats, roles["attack_structure"], speed=speed))
    if key == "graves":
        text += "（弹匣耗尽另需换弹）"
    return text


def after_range(interval, windups):
    values = sorted({seconds(max(0, interval - w)) for w in windups}, key=float)
    return values[0] if len(values) == 1 else values[0] + "–" + values[-1]


def empowered_text(stats, roles, skill):
    normal = rotation(stats, roles["attack"])
    nodes = roles.get("empowered_attack", roles["attack"])
    special = rotation(stats, nodes)
    interval = ceil(stats["interval"] * 20) / 20
    before = sorted({seconds(w) for w, _ in special}, key=float)
    windup = "–".join(dict.fromkeys([before[0], before[-1]]))
    if skill["kind"] == "channeled_attack":
        return f"强化出手前摇 {windup} 秒。压制生效后引导 {skill['duration']:g} 秒，引导期间无法起手。"
    normal_after = after_range(interval, [w for w, _ in normal])
    if skill.get("attack_count", 1) > 1:
        repeat_after = after_range(interval, [w for w, _ in special])
        if repeat_after != normal_after:
            return f"强化前摇 {windup} 秒；连用强化时后摇 {repeat_after} 秒，末击接普通攻击时后摇 {normal_after} 秒。"
    return f"强化前摇 {windup} 秒，接普通攻击时后摇 {normal_after} 秒。"


def sett_punches(stats):
    left, right = stats["attack_pattern"][:2]
    damage = stats["damage"]
    light, heavy = [int(damage * m + 0.5) for m in stats["attack_damage_multipliers"][:2]]
    return left, right, light, heavy


def refresh_attributes(attrs, stats, batch=None):
    """Keep authored labels and special descriptions, derive displayed body stats."""
    def number(value):
        return f"{value:.2f}" if value % 1 else f"{value:g}"

    values = {}
    for label, key in (("生命", "hp"), ("视野", "sight"), ("质量", "mass")):
        if key in stats:
            values[label] = number(stats[key])
    if "range" in stats:
        reach = stats["range"]
        values["攻击距离"] = f"{reach:g}（{reach / 40:.2f}格）"
    if "sacrifice_damage" in stats:
        values["起跳距离"] = values["攻击距离"]
        values["爆炸伤害"] = number(stats["sacrifice_damage"])
        values["爆炸延迟"] = seconds(stats["sacrifice_delay"]) + "秒"
    if "radius" in stats and stats["type"] == "spell":
        radius = stats["radius"]
        values["作用范围"] = f"{radius:g}（{radius / 40:.2f}格）"
    if "hp" in stats:
        damage = stats["damage"]
        values["单次伤害"] = number(damage)
        if stats.get("is_continuous_attack"):
            values["每秒伤害"] = number(damage)
        elif stats.get("interval"):
            values["每秒伤害"] = str(int(damage / stats["interval"] + 0.5))
            values["攻击间隔"] = number(stats["interval"]) + "秒"
    for attr in attrs:
        name, text = attr["name"], attr["value"]
        if name == "数量" and "hp" in stats:
            values[name] = f"{batch} /批" if batch is not None else str(stats.get("deployment_count", 1))
        if name in ("每秒伤害", "单次伤害") and not text.isnumeric():
            continue
        if name == "攻击间隔" and stats.get("returning_attack_distance"):
            continue
        if name in values:
            attr["value"] = values[name]


def enrich_card_timings(cards, rules, timings):
    def phases(key, form="base", role="attack", speed=1):
        stats = rules[key] if form == "base" else rules[key]["transformed_stats"]
        return rotation(stats, timings[key][form][role], speed=speed)

    def text(key, form="base", speed=1):
        stats = rules[key] if form == "base" else rules[key]["transformed_stats"]
        return basic_text(key, stats, timings[key][form], speed=speed)

    tiers = json.loads((Path(__file__).resolve().parents[1] / "content/unit_size_tiers.json").read_text())
    for key, card in cards.items():
        rule = rules[key]
        card["air"] = rule.get("is_air", False)
        unit_type = "地面编队" if "spawn_plan" in rule else "空军" if card["air"] else "地面"
        card["type"] = {"spell": "法术", "building": "建筑", "unit": unit_type}[rule["type"]]
        forms = timings.get(key, {})
        members = list(dict.fromkeys(rule.get("spawn_plan", {}).get("members", [])))
        for section in card["sections"]:
            attrs = section["attributes"]
            attrs[:] = [a for a in attrs if a["name"] != LABEL]
            title = section["title"]
            owner, form, batch = key, "base", None
            if members and "（每只）" in title:
                owner = next(m for m in members if title.startswith(rules[m]["name"] + " ×"))
            elif title.startswith("召唤物"):
                owner = rule["spawn_id"]
                batch = rule.get("spawn_count", 1)
                section["title"] = f'召唤物：{rules[owner]["name"]}（每批 {batch} 只）'
            elif "金币部署" in title:
                owner = rule["deployment_upgrade_id"]
            elif "变形后" in title:
                form = "alternate"
            stats = rules[owner]
            if form == "alternate":
                stats = {**stats, **stats["transformed_stats"]}
            refresh_attributes(attrs, stats, batch)
            if stats.get("type") in ("building", "unit") and "radius" in stats:
                index = next((i for i, a in enumerate(attrs) if a["name"] in ("体积", "碰撞半径")), len(attrs))
                attrs[:] = [a for a in attrs if a["name"] not in ("体积", "碰撞半径", "占地", "体型")]
                if stats["type"] == "building":
                    width, depth = stats["footprint_tiles"]
                    description = {"name": "占地", "value": f"{width}×{depth}格"}
                else:
                    description = {"name": "体型", "value": next(t["name"] for t in reversed(tiers) if stats["radius"] >= t["min"])}
                attrs[index:index] = [{"name": "碰撞半径", "value": f'{stats["radius"]:g}'}, description]
            interval = next((i for i, a in enumerate(attrs) if a["name"] == "攻击间隔"), None)
            if interval is None:
                continue
            if owner not in timings:
                assert rules[owner].get("structure_mend_per_second"), (key, title)
                attrs[interval]["name"] = "修复方式"
                attrs[interval]["value"] = "持续修复"
                continue
            if owner == "sett":
                left, right, light, heavy = sett_punches(stats)
                next(a for a in attrs if a["name"] == "单次伤害")["value"] = f"{light}（左拳），{heavy}（右拳）"
                attrs[interval]["value"] = f"左拳后 {left:.2f} 秒，右拳后 {right:.2f} 秒"
                dps = sum(stats["attack_damage_multipliers"]) * stats["damage"] / sum(stats["attack_pattern"])
                next(a for a in attrs if a["name"] == "每秒伤害")["value"] = f"{dps:g}"
            if owner == "gnar" and form == "alternate":
                mega = rule["transformed_stats"]
                headbutt = int(mega["damage"] * mega["structure_attack_multiplier"] + 0.5)
                next(a for a in attrs if a["name"] == "单次伤害")["value"] = f'{mega["damage"]}（对建筑 {headbutt}）'
            if owner == "twisted_fate":
                amount = stats["damage"]
                bonus = int(amount * stats["attack_damage_multipliers"][-1] + 0.5)
                next(a for a in attrs if a["name"] == "单次伤害")["value"] = f"{amount:g}（第五击 {bonus}）"
            attrs.insert(interval + 1, {"name": LABEL, "value": text(owner, form)})

        for p in card["passives"]:
            p.pop("attackTiming", None)
        def passive(name, note, description=None):
            entry = next((p for p in card["passives"] if p["name"] == name), None)
            if entry is None:
                entry = {"name": name}
                card["passives"].append(entry)
            if description:
                entry["description"] = description
            entry["attackTiming"] = note

        if key == "aatrox":
            bonus = rule["on_hit_max_health_ratio"] * rule["attack_passive_multipliers"][-1]
            heal = rule["attack_lifesteal_ratios"][-1]
            card["brief"] = f"三次普攻后，下一次攻击单位时触发赐死剑气，附加目标最大生命的{bonus:.0%}伤害并吸血。攻击建筑保留就绪的被动。"
            passive("赐死剑气", "被动前摇 / 后摇 " + pairs([phases(key)[-1]]) + "。",
                    f"三次普攻后，下一次攻击单位时附加目标最大生命值 {bonus:.0%} 的伤害，按实际生命伤害的 {heal:.0%} 治疗自身。攻击建筑只造成普通攻击伤害，保留已就绪的赐死剑气。")
        elif key == "pantheon":
            distance = rule["pre_deploy_sweep_distance"] / 40
            width = 2 * rule["pre_deploy_sweep_radius"] / 40
            card["brief"] = (f"可在河道外的全图合法地面部署。飞矛先落地，潘森再从己方一侧滑行{distance:g}格到达落点，两段各造成一次范围伤害。"
                             f"携带贯星长枪时普攻积累红怒，满{rule['skill_resource_max']:g}层强化下一次技能。")
            wave = next(p for p in card["passives"] if p["name"] == "登场冲击波")
            wave["description"] = (f"预警出现{rule['deploy_sweep_delay']:g}秒后，飞矛在落点小圆内（半径{rule['deploy_sweep_radius']/40:g}格）造成{rule['deploy_sweep_damage']:g}点伤害。"
                                   f"随后从落点后方{distance:g}格处向前滑行，冲击波宽{width:g}格，造成{rule['pre_deploy_sweep_damage']:g}点伤害。两段都能命中敌方地面单位和建筑，同一目标每段最多受伤一次。"
                                   f"预警出现{rule['pre_deploy_time']:g}秒后，潘森现身并可受击，再过{rule['deploy_time']:g}秒可行动。")
        elif key == "sett":
            left, right, light, heavy = sett_punches(rule)
            passive("拳锋连击", LABEL + "：" + text(key) + "。",
                    f"左拳造成 {light} 点伤害，右拳造成 {heavy} 点伤害。左拳出手后 {left:.2f} 秒出右拳，右拳出手后 {right:.2f} 秒出左拳。")
        elif key in ("masteryi", "twisted_fate", "tryndamere"):
            name = {"masteryi": "双重打击", "twisted_fate": "第五击", "tryndamere": "战斗狂怒"}[key]
            passive(name, "强化一击前摇 / 后摇 " + pairs([phases(key)[-1]]) + "。")
        elif key == "jayce":
            # The next ordinary windup determines how long first-hit recovery lasts.
            def first(form):
                start = phases(key, form, "first_strike_attack")[0][0]
                return pairs([(start, phases(key, form)[0][1])])
            passive("墨丘利变形", "首击前摇 / 后摇：炮形态 " + first("base") +
                    "，锤形态 " + first("alternate") + "。")
        elif key == "ekko":
            passive("Z型驱动共振", "触发时前摇 / 后摇 " + text(key) + "。")
        elif key == "samira":
            passive("近身刀击", "刀击前摇 / 后摇 " +
                    pairs(rotation(rule, forms["base"]["attack"][2:] or forms["base"]["attack"], close=True)) + "。")
        elif key == "darius":
            passive("血怒", "血怒普攻前摇 / 后摇：" + text(key) + "。")
        elif key in ("missfortune", "xin", "gwen"):
            name = {"missfortune": "先声夺人", "xin": "无畏战吼", "gwen": "千穿百孔"}[key]
            passive(name, "触发时普攻前摇 / 后摇 " + text(key) + "。")
        elif key == "gnar":
            mega = rule["transformed_stats"]
            gain, lose = rule["transform_after_hits"], rule["revert_after_hits"]
            ratio = mega["structure_attack_multiplier"]
            card["brief"] = (f"小纳尔远程对空，普攻命中 {gain} 次后变大。大纳尔近战，头顶建筑造成 {ratio:g} 倍伤害，命中 {lose} 次后变小。")
            passive("狂怒基因", "大纳尔前摇 / 后摇：" + text(key, "alternate") + "。",
                    f"小纳尔普攻命中 {gain} 次后变大，大纳尔命中 {lose} 次后变小。被动换形期间可以移动，不能普攻。"
                    f"大纳尔生命上限为 {mega['hp']}，只能攻击地面目标，头顶建筑造成 {ratio:g} 倍普攻伤害。")
        elif key == "jinx":
            stack = rule["structure_haste_attack_speed"]
            passive("罪恶快感", "一层时前摇 / 后摇：火箭炮 " + text(key, speed=stack) +
                    "；机枪 " + text(key, "alternate", speed=stack) + "（未叠机枪攻速）。")
        elif key == "hecarim":
            passive("毁灭冲锋", "冲锋接触时命中，前摇随突进距离变化，落地后可重新起手。")
        elif key == "ziggs":
            passive("爆破专家", "触发处决的普通投弹前摇 / 后摇 " + text(key) + "。")
        elif key == "kayn":
            passive("成长形态", "前摇 / 后摇：影流刺客 " + text(rule["growth_ranged_id"]) +
                    "，拉亚斯特 " + text(rule["growth_melee_id"]) + "。", "成长只影响后续部署。")
        elif key == "sion":
            passive("死后狂暴", "狂暴普攻前摇 / 后摇：" + text(key, "alternate") + "。", "首次致死后进入狂暴形态。")
        elif rule.get("hit_haste_max_stacks"):
            name = {"jax": "无情连打", "kayle": "登神之阶"}[key]
            rate = 1 + rule["hit_haste_max_stacks"] * rule["hit_haste_per_stack"]
            note = "满层普攻前摇 / 后摇：" + text(key, speed=rate)
            if rule.get("deployment_upgrade_id"):
                note += "（近战）；远程 " + text(rule["deployment_upgrade_id"], speed=rate)
            passive(name, note + "。")

        # Match by stable skill ID. Import order and legacy action metadata
        # must not change the choice, price, cooldown or membership.
        specs = {s["id"]: s for s in rule.get("active_skills", [])}
        assert set(specs) == {s["id"] for s in card["skills"]}, key
        for sk in card["skills"]:
            spec = specs[sk["id"]]
            sk.update(cost=spec["cost"], costByUse=spec.get("cost_by_use", []),
                      uses=spec.get("max_uses", 1), unlimited=spec.get("unlimited_uses", False),
                      group=bool(members) or rule.get("deployment_count", 1) > 1,
                      cooldown=spec.get("cooldown", 0.0))
            if spec["id"] == "pantheon.comet-spear":
                length, width = spec["length"] / 40, spec["near_width"] / 40
                empowered = spec["damage"] * spec["resource_full_damage_multiplier"]
                sk["description"] = (f"从潘森中心向前刺击长{length:g}格、宽{width:g}格的区域，对地面敌人造成{spec['damage']:g}点伤害。"
                                     f"普攻出手获得{rule['skill_resource_attack_gain']:g}层红怒，上限{rule['skill_resource_max']:g}层。"
                                     f"未满层施放时增加{spec['resource_nonfull_cast_gain']:g}层，满层施放时消耗全部红怒，造成{empowered:g}点伤害。")
            elif spec["id"] == "gnar.rage-burst":
                sk["description"] = (f"小形态先变大。从纳尔中心向前重击长 {spec['length']:g}、宽 {spec['width']:g} 的矩形区域。"
                                     f"施法 {spec['cast_duration']:g} 秒期间不能移动或普攻，"
                                     f"第 {spec['impact_delay']:g} 秒对地面敌人造成 {spec['damage']:g} 点伤害并眩晕 {spec['stun_duration']:g} 秒。")
            sk.pop("attackTiming", None)
            kind = spec["kind"]
            rate = spec.get("attack_speed_multiplier", 1)
            note = ""
            if kind in ("empowered_attack", "bleeding_execute", "channeled_attack"):
                note = empowered_text(rule, forms["base"], spec)
            elif "member_skills" in spec:
                lines = []
                for m, ability in spec["member_skills"].items():
                    buff = next(a for a in rules[m]["active_skills"] if a["id"] == ability)
                    lines.append(rules[m]["name"] + " " + text(m, speed=buff.get("attack_speed_multiplier", 1)))
                note = "强化期间前摇 / 后摇：" + "；".join(lines) + "。"
            elif kind == "attack_burst":
                note = "炮形态连续强化时前摇 / 后摇 " + pairs(phases(key, role="active_buff_attack", speed=rate)) + "。末击后攻速恢复。"
            elif kind == "timed_form":
                note = "大灭前摇 / 后摇：" + pairs(phases(key, "alternate"), ["赐死剑气", "强化一刀", "强化二刀"]) + "。"
            elif kind == "toggle_form" and forms.get("alternate"):
                note = "切换后基础前摇 / 后摇：" + text(key, "alternate") + "（机枪）；" + text(key) + "（火箭炮）。"
            elif kind == "dual_form" and forms.get("alternate"):
                note = "变大后普攻前摇 / 后摇：" + text(key, "alternate") + "。"
            elif key == "tryndamere":
                note = "满怒起手的前摇 / 后摇 " + pairs([phases(key)[-1]]) + "。"
            elif kind == "counter_strike":
                note = "技能期间普攻前摇 / 后摇 " + pairs(phases(key, role="active_buff_attack")) + "（无其他攻速加成）。"
            elif kind == "movement_strike":
                note = "突进接触时命中，所需时间随距离变化。命中后普攻前摇 / 后摇 " + text(key, speed=rate) + "。"
            elif kind == "continuous_area" and spec.get("heal_ratio") and forms:
                note = "领域期间普攻前摇 / 后摇 " + text(key) + "。"
            elif spec.get("spawn_id") in timings and (spec.get("transform_source") or spec["spawn_id"] == "daisy"):
                target = spec["spawn_id"]
                note = rules[target]["name"] + "前摇 / 后摇：" + text(target) + "。"
            elif kind == "spell_airdrop_bear":
                target = rule["spawn_id"]
                note = "攻速加成期间" + rules[target]["name"] + "前摇 / 后摇 " + text(target, speed=rate) + "。"
            elif forms and (kind == "attack_lifesteal" or spec.get("block_attack_speed_multiplier")
                            or kind == "buff" and (rate != 1 or spec.get("damage_multiplier", 1) != 1)):
                role = "control_immune_attack" if spec.get("control_immunity") else "active_buff_attack"
                rate = spec.get("block_attack_speed_multiplier", rate)
                prefix = "成功抵挡后" if spec.get("block_attack_speed_multiplier") else "强化期间"
                timing = (pairs(phases(key, role=role, speed=rate)) if role in forms["base"]
                          else text(key, speed=rate))
                note = prefix + "普攻前摇 / 后摇：" + timing + "。"
            if note:
                sk["attackTiming"] = note
        apply_damage_text(card, key, rules)
        assert all(p.get("description") for p in card["passives"]), key
    return cards


def main():
    """Refresh derived fields without reimporting models, legacy cards or artwork."""
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail on stale projections instead of updating")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    content = root / "content"
    rules = json.loads((content / "battle_rules.json").read_text())
    timings = json.loads((content / "attack_timing.json").read_text())
    catalog_path = content / "catalog.json"
    details_path = root / "web/src/preparation-data.json"
    catalog = json.loads(catalog_path.read_text())
    cards = enrich_card_timings(json.loads(details_path.read_text()), rules, timings)
    public = {k for k, r in rules.items() if r.get("selectable", True)}
    if public != cards.keys() or public != {c["id"] for c in catalog["cards"]}:
        raise SystemExit("Review added or removed cards before refreshing derived fields")
    for card in catalog["cards"]:
        key = card["id"]
        rule = rules[key]
        card.update(cost=rule["cost"], type=rule["type"])
        apply_damage_text(card, key, rules)
    for path, result, fmt in [(catalog_path, catalog, {"indent": 2}),
                              (details_path, cards, {"separators": (",", ":")})]:
        if result == json.loads(path.read_text()):
            continue
        if args.check:
            raise SystemExit(f"{path.name} differs from V1 rules")
        path.write_text(json.dumps(result, ensure_ascii=False, **fmt) + "\n")
    print(len(cards), "card records checked against V1 rules")


if __name__ == "__main__":
    main()
