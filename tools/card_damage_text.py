"""Keep target-specific damage in imported Chinese card descriptions aligned with V1 rules."""
import re


def double_strike_text(rule):
    pattern = rule["attack_extra_hit_damage_multipliers"]
    return f"每出手{len(pattern)}次，最后一次连砍两刀，第二刀的基础伤害为首刀的{pattern[-1][0]:.0%}。"


def apply_damage_text(card, key, rules):
    """Shared by the public catalog and the detailed preparation cards."""
    field = "brief" if "brief" in card else "description"
    rule = rules[key]
    skills = {s["id"]: s for s in card.get("skills", [])}
    passives = {s["name"]: s for s in card.get("passives", [])}

    def passive(name, text):
        if name in passives:
            passives[name]["description"] = text

    def skill(index, text, join="："):
        spec = rule["active_skills"][index]
        skills[spec["id"]]["description"] = (spec["name"] + join if field == "brief" else "") + text

    if baron := skills.get(key + ".hand-of-baron"):
        text = baron["description"].split("强化炮车发射的炮弹")[0]
        text = re.sub(r"持续\s*[45]\s*秒", "持续至该单位离场", text)
        if "离场" not in text:
            text += "强化持续至该单位离场。"
        if key in ("siege_minion", "siege_minion_squad", "heavy_minion_squad"):
            radius = rules["siege_minion"]["active_skills"][0]["projectile_explosion_radius"]
            text += f"强化炮车发射的炮弹对主目标生效后，向半径 {radius:g} 内的其他敌人溅射等额基础伤害。"
        baron["description"] = text
    if key in ("jax", "jinx", "yorick"):
        radius = rule["splash_radius"]
        for name in ("范围打击", "范围炮击"):
            passive(name, f"主击生效后，对目标周围{radius:g}（{radius/40:.2f}格）范围造成等额基础伤害。")

    if key == "jack_in_the_box":
        card[field] = (
            "部署时隐身。双方玩家可见，敌军无法锁定，仍会受到范围伤害。"
            f"部署完成后首次发现射程内敌人时破隐，使范围内敌人眩晕{rule['proximity_reveal_stun']:g}秒，包括建筑和防御塔。主水晶免控。"
            "每轮同时射击范围内全部敌人，仅一个目标时伤害翻倍。破隐后不再隐身。")
        skill(0, f"立即触发一次破隐惊吓，不打断齐射。使射程内敌人眩晕{rule['active_skills'][0]['stun_duration']:g}秒，包括建筑和防御塔。主水晶免控。隐身时施放会消耗首次自动惊吓。")
    elif key == "twitch":
        delay = rule["stealth_delay"]
        card[field] = (
            f"部署时隐身，脱战{delay:g}秒后重新隐身。双方玩家可见，敌军无法锁定，仍会受到范围伤害。"
            "攻击起手破隐，开启技能保持隐身。")
        if field == "brief":
            card[field] += "攻击、施法、伤害交互、硬控和战斗减益均阻止脱战。"
    elif key == "evolution_turret":
        card[field] = (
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
    elif key == "apex_turret":
        s = rule["active_skills"][0]
        text = (f"重置常规攻击，下一击发射穿透激光（技能判定），沿出弹方向扫过长 {s['length']:g}（{s['length']/40:g}格）、"
                f"宽 {s['width']:g}（{s['width']/40:g}格）的矩形区域。每个地面敌人只受一次 {s['damage']} 点伤害。激光不追踪、不爆炸。")
        skill(0, text)
        card[field] = (
            f"地面防守炮台，火焰炮弹对主目标生效后，向半径 {rule['splash_radius']:g} 内的其他地面敌人溅射。可将下一次常规攻击强化为穿透激光。")
        radius = rule["splash_radius"]
        passive("范围炮击", f"火焰炮弹对主目标生效后，对周围{radius:g}范围内的其他地面敌人造成等额基础伤害。")
        for section in card.get("sections", []):
            for attr in section["attributes"]:
                if attr["name"] == "溅射半径":
                    attr["value"] = f"{radius:g}（{radius/40:.2f}格）"
    elif key == "demacian_standard":
        s = rule["active_skills"][0]
        reach = (rule["radius"] + s["radius"]) / 40
        text = (f"军旗自身和周围 {reach:g} 格内的友方地面、空中部队获得 {s['shield']} 点护盾，持续 {s['shield_duration']:g} 秒。"
                f"范围内敌方部队移速降低 {(1 - s['slow_multiplier']) * 100:g}%，持续 {s['slow_duration']:g} 秒，不造成伤害。")
        skill(0, text, join="使")
    elif key == "sun_disc":
        s = rule["active_skills"][0]
        text = (f"为半径 {rule['radius'] + s['radius']:g} 内的友方部队提供 {s['shield']} 点护盾，"
                f"持续 {s['shield_duration']:g} 秒。对建筑无效。")
        skill(0, text + (f"每个圆盘只能使用 {s['max_uses']} 次。" if field == "brief" else ""))
        summary = (f"部署需要 {rule['deploy_time']:g} 秒，可远程攻击空中和地面目标。"
                   "选中敌我任一塔墟的九格之一，圆盘自动建在塔心，生命不随时间衰减。其他落点的占地不能与塔墟重叠。")
        card[field] = summary + ("日耀庇护可为周围的友方部队提供护盾。" if field == "brief" else "")
        for section in card.get("sections", []):
            attrs = section["attributes"]
            deployment = next((a for a in attrs if a["name"] == "部署时间"), None)
            if deployment is None:
                deployment = {"name": "部署时间"}
                attrs.append(deployment)
            deployment["value"] = f"{rule['deploy_time']:g}秒"
    elif key == "jayce":
        fixed = rule["transformed_stats"]["form_first_attack_structure_damage"]
        card[field] = re.sub(r"对(?:塔与水晶|所有建筑)改为\d+", f"对所有建筑改为{fixed:g}", card[field])
        ability = rule["active_skills"][0]
        skill(0, f"炮形态下，{ability['duration']:g}秒内接下来{ability['attack_count']}次普攻获得{ability['attack_speed_multiplier']:g}倍攻速。"
              f"锤形态下，开启{ability['duration']:g}秒电场，每{ability['tick_interval']:g}秒对周围{ability['radius']:g}内敌人造成{ability['damage']:g}伤害。"
              "已开启的效果在换形后保留。")
    elif key == "gwen":
        text = (f"普攻与每次剪切附加目标最大生命值的 {rule['on_hit_max_health_ratio']:.0%}，"
                f"对所有建筑固定附加 {rule['on_hit_structure_damage']:g} 点。")
        card[field] = text + ("可选连续剪切或阻挡圈外敌人的圣霭。" if field == "description" else "")
        passive("千穿百孔", text)
    elif key == "medium_lightning":
        duration = f"{rule['stun_duration']:g}秒"
        disabled = f"命中的防御塔与太阳圆盘失效{duration}"
        if field == "brief":
            disabled += "，复用眩晕规则"
        card[field] = re.sub(r"命中的防御塔(?:与太阳圆盘)?失效[^。]*", disabled, card[field])
        for section in card.get("sections", []):
            for attr in section["attributes"]:
                if attr["name"] in ("防御塔失效", "防御塔 / 太阳圆盘失效"):
                    attr.update(name="防御塔 / 太阳圆盘失效", value=duration)
    elif key == "airdrop_bear":
        pulse = rule["active_skills"][0]
        for item in card["skills"]:
            item["description"] = re.sub(r"灼烧对空中与建筑有效(?:，对防御塔与水晶每次造成 [\d.]+ 点伤害)?",
                                         f"灼烧对空中与建筑有效，对防御塔与水晶每次造成 {pulse['objective_damage']:g} 点伤害",
                                         item["description"])
    elif key == "kayn":
        slash = rules["kayn_slayer"]["active_skills"][0]
        for item in card["skills"]:
            if item["id"] == slash["id"]:
                base = item["description"].split("拉亚斯特的每段攻击")[0]
                item["description"] = (base + f"拉亚斯特的每段攻击对单位附加 {slash['on_hit_max_health_ratio']:.0%} "
                                        f"最大生命值伤害，对所有建筑固定附加 {slash['on_hit_structure_damage']:g} 点。")
    elif key == "heal":
        amount = rule["heal_amount"]
        ability = rule["active_skills"][0]
        ratio = ability["overheal_shield_ratio"]
        share = "全额" if ratio == 1 else f"的{ratio:.0%}"
        card[field] = f"标记目标区域，{rule['spell_windup']:g}秒后为圈内友方部队各回复{amount}点生命。"
        skills[ability["id"]]["description"] = (
            f"治疗量提高至{amount * ability['heal_multiplier']:g}点，每个目标溢出的治疗量{share}转为护盾，"
            f"持续{ability['shield_duration']:g}秒。")
    elif key == "tryndamere":
        gain, cap, crit = (rule[k] for k in ("skill_resource_hit_gain", "skill_resource_max", "rage_crit_multiplier"))
        text = (f"普通刀命中获得{gain:g}点怒气，最多{cap:g}点。满怒起手立即耗尽怒气，"
                f"本刀造成{crit:g}倍伤害。暴击不产怒。")
        card[field] = ("地面近战战士。" if field == "brief" else "") + text + "无尽怒火期间拒绝死亡，暴击不耗怒。"
        passive("战斗狂怒", text + "打中效果盾也算命中。致盲或被闪避时不涨怒。起手后被打断或落空不返怒。")
        duration = rule["active_skills"][0]["duration"]
        skill(0, f"立即满怒，{duration:g}秒内生命最低为1，暴击不消耗怒气。已起手的普通刀仍是普通刀。"
              "除凝滞外可在控制中使用，不解除控制，也不治疗。")
    elif key == "masteryi":
        text = double_strike_text(rule)
        card[field] = "高速近战刺客。" + text
        passive("双重打击", text + "两刀分别判定闪避和护盾。出手后受控仍可落刀，剑圣死亡或原目标失效则取消追加刀。")
    elif key == "missfortune":
        rate = rule["first_strike_damage_multiplier"]
        passive("先声夺人", f"对每个目标首次出手造成{rate:g}倍伤害。即使落空或被效果护盾挡下，也会用掉该目标的首击。")
    elif key == "anivia":
        egg = rules[rule["death_replacement_id"]]
        protection = "复生期间不可阻挡，仍可被击破。" if egg.get("timed_revival_unstoppable") else ""
        card[field] = (f"远程飞行法师。首次致死时化为{egg['hp']}生命的蛋。{protection}"
                       f"蛋存活{egg['timed_revival_delay']:g}秒后满血复生。冰雪风暴持续造成伤害和减速。")
        storm = rule["active_skills"][0]
        radius = storm["radius"]
        onset = "立即" if not storm["impact_delay"] else f"{storm['impact_delay']:g}秒后"
        skill(0, f"{onset}在身前{storm['forward_distance']/40:g}格召唤持续{storm['zone_duration']:g}秒的风暴。"
              f"施法后{storm['cast_duration']:g}秒内无法移动或普攻。"
              f"风暴在{storm['zone_growth_duration']:g}秒内从半径{radius/2:g}扩大到{radius:g}。"
              f"生成时及此后每{storm['zone_tick_interval']:g}秒造成{storm['damage']}伤害并减速{1-storm['slow_multiplier']:.0%}，持续{storm['slow_duration']:g}秒。"
              f"扩至最大后，每次造成{storm['zone_damage']}伤害并减速{1-storm['zone_slow_multiplier']:.0%}，持续{storm['zone_slow_duration']:g}秒。"
              "消散时结算最后一次。出手后风暴独立存在。")
    elif key == "darius":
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
        charge = rule["active_skills"][0]
        skill(0, f"施法共{charge['cast_duration']:g}秒，蓄力{charge['charge_prepare_time']:g}秒后以固定速度向前冲锋，"
              f"最远{charge['length']/40:g}格。沿途造成{charge['trail_damage']:g}伤害。撞上建筑、河流或边界时停下，"
              f"对接触点周围{charge['radius']:g}内的地面和空中敌人造成{charge['damage']:g}伤害，眩晕{charge['stun_duration']:g}秒。")
    elif key == "mirror":
        charge = rule["spell_windup"]
        card[field] = (f"复制上一张成功使用的非镜像卡，按实际部署形态支付基础费用。通用等待后，魔镜用 {charge:g} 秒成形，"
                       "炸裂时释放复制卡。复制建筑会挤开普通部队，遇到其他建筑则就近选择合法落点。主动席的镜像可继承预选技能。")
        if field == "brief":
            card[field] += "镜像不出现在开局手牌中，部署区域随复制目标。"
    elif key == "ekko":
        rewind = rule["active_skills"][0]
        skill(0, f"施法时回复满血，{rewind['impact_delay']:g}秒内不可选中。回到施法时{rewind['rewind_seconds']:g}秒前的位置，"
              f"对半径{rewind['radius']:g}内的敌人造成{rewind['damage']:g}伤害。历史不足时使用最早位置。")
        text = (f"对同一目标第{rule['repeat_hit_count']}次普攻命中造成{rule['repeat_hit_multiplier']:g}倍伤害，"
                f"移速提高{rule['repeat_hit_speed_multiplier'] - 1:.0%}，持续{rule['repeat_hit_haste_duration']:g}秒。"
                "每个目标仅触发一次。打中效果护盾也计数，护盾可挡伤害。")
        card[field] = text
        passive("Z型驱动共振", text)
    elif key == "jax":
        haste = (f"每层提高{rule['hit_haste_per_stack']:.0%}攻速，最多{rule['hit_haste_max_stacks']}层；"
                 f"每次命中刷新全部层数的{rule['hit_haste_duration']:g}秒持续时间")
        passive("无情连打", f"每次普攻命中获得1层，{haste}，溅射多人只获得1层。")
        if field == "brief":
            card[field] = (f"近战范围攻击。无情连打：每次攻击命中叠加{rule['hit_haste_per_stack']:.0%}攻速，"
                           f"最多{rule['hit_haste_max_stacks']}层；再次命中刷新{rule['hit_haste_duration']:g}秒持续时间。")
    elif key == "xin":
        passive("无畏战吼", f"每{rule['heal_every_hits']}次普攻中，最后一击生效时回复{rule['heal_amount']:g}点生命。")
        charge = rule["active_skills"][1]
        skill(1, f"下一次攻击距离提升至{charge['charge_attack_range'] / 40:g}格，突进至目标身前。"
              f"对瞄准点周围{charge['charge_impact_radius']:g}范围内的地面敌人造成一次普攻伤害，不受致盲与闪避影响。"
              f"突进结束时攻速提高{charge['attack_speed_multiplier'] - 1:.0%}，持续{charge['duration']:g}秒。")
    elif key == "samira":
        bonus = rule["close_attack_damage_multiplier"] - 1
        close_interval = rule["interval"] / rule["close_attack_speed_multiplier"]
        card[field] = (f"远程双枪射手；目标表面间距{rule['close_attack_range']/40:g}格以内改用刀刃，伤害提高{bonus:.0%}，"
                       f"攻击间隔由{rule['interval']:g}秒变为{close_interval:g}秒。被动悍勇本色：远程命中叠{rule['skill_resource_hit_gain']:g}层、"
                       f"近战叠{rule['close_attack_hit_gain']:g}层，每层加{rule['skill_resource_move_per_stack']:.0%}移速，"
                       f"满{rule['skill_resource_max']:g}层改为加{rule['skill_resource_full_move_bonus']:.0%}。命中刷新{rule['skill_resource_duration']:g}秒持续时间；"
                       "炼狱扳机消耗满层，期间不能叠层。")
        passive("近身刀击", f"进入近战距离后改用刀刃，伤害提高 {bonus:.0%}。")
        area = rule["active_skills"][0]
        skill(0, f"消耗悍勇本色全部{rule['skill_resource_max']:g}层，旋转射击{area['duration']:g}秒并沿释放时记住的朝向持续移动，"
              f"每秒对半径{area['radius']:g}内的地面与空中敌军造成{area['damage']/area['tick_interval']:g}伤害；期间不能普攻或叠加被动层数。"
              f"每次{area['cost']}金币，冷却{area['cooldown']:g}秒，次数不限。")
    elif key == "graves":
        card[field] = (f"双弹匣霰弹枪手，可攻击地面与空中。每枪消耗1发子弹，瞬间判定{rule['attack_pellets']}条弹道。"
                       f"每颗弹丸只打首个敌人，造成{rule['damage']}伤害。同一枪对同一目标最多消耗一层效果护盾、击退一次，"
                       f"只击退质量小于{rule['attack_knockback_max_mass']:g}的单位。弹匣耗尽后换弹{rule['reload_duration']:g}秒。"
                       "移动中剩1发也会换弹，敌人进入射程时可取消换弹开枪。")
    elif key == "hecarim":
        area = rule["active_skills"][0]
        reach = int(rule["attack_self_radius"] / 40 * 100 + 0.5) / 100
        passive("旋斩", f"常规攻击以自身为中心，攻击周围{reach:.2f}格内的地面敌人。旋斩按技能判定，冲锋踢击按普攻判定。")
        skill(0, f"立即开启{area['duration']:g}秒领域，不打断攻击和移动。每{area['tick_interval']:g}秒对周围地面敌人造成{area['damage']}伤害。"
              f"领域和常规攻击对非建筑敌人造成的实际生命伤害有{area['heal_ratio']:.0%}用于治疗自身。")
    elif key == "rift_herald":
        card[field] = (f"只攻击建筑。每场可冲撞一次，距建筑{rule['rush_distance']/40:g}格内准备{rule['rush_prepare_time']:g}秒，沿固定方向冲向首座敌方建筑。"
                       f"撞楼后失去当前生命的{rule['rush_self_health_ratio']:.0%}，放出{rule['rush_spawn_count']}只{rules[rule['rush_spawn_id']]['name']}。"
                       "友方建筑、凝滞的地面单位和不可通过的地形会截停冲撞。")
        passive("虚空冲撞", f"准备时免击退，被打断可重新准备。冲出后消耗机会，免控，沿途对地面敌军造成{rule['rush_path_damage']}伤害并击退。"
                f"首座可受击的敌方建筑受到{rule['rush_building_damage']}伤害，即使效果护盾挡下伤害，先锋仍自损并放虫。冲空或被障碍截停则不触发。")
    elif key == "yorick":
        hit = rule["active_skills"][0]
        damage = int(rule["damage"] * hit["empowered_damage_multiplier"] + 0.5)
        card[field] = f"重铲对地面主目标生效后，向其周围{rule['splash_radius']:g}范围内的其他地面敌人溅射等额基础伤害。主目标闪避或用效果护盾抵挡时不溅射。"
        skill(0, f"重置常规攻击，下一击造成{damage}伤害并溅射。主击生效时回复{hit['hit_heal']}生命，每击只回复一次，对建筑也有效。")
    elif key == "nocturne":
        cleave = rule["active_skills"][1]
        skill(1, f"重置常规攻击，下一击对自身周围敌人追加{cleave['cleave_damage']}伤害。主目标在圈内时两份伤害叠加，圈外只受单体伤害。"
              f"按本击对非建筑敌人造成的实际生命伤害总量回复{cleave['heal_ratio']:.0%}，强化不叠加储存。")
    elif key == "reksai":
        emergence = (f"出土时对周围{rule['deploy_sweep_radius']/40:g}格内的地面敌人造成{rule['deploy_sweep_damage']:g}点伤害，"
                     f"在{rule['deploy_sweep_duration']:g}秒内将可击退的单位推开最多{rule['deploy_sweep_knockback']/40:g}格。"
                     f"出土{rule['deploy_time']:g}秒后可行动。")
        card[field] = (f"可在全图合法地面部署的近战坦克。从己方水晶外缘遁地前往落点，每秒前进{rule['pre_deploy_burrow_speed']/40:g}格，"
                       "路程越长等待越久，遁地期间不可受击。" + emergence)
        passive("破土而出", emergence)
        hit = rule["active_skills"][0]
        count = hit["attack_count"]
        reach = max(0, hit["radius"] - rule["radius"])
        damage = int(rule["damage"] * hit["empowered_damage_multiplier"] + 0.5)
        skill(0, f"重置常规攻击，接下来{count}次攻击距离从{rule['range']:g}提升至{reach:g}。每次对主目标和自身周围{hit['radius']/40:g}格内的地面敌人造成{damage}伤害。"
              f"主目标出圈仍会受击，在圈内也只受一次。再次释放刷新为{count}次，死亡清除剩余次数。")
    elif key == "queen_nest":
        card[field] = (f"雷克塞沉睡的洞穴。持续{rule['lifespan']:g}秒，未唤醒时被摧毁或寿命耗尽，雷克塞直接出巢并可立即行动。")
        if field == "description":
            card[field] += "普通出巢时雷克塞满血。主动可提前唤醒暴怒雷克塞，留下继续衰血的空巢。空巢死亡不再召唤。"
        child = rules[rule["active_skills"][0]["spawn_id"]]
        skill(0, f"立即唤醒{child['name']}并留下空巢。攻击距离{child['range']:g}，每次对主目标和自身周围{child['splash_radius']/40:g}格内的地面敌人造成{child['damage']}伤害，"
              "主目标只受一次。巢穴保留当前生命与占地，继续衰血，死亡时不再召唤。")
    elif key == "twisted_fate":
        multiplier = rule["attack_damage_multipliers"][-1]
        passive("第五击", f"每第五次普通攻击造成 {multiplier:g} 倍伤害。")
        location = "可对空的远程法师，可在两岸与桥面的合法位置部署。"
        card[field] = location + (f"每第五次普攻造成{multiplier:g}倍伤害。" if field == "description" else "")
        cards = rule["active_skills"][0]
        count = cards["projectile_count"]
        speed = cards["length"] / cards["projectile_flight_duration"]
        skill(0, f"无需目标，起手时锁定朝向。向前射出{count}张穿透牌，最外侧两张夹角{cards['arc_degrees']:g}度。"
              f"每张牌以{speed:g}/秒飞行{cards['length']:g}距离，对地对空，同一目标每次施法只受一次{cards['damage']:g}伤害。")
    elif key == "inhibitor":
        summon = rule["active_skills"][0]
        skill(0, f"施放时消耗{summon['cost']}金币，{summon['impact_delay']:g}秒后召唤{summon['spawn_count']}个可立即行动的{rules[summon['spawn_id']]['name']}。"
              "眩晕期间召唤继续，冰冻或凝滞会打断召唤，已花费的金币不返还。主动召唤不推进被动波次。")
    elif key == "malzahar":
        if field == "brief":
            wave = (f"部署完成{rule['spawn_initial_delay']:g}秒后开始召唤，此后每{rule['spawn_interval']:g}秒从脚下同一个固定裂隙"
                    f"依次召唤{rule['spawn_count']}只{rules[rule['spawn_id']]['name']}，间隔{rule['spawn_sequence_interval']:g}秒。")
            card[field] = "空中后排召唤法师。" + wave
            passive("周期召唤", wave + "眩晕、冰冻、凝滞期间到期延后，解除后发出并重计周期。已发出的召唤不被打断。")
        summon = rule["active_skills"][1]
        skill(1, f"施法期间可以移动，不能攻击。动作开始{summon['impact_delay']:g}秒后开启裂隙，"
              f"以{summon['spawn_sequence_interval']:g}秒间隔召唤{summon['spawn_count']}只{rules[summon['spawn_id']]['name']}。")
    elif key == "kayle":
        passive("登神之阶", f"近战攻击或远程光剑命中时叠1层，每层提高{rule['hit_haste_per_stack']:.0%}攻速，"
                f"最多{rule['hit_haste_max_stacks']}层，刷新全部层数的{rule['hit_haste_duration']:g}秒持续时间。"
                "光剑发出时同时产生独立的焰浪。焰浪按技能判定，不叠层。")
    elif key == "scarecrow":
        card[field] = (f"部署等待{rule['deploy_time']:g}秒。每轮汲取射程内敌人{rule['drain_duration']:g}秒，每个目标每秒{rule['damage']:g}伤害，"
                       f"回复非建筑敌人实际损失生命的{rule['innate_lifesteal_ratio']:.0%}。断线或被效果护盾挡下的目标本轮不再连接。"
                       f"停{rule['drain_pause']:g}秒后重新选敌。自然衰血{rule['lifespan']:g}秒，治疗可延长存续。")
        passive("生命汲取", "每轮按目标分别检查效果护盾，已接通的汲取不受中途开盾影响。目标离开射程即断线，新目标等下一轮。")
    elif key == "aurelionsol":
        card[field] = ("持续吐息攻击空中、地面或建筑目标，每秒一段。换目标或断线重连时立即开始新段。击杀积累星辰，让星落升级为天瀑。")
        passive("持续攻击", f"持续对当前目标造成每秒{rule['damage']:g}伤害。每段开始时检查效果护盾，被挡后本段不再造成伤害。")
    elif key == "soul_tentacle":
        length, width = rule["fixed_attack_length"] / 40, rule["fixed_attack_width"] / 40
        card[field] = (f"常规攻击按技能判定。起手时锁定方向并预警，前摇结束时拍击前方长{length:g}格、宽{width:g}格的区域，"
                       f"对区域内的地面敌人造成{rule['damage']:g}伤害。")
        passive("触手拍击", "拍下时判定命中。敌人离开预警区即可躲开，后来进入的敌人也会受到伤害。")
        buff = rule["active_skills"][0]
        skill(0, f"{buff['duration']:g}秒内不可选中，暂停自然衰血，攻速提高{buff['attack_speed_multiplier'] - 1:.0%}。")
    elif key == "target_dummy":
        burst = rule["active_skills"][0]
        targets = "地面敌人" if burst["ground_only"] else "地面与空中敌人"
        skill(0, f"获得{burst['damage_reduction']:.0%}减伤，持续{burst['duration']:g}秒。到期对半径{burst['radius']:g}内的{targets}造成"
              f"{burst['damage']:g}伤害。提前死亡或凝滞中到期不爆炸。")
    elif key in ("thorn_spitter", "vine_lasher"):
        buff = rule["active_skills"][0]
        growth = (f"持续{buff['duration']:g}秒。生命上限提高{buff['health_bonus_ratio']:.0%}并获得新增生命，"
                  f"体型和碰撞半径增大{buff['body_scale_multiplier'] - 1:.0%}，")
        if key == "thorn_spitter":
            card[field] = f"发射追踪尖刺攻击地面和空中敌人，射程{rule['range'] / 40:g}格。"
            skill(0, growth + f"每发伤害提高{buff['damage_multiplier'] - 1:.0%}至{rule['damage'] * buff['damage_multiplier']:g}。发射时确定伤害。")
        else:
            slow = f"命中使敌人减速{1 - rule['on_hit_slow_multiplier']:.0%}，持续{rule['on_hit_slow_duration']:g}秒。"
            card[field] = "挥动藤蔓攻击地面敌人。" + slow
            passive("攻击减速", slow + "再次命中刷新持续时间。")
            skill(0, growth + f"攻速提高{buff['attack_speed_multiplier'] - 1:.0%}。")
    elif key in ("tombstone", "void_gate"):
        child = rules[rule["spawn_id"]]
        name = child["name"].removesuffix("（单只）")
        delay = rule.get("spawn_initial_delay", 0)
        first = f"部署完成{delay:g}秒后" if delay else "部署完成时"
        spawn = f"{first}召唤{rule['spawn_count']}只{name}，之后每{rule['spawn_interval']:g}秒召唤一批。"
        passive("周期召唤", spawn + "眩晕、冰冻或凝滞中到期，解除后只补一批并重新计时。")
        active = rule["active_skills"][0]
        extra = rules[active["spawn_id"]]["name"].removesuffix("（单只）")
        if key == "tombstone":
            death = f"被摧毁或自然到期时，额外召唤{rule['death_spawn_count']}只{rules[rule['death_spawn_id']]['name']}。"
            passive("亡语", death)
            card[field] = spawn + death
            skill(0, f"立即额外召唤{active['spawn_count']}只{extra}，周期召唤的时间不变。")
        else:
            wait = rule.get("spawn_deploy_time", child.get("deploy_time", 1))
            card[field] = spawn + f"周期召唤的{name}未强化，出生后等待{wait:g}秒才能行动。"
            member = rules[active["spawn_id"]]
            buff = next(s for s in member["active_skills"] if s["kind"] == "sacrifice_empower")
            skill(0, f"立即摧毁自身，召唤{active['spawn_count']}只已获得{buff['name']}的{extra}。"
                  f"每只爆炸造成{member['sacrifice_damage'] * buff['damage_multiplier']:g}伤害，"
                  f"生命上限提高{buff['health_bonus_ratio']:.0%}，体型增大{buff['body_scale_multiplier'] - 1:.0%}，"
                  f"移速提高{buff['speed_multiplier'] - 1:.0%}。普通死亡不会额外召唤。")
    elif key == "void_spawn":
        buff = rule["active_skills"][0]
        card[field] = (f"并排部署{rule['deployment_count']}只虚空兽，只追击建筑。起跳时牺牲自身，{rule['sacrifice_delay']:g}秒后"
                       f"对锁定的建筑造成{rule['sacrifice_damage']:g}伤害，按技能判定。")
        skill(0, f"永久强化本组存活成员，爆炸伤害提高至{rule['sacrifice_damage'] * buff['damage_multiplier']:g}，"
              f"生命上限提高{buff['health_bonus_ratio']:.0%}并获得新增生命，体型增大{buff['body_scale_multiplier'] - 1:.0%}，"
              f"移速提高{buff['speed_multiplier'] - 1:.0%}。已起跳的成员不受影响。")
    elif key in ("ziggs", "sivir"):
        prefix = "常规攻击按技能判定。"
        card[field] = prefix + card[field].removeprefix(prefix)
    for index, spec in enumerate(rule.get("active_skills", [])):
        if spec["kind"] != "effect_shield":
            continue
        reward = (f"回复{spec['block_heal']:g}生命" if "block_heal" in spec else
                  f"攻速提高{spec['block_attack_speed_multiplier'] - 1:.0%}，持续{spec['block_haste_duration']:g}秒")
        skill(index, f"获得{spec['duration']:g}秒效果护盾，挡下一个敌方攻击段及其附带效果，成功抵挡后{reward}。"
              "被挡的一段仍计入攻击者的命中次数与资源，后续各段独立判定。已有状态和友方效果不受影响。")
