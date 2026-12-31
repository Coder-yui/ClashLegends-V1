use super::*;
use std::{fs, io::Write};

/// Export genuine workbench frames for the WebGL stage regression.
#[test]
#[ignore]
fn export_effect_stages() {
    let out = std::env::var("CLASH_EFFECT_FRAMES").unwrap();
    fs::create_dir_all(&out).unwrap();
    let catalog: Value =
        serde_json::from_str(include_str!("../../../../../content/catalog.json")).unwrap();
    let roster_mode = std::env::var("CLASH_EFFECT_ROSTER").ok();
    let swing_speed = std::env::var("CLASH_SWING_SPEED")
        .ok()
        .map(|mode| match mode.as_str() {
            "slow" => false,
            "fast" => true,
            _ => panic!("expected slow or fast"),
        });
    let roster = roster_mode.is_some();
    let encounters = roster_mode.as_deref() == Some("encounters");
    let summons = roster_mode.as_deref() == Some("summons");
    let swings = roster_mode.as_deref() == Some("swings");
    let timing = matches!(roster_mode.as_deref(), Some("timing" | "windups"));
    let attacks = std::env::var_os("CLASH_EFFECT_ATTACKS").is_some();
    let rules: Value =
        serde_json::from_str(include_str!("../../../../../content/battle_rules.json")).unwrap();
    let cases = match roster_mode.as_deref() {
        _ if attacks => [
            "blitzcrank",
            "darius",
            "garen",
            "kayle",
            "kayn",
            "malphite",
            "nocturne",
            "pantheon",
            "reksai",
            "samira",
            "sett",
            "tryndamere",
            "twisted_fate",
        ]
        .into_iter()
        .map(|name| (name, Team::Blue, 0))
        .collect(),
        // Keep an uninterrupted target through multiple swings. These forms and
        // empowered attacks are often preempted in the general effect scenes.
        Some("windups") => vec![
            ("azir", Team::Blue, 0),
            ("jinx", Team::Red, 0),
            ("kayle", Team::Blue, 0),
            ("ranged_minion", Team::Red, 0),
            ("teemo", Team::Blue, 0),
        ],
        Some("timing") => vec![
            ("anivia", Team::Blue, 0),
            ("belveth", Team::Blue, 0),
            ("gnar", Team::Blue, 0),
            ("gnar", Team::Red, 0),
            ("jinx", Team::Blue, 0),
            ("nocturne", Team::Blue, 0),
            ("nocturne", Team::Blue, 1),
            ("ornn", Team::Blue, 0),
            ("rift_herald", Team::Blue, 0),
            ("sion", Team::Blue, 0),
            ("yorick", Team::Blue, 0),
            ("enraged_reksai", Team::Blue, 0),
            ("nest_reksai", Team::Blue, 0),
        ],
        Some("encounters") => [
            "aurelionsol",
            "ivern",
            "jax",
            "sion",
            "sivir",
            "missfortune",
            "target_dummy",
            "scarecrow",
            "soul_tentacle",
            "thorn_spitter",
            "vine_lasher",
            "queen_nest",
            "scuttle_crab",
            "void_scuttle_crab",
            "void_spawn",
            "void_gate",
            "voidmite",
            "apex_turret",
            "evolution_turret",
            "shurima_guard",
            "graves",
            "sona",
            "ziggs",
            "demacian_standard",
            "rift_herald",
            "tombstone",
        ]
        .into_iter()
        .map(|name| (name, Team::Red, 0))
        .chain(std::iter::once(("queen_nest", Team::Red, 1)))
        .collect(),
        Some("factions") => vec![
            ("ranged_minion", Team::Red, 0),
            ("siege_minion", Team::Red, 0),
            ("melee_minion", Team::Red, 0),
            ("super_minion", Team::Red, 0),
            ("melee_minion", Team::Blue, 0),
            ("ranged_minion", Team::Blue, 0),
            ("siege_minion", Team::Blue, 0),
            ("super_minion", Team::Blue, 0),
            ("voidfish", Team::Red, 0),
            ("melee_minion_squad", Team::Red, 0),
            ("super_minion_squad", Team::Red, 0),
            ("ranged_minion_squad", Team::Red, 0),
            ("minion_squad", Team::Red, 0),
            ("heavy_minion_squad", Team::Red, 0),
            ("siege_minion_squad", Team::Red, 0),
        ],
        Some("swings") => ["aatrox", "jayce", "tibbers"]
            .into_iter()
            .map(|kind| (kind, Team::Blue, 0))
            .collect(),
        Some("summons") => [
            "tibbers",
            "voidfish",
            "voidfish_ranged",
            "voidfish_ranged_army",
            "voidfish_ranged_single",
        ]
        .into_iter()
        .map(|kind| (kind, Team::Blue, 0))
        .collect(),
        Some("derivatives") => {
            let mut cases = Vec::new();
            for (kind, rule) in rules.as_object().unwrap() {
                if rule["selectable"] == false && rule["hp"].is_number() {
                    let count = rule["active_skills"].as_array().map_or(0, Vec::len);
                    cases.extend((0..count.max(1)).map(|index| (kind.as_str(), Team::Blue, index)));
                }
            }
            cases
        }
        Some(_) => {
            let mut cases = Vec::new();
            for card in catalog["cards"].as_array().unwrap() {
                let name = card["id"].as_str().unwrap();
                if rules[name]["type"] == "spell"
                    && !["airdrop_bear", "heal", "mirror"].contains(&name)
                {
                    continue;
                }
                let count = card["skills"].as_array().unwrap().len();
                cases.extend((0..count.max(1)).map(|index| (name, Team::Blue, index)));
                if name == "airdrop_bear" || name == "heal" {
                    cases.push((name, Team::Blue, count));
                }
            }
            cases
        }
        None => vec![
            ("ekko", Team::Blue, 0),
            ("ekko", Team::Red, 0),
            ("blitzcrank", Team::Blue, 0),
            ("jayce", Team::Blue, 0),
            ("kassadin", Team::Blue, 0),
            ("scarecrow", Team::Blue, 0),
            ("apex_turret", Team::Blue, 0),
            ("malzahar", Team::Blue, 1),
            ("pantheon", Team::Blue, 0),
            ("pantheon", Team::Red, 0),
            ("reksai", Team::Blue, 0),
            ("twisted_fate", Team::Blue, 0),
            ("twitch", Team::Blue, 0),
            ("malzahar", Team::Blue, 0),
            ("void_spawn", Team::Blue, 0),
            ("pix", Team::Blue, 0),
            ("gold_ward", Team::Blue, 0),
            ("void_gate", Team::Blue, 0),
            ("pillar_of_ice", Team::Blue, 0),
            ("tristana", Team::Blue, 0),
            ("sivir", Team::Blue, 0),
            ("voidfish_ranged", Team::Blue, 0),
            ("shurima_guard", Team::Blue, 0),
        ],
    };
    // The same skill locks its strength at cast start. Sample incoming Lightning
    // on both sides of that step without editing the simulated grit.
    let charged = attacks.then_some(("sett", Team::Blue, 0, true));
    for (name, team, skill_index, full_grit) in cases
        .into_iter()
        .map(|(name, team, index)| (name, team, index, false))
        .chain(charged)
    {
        let skill = if matches!(
            roster_mode.as_deref(),
            Some("derivatives" | "summons" | "swings")
        ) {
            let choice = &rules[name]["active_skills"][skill_index];
            choice["id"].as_str().or_else(|| choice["name"].as_str())
        } else {
            catalog["cards"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["id"] == name)
                .and_then(|c| c["skills"][skill_index]["id"].as_str())
        };
        let mut world = Workbench::new();
        // The red caster and siege minion engage a blue target inside a
        // standing red lane tower's attack radius.
        let origin = if encounters {
            Point::new(380., 340.)
        } else if timing && name == "ranged_minion" {
            Point::new(380., 430.)
        } else if attacks {
            Point::new(380., 940.)
        } else if roster_mode.as_deref() == Some("factions") {
            Point::new(300., 440.)
        } else {
            Point::new(380., 820.)
        };
        let opponent = if timing {
            if team == Team::Red || matches!(name, "rift_herald" | "ornn" | "belveth") {
                "training_dummy"
            } else {
                "training_unit_dummy"
            }
        } else if encounters && name == "vine_lasher" {
            "garen"
        } else if (attacks && name == "garen") || (encounters && name == "voidmite") {
            "training_dummy"
        } else if encounters || attacks || swings {
            "training_unit_dummy"
        } else if name == "blitzcrank" {
            "ashe"
        } else {
            "training_dummy"
        };
        let gap = if encounters {
            if name == "thorn_spitter" {
                -230.
            } else if ["graves", "sona", "ziggs", "vine_lasher"].contains(&name) {
                -170.
            } else {
                -108.
            }
        } else if attacks && name == "samira" {
            165.
        } else if name == "blitzcrank" {
            164.
        } else if name == "scarecrow" {
            74.
        } else {
            90.
        };
        let tentacle = encounters && name == "soul_tentacle";
        if roster || (name != "ekko" && name != "twitch") {
            let at = if tentacle {
                origin + Point::new(80., 80.)
            } else {
                Point::new(origin.x, origin.y - gap)
            };
            world.deploy(opponent, None, team.enemy(), at).unwrap();
        }
        if roster_mode.as_deref() == Some("factions") && name == "siege_minion" {
            for offset in [-36., 66.] {
                world
                    .deploy(
                        "training_unit_dummy",
                        None,
                        team.enemy(),
                        origin + Point::new(offset, -gap),
                    )
                    .unwrap();
            }
        }
        if encounters && name == "target_dummy" {
            // The scarecrow's near edge is 117.42 away after grid snapping.
            // A second building stays beyond the new blast.
            world
                .deploy(
                    "scarecrow",
                    None,
                    team.enemy(),
                    origin + Point::new(-80., 120.),
                )
                .unwrap();
            world
                .deploy(
                    "training_dummy",
                    None,
                    team.enemy(),
                    origin + Point::new(200., 0.),
                )
                .unwrap();
        }
        // A second receiver off the centre line shares the same slam heading.
        let extra_tentacle_target = if tentacle {
            world
                .deploy(
                    "training_dummy",
                    None,
                    team.enemy(),
                    origin + Point::new(120., 200.),
                )
                .unwrap()
        } else {
            None
        };
        if name == "scarecrow" {
            world
                .deploy("melee_minion", None, team.enemy(), Point::new(410., 760.))
                .unwrap();
        }
        if roster && !encounters {
            world
                .deploy(
                    "training_unit_dummy",
                    None,
                    team.enemy(),
                    origin + Point::new(110., -66.),
                )
                .unwrap();
            world
                .deploy(
                    "training_unit_dummy",
                    None,
                    team,
                    origin + Point::new(-100., 0.),
                )
                .unwrap();
            if name == "heal" {
                // Inside the local heal but outside the preparatory damage.
                world
                    .deploy(
                        "training_unit_dummy",
                        None,
                        team,
                        origin + Point::new(80., 0.),
                    )
                    .unwrap();
                world
                    .deploy("melee_minion", None, team, origin + Point::new(-40., 38.))
                    .unwrap();
                world
                    .deploy(
                        "training_unit_dummy",
                        None,
                        team,
                        origin + Point::new(-170., 0.),
                    )
                    .unwrap();
                world
                    .deploy("zap", None, team.enemy(), origin + Point::new(-75., 0.))
                    .unwrap();
                for _ in 0..12 {
                    world.step();
                }
            }
            if name == "mirror" {
                world
                    .deploy("airdrop_bear", None, team, origin + Point::new(-140., 0.))
                    .unwrap();
            }
        }
        let unit = if attacks && name == "kayle" {
            "kayle_ranged"
        } else {
            name
        };
        let selected = world
            .deploy(unit, skill, team, origin)
            .unwrap_or_else(|error| panic!("failed to deploy {name} {skill:?}: {error:?}"));
        let mut lab = Lab {
            world,
            selected,
            epoch: 0,
            paused: true,
            speed: 4,
            stream: Default::default(),
        };
        let branch = if full_grit { "--full" } else { "" };
        let mut file = std::io::BufWriter::new(
            fs::File::create(format!(
                "{out}/{name}--{team:?}--{skill_index}{branch}.jsonl"
            ))
            .unwrap(),
        );
        let mut cursor = 0;
        let mut past = origin;
        for tick in 0..if timing {
            245
        } else if roster_mode.as_deref() == Some("factions") {
            190
        } else if encounters {
            305
        } else if attacks {
            240
        } else if name == "jayce" || swings {
            470
        } else if name == "scarecrow" {
            300
        } else {
            145
        } {
            if !roster && name == "kassadin" && matches!(tick, 25 | 87) {
                let control = if tick == 25 {
                    clash_battle_core::Control::Root
                } else {
                    clash_battle_core::Control::Silence
                };
                lab.world.control(selected.unwrap(), control).unwrap();
            }
            if !roster && tick == 96 && ["ekko", "twitch"].contains(&name) {
                lab.world
                    .deploy(
                        "training_dummy",
                        None,
                        team.enemy(),
                        Point::new(past.x + 35., past.y - 12.),
                    )
                    .unwrap();
            }
            if tick == 78
                && roster_mode.as_deref() == Some("factions")
                && matches!(
                    name,
                    "melee_minion" | "ranged_minion" | "siege_minion" | "super_minion"
                )
            {
                let view = lab.world.game().view(team);
                if let Some(unit) = view.field.units.iter().find(|u| Some(u.id) == selected) {
                    lab.world
                        .deploy("zap", None, team.enemy(), unit.position)
                        .unwrap();
                }
            }
            if summons
                && name.starts_with("voidfish_ranged")
                && tick
                    == match name {
                        "voidfish_ranged_single" => 105,
                        "voidfish_ranged" => 114,
                        _ => 72,
                    }
            {
                // Early death, sustained regeneration, and the last eligible step.
                lab.world.kill(selected.unwrap()).unwrap();
            }
            let cast_from = match name {
                _ if attacks => 162,
                "void_gate" if encounters => 150,
                "ekko" => 100,
                "jayce" => 310,
                "aatrox" if swings => 190,
                // Let Pantheon earn the first stack on T78 before the tap sequence.
                "pantheon" if !roster => 80,
                _ => 55,
            };
            // Lab casts bypass cooldowns. Repeating these would restart a windup,
            // refresh Undying Rage or replace a dash while measuring its aftermath.
            let single_cast = matches!(
                skill,
                Some("malzahar.nether-grasp" | "tryndamere.undying-rage")
            ) || matches!(name, "kayn_assassin" | "kayn_slayer");
            // Strip Granite Shield or charge Haymaker through real incoming damage.
            if attacks
                && ((name == "sett" && tick == if full_grit { 135 } else { 145 })
                    || (name == "malphite" && [90, 110].contains(&tick)))
            {
                let field = lab.world.game().view(team).field;
                let position = field
                    .units
                    .iter()
                    .find(|u| Some(u.id) == selected)
                    .unwrap()
                    .position;
                lab.world
                    .deploy("lightning", None, team.enemy(), position)
                    .unwrap();
            }
            if encounters && name == "aurelionsol" && tick == 76 {
                // Deploy after the warning appears so the wave is still under the star on impact.
                for (x, y) in [
                    (-40., 150.),
                    (40., 150.),
                    (-40., 190.),
                    (40., 190.),
                    (0., 210.),
                ] {
                    lab.world
                        .deploy(
                            "melee_minion",
                            None,
                            team.enemy(),
                            origin + Point::new(x, y),
                        )
                        .unwrap();
                }
                for _ in 0..2 {
                    lab.world
                        .deploy("zap", None, team, origin + Point::new(0., 170.))
                        .unwrap();
                }
            }
            if encounters && ["sivir", "target_dummy"].contains(&name) && tick == 61 {
                let field = lab.world.game().view(team).field;
                if let Some(unit) = field.units.iter().find(|u| Some(u.id) == selected) {
                    lab.world
                        .deploy("zap", None, team.enemy(), unit.position)
                        .unwrap();
                }
            }
            if encounters && name == "thorn_spitter" && tick == 78 {
                // Remove the enlarged plant while the thorns are in flight.
                lab.world.kill(selected.unwrap()).unwrap();
            }
            if encounters && name == "soul_tentacle" && tick == 246 {
                lab.world.kill(selected.unwrap()).unwrap();
            }
            if encounters
                && ((matches!(name, "evolution_turret" | "scarecrow") && tick == 100)
                    // Leave the first two slams intact, then lose both
                    // receivers halfway through a subsequent windup.
                    || (name == "soul_tentacle" && tick == 106))
            {
                let field = lab.world.game().view(team).field;
                let dummy = field
                    .units
                    .iter()
                    .find(|u| u.kind == "training_unit_dummy")
                    .unwrap()
                    .id;
                lab.world.kill(dummy).unwrap();
                if let Some(id) = extra_tentacle_target {
                    lab.world.kill(id).unwrap();
                }
                if name == "evolution_turret" {
                    lab.world
                        .deploy("garen", None, team.enemy(), origin + Point::new(150., 112.))
                        .unwrap();
                }
            }
            if encounters
                && tick == 150
                && [
                    "voidmite",
                    "apex_turret",
                    "scuttle_crab",
                    "queen_nest",
                    "void_spawn",
                    "tombstone",
                ]
                .contains(&name)
            {
                if let Some(id) = selected {
                    let _ = lab.world.kill(id);
                }
            }
            // Keep the base gate for natural spawns. The encounter also
            // observes a full periodic spit before the final double spawn.
            if timing {
                match (name, tick) {
                    ("gnar", 29) => lab.world.transform(selected.unwrap()).unwrap(),
                    ("sion", 62) => lab.world.kill(selected.unwrap()).unwrap(),
                    ("jinx", 94) if team == Team::Red => lab.edit(Edit::Cast).unwrap(),
                    ("jinx", 44) if team == Team::Blue => lab.edit(Edit::Cast).unwrap(),
                    ("nocturne" | "yorick" | "teemo", 55) => lab.edit(Edit::Cast).unwrap(),
                    _ => {}
                }
            } else if (name != "void_gate" || (roster && tick == cast_from))
                && (!encounters
                    || tick == cast_from
                    || (name == "rift_herald" && tick == 85)
                    || (name == "aurelionsol" && tick == 245))
                && tick >= cast_from
                && (if attacks || summons || swings || roster_mode.as_deref() == Some("factions") {
                    tick == cast_from
                } else {
                    tick % 5 == 0
                })
                && (!single_cast || tick == cast_from)
                && (name != "jayce" || [310, 340].contains(&tick))
            {
                let _ = lab.edit(Edit::Cast);
            }
            if let Some(fast) = swing_speed {
                clash_battle_core::classic::workbench::fixtures::vary_swing_speed(
                    &mut lab.world,
                    fast,
                );
            }
            lab.world.step();
            let mut v: Value = serde_json::from_str(&lab.snapshot()).unwrap();
            if tick == 20 {
                if let Some(u) = v["units"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|u| u["id"].as_u64() == selected)
                {
                    past = Point::new(u["x"].as_f64().unwrap(), u["y"].as_f64().unwrap());
                }
            }
            let events: Vec<_> = v["presentation"]["events"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|e| e["seq"].as_u64().unwrap() > cursor)
                .cloned()
                .collect();
            cursor = v["presentation"]["cursor"].as_u64().unwrap();
            v["cues"] = json!(events);
            if encounters
                && matches!(
                    name,
                    "void_gate"
                        | "void_spawn"
                        | "graves"
                        | "sivir"
                        | "ziggs"
                        | "target_dummy"
                        | "scarecrow"
                        | "thorn_spitter"
                        | "vine_lasher"
                        | "soul_tentacle"
                )
            {
                // Keep the baseline needed to check a seek past takeoff and
                // past landing. Live one-shots still arrive only in cues.
                v["presentation"].as_object_mut().unwrap().remove("events");
            } else if name == "tombstone" {
                // Restore both the wall's death clip and the walkers' detached births.
                v["presentation"]
                    .as_object_mut()
                    .unwrap()
                    .retain(|k, _| matches!(k.as_str(), "cursor" | "motion" | "contactTails"));
            } else if name == "imp"
                || roster_mode.as_deref() == Some("factions")
                || (summons && name.starts_with("voidfish_ranged"))
            {
                // Recover detached births and impacts with only the host's contact history.
                v["presentation"]
                    .as_object_mut()
                    .unwrap()
                    .retain(|k, _| matches!(k.as_str(), "cursor" | "contactTails"));
            } else {
                v["presentation"] = json!({"cursor":cursor});
            }
            v.as_object_mut().unwrap().retain(|k, _| {
                matches!(
                    k.as_str(),
                    "units"
                        | "shots"
                        | "waves"
                        | "areas"
                        | "spells"
                        | "spellTails"
                        | "summons"
                        | "effectPaths"
                        | "scatterReleases"
                        | "tick"
                        | "map"
                        | "soundLayers"
                        | "cues"
                        | "presentation"
                        | "hand"
                )
            });
            writeln!(file, "{v}").unwrap();
        }
    }
}
