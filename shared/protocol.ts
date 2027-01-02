import type { Cell, Deployment, Event, Follower, Mobilization, Order, Piece, Result, Side } from "./board.js";

import { DEFAULT_SETTINGS, type WarSettings } from "./settings.js";

export const SHIFT_MS = 500;
export function eventDuration(event: Event, replay: boolean, actionMs = DEFAULT_SETTINGS.actionMs) {
  if (event.kind === "shift") return SHIFT_MS;
  return actionMs * (replay ? 2 : 1) * (event.kind === "kingFall" || event.kind === "capture" ? 2 : 1);
}

// The practice seat and opponent are session choices, separate from the rules of the war.
export type Difficulty = "easy" | "hard" | "custom";
export type PracticeOptions = { settings: WarSettings; difficulty: Difficulty; playerSide: Side };
export type Pools = [number, number, number, number];
export type Command =
  | { type: "buy"; role: Follower }
  | { type: "place"; id: string; to: Cell | null }
  | { type: "deploy" }
  | { type: "order"; order: Order; confirm?: boolean }
  | { type: "advance" }
  | { type: "ready" }
  | { type: "rewind" }
  | { type: "next" };

export type VisibleUnit = Piece & {
  source: Deployment;
  // One-based rank among the player's deployed followers during placement.
  activation?: number;
  debug?: { hp: Pools; max: Pools; armour?: [number, number] };
};
export type VisibleBattle = {
  settings: WarSettings;
  mobilization: Mobilization;
  units: VisibleUnit[];
  reserve: VisibleUnit[];
  // Only the local purse is visible during deployment.
  coins: Partial<Record<Side, number>>;
  fallen: Cell[];
  pillars: Cell[];
  boulders: Cell[];
  turn: number;
  inactiveTurns: number;
  round: number;
  front: number;
  first: Side;
  events: Event[];
  result?: Result | { winner: Side; reason: "forfeit"; final: true };
};

export type View = {
  id: string;
  replayKey?: string;
  playerSide: Side;
  difficulty: Difficulty;
  version: number;
  battle: VisibleBattle;
  deploying: boolean;
  placementRemaining: number | null;
  canRewind: boolean;
  remaining: number | null;
  awaitingPlayback: boolean;
  queued: Order | null;
};

export type MatchPhase = "deployment" | "orders" | "playback" | "result" | "finished";
export type MatchCommand = Extract<Command, { type: "buy" | "place" | "deploy" | "order" }> & {
  phaseId: number;
  sequence: number;
};

export type PublicMatchView = {
  phase: MatchPhase;
  replayKey?: string;
  phaseId: number;
  // Absolute milliseconds on the match clock. Null means there is no timeout.
  deadline: number | null;
  battle: VisibleBattle;
  playbackFrom?: VisibleBattle;
};

export type PlayerMatchView = PublicMatchView & {
  playerSide: Side;
  sequence: number;
  locked: boolean;
  queued: Order | null;
};

export type RoomTicket = { code: string; token: string };
export type OwnSeat = { code: string; side: Side; online: boolean };
export type Rank = { rating: number; provisional: boolean };
export type RatingChanges = Record<Side, Rank & { before: number }>;
export type RoomInfo = {
  code: string;
  name: string;
  locked: boolean;
  host: Side;
  status: "waiting" | "playing" | "finished";
  settings: WarSettings;
  revision: number;
  war: number;
  spectators: number;
  ready: boolean;
  ranked?: Record<Side, Rank>;
  ratingChanges?: RatingChanges;
  seats: Partial<Record<Side, { name: string; online: boolean; rematch: boolean; expired: boolean }>>;
};
export type RoomRequest =
  | { type: "ranked" }
  | { type: "create"; playerSide: Side; settings: WarSettings; name: string; player: string; password: string }
  | { type: "join" | "watch"; code: string; player: string; password: string }
  | { type: "rejoin"; code: string }
  | ({ type: "resume" } & RoomTicket);
export type RoomMessage =
  | { type: "queued"; rank: Rank; settings: WarSettings }
  | { type: "cancelled" }
  | ({ type: "seat"; side: Side } & RoomTicket)
  | { type: "lobby"; rooms: RoomInfo[]; ownSeat?: OwnSeat }
  | { type: "room"; info: RoomInfo; side: Side | "spectator" }
  | { type: "state"; view: PlayerMatchView | PublicMatchView; now: number; error?: string }
  | { type: "error" | "closed" | "declined"; message: string };
