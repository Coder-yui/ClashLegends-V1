use super::*;
use crate::vitals::Change;
use serde_json::json;

#[test]
fn formation_counts_one_purchase_and_only_effective_hp_changes() {
    let mut g = game("heavy_minion_squad", 0);
    play(&mut g, "heavy_minion_squad", Point::new(260., 820.)).unwrap();
    assert!(cast(&mut g).is_err());
    for _ in 0..20 {
        g.step(&[]);
    }
    cast(&mut g).unwrap();
    let ids = &g.players[0].groups[0];
    let (front, rear) = (ids[0], ids[1]);
    let tower = g.towers[1][0];
    let tower_hp = g.battle.actors[&tower].hp;
    // The front member's 140 shield absorbs the entire first shot and
    // part of the second. Overhealing and allied damage grant no credit.
    g.battle.commit(vec![
        Change::delivered(tower, front, -100),
        Change::delivered(tower, front, -60),
        Change::new(front, front, 500),
        Change::delivered(front, rear, -12),
        Change::delivered(front, tower, -200),
        Change::delivered(rear, tower, -9999),
    ]);
    // A shot already released by the destroyed tower still counts.
    g.battle.commit(vec![Change::delivered(tower, front, -10)]);
    let board = json!(g.stats());
    assert_eq!(
        board["seats"][0]["cards"],
        json!([{
            "key": "heavy_minion_squad", "plays": 1, "skills": 1, "enhanced": 0,
            "gold": 7, "damage": tower_hp, "siege": tower_hp, "taken": 30, "healing": 20
        }])
    );
    assert_eq!(board["seats"][1]["cards"], json!([]));
    assert_eq!(board["teams"][0]["towers"], 1);
    assert_eq!(board["teams"][0]["siege"], tower_hp);
    assert_eq!(board["teams"][1]["damage"], 30);
    assert_eq!(board["teams"][1]["siege"], 0);
}

#[test]
fn mirror_gets_its_own_spells_cost_and_execute_damage() {
    let mut g = game("stellar_convergence", 0);
    g.players[0].deck[1] = *battle_cards().iter().find(|c| c.key == "mirror").unwrap();
    let center = Point::new(340., 820.);
    let enemy = g
        .battle
        .spawn(Team::Red, center, target_dummy(1000))
        .unwrap();
    g.battle.actors.get_mut(&enemy).unwrap().hp = 149;
    play(&mut g, "stellar_convergence", center).unwrap();
    play_mode(&mut g, "mirror", center, true).unwrap();
    for _ in 0..deployment::mirror_charge_ticks() {
        g.step(&[]);
    }
    assert!(!g.battle.actors.contains_key(&enemy));
    let board = json!(g.stats());
    let rows = &board["seats"][0]["cards"];
    assert_eq!(rows[0]["gold"], 3);
    // The source field ticks once during the extra half-second before execution.
    assert_eq!(rows[0]["damage"], 12);
    assert_eq!(rows[1]["key"], "mirror");
    assert_eq!(rows[1]["gold"], 4);
    assert_eq!(rows[1]["enhanced"], 1);
    assert_eq!(rows[1]["damage"], 137);
    assert_eq!(board["teams"][0]["damage"], 149);
}

#[test]
fn repeated_spells_aggregate_across_drained_events_and_respect_undying() {
    let mut g = game("zap", 0);
    let center = Point::new(340., 820.);
    let enemy = g.battle.spawn(Team::Red, center, target_dummy(25)).unwrap();
    g.battle
        .actors
        .get_mut(&enemy)
        .unwrap()
        .card_state
        .status
        .undying = 100;
    for _ in 0..2 {
        play(&mut g, "zap", center).unwrap();
        g.drain_events().for_each(drop);
    }
    assert_eq!(g.battle.actors[&enemy].hp, 1);
    let board = json!(g.stats());
    assert_eq!(board["seats"][0]["cards"][0]["plays"], 2);
    assert_eq!(board["seats"][0]["cards"][0]["gold"], 4);
    assert_eq!(board["seats"][0]["cards"][0]["damage"], 24);
    assert_eq!(board["teams"][0]["damage"], 24);
}

#[test]
fn summon_born_after_parent_death_retains_card_for_final_nexus_hit() {
    let mut g = game("lulu", 0);
    play(&mut g, "lulu", Point::new(220., 860.)).unwrap();
    for _ in 0..20 {
        g.step(&[]);
    }
    let caster = g.players[0].active[0].unwrap().caster;
    g.battle.actors.get_mut(&caster).unwrap().hp = 0;
    for _ in 0..5 {
        g.step(&[]);
    }
    assert!(!g.battle.actors.contains_key(&caster));
    let pix = g
        .battle
        .actors
        .values()
        .find(|a| a.def.key == "pix")
        .unwrap()
        .id;
    let nexus = g.nexus[1];
    let hp = g.battle.actors[&nexus].hp;
    g.battle.commit(vec![Change::delivered(pix, nexus, -9999)]);
    g.step(&[]);
    assert_eq!(g.result().unwrap().winner, Some(Team::Blue));
    let board = json!(g.stats());
    assert_eq!(board["seats"][0]["cards"][0]["siege"], hp);
    assert_eq!(board["teams"][0]["damage"], hp);
    assert_eq!(board["teams"][1]["nexusHp"], 0);
    assert_eq!(board["teams"][1]["nexusMaxHp"], hp);
}
