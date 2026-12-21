"""Small source fixtures for timing inheritance and explicit overrides."""
from decimal import Decimal as D
import unittest

from attack_slots import AttackSlots, CAST, OFFSET, SCALE, TOTAL, resolve_slot


class AttackSlotTests(unittest.TestCase):
    def setUp(self):
        self.base = resolve_slot({CAST: D("0.3"), TOTAL: D("1.52"), SCALE: D("0.5")})

    def test_incomplete_local_pair_cannot_borrow_a_denominator(self):
        for fields in ({}, {CAST: 0}, {CAST: D("0.4")}, {TOTAL: 2}, {TOTAL: 2, CAST: 0}):
            self.assertEqual(resolve_slot(fields, self.base), self.base)

    def test_offset_and_speed_are_independent_overrides(self):
        self.assertEqual(resolve_slot({OFFSET: D(0)}, self.base)[:2], (D("0.30"), D("0.5")))
        self.assertEqual(resolve_slot({SCALE: D(0)}, self.base)[:2], (self.base[0], 0))
        fields = {CAST: 0, OFFSET: D("-0.12"), SCALE: D("0.6")}
        self.assertEqual(resolve_slot(fields, self.base)[:2], (D("0.18"), D("0.6")))

    def test_complete_time_pair_sets_its_own_speed_default(self):
        fields = {CAST: D("0.27"), TOTAL: D("1.6")}
        self.assertEqual(resolve_slot(fields, self.base)[:2], (D("0.16875"), 1))

    def test_named_extra_and_crit_slots(self):
        slots = AttackSlots("aatrox", """
        basicAttack: embed = AttackSlotData {
            mAttackTotalTime: option[f32] = { 1.52 }
            mAttackCastTime: option[f32] = { 0.3 }
        }
        extraAttacks: list[embed] = {
            AttackSlotData {
                mAttackCastTime: option[f32] = { 0 }
                mAttackName: option[string] = { "AatroxPassiveAttack" }
            }
        }
        critAttacks: list[embed] = {
            AttackSlotData {
                mAttackName: option[string] = { "AatroxCritAttack" }
            }
        }""")
        spell = "castFrame: f32 = 12\nspellCastTime: f32 = 0.45\nmCastTime: f32 = 0.4"
        for name in ("AatroxBasicAttack", "AatroxPassiveAttack", "AatroxCritAttack"):
            self.assertEqual(slots.windup(name, spell)[0], self.base[0])
        with self.assertRaises(ValueError):
            slots.windup("UnreviewedSpell", spell)

    def test_only_the_selected_attack_override_applies(self):
        slots = AttackSlots("garen", """
        basicAttack: embed = AttackSlotData {
            mAttackDelayCastOffsetPercent: option[f32] = { -0.12 }
        }""")
        spell = """
            mOverrideAttackTime: pointer = OverrideAttackTimeData {
                mTotalAttackTimeSecs: pointer = GameCalculation {
                    mNumber: f32 = 1.7
                }
                mCastTimePercent: f32 = 0.2
            }"""
        self.assertEqual(slots.windup("GarenQAttack", spell)[0], D("0.2"))
        self.assertEqual(slots.windup("GarenBasicAttack", "")[0], D("0.18"))
        with self.assertRaises(ValueError):
            slots.windup("GarenQAttack", spell.replace("mCastTimePercent", "other"))
