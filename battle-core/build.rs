use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, fs};
mod build_content;
#[path = "src/classic/kinds.rs"]
mod classic;
#[allow(dead_code)]
#[path = "src/control_rules.rs"]
mod control_rules;
#[path = "src/rule_fields.rs"]
mod rule_fields;
#[path = "src/rule_schema.rs"]
#[allow(dead_code)]
mod rule_schema;
#[path = "src/rule_validation.rs"]
mod rule_validation;
#[path = "src/classic/spell_kind.rs"]
mod spell_kind;
#[path = "src/time.rs"]
#[allow(dead_code)]
mod time;
fn read(p: &str) -> Value {
    serde_json::from_slice(&fs::read(p).unwrap()).unwrap()
}
fn main() {
    let public = read("../content/catalog.json");
    let rules = read("../content/battle_rules.json");
    let mut cards = BTreeSet::new();
    let mut skills = BTreeSet::new();
    for card in public["cards"].as_array().unwrap() {
        let id = card["id"].as_str().unwrap();
        assert!(cards.insert(id), "duplicate card {id}");
        let r = &rules[id];
        assert!(r.is_object(), "missing card {id}");
        assert_eq!(
            card["type"], r["type"],
            "{id}: catalog type differs from battle rules"
        );
        assert_eq!(
            card["cost"], r["cost"],
            "{id}: catalog price differs from battle rules"
        );
        assert_eq!(
            id == "mirror",
            r["spell_kind"] == "mirror",
            "{id}: invalid mirror mapping"
        );
        if card["type"] == "spell" {
            let kind = r["spell_kind"].as_str().unwrap();
            assert!(
                kind == "mirror" || spell_kind::CardSpell::from_kind(kind).is_some(),
                "unknown spell {id}/{kind}"
            );
        }
        let options = r["active_skills"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let listed = card["skills"].as_array().unwrap();
        assert_eq!(listed.len(), options.len(), "{id} skill count");
        for sk in listed {
            let key = sk["id"].as_str().unwrap();
            assert!(skills.insert(key), "duplicate {key}");
            let spec = options
                .iter()
                .find(|v| v["id"] == key)
                .unwrap_or_else(|| panic!("missing rule {key}"));
            if r["type"] == "spell" {
                assert!(
                    r["cost"]
                        .as_u64()
                        .zip(spec["cost"].as_u64())
                        .is_some_and(|(base, extra)| base <= 10 && extra <= 10 - base),
                    "{key} total spell cost exceeds the wallet"
                );
            }
        }
    }
    for (id, r) in rules.as_object().unwrap() {
        assert_eq!(
            r["selectable"] != false,
            cards.contains(id.as_str()),
            "{id}: catalog membership differs from selectable"
        );
        rule_fields::validate(r)
            .and_then(|_| rule_fields::validate_references(&rules, r))
            .and_then(|_| rule_fields::validate_revival(&rules, id))
            .unwrap_or_else(|e| panic!("{id}: {e}"));
    }
    let maps = read("../content/maps.json");
    let modes = read("../content/modes.json");
    let mut map_ids = BTreeSet::new();
    for m in maps.as_array().unwrap() {
        let id = m["id"].as_str().unwrap();
        assert!(map_ids.insert(id), "duplicate map {id}");
        let (w, h, t) = (
            m["width"].as_f64().unwrap(),
            m["height"].as_f64().unwrap(),
            m["tile"].as_f64().unwrap(),
        );
        let origin = |i: usize| m["tileOrigin"][i].as_f64().unwrap_or(0.);
        assert!(
            t > 0.
                && origin(0) >= 0.
                && origin(1) >= 0.
                && (w - 2. * origin(0)) % t == 0.
                && (h - 2. * origin(1)) % t == 0.
                && m["projection"].as_f64().is_some_and(|v| v > 0. && v <= 1.),
            "invalid geometry {id}"
        );
        if let Some(teams) = m["landmarks"].as_array() {
            let lanes = m["lanes"].as_array().expect("surveyed map needs lanes");
            assert!(
                teams.len() == 2 && !lanes.is_empty(),
                "invalid sides for {id}"
            );
            for team in teams {
                for positions in ["towers", "front", "buildingFront"] {
                    assert_eq!(
                        team[positions].as_array().unwrap().len(),
                        lanes.len(),
                        "invalid {positions} for {id}"
                    );
                }
                for radius in ["towerRadius", "nexusRadius"] {
                    assert!(
                        team[radius].as_f64().is_some_and(|n| n > 0.),
                        "invalid {radius} for {id}"
                    );
                }
            }
            for route in lanes {
                let points = route.as_array().unwrap();
                assert!(
                    points.len() >= 2
                        && points.first() == Some(&teams[1]["spawn"])
                        && points.last() == Some(&teams[0]["spawn"])
                        && points.windows(2).all(|pair| pair[0] != pair[1]),
                    "invalid spawn path for {id}"
                );
            }
            assert!(
                m["redHome"].is_array()
                    && ["pockets", "redPockets"]
                        .iter()
                        .all(|key| m[*key].as_array().is_some_and(|v| v.len() == lanes.len())),
                "incomplete deployment zones for {id}"
            );
        }
        let homes = ["home", "redHome"]
            .into_iter()
            .filter_map(|f| m[f].as_array())
            .flatten();
        let pockets = ["pockets", "redPockets"]
            .into_iter()
            .filter_map(|f| m[f].as_array())
            .flatten()
            .flat_map(|lane| lane.as_array().unwrap());
        for rect in homes.chain(pockets) {
            let v: Vec<_> = rect
                .as_array()
                .unwrap()
                .iter()
                .map(|n| n.as_u64().unwrap() as f64)
                .collect();
            assert!(
                v.len() == 4
                    && v[2] > 0.
                    && v[3] > 0.
                    && (v[0] + v[2]) * t <= w - 2. * origin(0)
                    && (v[1] + v[3]) * t <= h - 2. * origin(1),
                "invalid deployment region {id}"
            );
        }
    }
    let mut mode_ids = BTreeSet::new();
    for mode in modes.as_array().unwrap() {
        assert!(mode_ids.insert(mode["id"].as_str().unwrap()));
        assert!(mode["mapIds"]
            .as_array()
            .is_some_and(|ids| !ids.is_empty()
                && ids.iter().all(|id| map_ids.contains(id.as_str().unwrap()))));
        assert!(
            mode["deckSize"] == 8
                && mode["regulation"].as_u64().unwrap() > 0
                && mode["regulation"].as_u64() < mode["end"].as_u64(),
            "invalid classic mode"
        );
    }
    for path in ["catalog", "battle_rules", "attack_timing", "maps", "modes"] {
        println!("cargo:rerun-if-changed=../content/{path}.json");
    }
    for path in [
        "build.rs",
        "build_content.rs",
        "src/control_rules.rs",
        "src/classic/kinds.rs",
        "src/time.rs",
        "src/rule_validation.rs",
        "src/rule_schema.rs",
        "src/rule_fields.rs",
        "src/classic/spell_kind.rs",
    ] {
        println!("cargo:rerun-if-changed={path}");
    }
    let gameplay = build_content::gameplay(&public, rules, maps, modes);
    let attacks = read("../content/attack_timing.json");
    for (key, forms) in attacks.as_object().expect("attack timing catalog") {
        assert!(
            forms["base"].is_object(),
            "{key}: missing base attack timing"
        );
        for (form, roles) in forms.as_object().unwrap() {
            assert!(
                matches!(form.as_str(), "base" | "alternate") && roles["attack"].is_array(),
                "{key}/{form}: invalid attack form"
            );
            for (role, nodes) in roles.as_object().unwrap() {
                assert!(
                    nodes.as_array().is_some_and(|v| !v.is_empty()
                        && v.iter()
                            .all(|n| n.as_u64().is_some_and(|n| (1..=1_000_000).contains(&n)))),
                    "{key}/{form}/{role}: expected nonempty windup ratios in millionths"
                );
            }
        }
    }
    let digest = Sha256::digest(serde_json::to_vec(&(gameplay, attacks)).unwrap());
    println!(
        "cargo:rustc-env=BATTLE_CONTENT=roster-{}",
        digest
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    );
}
