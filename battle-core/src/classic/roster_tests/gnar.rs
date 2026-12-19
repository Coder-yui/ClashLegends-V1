use super::*;

#[test]
fn gnar_wallop_stays_planted_in_a_crowd_and_hits_its_marked_strip() {
    use crate::timeline::Origin;
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let gnar = field.spawn(Team::Blue, pos, units::unit("gnar")).unwrap();
    let neighbor = field
        .spawn(Team::Blue, pos + Point::new(0., 26.), target_dummy(500))
        .unwrap();
    let mut dummy = target_dummy(500);
    dummy.radius = 1.;
    let targets = [(249., 39.), (252., 0.), (100., 42.)].map(|(x, y)| {
        field
            .spawn(Team::Red, pos + Point::new(x, y), dummy.clone())
            .unwrap()
    });
    let direction = Point::new(1., 0.);
    field.actors.get_mut(&gnar).unwrap().facing = direction;
    let ctx = Origin {
        caster: gnar,
        team: Team::Blue,
        origin: pos,
        source_pos: pos,
        direction,
    };
    field.card_ability(
        ctx,
        &roster::rules()["gnar"]["active_skills"][0],
        &mut Vec::new(),
    );
    for tick in 1..24 {
        field.step(&[]);
        let a = &field.actors[&gnar];
        assert_eq!(a.def.radius, 30.);
        assert_eq!(a.pos, pos);
        assert!(a.attack.is_none());
        assert_eq!(a.facing, direction);
        let inside = &field.actors[&targets[0]];
        assert_eq!(inside.hp, if tick < 12 { 500 } else { 380 });
        assert_eq!(inside.has(crate::Control::Stun), tick >= 12);
        let hit_sounds = field
            .drain_events()
            .filter(|e| {
                matches!(
                    e.fact,
                    Fact::ActionPhase {
                        source, phase, ..
                    } if source.audio_cue(phase) == Some("transform_active:hit")
                )
            })
            .count();
        assert_eq!(hit_sounds, usize::from(tick == 12));
        assert!(targets[1..].iter().all(|id| field.actors[id].hp == 500));
    }
    assert!(field.actors[&neighbor].pos.y > pos.y + 26.);
}

#[test]
fn gnar_wallop_uses_the_current_front_edge_and_fixed_dimensions() {
    use crate::timeline::Origin;
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let direction = Point::new(1., 0.);
    let gnar = field.spawn(Team::Blue, pos, units::unit("gnar")).unwrap();
    let mut dummy = target_dummy(500);
    dummy.radius = 1.;
    let targets = [(32., 39.), (258., 39.), (261., 0.), (120., 42.), (100., 0.)].map(|(x, y)| {
        field
            .spawn(Team::Red, pos + Point::new(x, y), dummy.clone())
            .unwrap()
    });
    field.actors.get_mut(&gnar).unwrap().facing = direction;
    let ctx = Origin {
        caster: gnar,
        team: Team::Blue,
        origin: pos,
        source_pos: pos,
        direction,
    };
    field.card_ability(
        ctx,
        &roster::rules()["gnar"]["active_skills"][0],
        &mut Vec::new(),
    );
    for _ in 0..11 {
        field.step(&[]);
    }
    // A size buff arrives after cast start. The strip now spans X 39..259, Y ±40.
    // A protected unit inside the strip must not emit a Wallop contact.
    field
        .actors
        .get_mut(&targets[4])
        .unwrap()
        .effect_shield_until = 100;
    let radius = 30. * 1.3;
    field.actors.get_mut(&gnar).unwrap().def.radius = radius;
    field.step(&[]);
    assert_eq!(
        targets.map(|id| field.actors[&id].hp),
        [500, 380, 500, 500, 500]
    );
    let mut contacts = Vec::new();
    let impacts: Vec<_> = field
        .drain_events()
        .filter_map(|event| match event.fact {
            Fact::SkillImpact {
                caster, position, ..
            } if caster == gnar => Some(position),
            Fact::SpellContact {
                key: "gnar_wallop_hit",
                target,
                ..
            } => {
                contacts.push(target);
                None
            }
            _ => None,
        })
        .collect();
    assert_eq!(impacts, [pos + direction * radius]);
    assert_eq!(contacts, [targets[1]]);
}

#[test]
fn gnar_boomerang_in_flight_and_headbutt_use_their_released_form() {
    for role in [Role::Troop, Role::Building, Role::LaneTower, Role::Nexus] {
        let mut field = practice_field();
        let pos = Point::new(300., 300.);
        let gnar = field.spawn(Team::Blue, pos, units::unit("gnar")).unwrap();
        let mut dummy = target_dummy(1000);
        dummy.role = role;
        let target = field
            .spawn(Team::Red, pos + Point::new(140., 0.), dummy)
            .unwrap();
        while field.shots.is_empty() {
            field.step(&[]);
            assert!(field.tick < 20);
        }
        assert!(field.switch_card_form(gnar, true));
        let end = field.actors[&gnar]
            .card_state
            .forms
            .transition
            .unwrap()
            .end();
        while field.tick + 1 < end {
            field.step(&[]);
            assert!(field.actors[&gnar].attack.is_none());
        }
        assert_eq!(field.actors[&gnar].pos, pos);
        assert_eq!(field.actors[&target].hp, 950);
        assert_eq!(field.actors[&gnar].card_state.forms.hits, 0);
        while field.actors[&target].hp == 950 {
            field.step(&[]);
            assert!(field.tick < end + 100);
        }
        let attack = field.actors[&gnar].attack.unwrap();
        let (role_name, damage) = if role.structure() {
            ("attack_structure", 128)
        } else {
            ("attack", 85)
        };
        assert_eq!(attack.role, Some(role_name));
        assert_eq!(field.actors[&target].hp, 950 - damage);
        assert_eq!(field.actors[&gnar].card_state.forms.hits, 1);
    }
}
