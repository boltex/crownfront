import { at, atSea, automaticKing, king, legal, other, same } from "../shared/board.js";
import type { Event, Order, Side } from "../shared/board.js";
import { resolve } from "../shared/game.js";
import type { Battle, Unit } from "../shared/game.js";
import { easy } from "./ai.js";
import { evaluate } from "./evaluation.js";
import { forecast } from "./forecast.js";
import type { Opponent } from "./opponent.js";
import { reinforce } from "./reinforcements.js";

// Use the same opening draws as Easy. King decisions never consume the
// deployment random stream, even when several orders tie.
export const smart: Opponent = { name: "Smart", deploy: easy.deploy, reinforce, order: smartOrder };

function orders(b: Battle, side: Side): Order[] {
  const k = king(b.units, side)!;
  const options: Order[] = [{ x: k.x, y: k.y }];
  if (automaticKing(k)) return options;
  for (let y = k.y - 1; y <= k.y + 1; y++) {
    for (let x = k.x - 1; x <= k.x + 1; x++) {
      const cell = { x, y };
      if (!same(k, cell) && legal(b, side, cell)) options.push(cell);
    }
  }
  // Neither side needs to volunteer a defeat at sea.
  if (!atSea(b.front, side, b.settings) && legal(b, side, "withdraw")) options.push("withdraw");
  return options;
}

// Both Kings commit before the turn starts. Give holding and striking more
// weight than any single step, while keeping every legal escape in the model.
function likelihood(k: Unit, b: Battle, order: Order) {
  if (order === "withdraw") return 1;
  if (same(order, k)) return 4;
  return at(b.units, order)?.side === other(k.side) ? 5 : 1;
}

function smartOrder(battle: Readonly<Battle>, side: Side, _random: () => number,
  history: readonly Event[][] = [battle.events]): Order {
  const b = forecast(battle, side, history);
  const choices = orders(b, side);
  let best = choices[0]!;
  if (choices.length === 1) return best;
  const enemy = other(side);
  const k = king(b.units, enemy)!;
  const replies = orders(b, enemy).map(order => ({ order, weight: likelihood(k, b, order) }));
  let bestScore = -Infinity;
  for (const choice of choices) {
    let sum = 0, total = 0, worst = Infinity;
    for (const { order, weight } of replies) {
      const pair = side === "gold" ? { gold: choice, red: order } : { gold: order, red: choice };
      // Resolve all followers too. A fallen King might still be revived.
      const score = evaluate(resolve(b, pair), side);
      sum += score * weight;
      total += weight;
      worst = Math.min(worst, score);
    }
    const score = 0.65 * sum / total + 0.35 * worst;
    if (score > bestScore) {
      bestScore = score;
      best = choice;
    }
  }
  return best;
}
