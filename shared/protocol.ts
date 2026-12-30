import type { Cell, Deployment, Event, Follower, Mobilization, Order, Piece, Result, Side } from "./board.js";

import type { WarSettings } from "./settings.js";

export const SHIFT_MS = 500;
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
export type View = {
  id: string;
  playerSide: Side;
  difficulty: Difficulty;
  version: number;
  battle: {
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
    result?: Result;
  };
  deploying: boolean;
  placementRemaining: number | null;
  canRewind: boolean;
  remaining: number | null;
  awaitingPlayback: boolean;
  queued: Order | null;
};
