import { navigate } from "./navigation";
export interface Skill {
  cost?: number;
  image?: string;
  id: string;
  name: string;
  description: string;
}
export interface Card {
  id: string;
  name: string;
  type: string;
  cost: number;
  costLabel?: string;
  homeDeployment?: boolean;
  skillCost?: number;
  image: string;
  description: string;
  skills: Skill[];
}
export interface CatalogMap {
  id: string;
  name: string;
  image: string;
  width: number;
  height: number;
  tile: number;
  terrain?: string | null;
  terrainRed?: string | null;
  desktopRecommended?: boolean;
  tileOrigin?: number[];
  obstacles: number[][];
  landObstacles?: number[][];
  home: number[][];
  pockets: number[][][];
  redHome?: number[][];
  redPockets?: number[][][];
}
export interface Catalog {
  workbench?: boolean;
  startup?: { assetVersion: string; models: string[] };
  cards: Card[];
  version: string;
  defaultDeck: string[];
  modes: { id: string; name: string; mapIds: string[] }[];
  maps: CatalogMap[];
}
export interface Deck {
  cards: string[];
  skills: Record<string, string>;
}
interface Preset {
  battleDeck: Deck | null;
  id: string;
  name: string;
  revision: number;
  deck: Deck;
}
export interface Slot {
  name: string;
  deck: Deck;
}
interface Profile {
  avatar: string;
  bio: string;
}
export type SlotKey = "slot0" | "slot1" | "slot2" | "slot3";
export type PlayerFields = Partial<Record<SlotKey, Slot>> & {
  active?: number;
  profile?: Profile;
  preferences?: import("./preferences").Preferences;
};
export interface Session {
  accountsEnabled: boolean;
  role: "admin" | "beta" | null;
  fields: PlayerFields | null;
  name: string;
  roomId: string | null;
  presets: Preset[];
}
export interface Room {
  id: string;
  code: string;
  kind: "ai" | "friend";
  mode: string;
  map: string;
  round: number;
  revision: number;
  settingsVersion: number;
  status: string;
  matchId: string | null;
  capacity: number;
  seats: {
    slot: number;
    name: string;
    ready: boolean;
    online: boolean;
    ai: boolean;
  }[];
  me: number;
  deck: Deck;
  deckVersion: number;
}
export interface CardStats {
  key: string;
  plays: number;
  skills: number;
  enhanced: number;
  gold: number;
  damage: number;
  siege: number;
  taken: number;
  healing: number;
}
export interface BattleStats {
  teams: {
    damage: number;
    siege: number;
    towers: number;
    nexusHp: number;
    nexusMaxHp: number;
  }[];
  seats: { cards: CardStats[] }[];
}
export interface Result {
  winner: number | null;
  reason: "Nexus" | "Towers" | "Draw";
  tick: number;
  stats?: BattleStats;
}
export interface Match {
  assetVersion?: string;
  modelResources?: string[];
  activeSkills?: Record<string, string>;
  result: Result | null;
  playable: boolean;
  id: string;
  roomId: string;
  mode: string;
  map: string;
  round: number;
  /** World team index for camera and ownership. Either team sees itself as blue. */
  me: number;
  seat: number;
  seatNames?: string[];
  teammate?: string | null;
  opponent: string;
  deck: Deck;
  status: string;
}
export async function api<T>(
  path: string,
  body?: unknown,
  method?: string,
): Promise<T> {
  const res = await fetch("/api/" + path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "访问失败，请重试");
  return data as T;
}
export function updateRoom(r: Room, action: string, extra: object = {}) {
  return api<Room>("rooms/" + r.id, {
    action,
    round: r.round,
    settingsVersion: r.settingsVersion,
    deckVersion: r.deckVersion,
    ...extra,
  });
}
export const href = (path = "") => "/play/" + path;
export function go(path = "") {
  navigate(href(path));
}
export function openSocket(path: string) {
  const url = new URL("/api/" + path, location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(url);
}
