import { FOLLOWER_COST, king, recruitCount, RECRUITS, steps } from "../shared/board.js";
import type { Order, Side } from "../shared/board.js";
import { buy, deployKing, freeCells, place } from "../shared/game.js";
import type { Battle } from "../shared/game.js";
import { retreat } from "../shared/tactics.js";

// Run once when deployment opens. Keep survivors fixed and give returning
// pieces first claim on space, including the king's usual rear square.
export function deployAI(battle: Battle, side: Side, random = Math.random) {
  deployKing(battle, side);
  const free = freeCells(battle, side);
  const available = Math.floor(battle.coins[side] / FOLLOWER_COST);
  const purchases = available ? 1 + Math.floor(random() * available) : 0;
  let room = free.length - battle.reserve.filter(u => u.side === side).length;
  for (let i = 0; i < purchases && room > 0; i++) {
    const choices = RECRUITS.filter(role => recruitCount(role) <= room);
    if (!choices.length) break;
    const role = choices[Math.floor(random() * choices.length)]!;
    if (!buy(battle, side, role)) break;
    room -= recruitCount(role);
  }

  // Snapshot the reserve because place() removes each deployed piece.
  for (const unit of battle.reserve.filter(u => u.side === side)) {
    if (!free.length) break;
    const [cell] = free.splice(Math.floor(random() * free.length), 1);
    place(battle, side, unit.id, cell!);
  }
}

// Commit before either king acts. A second hit this turn affects the next order.
export function aiOrder(battle: Battle, side: Side): Order {
  const k = king(battle.units, side)!;
  const adjacentEnemies = battle.units.filter(u => u.side !== side && steps(k, u) === 1);
  if (k.hitsTaken >= 2 || adjacentEnemies.length >= 2) {
    const step = retreat(k, battle);
    if (step.kind === "withdraw") return "withdraw";
    if (step.kind === "move") return step.to;
  }
  return { x: k.x, y: k.y };
}
