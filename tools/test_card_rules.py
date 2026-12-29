"""Changing one V1 rule must refresh all displays of that value."""
from copy import deepcopy
import json
from pathlib import Path
import unittest

from card_attack_timing import enrich_card_timings
from card_damage_text import apply_damage_text


ROOT = Path(__file__).resolve().parents[1]


class CardRuleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.timings = json.loads((ROOT / "content/attack_timing.json").read_text())
        cls.details = json.loads((ROOT / "web/src/preparation-data.json").read_text())
        catalog = json.loads((ROOT / "content/catalog.json").read_text())
        cls.catalog = {card["id"]: card for card in catalog["cards"]}

    def setUp(self):
        self.rules = json.loads((ROOT / "content/battle_rules.json").read_text())

    def project(self, key):
        card = deepcopy(self.details[key])
        card["skills"].reverse()
        enrich_card_timings({key: card}, self.rules, self.timings)
        public = deepcopy(self.catalog[key])
        apply_damage_text(public, key, self.rules)
        return card, public

    def test_storm_text_tracks_both_stages(self):
        self.rules["anivia"]["active_skills"][0].update(
            radius=106, zone_duration=5, zone_growth_duration=2, damage=11, zone_damage=33,
            cast_duration=.9, impact_delay=.1,
            slow_multiplier=.9, zone_slow_multiplier=.85, zone_slow_duration=1.25)
        for card in self.project("anivia"):
            text = card["skills"][0]["description"]
            for expected in ("0.1秒后", "施法后0.9秒", "持续5秒", "2秒内从半径53扩大到106", "11伤害并减速10%", "33伤害并减速15%", "持续1.25秒"):
                self.assertIn(expected, text)

    def test_egg_protection_requires_the_revival_flag(self):
        egg = self.rules["anivia_egg"]
        egg.update(timed_revival_delay=2.5, hp=192)
        for enabled in (True, False):
            egg["timed_revival_unstoppable"] = enabled
            detail, public = self.project("anivia")
            for text in (detail["brief"], public["description"]):
                self.assertIn("192生命", text)
                self.assertIn("2.5秒", text)
                self.assertEqual("不可阻挡" in text, enabled)

    def test_structure_summaries_do_not_reuse_old_timing_or_another_wave(self):
        self.rules["soul_tentacle"].update(fixed_attack_length=320, fixed_attack_width=100, damage=154)
        for text in (self.project("soul_tentacle")[0]["brief"], self.project("soul_tentacle")[1]["description"]):
            self.assertIn("长8格、宽2.5格", text)
            self.assertIn("154伤害", text)
            self.assertNotIn("0.75秒", text)
        tomb = self.rules["tombstone"]
        tomb.update(spawn_initial_delay=2, spawn_count=3, spawn_interval=6, death_spawn_count=1)
        tomb["active_skills"][0]["spawn_count"] = 5
        detail, public = self.project("tombstone")
        for text in (detail["brief"], public["description"]):
            self.assertIn("部署完成2秒后召唤3只", text)
            self.assertIn("每6秒", text)
            self.assertIn("额外召唤1只", text)
        self.assertIn("额外召唤5只", detail["skills"][0]["description"])
        self.rules["void_spawn_single"]["deploy_time"] = 0.35
        self.assertIn("等待0.35秒", self.project("void_gate")[0]["brief"])
        self.rules["void_spawn_single"]["active_skills"][0].update(damage_multiplier=1.75)
        for card in self.project("void_gate"):
            text = card["skills"][0]["description"]
            self.assertIn("2只已获得虚空强化的虚空兽", text)
            self.assertIn("每只爆炸造成420伤害", text)

    def test_jump_attributes_follow_each_source(self):
        for key, owner, reach in [("void_spawn", "void_spawn", 50), ("void_gate", "void_spawn_single", 60)]:
            self.rules[owner].update(range=reach, sacrifice_damage=265, sacrifice_delay=0.95)
            detail, _ = self.project(key)
            attrs = {a["name"]: a["value"] for a in detail["sections"][-1]["attributes"]}
            self.assertEqual(attrs["起跳距离"], f"{reach}（{reach / 40:.2f}格）")
            self.assertEqual(attrs["爆炸伤害"], "265")
            self.assertEqual(attrs["爆炸延迟"], "0.95秒")

    def test_structure_skill_values_follow_the_selected_branch(self):
        self.rules["target_dummy"]["active_skills"][0].update(ground_only=True, damage=95, radius=130)
        self.rules["vine_lasher"]["active_skills"][0]["attack_speed_multiplier"] = 1.35
        self.rules["thorn_spitter"]["damage"] = 90
        self.rules["void_spawn"]["sacrifice_damage"] = 260
        for key, text in [("target_dummy", "半径130内的地面敌人造成95伤害"), ("vine_lasher", "攻速提高35%"),
                          ("thorn_spitter", "提高50%至135"), ("void_spawn", "爆炸伤害提高至390")]:
            for card in self.project(key):
                self.assertIn(text, card["skills"][0]["description"])

    def test_reksai_deployment_updates_summaries_and_passive(self):
        self.rules["reksai"].update(deploy_time=1.25, deploy_sweep_knockback=60, deploy_sweep_duration=0.35)
        card, public = self.project("reksai")
        for text in (card["brief"], public["description"], card["passives"][0]["description"]):
            self.assertIn("0.35秒", text)
            self.assertIn("1.5格", text)
            self.assertIn("1.25秒", text)

    def test_combo_timing_damage_and_passive_share_one_pattern(self):
        self.rules["sett"].update(damage=80, attack_pattern=[0.5, 1.5], attack_damage_multipliers=[1, 2])
        card, _ = self.project("sett")
        attrs = {a["name"]: a["value"] for a in card["sections"][0]["attributes"]}
        self.assertEqual(attrs["单次伤害"], "80（左拳），160（右拳）")
        self.assertEqual(attrs["每秒伤害"], "120")
        self.assertIn("左拳后 0.50 秒", attrs["攻击间隔"])
        text = card["passives"][0]["description"]
        self.assertIn("右拳造成 160 点伤害", text)
        self.assertIn("右拳出手后 1.50 秒", text)

    def test_close_damage_reaches_both_summaries_and_passive(self):
        self.rules["samira"]["close_attack_damage_multiplier"] = 1.75
        card, public = self.project("samira")
        self.assertEqual(card["brief"], public["description"])
        self.assertIn("提高75%", card["brief"])
        self.assertIn("提高 75%", card["passives"][0]["description"])

    def test_changing_splash_and_empowerment_updates_both_displays(self):
        rule = self.rules["yorick"]
        rule.update(damage=100, splash_radius=50)
        rule["active_skills"][0].update(empowered_damage_multiplier=2.5, hit_heal=150)
        card, public = self.project("yorick")
        self.assertIn("周围50", card["passives"][0]["description"])
        for display in (card, public):
            self.assertIn("造成250伤害并溅射。主击生效时回复150生命", display["skills"][0]["description"])

    def test_periodic_and_active_summons_keep_their_own_clocks(self):
        rule = self.rules["malzahar"]
        rule.update(spawn_initial_delay=4, spawn_count=5, spawn_sequence_interval=0.75)
        summon = rule["active_skills"][1]
        summon.update(impact_delay=0.35, spawn_count=2, spawn_sequence_interval=0.2)
        card, public = self.project("malzahar")
        for text in (card["brief"], card["passives"][0]["description"]):
            self.assertIn("部署完成4秒后", text)
            self.assertIn("召唤5只虚灵，间隔0.75秒", text)
        for display in (card, public):
            active = next(s for s in display["skills"] if s["id"] == summon["id"])
            self.assertIn("开始0.35秒后开启裂隙，以0.2秒间隔召唤2只虚灵", active["description"])

    def test_reinforcement_delay_is_separate_from_unit_readiness(self):
        self.rules["inhibitor"]["active_skills"][0].update(impact_delay=1.25, cost=3)
        for display in self.project("inhibitor"):
            self.assertIn("施放时消耗3金币，1.25秒后召唤1个可立即行动的超级兵", display["skills"][0]["description"])
