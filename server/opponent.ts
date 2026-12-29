import type { Event, Order, Side } from "../shared/board.js";
import { deployKing } from "../shared/game.js";
import type { Battle } from "../shared/game.js";

// Both practice and Arena ask for an order before resolving either King's choice.
// Use the supplied random source for every choice so a war can be reproduced.
export interface Opponent {
  name: string;
  deploy(battle: Battle, side: Side, random: () => number): void;
  // A separate policy can take over when the front has shifted.
  reinforce?(battle: Battle, side: Side, random: () => number): void;
  // Public playback up to the current position, oldest first. Rewind and
  // redeployment also rewind or reset this history.
  order(battle: Readonly<Battle>, side: Side, random: () => number, history?: readonly Event[][]): Order;
}

// Each camp plans against the same fixed survivors. The other camp's purchases,
// reserve and remaining budget stay private even when it has already deployed.
export function deployOpponent(battle: Battle, side: Side, opponent: Opponent, random: () => number) {
  const draft: Battle = structuredClone({
    ...battle,
    units: battle.units.filter(u => u.source === "survivor"),
    reserve: battle.reserve.filter(u => u.side === side),
    coins: { gold: 0, red: 0, [side]: battle.coins[side] },
  });
  if (draft.round > 1 && opponent.reinforce) opponent.reinforce(draft, side, random);
  else opponent.deploy(draft, side, random);
  deployKing(draft, side);
  battle.units.push(...draft.units.filter(u => u.side === side && u.source !== "survivor"));
  battle.reserve = [...battle.reserve.filter(u => u.side !== side), ...draft.reserve];
  battle.coins[side] = draft.coins[side];
}
