import type { Order, Side } from "../shared/board.js";
import { deployKing } from "../shared/game.js";
import type { Battle } from "../shared/game.js";

// Both practice and Arena ask for an order before resolving either King's choice.
// Use the supplied random source for every choice so a war can be reproduced.
export interface Opponent {
  name: string;
  deploy(battle: Battle, side: Side, random: () => number): void;
  order(battle: Readonly<Battle>, side: Side, random: () => number): Order;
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
  opponent.deploy(draft, side, random);
  deployKing(draft, side);
  battle.units.push(...draft.units.filter(u => u.side === side && u.source !== "survivor"));
  battle.reserve = [...battle.reserve.filter(u => u.side !== side), ...draft.reserve];
  battle.coins[side] = draft.coins[side];
}
