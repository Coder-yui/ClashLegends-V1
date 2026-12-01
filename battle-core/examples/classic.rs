use clash_battle_core::{classic::*, Fact, Team};
fn main() {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Catalog {
        default_deck: [String; 8],
    }
    let catalog: Catalog =
        serde_json::from_str(include_str!("../../content/catalog.json")).unwrap();
    let cards = battle_cards();
    let choices = catalog.default_deck.each_ref().map(|key| {
        let first = cards.iter().find(|c| c.key == key).expect("default card");
        (first.key, first.skill_key)
    });
    let deck = resolve_deck(choices, cards).unwrap();
    let mut game = ClassicMatch::new(20261118, [deck, deck]).unwrap();
    let mut plays = 0;
    let mut children = 0;
    while game.result().is_none() {
        let commands: Vec<_> = [Team::Blue, Team::Red]
            .into_iter()
            .filter_map(|team| bot_input(team, &game.view(team)))
            .collect();
        for (input, result) in commands.iter().zip(game.step(&commands)) {
            if matches!(input.intent, Intent::Play { .. }) && result.is_ok() {
                plays += 1
            }
        }
        children += game
            .drain_events()
            .filter(|e| matches!(e.fact, Fact::Summoned { .. }))
            .count();
    }
    assert!(plays > 0 && children > 0);
    println!(
        "{} ticks, {} plays, {} children, {:?}",
        game.tick(),
        plays,
        children,
        game.result().unwrap()
    )
}
