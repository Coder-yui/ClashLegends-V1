"""Keep target-specific damage in imported Chinese card descriptions aligned with V1 rules."""
import re


def apply_damage_text(card, key, rules):
    summary = "brief" if "brief" in card else "description"
    if key == "jack_in_the_box":
        card[summary] = (
            "部署时隐身。双方玩家可见，敌军无法锁定，仍会受到范围伤害。"
            "部署完成后首次发现射程内敌人时破隐，使范围内敌人眩晕1秒，包括建筑和防御塔。主水晶免控。"
            "每轮同时射击范围内全部敌人，仅一个目标时伤害翻倍。破隐后不再隐身。")
    elif key == "twitch":
        delay = rules[key]["stealth_delay"]
        card[summary] = (
            f"部署时隐身，脱战{delay:g}秒后重新隐身。双方玩家可见，敌军无法锁定，仍会受到范围伤害。"
            "攻击起手破隐，开启技能保持隐身。")
        if summary == "brief":
            card[summary] += "攻击、施法、伤害交互、硬控和战斗减益均阻止脱战。"
    elif key == "sion":
        card[summary] = card[summary].replace("不可选取", "不可选中")
    elif key == "soul_tentacle":
        for skill in card["skills"]:
            skill["description"] = skill["description"].replace("不可选取", "不可选中")
    for skill in card.get("skills", []):
        if skill.get("id") != key + ".hand-of-baron":
            continue
        text = skill["description"].split("强化炮车发射的炮弹")[0]
        text = re.sub(r"持续\s*[45]\s*秒", "持续至该单位离场", text)
        if "离场" not in text:
            text += "强化持续至该单位离场。"
        if key in ("siege_minion", "siege_minion_squad", "heavy_minion_squad"):
            radius = rules["siege_minion"]["active_skills"][0]["projectile_explosion_radius"]
            text += f"强化炮车发射的炮弹对主目标生效后，向半径 {radius:g} 内的其他敌人溅射等额基础伤害。"
        skill["description"] = text
    if key == "evolution_turret":
        rule = rules[key]
        card[summary] = (
            f"对空对地。对部队的警戒范围为 {rule['alert_range']/40:g} 格，对建筑则为攻击距离（{rule['range']/40:g} 格）。"
            f"警戒范围内连续 {rule['sleep_delay']:g} 秒没有敌军后，"
            f"花 {rule['fold_duration']:g} 秒收起，可被控制打断。休眠时自然衰血减半。"
            f"敌军进入警戒范围后，花 {rule['wake_duration']:g} 秒唤醒。休眠和唤醒期间双方均不可选中。")
        for section in card.get("sections", []):
            attrs = section.get("attributes", [])
            attrs[:] = [a for a in attrs if a["name"] not in ("警戒范围", "对部队警戒", "对建筑警戒")]
            for i, attr in enumerate(attrs):
                if attr["name"] == "攻击距离":
                    attrs[i + 1:i + 1] = [
                        {"name": name, "value": f"{radius:g}（{radius/40:.2f}格）"}
                        for name, radius in (("对部队警戒", rule["alert_range"]), ("对建筑警戒", rule["range"]))
                    ]
                    break
    if key == "apex_turret":
        s = rules[key]["active_skills"][0]
        text = (f"重置常规攻击，下一击发射穿透激光（技能判定），沿出弹方向扫过长 {s['length']:g}（{s['length']/40:g}格）、"
                f"宽 {s['width']:g}（{s['width']/40:g}格）的矩形区域。每个地面敌人只受一次 {s['damage']} 点伤害。激光不追踪、不爆炸。")
        for skill in card.get("skills", []):
            if skill["id"] == s["id"]:
                skill["description"] = f"{s['name']}：{text}" if "brief" in card else text
        card["brief" if "brief" in card else "description"] = (
            f"地面防守炮台，火焰炮弹对主目标生效后，向半径 {rules[key]['splash_radius']:g} 内的其他地面敌人溅射。可将下一次常规攻击强化为穿透激光。")
    if key == "demacian_standard":
        rule = rules[key]
        s = rule["active_skills"][0]
        reach = (rule["radius"] + s["radius"]) / 40
        text = (f"军旗自身和周围 {reach:g} 格内的友方地面、空中部队获得 {s['shield']} 点护盾，持续 {s['shield_duration']:g} 秒。"
                f"范围内敌方部队移速降低 {(1 - s['slow_multiplier']) * 100:g}%，持续 {s['slow_duration']:g} 秒，不造成伤害。")
        for skill in card.get("skills", []):
            if skill["id"] == s["id"]:
                skill["description"] = f"{s['name']}使{text}" if "brief" in card else text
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

    update_combat_text(card, key, rules)


def double_strike_text(rule):
    pattern = rule["attack_extra_hit_damage_multipliers"]
    return f"每出手{len(pattern)}次，最后一次连砍两刀，第二刀的基础伤害为首刀的{pattern[-1][0]:.0%}。"


def update_combat_text(card, key, rules):
    """Shared by the public catalog and the detailed preparation cards."""
    field = "brief" if "brief" in card else "description"
    passives = {s["name"]: s for s in card.get("passives", [])}

    def passive(name, text):
        if name in passives:
            passives[name]["description"] = text

    def skill(index, text):
        spec = rules[key]["active_skills"][index]
        for item in card.get("skills", []):
            if item["id"] == spec["id"]:
                item["description"] = (spec["name"] + "：" if field == "brief" else "") + text

    if key in ("jax", "jinx", "yorick"):
        for name in ("范围打击", "范围炮击"):
            if name in passives:
                item = passives[name]
                item["description"] = item["description"].replace("普通攻击命中后，对目标周围", "主击生效后，对目标周围").replace("同等伤害", "等额基础伤害")
    if key == "tryndamere":
        rule = rules[key]
        gain, cap, crit = (rule[k] for k in ("skill_resource_hit_gain", "skill_resource_max", "rage_crit_multiplier"))
        text = (f"普通刀命中获得{gain:g}点怒气，最多{cap:g}点。满怒起手立即耗尽怒气，"
                f"本刀造成{crit:g}倍伤害。暴击不产怒。")
        card[field] = ("地面近战战士。" if field == "brief" else "") + text + "无尽怒火期间拒绝死亡，暴击不耗怒。"
        passive("战斗狂怒", text + "打中效果盾也算命中。致盲或被闪避时不涨怒。起手后被打断或落空不返怒。")
        duration = rule["active_skills"][0]["duration"]
        skill(0, f"立即满怒，{duration:g}秒内生命最低为1，暴击不消耗怒气。已起手的普通刀仍是普通刀。"
              "除凝滞外可在控制中使用，不解除控制，也不治疗。")
    elif key == "masteryi":
        text = double_strike_text(rules[key])
        card[field] = "高速近战刺客。" + text
        passive("双重打击", text + "两刀分别判定闪避和护盾。出手后受控仍可落刀，剑圣死亡或原目标失效则取消追加刀。")
    elif key == "missfortune":
        rate = rules[key]["first_strike_damage_multiplier"]
        passive("先声夺人", f"对每个目标首次出手造成{rate:g}倍伤害。即使落空或被效果护盾挡下，也会用掉该目标的首击。")
    elif key == "anivia":
        rule = rules[key]
        egg = rules[rule["death_replacement_id"]]
        card[field] = (f"远程飞行法师。首次致死时化为{egg['hp']}生命的蛋，存活{egg['timed_revival_delay']:g}秒后满血复生。"
                       "冰雪风暴持续造成伤害和减速。")
    elif key == "darius":
        rule = rules[key]
        execute = rule["active_skills"][0]
        stacks = rule["bleed_max_stacks"]
        rage = rule["blood_rage_damage_multiplier"]
        text = (f"普攻生效时叠加流血，最多{stacks}层。每层每秒造成{rule['bleed_damage_per_second']:g}伤害，"
                f"再次施加时刷新至{rule['bleed_duration']:g}秒。叠满后获得{rule['blood_rage_duration']:g}秒血怒，"
                f"普攻和断头台造成{rage:g}倍伤害，生效时直接叠满流血。")
        if field == "brief":
            card[field] = text
        passive("血怒", text)
        skill(0, f"下一击造成{execute['damage']:g}伤害，按命中前每层流血增加{execute['execute_damage_per_stack']:.0%}，再施加流血。"
              f"血怒期间伤害乘{rage:g}。劈砍不受致盲影响，也不消耗致盲次数。劈砍击杀获得或刷新血怒，"
              "并赠送一次免费追斩，不扣次数、不重启付费冷却。免费追斩优先保留，直至使用。")
    elif key == "ornn":
        rule = rules[key]
        charge = rule["active_skills"][0]
        skill(0, f"施法共{charge['cast_duration']:g}秒，蓄力{charge['charge_prepare_time']:g}秒后以固定速度向前冲锋，"
              f"最远{charge['length']/40:g}格。沿途造成{charge['trail_damage']:g}伤害。撞上建筑、河流或边界时停下，"
              f"对接触点周围{charge['radius']:g}内的地面和空中敌人造成{charge['damage']:g}伤害，眩晕{charge['stun_duration']:g}秒。")
    elif key == "jayce":
        ability = rules[key]["active_skills"][0]
        skill(0, f"炮形态下，{ability['duration']:g}秒内接下来{ability['attack_count']}次普攻获得{ability['attack_speed_multiplier']:g}倍攻速。"
              f"锤形态下，开启{ability['duration']:g}秒电场，每{ability['tick_interval']:g}秒对周围{ability['radius']:g}内敌人造成{ability['damage']:g}伤害。"
              "已开启的效果在换形后保留。")
    elif key == "mirror":
        charge = rules[key]["spell_windup"]
        card[field] = (f"复制上一张成功使用的非镜像卡，按实际部署形态支付基础费用。通用等待后，魔镜用 {charge:g} 秒成形，"
                       "炸裂时释放复制卡。复制建筑会挤开普通部队，遇到其他建筑则就近选择合法落点。主动席的镜像可继承预选技能。")
        if field == "brief":
            card[field] += "镜像不出现在开局手牌中，部署区域随复制目标。"
    elif key == "ekko":
        rule = rules[key]
        rewind = rule["active_skills"][0]
        skill(0, f"施法时回复满血，{rewind['impact_delay']:g}秒内不可选中。回到施法时{rewind['rewind_seconds']:g}秒前的位置，"
              f"对半径{rewind['radius']:g}内的敌人造成{rewind['damage']:g}伤害。历史不足时使用最早位置。")
        text = (f"对同一目标第{rule['repeat_hit_count']}次普攻命中造成{rule['repeat_hit_multiplier']:g}倍伤害，"
                f"移速提高{rule['repeat_hit_speed_multiplier'] - 1:.0%}，持续{rule['repeat_hit_haste_duration']:g}秒。"
                "每个目标仅触发一次。打中效果护盾也计数，护盾可挡伤害。")
        card[field] = text
        passive("Z型驱动共振", text)
    elif key == "jax":
        card[field] = card[field].replace("攻击有效命中", "攻击命中")
        if "无情连打" in passives:
            passive("无情连打", passives["无情连打"]["description"].replace("普攻实际命中", "普攻命中"))
    elif key == "azir":
        card[field] = card[field].replace("命中后2秒内", "普攻生效后2秒内")
        if "恕瑞玛传承" in passives:
            passive("恕瑞玛传承", passives["恕瑞玛传承"]["description"].replace("真实命中后", "普攻生效后"))
    elif key == "xin":
        rule = rules[key]
        passive("无畏战吼", f"每{rule['heal_every_hits']}次普攻中，最后一击生效时回复{rule['heal_amount']:g}点生命。")
        charge = rule["active_skills"][1]
        skill(1, f"下一次攻击距离提升至{charge['charge_attack_range'] / 40:g}格，突进至目标身前。"
              f"对瞄准点周围{charge['charge_impact_radius']:g}范围内的地面敌人造成一次普攻伤害，不受致盲与闪避影响。"
              f"突进结束时攻速提高{charge['attack_speed_multiplier'] - 1:.0%}，持续{charge['duration']:g}秒。")
    elif key == "gwen":
        for item in card["skills"]:
            item["description"] = item["description"].replace("首次实际命中", "首次剪切生效").replace("满层时首次剪切生效立即", "满层时，第一段生效的剪切会立即").replace("满层首次剪切生效回血", "满层时由第一段生效的剪切回血").replace("未命中不回复", "全部落空或被效果护盾挡下时不回复")
    elif key == "graves":
        card[field] = ("双弹匣霰弹枪手，可攻击地面与空中。每枪消耗1发子弹，瞬间判定6条弹道。"
                       "每颗弹丸只打首个敌人，造成28伤害。同一枪对同一目标最多消耗一层效果护盾、击退一次，"
                       "只击退质量小于4的单位。弹匣耗尽后换弹2秒。移动中剩1发也会换弹，敌人进入射程时可取消换弹开枪。")
    elif key == "hecarim":
        card[field] = card[field].replace("旋斩攻击四周地面敌人。", "旋斩按技能判定，只攻击出手时圈内的地面敌人。")
        passive("旋斩", "常规攻击以自身为中心，攻击周围2.13格内的地面敌人。旋斩按技能判定，冲锋踢击按普攻判定。")
        skill(0, "立即开启4秒领域，不打断攻击和移动。每0.5秒对周围地面敌人造成20伤害。"
              "领域和常规攻击对非建筑敌人造成的实际生命伤害有30%用于治疗自身。")
    elif key == "jack_in_the_box":
        skill(0, "立即触发一次破隐惊吓，不打断齐射。使射程内敌人眩晕1秒，包括建筑和防御塔。主水晶免控。隐身时施放会消耗首次自动惊吓。")
    elif key == "rift_herald":
        card[field] = ("只攻击建筑。每场可冲撞一次，距建筑5格内准备2.5秒，沿固定方向冲向首座敌方建筑。"
                       "撞楼后失去当前生命的30%，放出6只虚空蠕虫。友方建筑、凝滞的地面单位和不可通过的地形会截停冲撞。")
        passive("虚空冲撞", "准备时免击退，被打断可重新准备。冲出后消耗机会，免控，沿途对地面敌军造成100伤害并击退。"
                "首座可受击的敌方建筑受到500伤害，即使效果护盾挡下伤害，先锋仍自损并放虫。冲空或被障碍截停则不触发。")
    elif key == "yorick":
        card[field] = "重铲对地面主目标生效后，向其周围35范围内的其他地面敌人溅射等额基础伤害。主目标闪避或用效果护盾抵挡时不溅射。"
        skill(0, "重置常规攻击，下一击造成220伤害并溅射。主击生效时回复120生命，每击只回复一次，对建筑也有效。")
    elif key == "nocturne":
        skill(1, "重置常规攻击，下一击对自身周围敌人追加55伤害。主目标在圈内时两份伤害叠加，圈外只受单体伤害。"
              "按本击对非建筑敌人造成的实际生命伤害总量回复30%，强化不叠加储存。")
    elif key == "reksai":
        skill(0, "重置常规攻击，接下来3次攻击距离从40提升至56。每次对主目标和自身周围2格内的地面敌人造成90伤害。"
              "主目标出圈仍会受击，在圈内也只受一次。再次释放刷新为3次，死亡清除剩余次数。")
    elif key == "queen_nest":
        card[field] = (f"雷克塞沉睡的洞穴。持续{rules[key]['lifespan']:g}秒，未唤醒时被摧毁或寿命耗尽，雷克塞直接出巢并可立即行动。")
        if field == "description":
            card[field] += "普通出巢时雷克塞满血。主动可提前唤醒暴怒雷克塞，留下继续衰血的空巢。空巢死亡不再召唤。"
        skill(0, "立即唤醒暴怒雷克塞并留下空巢。攻击距离56，每次对主目标和自身周围2格内的地面敌人造成90伤害，"
              "主目标只受一次。巢穴保留当前生命与占地，继续衰血，死亡时不再召唤。")
    elif key == "apex_turret":
        radius = rules[key]["splash_radius"]
        passive("范围炮击", f"火焰炮弹对主目标生效后，对周围{radius:g}范围内的其他地面敌人造成等额基础伤害。")
        for section in card.get("sections", []):
            for attr in section["attributes"]:
                if attr["name"] == "溅射半径":
                    attr["value"] = f"{radius:g}（{radius/40:.2f}格）"
    elif key == "twisted_fate":
        cards = rules[key]["active_skills"][0]
        count = cards["projectile_count"]
        speed = cards["length"] / cards["projectile_flight_duration"]
        skill(0, f"无需目标，起手时锁定朝向。向前射出{count}张穿透牌，最外侧两张夹角{cards['arc_degrees']:g}度。"
              f"每张牌以{speed:g}/秒飞行{cards['length']:g}距离，对地对空，同一目标每次施法只受一次{cards['damage']:g}伤害。")
    elif key == "malzahar":
        for item in card["skills"]:
            item["description"] = item["description"].replace("命中后引导", "生效后引导")
        skill(1, "施法期间可以移动，不能攻击。动作开始0.25秒后开启裂隙，以0.5秒间隔召唤3只虚灵。")
    elif key == "kayle":
        passive("登神之阶", "近战攻击或远程光剑命中时叠1层，每层提高10%攻速，最多4层，刷新全部层数的3秒持续时间。"
                "光剑发出时同时产生独立的焰浪。焰浪按技能判定，不叠层。")
    elif key == "scarecrow":
        card[field] = ("部署等待2秒。每轮汲取射程内敌人2秒，每个目标每秒60伤害，回复非建筑敌人实际损失生命的50%。"
                       "断线或被效果护盾挡下的目标本轮不再连接。停0.75秒后重新选敌。自然衰血50秒，治疗可延长存续。")
        passive("生命汲取", "每轮按目标分别检查效果护盾，已接通的汲取不受中途开盾影响。目标离开射程即断线，新目标等下一轮。")
    elif key == "aurelionsol":
        card[field] = ("持续吐息攻击空中、地面或建筑目标，每秒一段。换目标或断线重连时立即开始新段。击杀积累星辰，让星落升级为天瀑。")
        passive("持续攻击", "持续对当前目标造成每秒70伤害。每段开始时检查效果护盾，被挡后本段不再造成伤害。")
    elif key in ("ziggs", "sivir", "soul_tentacle", "void_spawn"):
        prefix = "常规攻击按技能判定。"
        card[field] = prefix + card[field].removeprefix(prefix)
    for index, spec in enumerate(rules.get(key, {}).get("active_skills", [])):
        if spec["kind"] != "effect_shield":
            continue
        reward = (f"回复{spec['block_heal']:g}生命" if "block_heal" in spec else
                  f"攻速提高{spec['block_attack_speed_multiplier'] - 1:.0%}，持续{spec['block_haste_duration']:g}秒")
        skill(index, f"获得{spec['duration']:g}秒效果护盾，挡下一个敌方攻击段及其附带效果，成功抵挡后{reward}。"
              "被挡的一段仍计入攻击者的命中次数与资源，后续各段独立判定。已有状态和友方效果不受影响。")
