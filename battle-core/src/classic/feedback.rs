//! Project successful combat contacts to classic model, particle and sound
//! inputs. These choices never grant targets, apply damage or drive the clock.
use crate::{
    model::{EffectPath, ReleasedPose},
    ActionOrigin, Actor, AttackContext, Battle, Control, Id, Point, Projectile, Team, Trajectory,
};

impl Actor {
    pub(crate) fn birth_path(&self, tick: u64) -> Option<EffectPath> {
        matches!(
            self.def.key,
            "melee_minion" | "ranged_minion" | "siege_minion" | "super_minion"
        )
        .then(|| EffectPath {
            source_kind: Some(self.def.key),
            owner: self.id,
            team: self.team,
            kind: "minion_birth",
            target: None,
            path: vec![self.pos],
            start: tick,
            impact: tick,
            end: tick + 24,
            pose: None,
        })
    }

    pub(crate) fn death_path(&self, tick: u64) -> Option<EffectPath> {
        // These death animations or map particles outlast the combat actor.
        // Record the final facing and origin so seeking into their tails works.
        let death_window = match self.def.key {
            "voidmite" => Some((27, 50)),
            // Last ember at 55/60 s. The omitted smoke column used to last 2.75 s.
            "apex_turret" => Some((16, 19)),
            "gold_ward" => Some((16, 16)),
            "powder_keg" => Some((16, 40)),
            // Death and debris share a 2.5x clock. Keep the debris path after the rig exits.
            "sun_disc" => Some((16, 24)),
            "inhibitor" => Some((20, 114)),
            "princess_tower" => Some((16, 227)),
            "nexus" => Some((160, 1100)),
            _ => None,
        };
        let (clip, tail) = death_window?;
        Some(EffectPath {
            source_kind: None,
            owner: self.id,
            team: self.team,
            kind: self.def.key,
            target: None,
            path: vec![self.pos],
            start: tick,
            impact: tick,
            end: tick + tail,
            pose: Some(ReleasedPose {
                facing: self.facing,
                radius: self.def.radius,
                cast_end: tick + clip,
            }),
        })
    }

    pub(crate) fn tower_stage(&self, hp: i32) -> Option<u8> {
        if self.def.key != "princess_tower" {
            return None;
        }
        let health = i64::from(hp) * 3;
        let max = i64::from(self.def.hp);
        Some(u8::from(health <= 2 * max) + u8::from(health <= max))
    }

    pub(crate) fn tower_break(&self, before: i32, tick: u64) -> Option<EffectPath> {
        let stage = self.tower_stage(self.hp)?;
        // A single blow can cross both thresholds. Use only the reached
        // stage. Lethal damage is presented by the separate destruction path.
        if self.hp <= 0 || stage <= self.tower_stage(before)? {
            return None;
        }
        let end = tick + 200;
        Some(EffectPath {
            source_kind: None,
            owner: self.id,
            team: self.team,
            kind: if stage == 1 {
                "tower_break_1"
            } else {
                "tower_break_2"
            },
            target: None,
            path: vec![self.pos],
            start: tick,
            impact: tick,
            end,
            pose: Some(ReleasedPose {
                facing: self.facing,
                radius: self.def.radius,
                cast_end: end,
            }),
        })
    }
}

impl Battle {
    pub(crate) fn contact_direction(
        &self,
        source: Id,
        contact: Option<AttackContext>,
        position: Point,
    ) -> Option<Point> {
        // AatroxPassiveAttack uses cast type 0 and hit orientation 2.
        // With no explicit direction, use the two object positions.
        contact
            .filter(|hit| hit.passive)
            .and_then(|_| self.actors.get(&source))
            .filter(|a| a.base_kind() == "aatrox")
            .and_then(|a| (position - a.pos).unit())
    }

    pub(crate) fn impact_phase(
        &mut self,
        origin: ActionOrigin,
        phase: &'static str,
        position: Point,
        target: Id,
    ) {
        self.action_phase(origin, phase, position, Some(target));
        if origin.kind == "medium_lightning"
            && self
                .actors
                .get(&target)
                .is_some_and(|a| a.hp > 0 && a.def.lightning_disables() && a.has(Control::Stun))
        {
            self.action_phase(origin, "spell:tower_disable", position, Some(target));
        }
    }

    pub(crate) fn grouped_impact(
        &mut self,
        origin: ActionOrigin,
        phase: &'static str,
        center: bool,
    ) {
        let Some(pos) = self.actors.get(&origin.owner).map(|a| a.pos) else {
            return;
        };
        let phased = match (phase, center) {
            ("@hit_first", true) => "@hit_first_center",
            ("@hit_middle", true) => "@hit_middle_center",
            ("@hit_last", true) => "@hit_last_center",
            _ => phase,
        };
        self.action_phase(origin, phased, pos, None);
        if center {
            self.action_phase(origin, "@hit_center", pos, None);
        }
    }
}

impl Projectile {
    pub(crate) fn sound_origin(&self) -> ActionOrigin {
        ActionOrigin {
            owner: self.id,
            kind: self.source_kind,
            form: self.attack_context.form,
            team: self.team,
            action: self.cast_action,
            spell: false,
        }
    }

    pub(crate) fn bounce_cues(
        &self,
        index: u8,
        total: u8,
        out: &mut Vec<(ActionOrigin, &'static str, Point)>,
    ) {
        let source = self.sound_origin();
        let phase = if total > 1 {
            "bomb:impact"
        } else {
            "bomb:basic_impact"
        };
        out.push((source, phase, self.position));
        if index + 1 < total {
            let phase = if index == 0 {
                "bomb:second_launch"
            } else {
                "bomb:third_launch"
            };
            out.push((source, phase, self.position));
        }
    }

    pub(crate) fn impact_direction(
        &self,
        start: Point,
        position: Point,
        receiver_facing: Point,
    ) -> Option<Point> {
        match self.source_kind {
            "siege_minion" if self.attack_context.baron => {
                Some((position - start).unit().unwrap_or(self.release_facing))
            }
            "princess_tower" | "sun_disc" => Some(receiver_facing),
            "ranged_minion" if self.attack_context.baron => Some(receiver_facing),
            _ => None,
        }
    }

    /// Retain the unbound particles along the beam's original birth path.
    pub(crate) fn flight_tail(&self, tick: u64) -> Option<EffectPath> {
        let Trajectory::Line {
            flat_front: true,
            direction,
            ..
        } = self.trajectory
        else {
            return None;
        };
        (self.source_kind == "apex_turret").then(|| EffectPath {
            owner: self.id,
            team: self.team,
            kind: "apex_beam_tail",
            source_kind: None,
            target: None,
            path: vec![self.origin, self.position],
            start: self.born,
            impact: tick,
            end: tick + crate::TICKS_PER_SECOND,
            pose: Some(ReleasedPose {
                radius: self.release_radius,
                facing: direction,
                cast_end: tick,
            }),
        })
    }
}

impl Battle {
    pub(crate) fn projectile_blast(
        &mut self,
        kind: &'static str,
        projectile: Id,
        team: Team,
        center: Point,
    ) {
        if kind == "apex_turret" {
            self.effect_paths.push(EffectPath {
                owner: projectile,
                team,
                kind: "apex_blast",
                source_kind: None,
                target: None,
                path: vec![center],
                start: self.tick,
                impact: self.tick,
                end: self.tick + 10,
                pose: None,
            });
        }
    }
}
