import type { Cell, Deployment, Event, Follower, Order, Piece, Result, Side } from "./board.js";

export const DEPLOY_MS = 30000;
export const WINDOW_MS = 5000;
export const ACTION_MS = 400;
export const SHIFT_MS = 500;
export type Pools = [number, number, number, number];
export type Command =
  | { type: "buy"; role: Follower }
  | { type: "place"; id: string; to: Cell | null }
  | { type: "timer"; timed: boolean }
  | { type: "deploy" }
  | { type: "order"; order: Order }
  | { type: "ready" }
  | { type: "rewind" }
  | { type: "next" };

export type VisibleUnit = Piece & {
  source: Deployment;
  debug?: { hp: Pools; max: Pools; armour?: [number, number] };
};
export type View = {
  id: string;
  version: number;
  battle: {
    units: VisibleUnit[];
    reserve: VisibleUnit[];
    coins: { gold: number; red?: number };
    fallen: Cell[];
    pillars: Cell[];
    turn: number;
    round: number;
    front: number;
    first: Side;
    events: Event[];
    result?: Result;
  };
  deploying: boolean;
  placementRemaining: number | null;
  timed: boolean;
  canRewind: boolean;
  remaining: number | null;
  awaitingPlayback: boolean;
  queued: Order | null;
};
