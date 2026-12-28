use super::*;
use std::{fs, io::Write};

/// Write both seat streams from the same casts for the spell presentation audit.
#[test]
#[ignore]
fn export_card_spell_stages() {
    let out = std::env::var("CLASH_SPELL_FRAMES").unwrap();
    fs::create_dir_all(&out).unwrap();
    let rules: Value =
        serde_json::from_str(include_str!("../../../../../content/battle_rules.json")).unwrap();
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
