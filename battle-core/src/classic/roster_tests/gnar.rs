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
    let targets = [(219., 39.), (222., 0.), (100., 42.)].map(|(x, y)| {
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
    // Keep voluntary movement disabled and apply fresh pressure exactly
    // when the cast ends. The caster now shares the separation again.
    field.control(gnar, Control::Root, 5).unwrap();
    field
        .spawn(Team::Blue, pos - Point::new(0., 32.), target_dummy(500))
        .unwrap();
    field.step(&[]);
    assert_eq!(field.tick, 24);
    assert!(field.actors[&gnar].pos.y > pos.y);
}

#[test]
fn gnar_wallop_contact_lock_ends_with_an_interrupted_cast() {
    for (control, cancelled) in [
        (Control::Stun, false),
        (Control::Freeze, true),
        (Control::Stasis, true),
    ] {
        let mut field = practice_field();
        let id = field
            .spawn(Team::Blue, Point::new(300., 300.), units::unit("gnar"))
            .unwrap();
        field.card_ability(
            field.context(id),
            &roster::rules()["gnar"]["active_skills"][0],
            &mut Vec::new(),
        );
        field.step(&[]);
        field.control(id, control, 2).unwrap();
        assert_eq!(
            field.actors[&id].card_state.cast.end,
            if cancelled { 1 } else { 24 }
        );
        for _ in 1..12 {
            field.step(&[]);
        }
        assert_eq!(
            field.drain_events().any(|e| matches!(e.fact,
                Fact::SkillImpact { caster, .. } if caster == id
            )),
            !cancelled
        );
    }
}

#[test]
fn gnar_contact_lock_allows_knockback_and_keeps_the_original_slam_direction() {
    let mut field = practice_field();
    let start = Point::new(300., 300.);
    let id = field.spawn(Team::Blue, start, units::unit("gnar")).unwrap();
    let mut ctx = field.context(id);
    ctx.direction = Point::new(1., 0.);
    field.actors.get_mut(&id).unwrap().facing = ctx.direction;
    field.card_ability(
        ctx,
        &roster::rules()["gnar"]["active_skills"][0],
        &mut Vec::new(),
    );
    // Move the caster 40 units perpendicular to the strip before impact.
    let down = Point::new(0., 1.);
    let targets = [270., 370.].map(|y| {
        field
            .spawn(Team::Red, Point::new(400., y), target_dummy(500))
            .unwrap()
    });
    field
        .motion(
            id,
            start - down,
            down,
            crate::Motion::Knockback {
                distance: 90.,
                ticks: 4,
                mass_cap: 1.4,
            },
        )
        .unwrap();
    for _ in 0..12 {
        field.step(&[]);
    }
    let a = &field.actors[&id];
    assert_eq!(a.card_state.cast.end, 24);
    assert_eq!(a.pos, Point::new(300., 340.));
    assert_eq!(targets.map(|t| field.actors[&t].hp), [500, 380]);
    assert!(field.drain_events().any(|e| matches!(e.fact,
        Fact::SkillImpact { caster, position, direction, .. }
            if caster == id && position == Point::new(300., 340.) && direction == ctx.direction
    )));
}

#[test]
fn gnar_wallop_keeps_the_same_center_and_bounds_after_growth() {
    use crate::timeline::Origin;
    let mut field = practice_field();
    let pos = Point::new(300., 300.);
    let direction = Point::new(1., 0.);
    let gnar = field.spawn(Team::Blue, pos, units::unit("gnar")).unwrap();
    let mut dummy = target_dummy(500);
    dummy.radius = 1.;
    // A one-unit dummy can just touch either end or the side. The two
    // targets behind the caster sit beyond its enlarged collision circle.
    let targets = [
        (120., -41.),
        (221., 0.),
        (221.01, 30.),
        (120., 41.01),
        (100., 0.),
        (-1., -40.),
        (-1.01, 40.),
        (240., 0.),
    ]
    .map(|(x, y)| {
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
    // A size buff arrives after cast start. The strip still spans X 0..220, Y ±40.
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
        [380, 380, 500, 500, 500, 380, 500, 500]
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
    assert_eq!(impacts, [pos]);
    assert_eq!(contacts, [targets[0], targets[1], targets[5]]);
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
        while field.actors[&gnar].card_state.forms.changed {
            field.step(&[]);
            assert!(field.tick < end + 200);
        }
        let actor = &field.actors[&gnar];
        assert!(actor.attack.is_none());
        let pose = actor.visual_state(field.tick);
        assert_eq!(pose.form_start, Some(field.tick));
        assert_eq!(
            pose.form_contact,
            Some((field.tick - 4, 3, role.structure()))
        );
        assert_eq!(field.actors[&target].hp, 950 - 4 * damage);
        field.step(&[]);
        let next = field.actors[&gnar].visual_state(field.tick);
        assert_eq!(next.form_contact, None);
        assert_eq!(next.form_start, pose.form_start);
    }
}
