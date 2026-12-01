//! Control policies are attached to an action stage or an individual trigger.
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum Cause {
    Freeze = 1,
    Stasis = 2,
    Stun = 4,
    Knockback = 8,
    OtherMotion = 16,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Blockers(u8);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SkillPhase {
    Cast,
    Traversal,
    Channel,
}

impl Blockers {
    pub const POSE: Self = Self(Cause::Freeze as u8 | Cause::Stasis as u8);
    pub const PRODUCTION: Self = Self(Self::POSE.0 | Cause::Stun as u8);
    pub const HARD: Self = Self(Self::PRODUCTION.0 | Cause::Knockback as u8);
    pub const MOVEMENT_AND_HARD: Self = Self(Self::HARD.0 | Cause::OtherMotion as u8);

    pub fn insert(&mut self, cause: Cause) {
        self.0 |= cause as u8;
    }
    pub fn contains(self, cause: Cause) -> bool {
        self.0 & cause as u8 != 0
    }
    pub fn intersects(self, active: Self) -> bool {
        self.0 & active.0 != 0
    }
    pub fn parse(list: &Value, protection: bool) -> Result<Self, String> {
        let mut mask = Self::default();
        for name in list.as_array().ok_or("expected a list of control names")? {
            let cause = match name.as_str() {
                Some("stun") => Cause::Stun,
                Some("knockback") => Cause::Knockback,
                Some("freeze") if !protection => Cause::Freeze,
                Some("stasis") if !protection => Cause::Stasis,
                Some("other_motion") if !protection => Cause::OtherMotion,
                _ => return Err(format!("invalid cause {name}")),
            };
            if mask.contains(cause) {
                return Err(format!("duplicate cause {name}"));
            }
            mask.insert(cause);
        }
        Ok(mask)
    }
    pub fn cast_interrupts(skill: &Value, phase: SkillPhase) -> Result<Self, String> {
        let list = match phase {
            SkillPhase::Cast => None,
            SkillPhase::Traversal => skill.get("traversal_uninterruptible_by"),
            SkillPhase::Channel => skill.get("channel_uninterruptible_by"),
        }
        .or_else(|| skill.get("uninterruptible_by"));
        if let Some(list) = list {
            return Self::parse(list, true).map(|protected| Self(Self::HARD.0 & !protected.0));
        }
        Ok(if phase != SkillPhase::Cast || skill["kind"] == "dash" {
            Self::HARD
        } else {
            Self::POSE
        })
    }
}

/// An action's owner determines which work can be withdrawn on control contact.
#[derive(Clone, Copy, Debug)]
pub(crate) enum ActionStage {
    BasicAttack,
    Preparation,
    Channel(Blockers),
    Skill(Blockers),
    Committed,
}
impl ActionStage {
    pub fn interrupts(self, cause: Cause) -> bool {
        self.blockers().contains(cause)
    }
    pub fn blockers(self) -> Blockers {
        match self {
            Self::BasicAttack | Self::Preparation => Blockers::HARD,
            Self::Channel(mask) | Self::Skill(mask) => mask,
            Self::Committed => Blockers::default(),
        }
    }
}

/// One outstanding execution. Repeated requests keep the first deadline. Only a
/// successful execution clears it or schedules the next period from that tick.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct DeferredTrigger {
    pub due: Option<u64>,
    pub blocked_by: Blockers,
}
impl DeferredTrigger {
    pub fn new(rule: Option<&Value>, name: &str, default: Blockers) -> Self {
        let blocked_by = rule
            .and_then(|s| s.get("defer_during")?.get(name))
            .map(|v| Blockers::parse(v, false).expect("validated trigger policy"))
            .unwrap_or(default);
        Self {
            due: None,
            blocked_by,
        }
    }
    pub fn request(&mut self, due: u64) {
        self.due.get_or_insert(due);
    }
    pub fn ready(self, tick: u64, active: Blockers) -> bool {
        self.due.is_some_and(|due| due <= tick) && !self.blocked_by.intersects(active)
    }
    pub fn complete(&mut self, next: Option<u64>) {
        self.due = next;
    }
}
