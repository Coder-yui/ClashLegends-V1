//! Command admission and release. Freeze the actual form and spell selection
//! together. A price belongs to a reservation, never to the card copied by Mirror.
use super::*;

pub(super) fn mirror_charge_ticks() -> u64 {
    crate::time::nearest_ticks(roster::rules()["mirror"]["spell_windup"].as_f64().unwrap()).max(1)
}
// Keep the release in snapshots through the longest remaining audio tail (2.317 s).
const MIRROR_TAIL: u64 = 47;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum PlacementPhase {
    Admission,
    Release,
}

impl PlacementPhase {
    pub(super) fn viewer(self, team: Team) -> Option<Team> {
        (self == Self::Admission).then_some(team)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Deployment {
    pub card: Card,
    pub form: &'static str,
    pub point: Point,
    pub mirror: bool,
    pub enhanced: bool,
}

#[derive(Clone, Copy)]
pub(super) enum Reserved {
    Deploy {
        draw: player::Rotation,
        play: Deployment,
        paid: u8,
    },
    // The lab skips hand admission but uses the same two deadlines as a match.
    LabMirror(Deployment),
    MirrorRelease {
        play: Deployment,
        index: usize,
        paid: u8,
        mark: Id,
    },
    Skill {
        team: Team,
        n: usize,
        caster: Id,
        aim: Aim,
        cost: u8,
    },
}
impl ClassicMatch {
    pub(super) fn accept(
        &mut self,
        i: Input,
        changes: &mut Vec<crate::vitals::Change>,
    ) -> Result<(), MatchError> {
        let cmd = self.reserve(i.team.index(), i)?;
        self.settle(i.team.index(), i.sequence, cmd, changes)
    }
    /// Validate against the current private seat, settle the payment and bind the
    /// deployment form or caster once. The returned command owns that payment.
    pub(super) fn reserve(&mut self, seat: usize, i: Input) -> Result<Reserved, MatchError> {
        let p = &mut self.players[seat];
        if p.ack.checked_add(1) != Some(i.sequence) {
            return Err(MatchError::Sequence);
        }
        p.ack = i.sequence;
        match i.intent {
            Intent::Play {
                enhanced,
                slot,
                version,
                point,
            } => {
                let index = p.lookup(slot, version)?;
                let offer = p
                    .offer(index, &self.battle, seat)
                    .ok_or(MatchError::NoAbility)?;
                let supplement = if enhanced {
                    offer.spell.ok_or(MatchError::NoAbility)?.cost
                } else {
                    0
                };
                let paid = offer.cost.checked_add(supplement).ok_or(MatchError::Gold)?;
                if p.gold < paid {
                    return Err(MatchError::Gold);
                }
                let mut card = offer.card;
                if index >= p.active.len() {
                    card.skill_uses = 0;
                }
                let play = Deployment {
                    card,
                    form: offer.form,
                    point,
                    mirror: offer.mirror,
                    enhanced,
                };
                self.deployment_center(play, i.team, PlacementPhase::Admission)?;
                let player = &mut self.players[seat];
                let draw = player.reserve_rotation(slot, index, offer, paid);
                Ok(Reserved::Deploy { draw, play, paid })
            }
            Intent::Activate { slot, aim } => {
                let n = usize::from(slot);
                let active = p
                    .active
                    .get(n)
                    .ok_or(MatchError::Slot)?
                    .ok_or(MatchError::NoAbility)?;

                let carried = p.active_cards[n].unwrap_or(p.deck[n]);
                let source = self
                    .battle
                    .actors
                    .get(&active.caster)
                    .ok_or(MatchError::NoAbility)?;
                if source.def.skill.is_none() {
                    return Err(MatchError::NoAbility);
                }
                let free = source.card_state.status.free_execute;
                if !free && active.uses == 0 {
                    return Err(MatchError::NoAbility);
                }
                let cost = if free {
                    0
                } else {
                    carried.caster_price(source)
                };

                if p.gold < cost {
                    return Err(MatchError::Gold);
                }
                if crate::skills::activation_locked(
                    source,
                    source.def.skill.as_ref().unwrap(),
                    self.battle.tick,
                ) {
                    return Err(MatchError::Rule(Error::Controlled));
                }
                if !free && source.next_skill > self.battle.tick {
                    return Err(MatchError::Rule(Error::Cooldown));
                }
                if self.pending.iter().any(
                    |cmd| matches!(cmd.command,Reserved::Skill{caster,..} if caster==active.caster),
                ) {
                    return Err(MatchError::NoAbility);
                }
                p.gold -= cost;
                Ok(Reserved::Skill {
                    team: i.team,
                    n,
                    caster: active.caster,
                    aim,
                    cost,
                })
            }
        }
    }
    pub(super) fn deployment_center(
        &self,
        play: Deployment,
        team: Team,
        phase: PlacementPhase,
    ) -> Result<Point, MatchError> {
        let Deployment {
            card, form, point, ..
        } = play;
        match card.play {
            Play::RosterUnit(_) | Play::Formation(_) => Ok(self
                .formation_placements(card, form, team, point, phase)?
                .center),
            Play::Unit(make) => self.unit_position(point, team, &make(), phase),
            _ => {
                let pos = self.cell(point, team, None)?;
                if !self.laboratory && card.home_deployment() && !self.home_tile(pos, team) {
                    return Err(MatchError::Placement);
                }
                Ok(pos)
            }
        }
    }

    // Confirm the draw in hand order. Its second deadline belongs to a cast,
    // so intervening cards can settle without reordering the confirmed deck.
    fn start_mirror(
        &mut self,
        seat: usize,
        sequence: u64,
        play: Deployment,
        index: usize,
        paid: u8,
    ) -> Result<(), MatchError> {
        let team = seat_team(seat);
        let center = self.deployment_center(play, team, PlacementPhase::Release)?;
        let enhanced = match play.card.play {
            Play::CardSpell(..) | Play::Spell(_) => play.enhanced,
            _ => play.card.skill_uses > 0 && play.card.skill_key.is_some(),
        };
        let start = self.tick();
        let due = start + mirror_charge_ticks();
        let mark = self.battle.next_id;
        self.battle.next_id += 1;
        self.battle.effect_paths.push(crate::model::EffectPath {
            source_kind: enhanced.then_some("mirror_enhanced"),
            owner: mark,
            team,
            kind: "mirror",
            target: None,
            path: vec![center],
            start,
            impact: due,
            end: due,
            pose: None,
        });
        self.pending.push(Scheduled {
            seat,
            sequence,
            due,
            command: Reserved::MirrorRelease {
                // Keep the original aim. The projected body center can lie
                // across a tile boundary and must never be snapped again.
                play,
                index,
                paid,
                mark,
            },
        });
        Ok(())
    }

    pub(super) fn release_card(
        &mut self,
        play: Deployment,
        seat: usize,
        changes: &mut Vec<crate::vitals::Change>,
    ) -> Result<(Point, Vec<Id>, Option<Id>), MatchError> {
        let team = seat_team(seat);
        let Deployment {
            card,
            form,
            point,
            enhanced,
            ..
        } = play;
        let mut spell = None;
        let (center, ids) = match card.play {
            Play::Mirror => unreachable!("mirror must resolve its source before deployment"),
            Play::Formation(_) | Play::RosterUnit(_) => {
                self.deploy_formation(card, form, team, point)?
            }
            Play::Unit(make) => {
                let mut def = make();
                if card.skill_uses == 0 {
                    def.skill = None;
                }
                let pos = self.unit_position(point, team, &def, PlacementPhase::Release)?;
                let id = self.battle.spawn(team, pos, def)?;
                let actor = self.battle.actors.get_mut(&id).unwrap();
                actor.card_state.equipped_skill =
                    card.skill_key.filter(|_| actor.def.skill.is_some());
                actor.ready_tick = self.battle.tick + u64::from(card.deploy_ticks);
                if card.deploy_ticks > 0 {
                    actor.activity = Activity::Deploying;
                }
                (pos, vec![id])
            }
            Play::CardSpell(kind, choice) => {
                let pos = self.cell(point, team, None)?;
                if !self.laboratory && card.home_deployment() && !self.home_tile(pos, team) {
                    return Err(MatchError::Placement);
                }
                let cast = spells::SpellCast::new(
                    self,
                    card.key,
                    enhanced.then_some(choice),
                    kind,
                    team,
                    pos,
                );
                self.battle.owners.insert(cast.id, seat);
                spell = Some(cast.id);
                self.spells.push(cast);
                (pos, vec![])
            }
            Play::Spell(spell) => {
                let pos = self.cell(point, team, None)?;
                self.spell(team, pos, spell, changes);
                (pos, vec![])
            }
        };
        Ok((center, ids, spell))
    }
    /// Only the hand projection is speculative. Rebuild it on conflict without
    /// changing a later independent order, its cost or its execution deadline.
    pub(super) fn settle(
        &mut self,
        seat: usize,
        sequence: u64,
        cmd: Reserved,
        changes: &mut Vec<crate::vitals::Change>,
    ) -> Result<(), MatchError> {
        let result = match cmd {
            Reserved::Deploy { play, draw, paid } if play.mirror => {
                self.start_mirror(seat, sequence, play, draw.index, paid)
            }
            Reserved::LabMirror(play) => self.start_mirror(seat, sequence, play, 0, 0),
            _ => self.execute(seat, cmd, changes),
        };
        if let Reserved::MirrorRelease { paid, mark, .. } = cmd {
            if result.is_err() {
                self.players[seat].refund(paid);
                self.battle.effect_paths.retain(|p| p.owner != mark);
            }
        }
        if let Reserved::Deploy { draw, paid, .. } = cmd {
            let p = &mut self.players[seat];
            if result.is_ok() {
                p.confirm(draw);
            } else {
                p.refund(paid);
                p.reset_projection();
                self.pending.retain(|later| {
                    if later.seat == seat {
                        if let Reserved::Deploy { draw, paid, .. } = later.command {
                            if !p.reapply(draw) {
                                p.refund(paid);
                                self.completed.push((
                                    seat,
                                    later.sequence,
                                    Err(MatchError::StaleHand),
                                ));
                                return false;
                            }
                        }
                    }
                    true
                });
            }
        }
        result
    }
    pub(super) fn settle_due(&mut self, changes: &mut Vec<crate::vitals::Change>) {
        let mut i = 0;
        while i < self.pending.len() {
            if self.pending[i].due > self.tick() {
                i += 1;
                continue;
            }
            let entry = self.pending.remove(i);
            let at = self.completed.len();
            let result = self.settle(entry.seat, entry.sequence, entry.command, changes);
            if result.is_ok()
                && matches!(
                    entry.command,
                    Reserved::Deploy {
                        play: Deployment { mirror: true, .. },
                        ..
                    } | Reserved::LabMirror(_)
                )
            {
                continue;
            }
            self.completed
                .insert(at, (entry.seat, entry.sequence, result));
        }
    }
    pub(super) fn cancel_remaining(&mut self) {
        for entry in self.pending.drain(..) {
            let p = &mut self.players[entry.seat];
            match entry.command {
                Reserved::Deploy { paid, .. } => {
                    p.refund(paid);
                    p.reset_projection();
                }
                Reserved::Skill { cost, .. } => p.refund(cost),
                Reserved::MirrorRelease { paid, mark, .. } => {
                    p.refund(paid);
                    self.battle.effect_paths.retain(|path| path.owner != mark);
                }
                Reserved::LabMirror(_) => {}
            }
            self.completed
                .push((entry.seat, entry.sequence, Err(MatchError::Finished)));
        }
    }
    fn execute(
        &mut self,
        seat: usize,
        command: Reserved,
        changes: &mut Vec<crate::vitals::Change>,
    ) -> Result<(), MatchError> {
        match command {
            Reserved::LabMirror(_) => unreachable!("handled at admission"),
            Reserved::Deploy {
                draw: player::Rotation { index, .. },
                play,
                paid,
            }
            | Reserved::MirrorRelease {
                play, index, paid, ..
            } => {
                let card = play.card;
                let (center, ids, spell) = self.release_card(play, seat, changes)?;
                if let Reserved::MirrorRelease { mark, .. } = command {
                    // A second building may arrive after the mirror forms. Keep
                    // the same cast identity and detonate at the actual site.
                    if let Some(path) = self
                        .battle
                        .effect_paths
                        .iter_mut()
                        .find(|p| p.owner == mark && p.kind == "mirror")
                    {
                        path.path[0] = center;
                        path.end = path.impact + MIRROR_TAIL;
                    }
                }
                if self.laboratory {
                    if !ids.is_empty() {
                        self.lab_groups.push(ids);
                    }
                    return Ok(());
                }
                self.battle.classic.stats.play(
                    seat,
                    index,
                    paid,
                    play.enhanced,
                    ids.iter().copied().chain(spell),
                );
                for id in &ids {
                    self.battle.owners.insert(*id, seat);
                }
                if index < 2 {
                    let player = &mut self.players[seat];
                    player.active_cards[index] = Some(card);
                    player.active[index] =
                        ids.first()
                            .filter(|_| card.skill_uses > 0)
                            .map(|&caster| Active {
                                caster,
                                uses: card.skill_uses,
                            });
                    player.groups[index] = if matches!(card.play, Play::Unit(_)) {
                        vec![]
                    } else {
                        ids
                    };
                }
                Ok(())
            }
            Reserved::Skill {
                team,
                n,
                caster,
                aim,
                cost,
            } => {
                let p = &mut self.players[seat];
                let Some(source) = self.battle.actors.get(&caster) else {
                    return Err(MatchError::NoAbility);
                };
                let Some(active) = p.active[n].filter(|a| a.caster == caster) else {
                    // A later deployment replaced this slot while its old owner is still alive.
                    p.refund(cost);
                    return Err(MatchError::NoAbility);
                };
                let carried = p.active_cards[n].unwrap_or(p.deck[n]);
                let free = source.card_state.status.free_execute;
                let cooldown = source.next_skill;
                let growth = carried.active_spec()["kind"] == "permanent_growth";
                if growth {
                    let a = self.battle.actors.get_mut(&caster).unwrap();
                    a.card_state.cast.growth_payment = Some(Box::new(growth::GrowthPayment {
                        caster,
                        seat,
                        slot: n,
                        cost,
                        previous_ready: cooldown,
                    }));
                }
                if let Err(error) = roster::cast_group(
                    &mut self.battle,
                    team,
                    active.caster,
                    aim,
                    &p.groups[n],
                    changes,
                ) {
                    if growth {
                        self.battle
                            .actors
                            .get_mut(&caster)
                            .unwrap()
                            .card_state
                            .cast
                            .growth_payment = None;
                    }
                    p.refund(cost);
                    return Err(error.into());
                }
                if free {
                    let a = self.battle.actors.get_mut(&active.caster).unwrap();
                    a.next_skill = cooldown;
                    a.card_state.status.free_execute = false;
                }

                p.active[n] = Some(Active {
                    uses: if free {
                        active.uses
                    } else if carried.active_spec()["unlimited_uses"] == true {
                        u8::MAX
                    } else {
                        active.uses - 1
                    },
                    ..active
                });
                self.battle.classic.stats.skill(seat, n, cost);
                Ok(())
            }
        }
    }
    fn spell(
        &mut self,
        team: Team,
        pos: Point,
        spell: Spell,
        changes: &mut Vec<crate::vitals::Change>,
    ) {
        let radius = match spell {
            Spell::Freeze { radius, .. } | Spell::HealTroops { radius, .. } => radius,
        };
        let source = self.map.sides[team.index()].nexus;
        let ids: Vec<_> = self
            .battle
            .actors
            .values()
            .filter(|a| {
                crate::targeting::Body::from(*a).allows(team, source)
                    && (a.pos - pos).length() <= radius + a.def.radius
            })
            .map(|a| (a.id, a.team, a.def.role))
            .collect();
        for (id, side, role) in ids {
            match spell {
                Spell::Freeze { ticks, .. } if team != side => {
                    if self.battle.consume_effect_shield(id, changes) {
                        continue;
                    }
                    let _ =
                        self.battle
                            .apply_control(id, Control::Freeze, 0, ticks, self.battle.tick);
                }
                Spell::HealTroops { amount, .. } if team == side && role == Role::Troop => {
                    changes.push(crate::vitals::Change::new(0, id, amount))
                }
                _ => {}
            }
        }
    }
}
