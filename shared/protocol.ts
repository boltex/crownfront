import type { Battle, Cell, Order, Role } from "./game.js";

export const WINDOW_MS = 5000;
export type Placement = Cell & { role: Role };
export type Command =
  | { type: "deploy"; army: Placement[]; timed: boolean }
  | { type: "order"; order: Order }
  | { type: "rewind" }
  | { type: "next" };

export type View = {
  id: string;
  version: number;
  battle: Battle;
  deploying: boolean;
  canRewind: boolean;
  remaining: number | null;
  queued: Order | null;
};
