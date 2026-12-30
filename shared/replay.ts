import type { Deployment, Event, Piece, Result, Side } from "./board.js";
import type { Difficulty, VisibleBattle } from "./protocol.js";
import type { WarSettings } from "./settings.js";

// Version the playback data independently of the rules that produced it.
export const REPLAY_VERSION = 1;
export const MAX_REPLAY_BYTES = 32 * 1024 * 1024;
export const MAX_REPLAY_FILE_BYTES = 8 * 1024 * 1024;
export type ReplayInfo = {
  mode: "practice" | "multiplayer";
  name: string;
  players: Record<Side, { name: string; difficulty?: Difficulty }>;
};

// A spectator checkpoint has no private unit state, placement ranks or
// commands. Settings live once in the header, events once on their turn.
type ReplayPiece = Piece & { source: Deployment };
export type ReplayBoard = Pick<VisibleBattle, "round" | "turn" | "front" | "first" | "inactiveTurns"
  | "mobilization" | "coins" | "fallen" | "pillars" | "boulders"> & {
  units: ReplayPiece[];
  reserve: ReplayPiece[];
};

export type ReplayTurn = {
  start: ReplayBoard;
  events: Event[];
  // Terrain and bodies can scroll back into sight from outside the old board.
  // The following turn starts after the next deployment, possibly much later.
  withdrawal?: { board: ReplayBoard; result: Result };
};

export type Replay = ReplayInfo & {
  formatVersion: typeof REPLAY_VERSION;
  gameVersion: string;
  id: string;
  startedAt: string;
  finishedAt: string;
  settings: WarSettings;
  turns: ReplayTurn[];
  // A forfeit can end a war before either army is revealed, even with no turns.
  end: {
    board: ReplayBoard;
    result: NonNullable<VisibleBattle["result"]> & { final: true };
    duringDeployment?: true;
  };
};
