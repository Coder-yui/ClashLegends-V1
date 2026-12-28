use super::*;
use std::{fs, io::Write};

#[test]
fn pantheon_contacts_share_the_thrust_after_the_strike_expires() {
    let mut world = Workbench::new();
    for point in [Point::new(460., 820.), Point::new(520., 830.)] {
        world
            .deploy("training_unit_dummy", None, Team::Red, point)
            .unwrap();
    }
    let caster = world
        .deploy(
            "pantheon",
            Some("pantheon.comet-spear"),
            Team::Blue,
            Point::new(380., 820.),
        )
        .unwrap()
        .unwrap();
    let mut stream = presentation::Stream::default();
    for step in 1..=173 {
        if step == 134 {
            world.cast(caster).unwrap();
        }
        world.step();
        stream.advance(&world.game().view(Team::Blue).field, &world.facts(), &[]);
        if step == 138 || step == 173 {
            let mut targets = std::collections::BTreeSet::new();
            let mut strikes = 0;
            for e in stream.impact_tails() {
                let fact = &e["fact"];
                if fact["kind"] == "skillImpact" {
                    strikes += 1;
                }
                if fact["data"]["phase"] == "spear_tap_empowered:hit" {
                    assert_eq!(fact["data"]["direction"], json!({"x": 1.0, "y": 0.0}));
                    assert!(e.get("sounds").is_none());
                    targets.insert(fact["data"]["target"].as_u64().unwrap());
                }
            }
            assert_eq!(strikes, usize::from(step == 138));
            assert_eq!(targets.len(), 2);
        }
    }
}

#[test]
fn jayce_instant_hyper_charge_release_cancels_only_the_previous_windup() {
    let mut world = Workbench::new();
    world
        .deploy("training_dummy", None, Team::Red, Point::new(380., 730.))
        .unwrap();
    let jayce = world
        .deploy(
            "jayce",
            Some("jayce.hyper-charge-lightning-field"),
            Team::Blue,
            Point::new(380., 820.),
        )
        .unwrap()
        .unwrap();
    let mut stream = presentation::Stream::default();
    for tick in 0..=340 {
        if tick == 310 || tick == 340 {
            world.cast(jayce).unwrap();
        }
        world.step();
        let facts = world.facts();
        stream.advance(&world.game().view(Team::Blue).field, &facts, &[]);
    }
    let window = stream.window();
    let events = window["events"].as_array().unwrap();
    let at_release = |kind: &str, owner: &str| {
        events
            .iter()
            .filter(|e| {
                e["tick"] == 341 && e["fact"]["kind"] == kind && e["fact"]["data"][owner] == jayce
            })
            .map(|e| e["fact"]["data"]["start"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(at_release("attackReleased", "source"), [json!(341)]);
    assert_eq!(at_release("attackCancelled", "id"), [json!(340)]);
    let field = world.game().view(Team::Blue).field;
    let shot = field
        .units
        .iter()
        .find(|u| u.id == jayce)
        .unwrap()
        .attack
        .unwrap();
    assert_eq!(shot.role, Some("first_strike_attack"));
    assert_eq!(shot.hyper_charge, Some(true));
}

#[test]
fn empty_spell_casts_do_not_emit_phantom_target_effects() {
    let rules: Value =
        serde_json::from_str(include_str!("../../../../content/battle_rules.json")).unwrap();
    let mut checked = 0;
    for (key, rule) in rules.as_object().unwrap() {
        if rule["type"] != "spell" || key == "mirror" {
            continue;
        }
        for skill in [None, rule["active_skills"][0]["id"].as_str()] {
            let mut world = Workbench::new();
            // The full-length beam at x=340 intersects the enemy nexus.
            let at = Point::new(if key == "final_spark" { 20. } else { 340. }, 820.);
            world.deploy(key, skill, Team::Blue, at).unwrap();
            let mut phases = Vec::new();
            let mut casts = 0;
            for _ in 0..=170 {
                for event in world.facts() {
                    use clash_battle_core::Fact;
                    match event.fact {
                        Fact::SpellPlayed { key: card, .. } if card == key => casts += 1,
                        Fact::Damage { .. } if key == "final_spark" => {
                            panic!("empty beam hit a target")
                        }
                        Fact::SpellContact { key: contact, .. } => {
                            panic!("empty cast {key} produced {contact}")
                        }
                        Fact::ActionPhase {
                            source,
                            phase,
                            target,
                            ..
                        } if source.kind == key => {
                            assert_eq!(target, None, "empty {key} {phase}");
                            phases.push(phase);
                        }
                        _ => {}
                    }
                }
                world.step();
            }
            assert_eq!(casts, 1, "{key}");
            let count = |name: &str| phases.iter().filter(|&&p| p == name).count();
            assert_eq!(
                count("spell:hit"),
                usize::from(key == "event_horizon"),
                "{key}"
            );
            let warns = matches!(
                key.as_str(),
                "solar_flare" | "severing_bolt" | "medium_lightning"
            );
            assert_eq!(count("spell:warning"), usize::from(warns), "{key}");
            assert_eq!(
                count("spell:warning_enemy"),
                usize::from(key == "medium_lightning"),
                "{key}"
            );
            for name in [
                "spell:meteor",
                "spell:sunlight",
                "spell:execute",
                "spell:tower_disable",
            ] {
                assert_eq!(count(name), 0, "{key} {name}");
            }
            match key.as_str() {
                "lightning" => assert_eq!(count("spell:strike"), 0),
                "zap" => assert_eq!(count("spell:strike"), 1 + usize::from(skill.is_some())),
                "medium_lightning" | "stasis" | "mega_inferno_bomb" | "explosive_cask" => {
                    assert_eq!(count("spell:strike"), 1, "{key}")
                }
                "airdrop_bear" | "solar_flare" | "severing_bolt" | "heal" => {
                    assert_eq!(count("spell:impact"), 1, "{key}")
                }
                _ => {}
            }
            checked += 1;
        }
    }
    assert_eq!(checked, 38);
}

/// Export genuine workbench frames for the WebGL stage regression.
#[test]
#[ignore]
fn export_effect_stages() {
    let out = std::env::var("CLASH_EFFECT_FRAMES").unwrap();
    fs::create_dir_all(&out).unwrap();
    let catalog: Value =
        serde_json::from_str(include_str!("../../../../content/catalog.json")).unwrap();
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
        serde_json::from_str(include_str!("../../../../content/battle_rules.json")).unwrap();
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

/// Write both seat streams from the same casts for the spell presentation audit.
#[test]
#[ignore]
fn export_card_spell_stages() {
    let out = std::env::var("CLASH_SPELL_FRAMES").unwrap();
    fs::create_dir_all(&out).unwrap();
    let rules: Value =
        serde_json::from_str(include_str!("../../../../content/battle_rules.json")).unwrap();
    for (key, rule) in rules.as_object().unwrap() {
        if rule["type"] != "spell" || key == "mirror" {
            continue;
        }
        for (team, tower_bolt) in TEAMS.into_iter().flat_map(|team| {
            [(team, false), (team, true)]
                .into_iter()
                .filter(|(_, tower)| !*tower || key == "severing_bolt")
        }) {
            let enhanced = team == Team::Red;
            let skill = enhanced.then(|| rule["active_skills"][0]["id"].as_str().unwrap());
            let mut world = Workbench::new();
            let dir = if enhanced { 1. } else { -1. };
            let at = if tower_bolt {
                world.game().map().sides[team.enemy().index()].towers[0]
            } else if key == "medium_lightning" {
                let tower = world.game().map().sides[team.enemy().index()].towers[0];
                let center = tower + Point::new(80., 0.);
                world
                    .deploy("sun_disc", None, team.enemy(), tower + Point::new(160., 0.))
                    .unwrap();
                world
                    .deploy(
                        "training_dummy",
                        None,
                        team.enemy(),
                        center + Point::new(0., 80. * dir),
                    )
                    .unwrap();
                world
                    .deploy(
                        "training_dummy",
                        None,
                        team,
                        center + Point::new(120., -120. * dir),
                    )
                    .unwrap();
                center
            } else if matches!(key.as_str(), "mega_inferno_bomb" | "stasis") && !enhanced {
                // Cover a long diagonal arc as well as the minimum flight time.
                Point::new(270., 300.)
            } else {
                Point::new(340., if enhanced { 460. } else { 820. })
            };
            // The second troop's near edge lies between the base and enhanced pulse rings.
            for (side, dx, dy) in [
                (team.enemy(), 0., 40.),
                (team.enemy(), 120., 40.),
                (team.enemy(), 200., 40.),
                (
                    team,
                    if key == "pool_of_reflection" {
                        -175.
                    } else {
                        -40.
                    },
                    0.,
                ),
            ] {
                if key != "medium_lightning" && !tower_bolt {
                    // Exercise both air and ground strikes within the same two-target selection.
                    let kind = if key == "lightning" && side == team.enemy() && dx == 0. {
                        "anivia"
                    } else {
                        "training_unit_dummy"
                    };
                    world
                        .deploy(kind, None, side, at + Point::new(dx, dy * dir))
                        .unwrap();
                }
            }
            if key == "tidal_wave" {
                // A moving ally can carry the passive. Airborne allies are not swept.
                for kind in ["melee_minion", "anivia"] {
                    world
                        .deploy(kind, None, team, at + Point::new(40., 0.))
                        .unwrap();
                }
                // Two simultaneous hits, then one downstream. Keep allies
                // and the other two enemies outside the damage set.
                for (dx, dy) in [(80., 40.), (0., 320.)] {
                    world
                        .deploy(
                            "training_unit_dummy",
                            None,
                            team.enemy(),
                            at + Point::new(dx, dy * dir),
                        )
                        .unwrap();
                }
            }
            if tower_bolt {
                // A separate, real troop for the camera-line occlusion checks.
                world
                    .deploy("training_unit_dummy", None, team, at + Point::new(160., 0.))
                    .unwrap();
            }
            if key == "heal" {
                // Damage one ally before the cast and leave the other at full health.
                world
                    .deploy("training_unit_dummy", None, team, at + Point::new(80., 0.))
                    .unwrap();
                world
                    .deploy("zap", None, team.enemy(), at + Point::new(-80., 0.))
                    .unwrap();
            }
            if key == "pool_of_reflection" {
                let companion = if enhanced { "sion" } else { "pix_single" };
                for (kind, dx, dy) in [("melee_minion", -55., -20.), (companion, 35., -50.)] {
                    world
                        .deploy(kind, None, team, at + Point::new(dx, dy * dir))
                        .unwrap();
                }
            }
            // Its near edge is ~95 from the centre: Solar Flare slows it, and
            // the radius-90 follow-up leaves its Sunlight mark to expire.
            if key == "solar_flare" {
                world
                    .deploy(
                        "training_unit_dummy",
                        None,
                        team.enemy(),
                        at + Point::new(80., 80. * dir),
                    )
                    .unwrap();
            }
            if key == "stellar_convergence" && enhanced {
                world
                    .deploy("melee_minion", None, team.enemy(), at)
                    .unwrap();
            }
            let mut streams = TEAMS.map(|side| presentation::Stream::for_team(side.index()));
            let variant = if tower_bolt { "-tower" } else { "" };
            let mut files = TEAMS.map(|side| {
                std::io::BufWriter::new(
                    fs::File::create(format!(
                        "{out}/{key}{variant}-{}-{}.jsonl",
                        team.index(),
                        side.index()
                    ))
                    .unwrap(),
                )
            });
            let mut cursors = [0; 2];
            let last_tick = if key == "airdrop_bear" { 320 } else { 205 };
            for tick in 0..=last_tick {
                if key == "airdrop_bear" && matches!(tick, 60 | 280) {
                    let field = world.game().view(team).field;
                    let bear = field.units.iter().find(|u| u.kind == "tibbers").unwrap();
                    if tick == 60 {
                        world
                            .control(bear.id, clash_battle_core::Control::Stasis)
                            .unwrap();
                    } else {
                        world.kill(bear.id).unwrap();
                    }
                }
                if key == "medium_lightning" {
                    if tick == 39 {
                        for (kind, dx) in [("sion", -40.), ("ashe", 40.)] {
                            world
                                .deploy(kind, None, team, at + Point::new(dx, -80. * dir))
                                .unwrap();
                        }
                        world
                            .deploy("melee_minion", None, team, at + Point::new(0., 40. * dir))
                            .unwrap();
                    }
                    if tick == 57 && enhanced {
                        world
                            .deploy(
                                "convergent_pulse",
                                None,
                                team.enemy(),
                                at + Point::new(-120., -80. * dir),
                            )
                            .unwrap();
                    }
                }
                if key == "severing_bolt" && enhanced && !tower_bolt && tick == 31 {
                    // Only the rooted air target qualifies in this two-target strike.
                    let id = world
                        .deploy("anivia", None, team.enemy(), at)
                        .unwrap()
                        .unwrap();
                    world.control(id, clash_battle_core::Control::Root).unwrap();
                }
                if key == "void_summoning" && enhanced && (tick == 31 || tick == 35) {
                    // A sacrifice coincides with the second scheduled birth. Kill a
                    // newborn four steps later while its egg is still on screen.
                    let kind = if tick == 31 {
                        "training_unit_dummy"
                    } else {
                        "voidfish"
                    };
                    let field = world.game().view(team).field;
                    let victim = field
                        .units
                        .iter()
                        .filter(|u| u.kind == kind && (u.position - at).length() < 160.)
                        .max_by_key(|u| u.deploy_start)
                        .unwrap();
                    world.kill(victim.id).unwrap();
                }
                if tick == 5 {
                    world.deploy(key, skill, team, at).unwrap();
                }
                if !enhanced && key == "explosive_cask" && tick == 9 {
                    world
                        .deploy(key, None, team, at + Point::new(85., 30.))
                        .unwrap();
                }
                if enhanced
                    && ((tick == 32 && key == "solar_flare")
                        || (tick == 38 && key == "stellar_convergence"))
                {
                    world.deploy("zap", None, team, at).unwrap();
                }
                let facts = world.facts();
                for seat in TEAMS {
                    let i = seat.index();
                    let view = world.game().view(seat);
                    let stream = &mut streams[i];
                    stream.advance(&view.field, &facts, &[]);
                    let mut f = field_frame(world.game(), &view, i, true, stream);
                    let mut window = if key == "airdrop_bear" {
                        stream.lab_window()
                    } else {
                        stream.window()
                    };
                    f["cues"] = json!(window["events"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|e| e["seq"].as_u64().unwrap() > cursors[i])
                        .collect::<Vec<_>>());
                    cursors[i] = window["cursor"].as_u64().unwrap();
                    // Rebuild both the swipe pose and its contact on seek without live cues.
                    window
                        .as_object_mut()
                        .unwrap()
                        .retain(|k, _| matches!(k.as_str(), "cursor" | "motion" | "contactTails"));
                    f["presentation"] = window;
                    f.as_object_mut().unwrap().retain(|k, _| {
                        matches!(
                            k.as_str(),
                            "units"
                                | "shots"
                                | "waves"
                                | "areas"
                                | "spells"
                                | "spellTails"
                                | "impactTails"
                                | "summons"
                                | "effectPaths"
                                | "tick"
                                | "map"
                                | "soundLayers"
                                | "cues"
                                | "presentation"
                                | "hand"
                        )
                    });
                    writeln!(files[i], "{f}").unwrap();
                }
                world.step();
            }
        }
    }
}

#[test]
#[ignore]
fn export_structure_effect_stages() {
    let out = std::env::var("CLASH_EFFECT_FRAMES").unwrap();
    fs::create_dir_all(&out).unwrap();
    for team in TEAMS {
        let mut world = Workbench::new();
        let side = team.index();
        let initial = world.game().view(team);
        let find = |kind| {
            initial
                .field
                .units
                .iter()
                .find(|u| u.team == team && u.kind == kind)
                .unwrap()
                .id
        };
        let tower = find("princess_tower");
        let nexus = find("nexus");
        let tower_pos = initial
            .field
            .units
            .iter()
            .find(|u| u.id == tower)
            .unwrap()
            .position;
        world
            .deploy(
                "training_unit_dummy",
                None,
                team.enemy(),
                tower_pos + Point::new(160., 0.),
            )
            .unwrap();
        let gate = world
            .deploy(
                "inhibitor",
                Some("inhibitor.super-reinforcements"),
                team,
                Point::new(385., 820.),
            )
            .unwrap()
            .unwrap();
        let ward = world
            .deploy("gold_ward", None, team, Point::new(600., 820.))
            .unwrap()
            .unwrap();
        let mut stream = presentation::Stream::for_team(side);
        let mut file = fs::File::create(format!("{out}/map-structures-{side}.jsonl")).unwrap();
        for tick in 0..=1221 {
            use clash_battle_core::classic::workbench::fixtures::damage_structure;
            match tick {
                40 => world.cast(gate).unwrap(),
                25 | 52 => damage_structure(&mut world, tower, 750),
                72 => damage_structure(&mut world, gate, 10000),
                80 => damage_structure(&mut world, ward, 10000),
                94 => damage_structure(&mut world, tower, 10000),
                120 => damage_structure(&mut world, nexus, 10000),
                _ => {}
            }
            let facts = world.facts();
            let view = world.game().view(team);
            stream.advance(&view.field, &facts, &[]);
            let mut frame = field_frame(world.game(), &view, side, true, &stream);
            frame["cues"] = stream.window()["events"].clone();
            frame["presentation"] = json!({"cursor":stream.history().cursor});
            writeln!(file, "{frame}").unwrap();
            world.step();
        }
    }
}

/// The workbench suppresses lane waves. Export the first two waves from a normal match.
#[test]
#[ignore]
fn export_nexus_minion_births() {
    let out = std::env::var("CLASH_EFFECT_FRAMES").unwrap();
    fs::create_dir_all(&out).unwrap();
    let deck = clash_battle_core::classic::representative_deck();
    let mut game = ClassicMatch::new(51, [deck, deck]).unwrap();
    let mut stream = presentation::Stream::for_team(0);
    let mut file = fs::File::create(format!("{out}/nexus-wave.jsonl")).unwrap();
    for _ in 0..140 {
        let facts: Vec<_> = game.drain_events().collect();
        let view = game.view(Team::Blue);
        stream.advance(&view.field, &facts, &[]);
        if game.tick() >= 90 {
            let mut frame = field_frame(&game, &view, 0, true, &stream);
            frame["cues"] = stream.window()["events"].clone();
            frame["presentation"] = json!({"cursor":stream.history().cursor});
            writeln!(file, "{frame}").unwrap();
        }
        game.step(&[]);
    }
}

#[test]
fn powder_keg_contacts_survive_seek_only_for_active_detonation() {
    use clash_battle_core::classic::workbench::fixtures::damage_structure;
    for active in [true, false] {
        for team in TEAMS {
            let side = team.index();
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(side);
            let mut keg = 0;
            let mut victim = 0;
            let mut phases = Vec::new();
            for tick in 0..=110 {
                match tick {
                    5 => {
                        keg = world
                            .deploy(
                                "powder_keg",
                                Some("powder_keg.volatile-powder"),
                                Team::Blue,
                                Point::new(280., 800.),
                            )
                            .unwrap()
                            .unwrap();
                        world
                            .deploy(
                                "training_unit_dummy",
                                None,
                                Team::Red,
                                Point::new(400., 820.),
                            )
                            .unwrap();
                        world
                            .deploy("training_dummy", None, Team::Red, Point::new(260., 900.))
                            .unwrap();
                        victim = world
                            .deploy(
                                "training_unit_dummy",
                                None,
                                Team::Red,
                                Point::new(185., 750.),
                            )
                            .unwrap()
                            .unwrap();
                    }
                    32 => damage_structure(&mut world, keg, 40),
                    46 => damage_structure(&mut world, victim, 999800),
                    64 if active => world.cast(keg).unwrap(),
                    64 => damage_structure(&mut world, keg, 10000),
                    _ => {}
                }
                let view = world.game().view(team);
                stream.advance(&view.field, &world.facts(), &[]);
                if matches!(tick, 5 | 32 | 64) {
                    let window = stream.window();
                    for event in window["events"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|e| e["tick"] == tick)
                    {
                        for sound in event["sounds"].as_array().into_iter().flatten() {
                            if sound["kind"] == "powder_keg" && sound["phase"] != "active:cast" {
                                phases.push((tick, sound["phase"].as_str().unwrap().to_owned()));
                            }
                        }
                    }
                }
                let path = view.field.effect_paths.iter().find(|p| p.owner == keg);
                assert_eq!(
                    path.map(|p| (p.start, p.end)),
                    (64..=104).contains(&tick).then_some((64, 104))
                );
                let hits: Vec<_> = stream
                    .impact_tails()
                    .filter(|e| e["fact"]["data"]["key"] == "powder_keg")
                    .collect();
                let expected = if active && (64..84).contains(&tick) {
                    3
                } else {
                    0
                };
                assert_eq!(hits.len(), expected, "tick {tick} team {side}");
                assert!(hits.iter().all(|e| e.get("sounds").is_none()));
                world.step();
            }
            assert_eq!(
                phases,
                [
                    (5, "spawn"),
                    (32, "hurt"),
                    (64, "death"),
                    (64, "bounty:gain")
                ]
                .map(|(t, p)| (t, p.to_owned()))
            );
        }
    }
}

#[test]
fn queen_swipes_restore_only_actual_contacts_with_their_release_roles() {
    for team in TEAMS {
        for mode in ["reksai", "enraged_reksai", "nest_reksai"] {
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(team.index());
            let mut owner = 0;
            let mut swipes = Vec::new();
            let mut ordinary = 0;
            for tick in 0..=180 {
                if tick == 5 {
                    let card = if mode == "reksai" {
                        "reksai"
                    } else {
                        "queen_nest"
                    };
                    let skill = format!("{card}.queen-s-wrath");
                    owner = world
                        .deploy(card, Some(&skill), Team::Blue, Point::new(300., 820.))
                        .unwrap()
                        .unwrap();
                    for x in [300., 340.] {
                        world
                            .deploy("training_unit_dummy", None, Team::Red, Point::new(x, 740.))
                            .unwrap();
                    }
                }
                match (tick, mode) {
                    (36, "enraged_reksai") | (92, "reksai") => world.cast(owner).unwrap(),
                    (36, "nest_reksai") => world.kill(owner).unwrap(),
                    _ => {}
                }
                let field = world.game().view(team).field;
                let facts = world.facts();
                stream.advance(&field, &facts, &[]);
                assert!(!stream.impact_tails().any(|e| {
                    e["fact"]["kind"] == "cast"
                        && e["fact"]["data"]["skill"] == "reksai.queen-s-wrath"
                }));
                for event in &facts {
                    let clash_battle_core::Fact::AttackReleased { source, target, .. } = event.fact
                    else {
                        continue;
                    };
                    if !field.units.iter().any(|u| u.id == source && u.kind == mode) {
                        continue;
                    }
                    let mut count = 0;
                    for e in stream
                        .impact_tails()
                        .filter(|e| e["tick"] == tick && e["fact"]["kind"] == "damage")
                    {
                        let data = &e["fact"]["data"];
                        assert!(e.get("sounds").is_none());
                        assert_eq!(data["source_kind"], mode);
                        assert_eq!(data["source"], source);
                        assert_eq!(data["secondary"] == true, data["target"] != target);
                        assert!(data["position"].is_object() && data["direction"].is_object());
                        count += 1;
                    }
                    if count == 0 {
                        ordinary += 1;
                    } else {
                        assert_eq!(count, 2);
                        swipes.push(tick);
                    }
                }
                world.step();
            }
            match mode {
                "reksai" => assert_eq!(swipes, [97, 121, 145]),
                "enraged_reksai" => assert_eq!(swipes, [41, 65, 89, 113, 137, 161]),
                _ => assert!(swipes.is_empty()),
            }
            assert_eq!(ordinary > 0, mode != "enraged_reksai");
        }
    }
}

#[test]
fn burrow_impacts_and_nest_activation_use_the_original_emitter_on_both_seats() {
    for team in TEAMS {
        for mode in ["empty", "crowd", "structure", "nest"] {
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(team.index());
            let mut phases = Vec::new();
            let mut owner = 0;
            let at = Point::new(300., 820.);
            let impact = 5 + 16; // 255.75 units on a direct approach at 16 units per step.
            let last_tick = if mode == "nest" { 36 } else { impact + 61 };
            for tick in 0..=last_tick {
                if tick == 5 {
                    let (card, skill) = if mode == "nest" {
                        ("queen_nest", "queen_nest.queen-s-wrath")
                    } else {
                        ("reksai", "reksai.queen-s-wrath")
                    };
                    owner = world
                        .deploy(card, Some(skill), Team::Blue, at)
                        .unwrap()
                        .unwrap();
                    if mode == "crowd" {
                        for x in [300., 340.] {
                            world
                                .deploy("training_unit_dummy", None, Team::Red, Point::new(x, 740.))
                                .unwrap();
                        }
                    } else if mode == "structure" {
                        world
                            .deploy("training_dummy", None, Team::Red, Point::new(300., 740.))
                            .unwrap();
                    }
                }
                if tick == 36 && mode == "nest" {
                    world.cast(owner).unwrap();
                }
                let view = world.game().view(team);
                stream.advance(&view.field, &world.facts(), &[]);
                let window = stream.window();
                for event in window["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| e["tick"] == tick)
                {
                    for sound in event["sounds"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|s| s["owner"] == owner && owner != 0)
                        .filter(|_| mode == "nest" || tick < impact + 20)
                    {
                        assert_ne!(sound["form"], true);
                        assert_eq!(sound["position"], serde_json::json!(at));
                        phases.push((tick, sound["phase"].as_str().unwrap().to_string()));
                    }
                }
                if mode != "nest"
                    && [impact - 1, impact, impact + 21, impact + 60, impact + 61].contains(&tick)
                {
                    let frame = field_frame(world.game(), &view, team.index(), true, &stream);
                    let paths = frame["effectPaths"].as_array().unwrap();
                    let path = paths.iter().find(|p| p["kind"] == "reksai");
                    assert_eq!(path.is_some(), tick <= impact + 60);
                    if let Some(p) = path {
                        assert_eq!(p["impact"], impact);
                        assert_eq!(p["burrowHit"] == true, mode != "empty" && tick >= impact);
                    }
                    let tails: Vec<_> = stream
                        .impact_tails()
                        .filter(|e| e["fact"]["data"]["phase"] == "deploy:hit")
                        .collect();
                    let targets = match (mode, tick == impact) {
                        ("crowd", true) => 2,
                        ("structure", true) => 1,
                        _ => 0,
                    };
                    assert_eq!(tails.len(), targets);
                    for tail in tails {
                        assert!(tail["fact"]["data"]["target"].is_number());
                        assert!(tail.get("sounds").is_none());
                    }
                }
                world.step();
            }
            let expected = match mode {
                "nest" => vec![(5, "spawn"), (36, "active:cast")],
                "crowd" | "structure" => vec![(impact, "deploy:hit")],
                _ => vec![(impact, "spawn")],
            };
            assert_eq!(
                phases,
                expected
                    .into_iter()
                    .map(|(t, p)| (t, p.to_string()))
                    .collect::<Vec<_>>(),
                "{mode}"
            );
        }
    }
}

#[test]
fn changing_effigy_during_recovery_keeps_the_channel_exit_in_both_baselines() {
    for side in TEAMS {
        let mut world = Workbench::new();
        let mut stream = presentation::Stream::for_team(side.index());
        let id = world
            .deploy(
                "scarecrow",
                Some("scarecrow.dread-effigy"),
                Team::Blue,
                Point::new(300., 820.),
            )
            .unwrap()
            .unwrap();
        world
            .deploy(
                "training_unit_dummy",
                None,
                Team::Red,
                Point::new(420., 820.),
            )
            .unwrap();
        for tick in 0..=90 {
            if tick == 89 {
                world.cast(id).unwrap();
            }
            let view = world.game().view(side);
            stream.advance(&view.field, &world.facts(), &[]);
            world.step();
        }
        let baseline = stream.lab_window();
        let keys = baseline["motion"][id.to_string()]["keys"]
            .as_array()
            .unwrap();
        assert!(keys.iter().any(|k| k[1]["activity"] == "Channeling"));
        assert!(keys.iter().any(|k| k[1]["activity"] == "Recover"));
        assert_eq!(keys.last().unwrap()[1]["activity"], "Transforming");
    }
}

#[test]
fn sacrifice_keeps_one_spin_and_one_landing_even_if_the_receiver_disappears() {
    for side in TEAMS {
        for mode in ["hit", "miss", "stasis", "killed"] {
            let mut world = Workbench::new();
            let mut stream = presentation::Stream::for_team(side.index());
            let id = world
                .deploy(
                    "void_spawn_single",
                    Some("虚空强化"),
                    Team::Blue,
                    Point::new(300., 820.),
                )
                .unwrap()
                .unwrap();
            let target = world
                .deploy("training_dummy", None, Team::Red, Point::new(100., 820.))
                .unwrap()
                .unwrap();
            let mut phases = vec![];
            let mut impact = None;
            for tick in 0..=115 {
                match (mode, tick) {
                    ("killed", 35) => world.kill(id).unwrap(),
                    ("miss", 57) => world.kill(target).unwrap(),
                    ("stasis", 57) => world
                        .control(target, clash_battle_core::Control::Stasis)
                        .unwrap(),
                    (_, 24) => world.cast(id).unwrap(),
                    _ => {}
                }
                let view = world.game().view(side);
                stream.advance(&view.field, &world.facts(), &[]);
                let window = stream.window();
                for event in window["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|e| e["tick"] == tick)
                {
                    for s in event["sounds"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|s| s["owner"] == id)
                    {
                        let phase = s["phase"].as_str().unwrap();
                        if phase == "death" || phase.starts_with("sacrifice:") {
                            phases.push((tick, phase.to_owned()));
                        }
                        if phase == "sacrifice:impact" {
                            impact = Some(tick);
                            assert_eq!(s["position"], json!({"x":118.0,"y":820.0}));
                            let d = &event["fact"]["data"];
                            assert_eq!(
                                d["target"],
                                if mode == "hit" {
                                    json!(target)
                                } else {
                                    json!(null)
                                }
                            );
                            assert_eq!(d["radius"], 18.75);
                            assert_eq!(d["direction"], json!({"x":-1.0,"y":0.0}));
                        }
                    }
                }
                if let Some(start) = impact {
                    if [start + 5, start + 44].contains(&tick) {
                        let baseline = stream.lab_window();
                        let bursts: Vec<_> = baseline["contactTails"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter(|e| e["fact"]["data"]["phase"] == "sacrifice:impact")
                            .collect();
                        assert_eq!(bursts.len(), usize::from(tick < start + 44));
                        assert!(bursts
                            .iter()
                            .all(|e| e.get("sounds").is_none() && e["tick"] == start));
                    }
                }
                world.step();
            }
            if mode == "killed" {
                assert_eq!(phases, [(35, "death".to_owned())]);
            } else {
                assert_eq!(phases.len(), 2, "{mode} {phases:?}");
                assert_eq!(phases[0].1, "sacrifice:start");
                assert_eq!(phases[1], (phases[0].0 + 16, "sacrifice:impact".to_owned()));
            }
        }
    }
}
