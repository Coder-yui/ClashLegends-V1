//! Only the public roster and the requesting seat contribute to its manifest.
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub(crate) struct MatchResources<'a> {
    pub model_resources: BTreeSet<&'static str>,
    pub active_skills: BTreeMap<&'a str, &'a str>,
}

fn model_index() -> &'static Value {
    static INDEX: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    INDEX.get_or_init(|| {
        serde_json::from_str(include_str!("../../../content/model_resources.json")).unwrap()
    })
}

fn model_paths(paths: &'static Value) -> impl Iterator<Item = &'static str> {
    paths
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

pub(super) fn public_model_resources() -> BTreeSet<&'static str> {
    let index = model_index();
    let mut files = BTreeSet::new();
    for id in [
        "princess_tower",
        "nexus",
        "melee_minion",
        "ranged_minion",
        "super_minion",
        "siege_minion",
    ] {
        for side in [0, 1] {
            files.extend(model_paths(&index[id][side]["base"]));
        }
    }
    files
}

/// The private part of the manifest can only depend on this seat's frozen deck.
pub(crate) fn match_resources(deck: &Value) -> MatchResources<'_> {
    let index = model_index();
    let mut files = public_model_resources();
    let cards = deck["cards"].as_array().unwrap();
    let mut active_skills = BTreeMap::new();
    let active_mirror = cards.iter().take(2).any(|c| c == "mirror");
    for (slot, id) in cards.iter().filter_map(Value::as_str).enumerate() {
        let entry = &index[id][0]; // The requesting player always deploys blue models.
        files.extend(model_paths(&entry["base"]));
        if slot < 2 || active_mirror {
            if let Some(skill) = deck["skills"][id].as_str() {
                active_skills.insert(id, skill);
                files.extend(model_paths(&entry[skill]));
            }
        }
    }
    MatchResources {
        model_resources: files,
        active_skills,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn each_seat_prepares_public_armies_and_only_its_own_active_packs() {
        let plain = json!({"deck":{"cards":["heal","zap","ashe"],"skills":{"ashe":"ashe.volley"}}});
        let other = json!({"deck":{"cards":["gold_ward","void_gate"],"skills":{}}});
        let deck = json!({"cards":["inhibitor"],"skills":{}});
        let gate = match_resources(&deck);
        assert!(gate.model_resources.contains("inhibitor-blue"));
        assert!(!gate.model_resources.contains("inhibitor-red"));
        let base = match_resources(&plain["deck"]);
        assert!(base.active_skills.is_empty());
        assert!(
            base.model_resources.contains("ashe") && !base.model_resources.contains("void_gate")
        );
        assert!(
            !base.model_resources.contains("ashe-volley")
                && !base.model_resources.contains("ashe-review")
        );
        for active in [
            json!(["ashe", "heal", "zap"]),
            json!(["mirror", "heal", "ashe"]),
        ] {
            let mut deck = plain.clone();
            deck["deck"]["cards"] = active;
            let full = match_resources(&deck["deck"]);
            assert_eq!(full.active_skills.get("ashe"), Some(&"ashe.volley"));
            assert!(
                full.model_resources.contains("ashe-volley")
                    && !full.model_resources.contains("ashe-review")
            );
        }
        assert!(!match_resources(&other["deck"])
            .model_resources
            .contains("ashe"));
    }
}
