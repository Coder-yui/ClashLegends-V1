//! A private practice field. Deployment, spells, animation facts and combat run
//! through the same implementations as a match, without seats or a lane clock.
use super::*;
use crate::{Action, Id};
use serde_json::{json, Value};

// The host's integration tests seed rare card states, then use ordinary battle ticks and inputs.
#[cfg(feature = "scenario-fixtures")]
#[doc(hidden)]
pub mod fixtures;

pub struct Workbench {
    game: ClassicMatch,
    groups: Vec<Vec<Id>>,
    last: [Option<(Card, &'static str)>; 2],
}

pub fn objects() -> Vec<Value> {
    roster::rules().as_object().unwrap().iter()
        .filter(|(_, rule)| rule["selectable"] == false && rule["hp"].is_number())
        .map(|(id, r)| {
            let skills: Vec<_> = r["active_skills"].as_array().into_iter().flatten()
                .map(|s| json!({"id":s["id"].as_str().or(s["name"].as_str()),"name":s["name"],"description":s["description"].as_str().unwrap_or("")})).collect();
            json!({"id":id,"name":r["name"],"type":"system","cost":0,"description":format!("生命 {} · 射程 {} · 移速 {}",r["hp"],r["range"].as_f64().unwrap_or(0.),r["speed"].as_f64().unwrap_or(0.)),"image":"","skills":skills})
        }).collect()
}

impl Workbench {
    pub fn new() -> Self {
        let mut game =
            ClassicMatch::new(1, [representative_deck(); 2]).expect("classic practice map");
        game.laboratory = true;
        Self {
            game,
            groups: vec![],
            last: [None; 2],
        }
    }

    /// Clear transient combat and card history while keeping the state of the map objectives.
    pub fn cleared(&self) -> Self {
        let mut fresh = Self::new();
        fresh.game.battle.actors.retain(|id, actor| {
            if let Some(old) = self.game.battle.actors.get(id) {
                actor.hp = old.hp;
                true
            } else {
                false
            }
        });
        fresh
    }

    pub fn transform(&mut self, id: Id) -> Result<(), MatchError> {
        let kind = self
            .game
            .battle
            .actors
            .get(&id)
            .map(|a| a.def.key)
            .ok_or(MatchError::NoAbility)?;
        match kind {
            "gnar" => self.game.battle.request_hit_form_change(id),
            "aatrox" if self.game.battle.switch_card_form(id, true) => {}
            _ => return Err(MatchError::NoAbility),
        }
        Ok(())
    }

    pub fn game(&self) -> &ClassicMatch {
        &self.game
    }

    pub fn facts(&mut self) -> Vec<Event> {
        self.game.drain_events().collect()
    }

    pub fn step(&mut self) {
        self.game.step(&[]);
        self.prune_groups();
    }

    pub fn kill(&mut self, id: Id) -> Result<(), MatchError> {
        let actor = self
            .game
            .battle
            .actors
            .get_mut(&id)
            .ok_or(MatchError::NoAbility)?;
        actor.hp = 0;
        self.game.battle.remove_dead();
        self.game.spell_deaths();
        self.prune_groups();
        Ok(())
    }

    fn prune_groups(&mut self) {
        self.groups.retain_mut(|members| {
            members.retain(|id| self.game.battle.actors.contains_key(id));
            !members.is_empty()
        });
    }

    pub fn batch(&self, id: Id) -> Option<&[Id]> {
        self.groups
            .iter()
            .find(|members| members.contains(&id))
            .map(Vec::as_slice)
    }

    pub fn equipped(&self, id: Id) -> Option<&'static str> {
        self.game.battle.actors.get(&id)?.card_state.equipped_skill
    }

    pub fn deploy(
        &mut self,
        key: &str,
        skill: Option<&str>,
        team: Team,
        point: Point,
    ) -> Result<Option<Id>, MatchError> {
        if self.game.battle.actors.len() >= 192 || self.game.spells.len() >= 128 {
            return Err(MatchError::Slot);
        }
        let pos = self.game.cell(point, team, None)?;
        let dummy = match key {
            "training_dummy" => Some(("training_dummy", Role::Building)),
            "training_unit_dummy" => Some(("training_unit_dummy", Role::Troop)),
            _ => None,
        };
        if let Some((key, role)) = dummy {
            let def = UnitDef {
                key,
                hp: 1_000_000,
                role,
                radius: 18.,
                mass: 1000.,
                speed: 0.,
                range: 0.,
                sight: 0.,
                action: Action::Idle,
                ..UnitDef::melee()
            };
            return Ok(Some(self.game.battle.spawn(team, pos, def)?));
        }
        let (mut card, form) = if key == "mirror" {
            self.last[team.index()].ok_or(MatchError::NoAbility)?
        } else {
            let mut choices = battle_cards().iter().filter(|c| c.key == key);
            let card = if let Some(first) = choices.next() {
                std::iter::once(first)
                    .chain(choices)
                    .find(|c| skill.is_none() || c.skill_key == skill)
                    .copied()
                    .ok_or(MatchError::Loadout)?
            } else {
                let (key, rule) = roster::rules()
                    .as_object()
                    .unwrap()
                    .get_key_value(key)
                    .filter(|(_, r)| r["hp"].is_number())
                    .ok_or(MatchError::Loadout)?;
                let choice = match skill {
                    Some(id) => rule["active_skills"]
                        .as_array()
                        .and_then(|a| {
                            a.iter()
                                .position(|s| s["id"].as_str().or(s["name"].as_str()) == Some(id))
                        })
                        .ok_or(MatchError::Loadout)?,
                    None => 0,
                };
                Card {
                    key,
                    play: Play::RosterUnit(choice),
                    cost: 0,
                    deploy_ticks: units::deploy_ticks(key),
                    skill_key: rule["active_skills"][choice]["id"]
                        .as_str()
                        .or(rule["active_skills"][choice]["name"].as_str()),
                    skill_cost: 0,
                    skill_uses: 1,
                }
            };
            (
                card,
                self.game.battle.deployment_form(card.key, team, card.cost),
            )
        };
        if skill.is_none() {
            card.skill_uses = 0;
            card.skill_key = None;
        }
        let mut changes = vec![];
        let ids = self.game.release_card(
            super::deployment::Deployment {
                card,
                form,
                point,
                mirror: key == "mirror",
                enhanced: card.skill_uses > 0 && card.skill_key.is_some(),
            },
            team.index(),
            &mut changes,
        )?;
        // Lab edits can arrive between ticks. Resolve the new spell's initial tick
        // exactly once, including instantaneous fields and the first lightning strike.
        if matches!(card.play, Play::CardSpell(..)) {
            if let Some(mut spell) = self.game.spells.pop() {
                spell.run(&mut self.game, &mut changes, &mut Default::default());
                if spell.active_after(&self.game) {
                    self.game.spells.push(spell);
                }
            }
        }
        self.game.battle.commit(changes);
        self.game.spell_deaths();
        if key != "mirror" {
            self.last[team.index()] = Some((card, form));
        }
        let first = ids.first().copied();
        if first.is_some() {
            self.groups.push(ids);
        }
        Ok(first)
    }

    pub fn cast(&mut self, id: Id) -> Result<(), MatchError> {
        let actor = self
            .game
            .battle
            .actors
            .get(&id)
            .ok_or(MatchError::NoAbility)?;
        let team = actor.team;
        let free = actor.card_state.status.free_execute;
        let members = self.batch(id).unwrap_or(std::slice::from_ref(&id)).to_vec();
        let mut changes = vec![];
        roster::cast_group(
            &mut self.game.battle,
            team,
            id,
            Aim::Instant,
            &members,
            &mut changes,
        )?;
        // cast_group sets the cooldown on the whole formation. Lab casts can
        // be repeated once the ordinary action and control locks have ended.
        for member in &members {
            if let Some(actor) = self.game.battle.actors.get_mut(member) {
                actor.next_skill = 0;
            }
        }
        if free {
            self.game
                .battle
                .actors
                .get_mut(&id)
                .unwrap()
                .card_state
                .status
                .free_execute = false;
        }
        self.game.battle.commit(changes);
        self.game.spell_deaths();
        Ok(())
    }
    pub fn apply_debuff(&mut self, id: Id, kind: &str) -> Result<(), MatchError> {
        let tick = self.game.battle.tick;
        let actor = self
            .game
            .battle
            .actors
            .get_mut(&id)
            .ok_or(MatchError::NoAbility)?;
        if actor.has(Control::Stasis)
            || actor.card_state.status.untargetable > tick
            || actor.card_state.lifecycle.dormant
            || actor.card_state.status.immunity > tick
            || actor.def.role == crate::Role::Nexus
        {
            return Err(MatchError::Rule(Error::Controlled));
        }
        match kind {
            "blind" => actor.apply_blind(tick, 1),
            "moveSlow" => actor.apply_slow(tick, 0, 500, 1000, tick + 20),
            "attackSlow" => actor.apply_slow(tick, id, 1000, 500, tick + 20),
            _ => return Err(MatchError::NoAbility),
        }
        Ok(())
    }
    pub fn control(&mut self, id: Id, control: Control) -> Result<(), MatchError> {
        self.game.battle.control(id, control, 20)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pantheon_at_max_range() -> (Workbench, Id, Id) {
        let mut w = Workbench::new();
        let dummy = w
            .deploy(
                "training_unit_dummy",
                None,
                Team::Red,
                Point::new(380., 740.),
            )
            .unwrap()
            .unwrap();
        let id = w
            .deploy(
                "pantheon",
                Some("pantheon.comet-spear"),
                Team::Blue,
                Point::new(380., 820.),
            )
            .unwrap()
            .unwrap();
        (w, id, dummy)
    }

    #[test]
    fn pantheon_scales_the_windup_and_continues_from_the_release_pose() {
        for rate in [500_u16, 1000, 1250, 1500, 2000] {
            let (mut w, id, dummy) = pantheon_at_max_range();
            w.game.battle.actors.get_mut(&id).unwrap().empowerment =
                Some(crate::status::Empowerment {
                    movement: 1000,
                    attack: rate,
                    damage: 1000,
                    until: 200,
                });
            for _ in 0..46 {
                w.step();
            }
            let first = w.game.battle.actors[&id].attack.unwrap();
            let steps = 3426_u64.div_ceil(u64::from(rate));
            assert_eq!(first.windup_units, 3426);
            assert_eq!(first.release, first.start + steps - 1);
            let before = w.game.battle.actors[&dummy].hp;
            while w.game.tick() < first.release {
                assert_eq!(w.game.battle.actors[&dummy].hp, before);
                w.step();
            }
            assert_eq!(w.game.battle.actors[&dummy].hp, before - 72);
            let pose = w.game.battle.actors[&id]
                .card_state
                .attacks
                .swing_playback
                .as_ref()
                .unwrap();
            assert_eq!(
                (pose.tick, pose.rate, pose.elapsed),
                (first.release, rate, 0)
            );
            w.apply_debuff(id, "attackSlow").unwrap();
            w.step();
            let pose = w.game.battle.actors[&id]
                .card_state
                .attacks
                .swing_playback
                .as_ref()
                .unwrap();
            assert_eq!(pose.tick, first.release + 1);
            assert_eq!((pose.rate, pose.elapsed), (rate / 2, u64::from(rate)));
        }
    }

    #[test]
    fn pantheon_preserves_only_released_stationary_swings() {
        let (mut w, id, dummy) = pantheon_at_max_range();
        for _ in 0..46 {
            w.step();
        }
        let first = w.game.battle.actors[&id].attack.unwrap();
        assert_eq!((first.start, first.release, first.segment), (46, 49, 0));
        let before = w.game.battle.actors[&dummy].hp;
        w.control(id, Control::Freeze).unwrap();
        for _ in 0..10 {
            w.step();
            assert!(w.game.battle.actors[&id]
                .card_state
                .attacks
                .swing_playback
                .is_none());
        }
        assert_eq!(w.game.battle.actors[&dummy].hp, before);
        for _ in 0..12 {
            w.step();
            if w.game.battle.actors[&id].attack.is_some() {
                break;
            }
        }
        let retry = w.game.battle.actors[&id].attack.unwrap();
        assert_eq!(retry.segment, 0);
        assert!(!retry.released);
        w.apply_debuff(id, "attackSlow").unwrap();
        w.step();
        let slowed = w.game.battle.actors[&id].attack.unwrap();
        assert_eq!(slowed.release, retry.start + 5);
        assert!(slowed.progress > 0 && slowed.progress < 1000);
        while w.game.tick() < slowed.release {
            assert_eq!(w.game.battle.actors[&dummy].hp, before);
            w.step();
        }
        assert_eq!(w.game.battle.actors[&dummy].hp, before - 72);
        w.control(id, Control::Root).unwrap();
        w.kill(dummy).unwrap();
        w.step();
        let actor = &w.game.battle.actors[&id];
        assert!(actor.attack.is_none());
        let pose = actor.card_state.attacks.swing_playback.as_ref().unwrap();
        assert_eq!((pose.windup, pose.rate, pose.elapsed), (3426, 500, 0));
        assert_eq!(pose.release, slowed.release);
        // Without a target the stationary strike can finish. A new target in
        // reach with no active swing enters the idle wait, even under root.
        w.deploy(
            "training_unit_dummy",
            None,
            Team::Red,
            Point::new(380., 740.),
        )
        .unwrap();
        w.step();
        let actor = &w.game.battle.actors[&id];
        assert_eq!(actor.activity, crate::Activity::WaitingToAttack);
        assert!(actor.attack.is_none());
        assert!(actor.card_state.attacks.swing_playback.is_none());

        // Let the replacement take a real strike before checking interruption.
        for _ in 0..40 {
            w.step();
            if w.game.battle.actors[&id].attack.is_some_and(|a| a.released) {
                break;
            }
        }
        let actor = &w.game.battle.actors[&id];
        assert_eq!(actor.activity, crate::Activity::Recover);
        assert!(actor.card_state.attacks.swing_playback.is_some());
        w.control(id, Control::Stun).unwrap();
        w.step();
        assert!(w.game.battle.actors[&id]
            .card_state
            .attacks
            .swing_playback
            .is_none());
    }

    #[test]
    fn spell_creation_audio_belongs_to_the_cast_even_when_empty_or_crowded() {
        for (key, cue, due) in [
            ("event_horizon", "spell:hit", 15),
            ("solar_flare", "spell:warning", 5),
        ] {
            for count in 0..=2 {
                let mut world = Workbench::new();
                let at = Point::new(340., 820.);
                for dx in [-120., 120.].into_iter().take(count) {
                    world
                        .deploy(
                            "training_unit_dummy",
                            None,
                            Team::Red,
                            at + Point::new(dx, 0.),
                        )
                        .unwrap();
                }
                world.deploy(key, None, Team::Blue, at).unwrap();
                let mut starts = Vec::new();
                for _ in 0..90 {
                    for event in world.facts() {
                        if let crate::Fact::ActionPhase {
                            source,
                            phase,
                            position,
                            target,
                        } = event.fact
                        {
                            if source.kind == key && phase == cue {
                                starts.push((event.tick, position, target));
                            }
                        }
                    }
                    world.step();
                }
                assert_eq!(starts, [(due, at, None)], "{key}, {count} targets");
            }
        }
    }

    #[test]
    fn severing_bolt_contacts_match_damage_bonuses_once_per_target() {
        for enhanced in [false, true] {
            for (isolated, rooted) in [(true, false), (false, true), (true, true), (false, false)] {
                let mut world = Workbench::new();
                let at = Point::new(340., 820.);
                let target = world
                    .deploy("training_unit_dummy", None, Team::Red, at)
                    .unwrap()
                    .unwrap();
                if !isolated {
                    world
                        .deploy(
                            "training_unit_dummy",
                            None,
                            Team::Red,
                            at + Point::new(40., 0.),
                        )
                        .unwrap();
                }
                let skill = enhanced.then_some("severing_bolt.severing-thunder");
                world
                    .deploy("severing_bolt", skill, Team::Blue, at)
                    .unwrap();
                for tick in 0..35 {
                    if rooted && tick == 25 {
                        world.control(target, Control::Root).unwrap();
                    }
                    world.step();
                }
                let facts = world.facts();
                let contacts: Vec<_> = facts
                    .iter()
                    .filter_map(|e| match e.fact {
                        crate::Fact::SpellContact { target, key, .. } => Some((target, key)),
                        _ => None,
                    })
                    .collect();
                let expected = if isolated || rooted {
                    vec![(
                        target,
                        if enhanced {
                            "severing_bolt_passive"
                        } else {
                            "severing_bolt"
                        },
                    )]
                } else {
                    vec![]
                };
                assert_eq!(contacts, expected);
                let damage = match (isolated, rooted, enhanced) {
                    (true, _, true) => 420,
                    (true, _, false) | (false, true, true) => 300,
                    (false, true, false) => 240,
                    _ => 120,
                };
                assert!(facts.iter().any(|e| matches!(e.fact, crate::Fact::Damage {
                    target: id, requested, .. } if id == target && requested == damage)));
            }
        }
    }

    #[test]
    fn terrain_entry_and_surviving_restoration_shield_publish_actual_healing() {
        let mut world = Workbench::new();
        let kayn = world
            .deploy("kayn", None, Team::Blue, Point::new(380., 820.))
            .unwrap()
            .unwrap();
        let guard = world
            .deploy("sand_soldier", None, Team::Blue, Point::new(480., 820.))
            .unwrap()
            .unwrap();
        let battle = &mut world.game.battle;
        let wall = battle.map.ground_obstacles[0];
        let a = battle.actors.get_mut(&kayn).unwrap();
        a.ready_tick = 0;
        a.pos = (wall.min + wall.max) * 0.5;
        a.hp -= 20;
        let a = battle.actors.get_mut(&guard).unwrap();
        a.hp -= 12;
        a.shields.restoration(100, battle.tick + 1);
        world.step();
        world.step();
        let health = world
            .facts()
            .into_iter()
            .filter_map(|e| match e.fact {
                crate::Fact::Health {
                    source,
                    target,
                    change,
                    heal_cast: None,
                } if source == target => Some((target, change)),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(health, [(guard, 12), (kayn, 20)]);
        let battle = &world.game.battle;
        for id in [guard, kayn] {
            let start = battle.actors[&id]
                .visual_state(battle.tick)
                .heal_pulse_start
                .unwrap();
            assert!(start <= battle.tick);
            assert!(battle.actors[&id]
                .visual_state(start + crate::vitals::HEAL_PULSE_TICKS)
                .heal_pulse_start
                .is_none());
        }
    }

    #[test]
    fn protected_haymaker_keeps_its_direction_and_impact_after_stun_and_knockback() {
        let mut world = Workbench::new();
        let pos = Point::new(380., 820.);
        let sett = world
            .deploy("sett", Some("sett.haymaker"), Team::Blue, pos)
            .unwrap()
            .unwrap();
        world
            .deploy("training_dummy", None, Team::Red, Point::new(380., 720.))
            .unwrap();
        while world.game.tick() <= world.game.battle.actors[&sett].ready_tick {
            world.step();
        }
        world.cast(sett).unwrap();
        for _ in 0..8 {
            world.step();
        }
        let battle = &mut world.game.battle;
        let facing = battle.actors[&sett].facing;
        let start = battle.actors[&sett].pos;
        let due = battle.actors[&sett].card_state.cast.impact_tick;
        battle.control(sett, Control::Stun, 3).unwrap();
        battle
            .resolve_motion(
                sett,
                start - Point::new(40., 0.),
                facing,
                crate::Motion::Knockback {
                    distance: 28.,
                    ticks: 4,
                    mass_cap: 1.,
                },
                battle.tick + 1,
                &serde_json::Value::Null,
            )
            .unwrap();
        while world.game.tick() < due {
            world.step();
        }
        let a = &world.game.battle.actors[&sett];
        assert!(!a.has(Control::Stun));
        assert!(a.card_state.cast.end > due);
        assert_ne!(a.pos, start);
        let origin = a.pos + facing * a.def.radius;
        let impacts = world
            .facts()
            .into_iter()
            .filter_map(|event| match event.fact {
                crate::Fact::SkillImpact {
                    caster,
                    position,
                    direction,
                    ..
                } if caster == sett => Some((event.tick, position, direction)),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(impacts, [(due, origin, facing)]);
    }

    #[test]
    fn overlapping_controls_keep_one_pose_and_restore_only_live_debuffs() {
        let mut w = Workbench::new();
        let id = w
            .deploy("sett", None, Team::Blue, Point::new(380., 820.))
            .unwrap()
            .unwrap();
        w.apply_debuff(id, "blind").unwrap();
        w.apply_debuff(id, "moveSlow").unwrap();
        w.apply_debuff(id, "attackSlow").unwrap();
        let a = &w.game.battle.actors[&id];
        assert_eq!(a.effective_slows(), (500, 500));
        w.game.battle.control(id, Control::Freeze, 50).unwrap();
        let pose = w.game.battle.actors[&id].frozen_pose.clone().unwrap();
        w.step();
        w.game.battle.control(id, Control::Stasis, 40).unwrap();
        assert!(w.apply_debuff(id, "attackSlow").is_err());
        assert!(w.game.battle.control(id, Control::Stun, 5).is_err());
        while w.game.battle.actors[&id].has(Control::Stasis) {
            w.step();
        }
        let a = &w.game.battle.actors[&id];
        assert_eq!(a.frozen_pose.as_ref(), Some(&pose));
        assert!(a.has(Control::Freeze));
        assert!(a.visual_state(w.game.tick()).blind);
        assert_eq!(a.effective_slows(), (1000, 1000));
        w.game
            .battle
            .remove_control(id, Control::Freeze, 0)
            .unwrap();
        assert!(w.game.battle.actors[&id].frozen_pose.is_none());
    }

    #[test]
    fn every_catalog_choice_and_system_object_can_enter_a_paused_field() {
        let pos = Point::new(340., 420.);
        for c in battle_cards() {
            if matches!(c.play, Play::Mirror) {
                continue;
            }
            let mut world = Workbench::new();
            world
                .deploy(c.key, c.skill_key, Team::Blue, pos)
                .unwrap_or_else(|e| panic!("{} {:?}: {e:?}", c.key, c.skill_key));
            assert_eq!(world.game().tick(), 0);
        }
        for entry in objects() {
            let key = entry["id"].as_str().unwrap();
            if battle_cards().iter().any(|c| c.key == key) {
                continue;
            }
            let skills = entry["skills"].as_array().unwrap();
            for choice in std::iter::once(None).chain(skills.iter().map(|s| s["id"].as_str())) {
                let mut world = Workbench::new();
                let id = world.deploy(key, choice, Team::Red, pos).unwrap().unwrap();
                assert_eq!(world.equipped(id), choice, "{key}");
                world.step();
            }
        }
    }

    #[test]
    fn selections_keep_their_group_and_mirror_history_is_per_team() {
        let mut w = Workbench::new();
        let pos = Point::new(340., 820.);
        let a = w
            .deploy(
                "melee_minion_squad",
                Some("melee_minion_squad.hand-of-baron"),
                Team::Blue,
                pos,
            )
            .unwrap()
            .unwrap();
        let squad = w.batch(a).unwrap().to_vec();
        assert!(squad.len() > 1);
        assert!(w.deploy("mirror", Some("mirror"), Team::Red, pos).is_err());
        let b = w
            .deploy("mirror", Some("mirror"), Team::Blue, Point::new(500., 820.))
            .unwrap()
            .unwrap();
        assert!(w.batch(b).unwrap().iter().all(|id| !squad.contains(id)));
        let mut mirrors = w
            .game
            .battle
            .effect_paths
            .iter()
            .filter(|p| p.kind == "mirror");
        assert_eq!(mirrors.next().unwrap().path, vec![Point::new(500., 820.)]);
        assert!(mirrors.next().is_none());
        for _ in 0..21 {
            w.step();
        }
        w.cast(squad[1]).unwrap();
        w.cast(a).unwrap();
        w.cast(squad[1]).unwrap();
        w.control(squad[1], Control::Freeze).unwrap();
        assert!(w
            .game
            .battle
            .effect_paths
            .iter()
            .all(|p| p.kind != "mirror"));
        assert!(w.game.battle.actors[&squad[1]].has(Control::Freeze));
        assert!(!w.game.battle.actors[&a].has(Control::Freeze));
    }

    #[test]
    fn baron_shell_uses_release_state_and_splashes_once_at_the_primary_target() {
        for team in [Team::Blue, Team::Red] {
            let mut w = Workbench::new();
            let at = Point::new(300., 340.);
            let mut dummy = |side, offset| {
                let id = w
                    .deploy("training_unit_dummy", None, side, at + offset)
                    .unwrap()
                    .unwrap();
                // Place the dummy precisely on either side of the circle after cell snapping.
                w.game.battle.actors.get_mut(&id).unwrap().pos = at + offset;
                id
            };
            let primary = dummy(team.enemy(), Point::default());
            let edge = dummy(team.enemy(), Point::new(-78., 0.));
            dummy(team.enemy(), Point::new(78.01, 0.));
            dummy(team, Point::new(0., -39.));
            let cannon = w
                .deploy(
                    "siege_minion",
                    Some("siege_minion.hand-of-baron"),
                    team,
                    Point::new(300., 460.),
                )
                .unwrap()
                .unwrap();
            let mut normal = false;
            let mut empowered = false;
            let mut past_old_duration = false;
            for tick in 0..190 {
                if tick == 60 {
                    w.cast(cannon).unwrap();
                }
                w.step();
                let facts = w.facts();
                for event in &facts {
                    if let crate::Fact::ProjectileHit {
                        source_kind: "siege_minion",
                        target,
                        splash,
                        attack,
                        ..
                    } = event.fact
                    {
                        assert_eq!(target, primary);
                        let actual: Vec<_> = facts
                            .iter()
                            .filter_map(|e| match e.fact {
                                crate::Fact::Damage {
                                    source,
                                    target,
                                    requested,
                                    ..
                                } if source == cannon => Some((target, requested)),
                                _ => None,
                            })
                            .collect();
                        if attack.baron {
                            assert_eq!(splash, Some((at, 60., false)));
                            assert_eq!(actual, [(primary, 87), (edge, 87)]);
                            empowered = true;
                            past_old_duration |= tick > 160;
                        } else {
                            assert_eq!(splash, None);
                            assert_eq!(actual, [(primary, 58)]);
                            normal = true;
                        }
                    }
                }
            }
            assert!(normal && empowered && past_old_duration);
        }
    }

    #[test]
    fn permanent_baron_and_wild_growth_remain_composed() {
        let mut w = Workbench::new();
        let minion = w
            .deploy(
                "super_minion",
                Some("super_minion.hand-of-baron"),
                Team::Blue,
                Point::new(340., 820.),
            )
            .unwrap()
            .unwrap();
        let lulu = w
            .deploy(
                "lulu",
                Some("lulu.wild-growth"),
                Team::Blue,
                Point::new(370., 820.),
            )
            .unwrap()
            .unwrap();
        for _ in 0..25 {
            w.step();
        }
        // Lulu and the super minion cost the same. Her first cast selects herself.
        w.cast(lulu).unwrap();
        for _ in 0..21 {
            w.step();
        }
        w.cast(minion).unwrap();
        w.cast(lulu).unwrap();
        for _ in 0..6 {
            w.step();
        }
        let actor = &w.game.battle.actors[&minion];
        assert!((actor.def.radius - 21. * 1.15 * 1.3).abs() < 1e-8);
        let permanent_hp = actor.def.hp;
        assert!(permanent_hp > 720);
        for _ in 0..101 {
            w.step();
        }
        let actor = &w.game.battle.actors[&minion];
        assert!((actor.def.radius - 21. * 1.15 * 1.3).abs() < 1e-8);
        assert_eq!(actor.def.hp, permanent_hp);
        // The enemy tower has damaged the shield during these 101 ticks.
        assert!((1..140).contains(&actor.shields.total()));
    }

    #[test]
    fn minion_card_deployments_play_one_birth_at_each_members_position() {
        for team in [Team::Blue, Team::Red] {
            for card in [
                "melee_minion",
                "ranged_minion",
                "siege_minion",
                "super_minion",
                "melee_minion_squad",
                "ranged_minion_squad",
                "heavy_minion_squad",
                "siege_minion_squad",
                "super_minion_squad",
                "minion_squad",
            ] {
                let mut world = Workbench::new();
                world
                    .deploy(card, None, team, Point::new(380., 820.))
                    .unwrap()
                    .unwrap();
                let battle = &world.game.battle;
                let members: Vec<_> = battle
                    .actors
                    .values()
                    .filter(|a| a.team == team && !a.def.role.structure())
                    .map(|a| (a.id, a.pos))
                    .collect();
                assert!(!members.is_empty());
                for tick in 0..=25 {
                    let births: Vec<_> = world
                        .game
                        .battle
                        .effect_paths
                        .iter()
                        .filter(|p| p.kind == "minion_birth")
                        .collect();
                    assert_eq!(
                        births.len(),
                        if tick <= 24 { members.len() } else { 0 },
                        "{card} {team:?}"
                    );
                    if tick <= 24 {
                        for &(id, pos) in &members {
                            assert!(
                                births.iter().any(|p| p.owner == id
                                    && p.team == team
                                    && p.path == [pos]
                                    && p.start == 0
                                    && p.impact == 0
                                    && p.end == 24),
                                "{card} {id}"
                            );
                        }
                    }
                    world.step();
                }
            }
        }
    }

    #[test]
    fn void_regeneration_redeploys_each_fish_once_at_its_death_site() {
        for (key, skill, count) in [
            ("voidfish_ranged_single", "虚空再生", 1),
            ("voidfish_ranged", "voidfish_ranged.void-regeneration", 3),
            (
                "voidfish_ranged_army",
                "voidfish_ranged_army.void-regeneration",
                6,
            ),
        ] {
            let mut w = Workbench::new();
            let first = w
                .deploy(key, Some(skill), Team::Blue, Point::new(380., 820.))
                .unwrap()
                .unwrap();
            let originals = w.batch(first).unwrap().to_vec();
            assert_eq!(originals.len(), count);
            let deploy = w.game.battle.actors[&first].ready_tick;
            assert_eq!(deploy, 20);
            for _ in 0..=deploy {
                w.step();
            }
            w.cast(first).unwrap();
            let start = w.game.tick();
            let mut children = Vec::new();
            for id in originals {
                // The lab normally has no seats. Simulate blue's second player.
                w.game.battle.owners.insert(id, 2);
                let b = &w.game.battle;
                let a = &b.actors[&id];
                let v = a.visual_state(start);
                assert_eq!(v.regeneration_start, Some(start));
                assert_eq!(v.regeneration_until, Some(start + 60));
                let (pos, seat) = (a.pos, b.owners[&id]);
                w.kill(id).unwrap();
                let child = w
                    .facts()
                    .into_iter()
                    .find_map(|e| match e.fact {
                        crate::Fact::Summoned { source, child } if source == id => Some(child),
                        _ => None,
                    })
                    .unwrap();
                let b = &w.game.battle;
                assert!(!b.actors.contains_key(&id));
                let new = &b.actors[&child];
                assert_eq!(new.def.key, "voidfish_ranged_single");
                assert_eq!(
                    (new.team, new.pos, b.owners[&child]),
                    (Team::Blue, pos, seat)
                );
                assert_eq!((new.deploy_start, new.ready_tick), (start, start + deploy));
                assert_eq!(new.hp, new.def.hp);
                assert!(new.def.skill.is_none() && new.card_state.equipped_skill.is_none());
                assert!(new.card_state.lifecycle.death_spawn.is_none() && w.batch(child).is_none());
                children.push(child);
            }
            for _ in 0..deploy {
                for id in &children {
                    let a = &w.game.battle.actors[id];
                    assert!(matches!(a.activity, crate::Activity::Deploying));
                    assert!(a.target.is_none());
                }
                w.step();
            }
            for id in children {
                assert!(!matches!(
                    w.game.battle.actors[&id].activity,
                    crate::Activity::Deploying
                ));
                assert!(w.cast(id).is_err());
                w.kill(id).unwrap();
            }
            assert!(!w
                .game
                .battle
                .actors
                .values()
                .any(|a| a.def.key == "voidfish_ranged_single"));
        }
    }

    #[test]
    fn void_regeneration_expiry_only_prevents_new_eggs() {
        let mut w = Workbench::new();
        let id = w
            .deploy(
                "voidfish_ranged",
                Some("voidfish_ranged.void-regeneration"),
                Team::Blue,
                Point::new(380., 940.),
            )
            .unwrap()
            .unwrap();
        let group = w.batch(id).unwrap().to_vec();
        for _ in 0..21 {
            w.step();
        }
        w.cast(id).unwrap();
        for _ in 0..59 {
            w.step();
        }
        w.kill(id).unwrap();
        w.step();
        let survivor = &w.game.battle.actors[&group[1]];
        assert_eq!(
            survivor.visual_state(w.game.tick()).regeneration_until,
            None
        );
        w.kill(group[1]).unwrap();
        for _ in 0..20 {
            w.step();
        }
        let mut children = w
            .game
            .battle
            .actors
            .values()
            .filter(|a| a.def.key == "voidfish_ranged_single");
        assert!(!matches!(
            children.next().unwrap().activity,
            crate::Activity::Deploying
        ));
        assert!(children.next().is_none());
    }

    #[test]
    fn killing_one_member_while_paused_emits_its_death_and_preserves_the_group() {
        let mut world = Workbench::new();
        let id = world
            .deploy(
                "melee_minion_squad",
                None,
                Team::Blue,
                Point::new(340., 820.),
            )
            .unwrap()
            .unwrap();
        let members = world.batch(id).unwrap().to_vec();
        world.kill(id).unwrap();
        assert_eq!(world.game().tick(), 0);
        assert!(world
            .facts()
            .iter()
            .any(|event| matches!(event.fact, crate::Fact::Died(dead) if dead == id)));
        assert_eq!(world.batch(members[1]).unwrap(), &members[1..]);
        assert!(world.kill(id).is_err());
    }

    #[test]
    fn sandbox_runs_past_regulation_without_waves_or_a_result() {
        let mut w = Workbench::new();
        for tick in [99, w.game.mode.regulation - 1, w.game.mode.end] {
            w.game.battle.tick = tick;
            w.step();
            assert_eq!(w.game().view(Team::Blue).field.units.len(), 6);
            assert!(w.game().result().is_none());
        }
    }
}
