//! Private hand, button state and public battlefield for one seat.
use super::*;

#[derive(Clone, Debug, PartialEq)]
pub struct ActiveButtonState {
    pub locked: bool,
    pub cooldown_left: u64,
    pub cooldown_total: u32,
    pub free_recast: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub struct MatchView {
    pub lane_front: Vec<Point>,
    pub building_front: Vec<Point>,
    pub tile_origin: Point,
    pub arena_width: f64,
    pub tile_size: f64,
    pub home_zones: Vec<Tiles>,
    pub field: Snapshot,
    pub own: HandView,
    /// Remaining deployment or cooldown ticks for this seat’s two casters.
    pub active_wait: [u64; 2],
    pub buttons: [Option<ActiveButtonState>; 2],
    pub skill_resource: [Option<(f64, f64, bool)>; 2],
    pub active_cost: [u8; 2],
    pub remaining_ticks: u64,
    pub overtime: bool,
    pub result: Option<Outcome>,
}

impl ClassicMatch {
    pub fn hand_forms(&self, team: Team) -> [Option<&'static str>; 4] {
        self.hand_forms_for(team.index())
    }
    pub fn hand_forms_for(&self, seat: usize) -> [Option<&'static str>; 4] {
        let player = &self.players[seat];
        std::array::from_fn(|slot| {
            let card = player.deck[player.lookup(slot as u8, player.version).ok()?];
            let mirror = matches!(card.play, Play::Mirror);
            let source = if mirror { player.last_card()? } else { card };
            Some(self.play_form(player, source, seat, mirror))
        })
    }

    pub fn view(&self, team: Team) -> MatchView {
        self.view_for(team.index())
    }
    pub fn view_for(&self, seat: usize) -> MatchView {
        let team = seat_team(seat);
        let player = &self.players[seat];
        let sources = player
            .active
            .map(|active| active.and_then(|a| self.battle.actors.get(&a.caster)));
        let mut own = player.view();
        for (carried, source) in own.active.iter_mut().zip(sources) {
            if let (Some(carried), Some(a)) = (carried, source) {
                if a.card_state.status.free_execute {
                    carried.uses = carried.uses.saturating_add(1);
                }
            }
        }
        let active_cost = [0, 1].map(|i| {
            let card = player.active_cards[i].unwrap_or(player.deck[i]);
            match sources[i] {
                Some(a) if a.card_state.status.free_execute => 0,
                Some(a) => card.caster_price(a),
                None => card.price(0),
            }
        });
        let skill_resource = sources.map(|source| {
            let a = source?;
            let max = a.def.rules?["skill_resource_max"].as_f64()?;
            let spec = a.def.skill.as_ref()?.effects.first()?;
            let needs_full =
                matches!(spec,crate::Effect::CardAbility(s) if s.spec["requires_full_resource"]==true);
            Some((a.card_state.meter.value, max, needs_full))
        });
        let buttons = sources.map(|source| {
            let a = source?;
            let skill = a.def.skill.as_ref()?;
            Some(ActiveButtonState {
                locked: crate::skills::activation_locked(a, skill, self.tick()),
                cooldown_left: if a.card_state.status.free_execute {
                    0
                } else {
                    a.next_skill.saturating_sub(self.tick())
                },
                cooldown_total: skill.cooldown,
                free_recast: a.card_state.status.free_execute,
            })
        });
        let active_wait = sources.map(|a| {
            a.map_or(0, |a| {
                let cooldown = if a.card_state.status.free_execute {
                    0
                } else {
                    a.next_skill
                };
                a.skill_ready_tick()
                    .max(cooldown)
                    .saturating_sub(self.tick())
            })
        });
        let side = &self.map.sides[team.index()];
        MatchView {
            lane_front: side.front.clone(),
            building_front: side.building_front.clone(),
            tile_origin: self.map.tile_origin,
            tile_size: self.map.tile_size,
            arena_width: self.map.arena.width,
            home_zones: side.home.clone(),
            field: if self.laboratory {
                self.battle.snapshot()
            } else {
                self.battle.snapshot_for(team)
            },
            own,
            active_cost,
            skill_resource,
            active_wait,
            buttons,
            remaining_ticks: (if self.overtime {
                self.mode.end
            } else {
                self.mode.regulation
            })
            .saturating_sub(self.tick()),
            overtime: self.overtime,
            result: self.result,
        }
    }
}
