use super::*;
use std::{fs, io::Write};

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
