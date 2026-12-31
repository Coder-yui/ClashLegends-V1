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
        game.battle.classic.stats = Default::default();
        Self {
            game,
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
        self.game.lab_groups.retain_mut(|members| {
            members.retain(|id| self.game.battle.actors.contains_key(id));
            !members.is_empty()
        });
    }

    pub fn batch(&self, id: Id) -> Option<&[Id]> {
        self.game
            .lab_groups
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
        let source = card;
        if skill.is_none() {
            card.skill_uses = 0;
            card.skill_key = None;
        }
        let play = super::deployment::Deployment {
            card,
            form,
            point,
            mirror: key == "mirror",
            enhanced: card.skill_uses > 0 && card.skill_key.is_some(),
        };
        self.game
            .deployment_center(play, team, PlacementPhase::Admission)?;
        if play.mirror {
            if self.game.pending.len() >= 128 {
                return Err(MatchError::Slot);
            }
            self.game.pending.push(Scheduled {
                due: self.game.tick() + COMMAND_DELAY,
                seat: team.index(),
                sequence: 0,
                command: Reserved::LabMirror(play),
            });
            return Ok(None);
        }
        let mut changes = vec![];
        let (_, ids, _) = self.game.release_card(play, team.index(), &mut changes)?;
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
        // A paused lab may not advance to finish_step after this edit.
        if ids.iter().any(|id| {
            self.game
                .battle
                .actors
                .get(id)
                .is_some_and(|a| a.def.role.structure())
        }) {
            let battle = &mut self.game.battle;
            crate::contact::resolve(&battle.map, &mut battle.actors, battle.tick, false);
        }
        // Mirror chooses its own enhancement even if the source was played plain.
        self.last[team.index()] = Some((source, form));
        let first = ids.first().copied();
        if first.is_some() {
            self.game.lab_groups.push(ids);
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
    pub fn apply_status(&mut self, id: Id, kind: &str) -> Result<(), MatchError> {
        let tick = self.game.battle.tick;
        let actor = self
            .game
            .battle
            .actors
            .get_mut(&id)
            .ok_or(MatchError::NoAbility)?;
        if !actor.effects_enabled() || !actor.accepts_status(tick) {
            return Err(MatchError::Rule(Error::Controlled));
        }
        match kind {
            "blind" => self.game.battle.apply_blind(id, 1),
            "moveHaste" => {
                actor.move_haste = Some(crate::model::MoveHaste {
                    until: tick + 20,
                    rate: 1500,
                    wave_start: None,
                });
            }
            "moveSlow" => self.game.battle.apply_slow(id, 0, 500, 1000, tick + 20),
            "attackSlow" => self.game.battle.apply_slow(id, id, 1000, 500, tick + 20),
            _ => return Err(MatchError::NoAbility),
        }
        Ok(())
    }
    pub fn control(&mut self, id: Id, control: Control) -> Result<(), MatchError> {
        let battle = &mut self.game.battle;
        // Both applied and resisted contacts are valid lab actions.
        battle.try_control(id, control, 0, 20, battle.tick + 1)?;
        // Lab edits run after finish_step and can be inspected while paused.
        // Publish the new activity now, without advancing the game clock.
        if let Some(actor) = battle.actors.get_mut(&id) {
            let mut facts = vec![];
            actor.finish_pose(battle.tick, &mut facts);
            for fact in facts {
                battle.emit(fact);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod resistance_tests;
#[cfg(test)]
mod tests;
