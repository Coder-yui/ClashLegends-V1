//! Executable card choices and formation deployment from the evaluated reference rules.
use super::{Card, ClassicMatch, MatchError, PlacementPhase, Play};
use crate::{Aim, Cast, Control, Id, Point, Team, UnitDef};
use serde_json::Value;
use std::sync::OnceLock;

pub(super) fn rules() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../../../content/battle_rules.json")).unwrap()
    })
}

pub fn battle_cards() -> &'static [Card] {
    static CARDS: OnceLock<Vec<Card>> = OnceLock::new();
    CARDS.get_or_init(|| {
        let mut cards = Vec::new();
        let public: &'static Value = {
            static CATALOG: OnceLock<Value> = OnceLock::new();
            CATALOG.get_or_init(|| {
                serde_json::from_str(include_str!("../../../content/catalog.json")).unwrap()
            })
        };
        for entry in public["cards"].as_array().unwrap() {
            let key = entry["id"].as_str().unwrap();
            let rule = &rules()[key];
            if key == "mirror" {
                cards.push(Card {
                    key,
                    cost: 0,
                    play: Play::Mirror,
                    deploy_ticks: 0,
                    skill_key: None,
                    skill_cost: 0,
                    skill_uses: 0,
                });
                continue;
            }
            let spell = super::CardSpell::for_key(key);
            let options = rule["active_skills"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let build = |choice: usize| {
                let active = options.get(choice);
                let play = if let Some(kind) = spell {
                    Play::CardSpell(kind, choice)
                } else if rule.get("spawn_plan").is_some() {
                    Play::Formation(key)
                } else {
                    Play::RosterUnit(choice)
                };
                Card {
                    key,
                    cost: rule["cost"].as_u64().unwrap() as u8,
                    play,
                    deploy_ticks: if spell.is_some() {
                        0
                    } else {
                        super::units::deploy_ticks(key)
                    },
                    skill_key: active.and_then(|s| s["id"].as_str()),
                    skill_cost: active.and_then(|s| s["cost"].as_u64()).unwrap_or(0) as u8,
                    skill_uses: active.map_or(0, |s| s["max_uses"].as_u64().unwrap_or(1) as u8),
                }
            };
            let skills = entry["skills"].as_array().unwrap();
            if skills.is_empty() {
                cards.push(build(0));
            } else {
                for skill in skills {
                    let choice = options
                        .iter()
                        .position(|s| s["id"] == skill["id"])
                        .expect("validated skill ID");
                    cards.push(build(choice));
                }
            }
        }
        cards
    })
}

fn member(key: &'static str) -> Option<UnitDef> {
    rules()[key].is_object().then(|| super::units::unit(key))
}
fn members(key: &'static str) -> Option<Vec<UnitDef>> {
    match rules()[key]["spawn_plan"]["members"].as_array() {
        Some(entries) => entries.iter().map(|v| member(v.as_str()?)).collect(),
        None => Some(vec![member(key)?]),
    }
}
pub(super) fn valid(key: &'static str) -> bool {
    members(key).is_some_and(|v| !v.is_empty() && v.iter().all(UnitDef::valid))
}
fn offsets(n: usize, formation: &str, spacing: f64, team: Team) -> Vec<Point> {
    if n == 1 {
        return vec![Point::default()];
    }
    let sign = if team == Team::Blue { 1. } else { -1. };
    let mut points: Vec<_> = (0..n)
        .map(|i| {
            let along = i as f64 - (n - 1) as f64 / 2.;
            (match formation {
                "line" => Point::new(along, 0.),
                "depth_line" => Point::new(0., along),
                _ => {
                    let start = if formation == "square" {
                        -std::f64::consts::FRAC_PI_4
                    } else {
                        -std::f64::consts::FRAC_PI_2
                    };
                    let angle = start + std::f64::consts::TAU * i as f64 / n as f64;
                    Point::new(angle.cos(), angle.sin())
                }
            }) * (spacing * sign)
        })
        .collect();
    let mut min = points[0];
    let mut max = min;
    for p in &points {
        min.x = min.x.min(p.x);
        min.y = min.y.min(p.y);
        max.x = max.x.max(p.x);
        max.y = max.y.max(p.y);
    }
    for p in &mut points {
        *p = *p - (min + max) * 0.5;
    }
    points
}

pub(super) struct FormationPlan {
    pub center: Point,
    pub members: Vec<(Point, UnitDef, f64, Vec<Point>)>,
}

impl ClassicMatch {
    pub(super) fn unit_position(
        &self,
        point: Point,
        team: Team,
        def: &UnitDef,
        phase: PlacementPhase,
    ) -> Result<Point, MatchError> {
        let center = self.cell_with_rules(point, team, Some(def), &Value::Null, phase, None)?;
        if def.role.structure() || phase == PlacementPhase::Admission {
            return self
                .battle
                .can_place(center, def, phase.viewer(team))
                .then_some(center)
                .ok_or(MatchError::Placement);
        }
        self.battle
            .placement_query(def, &self.battle.placement_blocks(None))
            .nearest(center, crate::movement::forward(team))
            .ok_or(MatchError::Placement)
    }

    pub(super) fn deploy_formation(
        &mut self,
        card: Card,
        form: &'static str,
        team: Team,
        point: Point,
    ) -> Result<(Point, Vec<Id>), MatchError> {
        let plan = self.formation_placements(card, form, team, point, PlacementPhase::Release)?;
        // Check the complete plan before creating the first member. Formation
        // members are troops and do not block one another during spawn.
        if (plan.members.len() > 1 && plan.members.iter().any(|(_, def, ..)| def.role.structure()))
            || plan
                .members
                .iter()
                .any(|(pos, def, ..)| !def.valid() || !self.battle.can_place(*pos, def, None))
        {
            return Err(MatchError::Placement);
        }
        let rule = &rules()[card.key];
        let mut ids = Vec::with_capacity(plan.members.len());
        for (pos, def, pre, path) in plan.members {
            let id = self.battle.spawn(team, pos, def)?;
            let a = self.battle.actors.get_mut(&id).unwrap();
            a.card_state.lifecycle.deployment_group = ids.first().copied().unwrap_or(id);
            a.card_state.equipped_skill = card.skill_key.filter(|_| a.def.skill.is_some());
            if pre > 0. {
                let landed = self.battle.tick + u64::from(crate::time::ceil_ticks(pre));
                a.card_state.mobility.entry = Some((
                    self.battle.tick
                        + u64::from(crate::time::ceil_ticks(super::units::stat(
                            rule,
                            "pre_deploy_sweep_start",
                            0.,
                        ))),
                    landed,
                ));
                a.card_state.status.untargetable = landed;
                a.hidden_until = landed;
                a.contact.deferred = rule.get("pre_deploy_sweep_damage").is_some();
                a.deploy_start = landed;
                if matches!(card.key, "pantheon" | "reksai") {
                    self.battle.effect_paths.push(crate::model::EffectPath {
                        source_kind: None,
                        owner: id,
                        team,
                        kind: card.key,
                        pose: None,
                        target: None,
                        path: if path.is_empty() { vec![pos] } else { path },
                        start: self.battle.tick,
                        impact: landed,
                        // Shock audio starts 40 ms after reveal and lasts 3.314 s.
                        // Keep the path through the final sample on replay seeks.
                        end: if card.key == "pantheon" {
                            landed + 68
                        } else {
                            landed + 60
                        },
                    });
                }
            }
            a.begin_deployment(card.deploy_ticks);
            if rule.get("deploy_sweep_radius").is_some() {
                // A delayed blast can precede the body and its independent moving sweep.
                a.card_state.mobility.landing_due =
                    Some(if let Some(delay) = rule["deploy_sweep_delay"].as_f64() {
                        self.battle.tick + u64::from(crate::time::ceil_ticks(delay).max(1))
                    } else if pre > 0. {
                        a.card_state.status.untargetable
                    } else {
                        self.battle.tick + 1
                    });
            }
            ids.push(id);
        }

        Ok((plan.center, ids))
    }
    pub(super) fn formation_placements(
        &self,
        card: Card,
        form: &'static str,
        team: Team,
        point: Point,
        phase: PlacementPhase,
    ) -> Result<FormationPlan, MatchError> {
        let rule = &rules()[card.key];
        let defs = if matches!(card.play, Play::RosterUnit(_)) {
            vec![super::units::unit(form); rule["deployment_count"].as_u64().unwrap_or(1) as usize]
        } else {
            members(card.key).ok_or(MatchError::Loadout)?
        };
        let clicked = self.cell(point, team, None)?;
        let ruin_pos = (rule["tower_ruin_foundation"] == true)
            .then(|| {
                self.ruined_towers().find_map(|(_, _, p)| {
                    let delta = point - p;
                    let hit = if self.map.sides[0].routes.is_empty() {
                        p == clicked
                    } else {
                        delta.x.abs() <= self.map.tile_size / 2.
                            && delta.y.abs() <= self.map.tile_size / 2.
                    };
                    hit.then_some(p)
                })
            })
            .flatten();
        let center = self.cell_with_rules(point, team, Some(&defs[0]), rule, phase, ruin_pos)?;
        let ruin = ruin_pos == Some(center);
        let plan = &rules()[card.key]["spawn_plan"];
        let offsets = offsets(
            defs.len(),
            plan["formation"]
                .as_str()
                .or(rule["deployment_formation"].as_str())
                .unwrap_or("ring"),
            plan["spacing"]
                .as_f64()
                .or(rule["deployment_spacing"].as_f64())
                .unwrap_or(0.),
            team,
        );
        let blocks = self.battle.placement_blocks(phase.viewer(team));
        let mut placements = Vec::with_capacity(defs.len());
        for (mut def, offset) in defs.into_iter().zip(offsets) {
            if ruin {
                def.lifecycle.decay_ticks = 0;
            }
            if rule["deploy_formation_requires_in_bounds"] == true
                && !self.battle.map.bounds(def.radius).contains(center + offset)
            {
                return Err(MatchError::Placement);
            }
            let query = self.battle.placement_query(&def, &blocks);
            let pos = if def.role.structure() {
                if !query.legal(center) {
                    return Err(MatchError::Placement);
                }
                center
            } else {
                query
                    .nearest(center + offset, crate::movement::forward(team))
                    .ok_or(MatchError::Placement)?
            };
            if let Play::RosterUnit(choice) = card.play {
                if card.skill_uses > 0 {
                    def.skill = Some(super::abilities::carried(
                        def.rules
                            .and_then(|s| {
                                s["active_skills"]
                                    .as_array()?
                                    .iter()
                                    .find(|opt| opt["id"].as_str() == card.skill_key)
                            })
                            .unwrap_or(&rule["active_skills"][choice]),
                    ));
                }
            } else if card.skill_uses > 0 {
                let spec = rule["active_skills"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|s| s["id"].as_str() == card.skill_key)
                    .unwrap();
                def.skill = Some(
                    if spec["kind"] == "buff" && spec["target_scope"] == "deployment_group" {
                        // Each minion has its own Baron stat multipliers.
                        let member = rules()[def.key]["active_skills"]
                            .as_array()
                            .and_then(|skills| {
                                skills.iter().find(|s| {
                                    s["id"].is_string() && s["id"] == spec["member_skills"][def.key]
                                })
                            })
                            .unwrap_or(spec);
                        let mut skill = super::abilities::carried(member);
                        skill.cooldown =
                            crate::time::ceil_ticks(super::units::stat(spec, "cooldown", 0.))
                                .max(1);
                        skill
                    } else {
                        super::abilities::carried(spec)
                    },
                );
            }
            let mut entry_path = Vec::new();
            let pre = if let Some(speed) = rule["pre_deploy_burrow_speed"].as_f64() {
                let nexus = self.map.sides[team.index()].nexus;
                let radius = self
                    .battle
                    .actors
                    .get(&self.nexus[team.index()])
                    .map_or(0., |a| a.def.radius);
                let reach = radius + def.radius + 5.5;
                let path = crate::navigation::route(&query, pos, nexus, reach);
                if path.is_empty() && (pos - nexus).length() > reach {
                    return Err(MatchError::Placement);
                }
                let mut prev = pos;
                let length = path
                    .iter()
                    .map(|point| {
                        let d = (*point - prev).length();
                        prev = *point;
                        d
                    })
                    .sum::<f64>();
                entry_path.push(pos);
                entry_path.extend(path);
                entry_path.reverse();
                (length / speed).max(super::units::stat(rule, "pre_deploy_time", 0.))
            } else {
                super::units::stat(rule, "pre_deploy_time", 0.)
            };
            placements.push((pos, def, pre, entry_path));
        }
        Ok(FormationPlan {
            // A single arrival has a physical center. A squad retains one
            // shared anchor even when only some of its members were displaced.
            center: if placements.len() == 1 {
                placements[0].0
            } else {
                center
            },
            members: placements,
        })
    }
}
pub(super) fn cast_group(
    battle: &mut crate::Battle,
    team: Team,
    caster: Id,
    aim: Aim,
    members: &[Id],
    changes: &mut Vec<crate::vitals::Change>,
) -> Result<(), crate::Error> {
    battle.cast(team, Cast { caster, aim }, changes)?;
    let next = battle.actors[&caster].next_skill;
    for &id in members.iter().filter(|&&id| id != caster) {
        let Some(a) = battle.actors.get_mut(&id) else {
            continue;
        };
        a.next_skill = next;
        if a.has(Control::Stasis) {
            continue;
        }
        let Some(skill) = a.def.skill.clone() else {
            continue;
        };
        let ctx = crate::timeline::Origin {
            caster: id,
            team,
            origin: a.pos,
            source_pos: a.pos,
            direction: a.facing,
        };
        battle.resolve_effects(ctx, skill.shape, &skill.effects, changes);
    }
    Ok(())
}
