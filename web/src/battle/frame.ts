// Seat-scoped snapshot types shared by simulation playback, input and rendering.
import type { Result } from "../platform/api";
import type { SummonFlight } from "./summon-flight";
import type { BattleEvent, BattleSound, EventWindow, Point } from "./presentation";
export interface Unit {
  // Client only. Detached particles need the pose before interpolation.
  stepOrigin?: Pick<Unit, "x" | "y" | "facing"> & Partial<Pick<Unit, "attack">>;
  // Interpolation only. A wake can extend between two confirmed walking steps.
  slowSegment?: readonly [Unit, Unit];
  dormant?: boolean;
  readyTick?: number;
  deployStart?: number;
  alternateForm?: boolean;
  visual?: {
    towerStage?: 0 | 1 | 2;
    stance?: [segment: number, stanceStart: number];
    swingPlayback?: {
      start: number;
      release: number;
      segment: number;
      windup: number;
      tick: number;
      elapsed: number;
      rate: number;
    };
    action?: [string, number, number];
    firstReady?: boolean;
    rewindReady?: boolean;
    rewindPosition?:Point;
    regenerationStart?: number;
    regenerationUntil?: number;
    lifestealStart?: number;
    skillBuffStart?: number;
    skillBuffEnd?: number;
    stealthStart?: number;
    stealthPose?: [origin: Point, facing: Point];
    stealthEnd?: number;
    empoweredStart?: number;
    empoweredEnd?: number;
    voidEmpowerStart?: number;
    revivalUntil?: number;
    voidBirthOrigin?: Point;
    voidGateOrigin?: Point;
    sandWardUntil?: number;
    fieldUntil?: number;
    hyperChargeUntil?: number;
    slowFieldRadius?: number;
    empowered?: boolean;
    buff?: boolean;
    auraStart?: number;
    healPulseStart?: number;
    sanctuary?: [Point, number, number];
    sunlightUntil?: number;
    tidalHaste?: [number, number];
    burningAura?: boolean;
    poolShield?: boolean;
    poolShieldStart?: number;
    lightningShieldStart?: number;
    solarAegis?: [number, number];
    goldenAegisStart?: number;
    explosiveShield?: boolean;
    deploymentShield?: boolean;
    drainTargets?: number[];
    blind?: boolean;
    poseStop?: number;
    controlStarts?: Record<string, number>;
    stasisExit?: number;
    moveSlow?: boolean;
    walked?: boolean;
    attackSlow?: boolean;
    immune?: boolean;
    charge?: boolean;
    terrain?: boolean;
    full?: boolean;
    fullSince?: number;
    reload?: boolean;
    reloadWindow?: [start: number, end: number];
    slash?: [offset: number, rate: number, landing: number];
    strong?: boolean;
    castAction?: string;
    parallelCast?: boolean;
    formStart?: number;
    formContact?: [start: number, segment: number, structure: boolean];
    weaponSwapStart?: number;
    weaponStanceStart?: number;
    formTicks?: number;
    formHaste?: [number, number];
    kayleEnrage?: [start: number, end: number];
    structureHaste?: [number, number];
    worldEnder?: [number, number];
    deathbringerReady?: boolean;
    swordDrawnUntil?: number;
    swordFold?: ["moving" | "standing" | "passiveStanding", number];
    swordLanding?: number;
    swordSwing?: number;
    activeForm?: boolean;
    swordDraw?: ["ordinary" | "passive", number, number];
  };
  attack: {
    start: number;
    release: number;
    end: number;
    cycle: number;
    segment?: number;
    role?: string;
    recovery?: { tick: number; progress: number; span: number };
    phaseTick?: number;
    progress?: number;
    released: boolean;
    empowered?: boolean;
    close?: boolean;
    structureTarget?: boolean;
    hyperCharge?: boolean;
    first?: boolean;
  } | null;
  castStart: number;
  impactTick: number;
  movementRate: number;
  rateSince?: number;
  bodyAction?: ["hit" | "summon", number, number];
  facing: Point;
  target: number | null;
  activity: string;
  actionSerial: number;
  since: number;
  controls: string[];
  frozenPose?: Pick<Unit, "controls" | "inFlight" | "knockedBack" | "kind" | "activity" | "since" | "attack" | "skill" | "facing" | "castStart" | "impactTick" | "castEnd" | "visual" | "alternateForm" | "movementRate"> & {tick: number};
  castEnd: number;
  equippedSkill?: string | null;
  skill: string | null;
  id: number;
  kind: string;
  audioKind?: string;
  name?: string;
  structure?: boolean;
  footprint?: number;
  air?: boolean;
  inFlight?: boolean;
  knockedBack?: boolean;
  shield?: number;
  bar?: {
    shieldCapacity: number;
    bleedStacks: number;
    untargetable: boolean;
    wounds: boolean;
    forged: boolean;
    ruinFoundation?: boolean;
    resource: [number, number] | null;
    rounds: number | null;
    recoveryTicks: number;
  } | null;
  hidden?: boolean;
  team: number;
  x: number;
  y: number;
  radius: number;
  hp: number;
  maxHp: number;
  frozen: boolean;
}
export interface EffectPath {
  sourceKind?: string;
  burrowHit?: boolean;
  owner: number;
  team: "Blue" | "Red";
  kind: "mirror" | "pantheon" | "reksai" | "sacrifice" | "hook" | "forge" | "malphite" | "powder_keg" |
    "sun_disc" | "minion_birth" | "inhibitor_reinforcements" | "gold_ward" | "inhibitor" | "nexus" | "princess_tower" | "tower_break_1" | "tower_break_2" | "apex_turret" | "apex_blast" | "apex_beam_tail" | "scatter" | "voidmite";
  pose?: { facing: Point; radius: number; cast_end: number };
  target?: number | null;
  path: Point[];
  start: number;
  impact: number;
  end: number;
}
export interface Frame {
  effectPaths?: EffectPath[];
  scatterReleases?: {
    owner: number; team: number; tick: number; origin: Point; facing: Point; radius: number; hit?: number;
    rays: [projectile: number, contact: number | null][];
  }[];
  tick: number;
  started: boolean;
  remaining: number;
  overtime: boolean;
  units: Unit[];
  protocol: typeof import("./presentation").BATTLE_PROTOCOL;
  summons?: SummonFlight[];
  map: {
    surveyed?: boolean;
    id: string;
    width: number;
    height: number;
    tile: number;
    terrain: string | null;
    projection: number;
    backMargin: number;
    backdropWidth: number;
    obstacles: number[][];
    landObstacles?: number[][];
    tileOrigin?: number[];
  };
  ruinedTowers?: { id: number; team: number; x: number; y: number }[];
  deployment: { x: number; y: number; width: number; height: number }[][];
  presentation: EventWindow;
  baseline?: number;
  cues?: BattleEvent[];
  shots: {
    born: number;
    releaseFacing?: Point;
    releaseReadyTick?: number;
    flightPrefix?: [projectile: number, born: number][];
    // Public sample at the start of an interpolated flight interval.
    stepOrigin?: [tick: number, position: Point, target: Point];
    held?: boolean;
    contact?: { from: Point; tick: number; fraction: number; offset?: Point };
    releaseRadius?: number;
    segment?: number;
    buff?: boolean;
    baron?: boolean;
    sourceKind: string;
    bounce?: number;
    groundArc?: { first: Point; step: number; impact: number; hopDistance: number; hopTicks: number };
    cycle?: number;
    form?: boolean;
    volley?: boolean;
    empowered?: boolean;
    group?: number | null;
    direction?: Point | null;
    action?: string;
    id: number;
    owner: number;
    target: number;
    team: number;
    position: Point;
    origin: Point;
  }[];
  waves?: {
    caster: number;
    team: string;
    start: number;
    origin: Point;
    direction: Point;
    travel: number;
    length: number;
    width: number;
  }[];
  areas: {
    team?: "Blue" | "Red";
    caster?: number;
    effect?: string;
    born?: number;
    source_kind?: string;
    phase?: string;
    enhanced?: boolean;
    next_tick?: number;
    audio?: [
      { kind: string; form: boolean; team: "Blue" | "Red" },
      string,
      number,
    ];
    id: number;
    position: Point;
    direction: Point;
    shape: Record<
      string,
      {
        radius?: number;
        outer?: number;
        length?: number;
        half_width?: number;
        inner?: number;
        half_angle?: number;
      }
    >;
  }[];
  soundLayers?: (BattleSound & { loop: boolean })[];
  spells: {
    team: number;
    origin: Point;
    born: number;
    id: number;
    key: string;
    position: Point;
    impact: number;
    end: number;
    radius?: number;
    skillRadius?: number;
    innerRadius?: number;
    pulls?: [target: number, start: number][];
    enhanced?: boolean;
    range?: number;
    waveWidth?: number;
    speed?: number;
  }[];
  spellTails?: Frame["spells"];
  skillUses?: [tick: number, team: number, skill: string][];
  impactTails?: BattleEvent[];
  pending: [number, number, number | null][];
  hand: string[];
  handForms?: (string | null)[];
  kaynGrowth?: { ranged: number; melee: number; unlocked: [form: string, tick: number] | null };
  lastCard: string | null;
  activeCards: (string | null)[];
  costs: number[];
  spellOptions?: ({ slot: number; skill: string; cost: number } | null)[];
  next: string;
  nextCost?: number;
  nextForm?: string | null;
  active: ({ caster: number; uses: number } | null)[];
  activeWait: number[];
  buttons?: ({
    locked: boolean;
    cooldownLeft: number;
    cooldownTotal: number;
    freeRecast: boolean;
  } | null)[];
  activeCost: number[];
  skillResource?: ([number, number, boolean] | null)[];
  version: number;
  gold: number;
  ack: number;
  result: Result | null;
}

export type PoseInput = Pick<Unit, "activity" | "since" | "movementRate" | "controls" |
  "rateSince" | "bodyAction" | "castStart" | "castEnd" | "impactTick" | "visual"> &
  Partial<Pick<Unit, "readyTick" | "alternateForm" | "hidden" | "dormant" | "inFlight" | "knockedBack" | "target" | "attack" | "skill">> &
  { frozenAt?: number };
type LastBody = Pick<Unit, "kind" | "team" | "alternateForm" | "x" | "y" | "facing" |
  "radius" | "deployStart" | "readyTick">;
type SocketSample = [tick: number, position: Point, facing: Point, radius: number, hit: number | null];
export interface MotionTrack {
  keys: [number, PoseInput][];
  scrape?: SocketSample[];
  idleTrail?: SocketSample[];
  turn?: [tick: number, facing: Point];
  streaks?: { start: number; from: number; points: [tick: number, origin: Point, facing: Point][] };
  drainSource?: SocketSample[];
  awaken?: SocketSample;
  drain?: [tick: number, position: Point][];
  death?: [number, LastBody];
  hit?: number;
}
export type MotionHistory = Record<number, MotionTrack>;
