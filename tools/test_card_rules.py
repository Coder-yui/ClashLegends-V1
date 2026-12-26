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
