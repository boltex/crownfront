import type { Cell, Deployment, Event, Order, Piece, Result, Role, Side } from "./board.js";

export const WINDOW_MS = 5000;
export const ACTION_MS = 400;
export const SHIFT_MS = 500;
export type Pools = [number, number, number, number];
export type Placement = Cell & { id: string; role: Role };
export type Command =
  | { type: "deploy"; army: Placement[]; timed: boolean }
  | { type: "order"; order: Order }
  | { type: "ready" }
  | { type: "rewind" }
  | { type: "next" };

export type VisibleUnit = Piece & {
  source: Deployment;
  debug?: { hp: Pools; max: Pools };
};
export type View = {
  id: string;
  version: number;
  battle: {
    units: VisibleUnit[];
    reserve: VisibleUnit[];
    turn: number;
    round: number;
    front: number;
    first: Side;
    events: Event[];
    result?: Result;
  };
  deploying: boolean;
  canRewind: boolean;
  remaining: number | null;
  awaitingPlayback: boolean;
  queued: Order | null;
};
