import { FOLLOWER_COST, king, other, recruitCount, RECRUITS, steps } from "../shared/board.js";
import type { Order, Side } from "../shared/board.js";
import { buy, deployKing, freeCells, place } from "../shared/game.js";
import type { Battle, Unit } from "../shared/game.js";
import { canFight } from "../shared/rules.js";
import { nearest, retreat } from "../shared/tactics.js";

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

// A king on 25 or less in any channel could fall to one heavy blow.
// Otherwise wait for a real threat before giving ground. Count only fighters
// in play, including both kings. One extra attacker alone isn't decisive.
function shouldRetreat(battle: Battle, k: Unit) {
  if (k.hp.some(hp => hp <= 25)) return true;
  const fighters = battle.units.filter(canFight);
  const enemies = fighters.filter(u => u.side !== k.side);
  const allies = fighters.length - enemies.length;
  if (enemies.length < allies + 2 || enemies.length < 1.5 * allies) return false;

  // Cover bow range, but don't fold at deployment on the narrowest board.
  const range = Math.min(3, battle.settings.width / 2 - 1);
  return enemies.some(u => steps(k, u) <= range);
}

// Commit to a square before either king acts. If escape is blocked, fight.
export function aiOrder(battle: Battle, side: Side): Order {
  const k = king(battle.units, side)!;
  if (shouldRetreat(battle, k)) {
    const step = retreat(k, battle);
    if (step.kind === "withdraw") return "withdraw";
    if (step.kind === "move") return step.to;
  }
  const adjacent = battle.units.filter(u => u.side !== side && steps(k, u) === 1);
  const target = king(adjacent, other(side)) ?? nearest(k, adjacent) ?? k;
  return { x: target.x, y: target.y };
}
