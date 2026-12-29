import { at, atSea, automaticKing, home, king, legal, other, same, steps } from "../shared/board.js";
import type { Event, Order, Side } from "../shared/board.js";
import { resolve } from "../shared/game.js";
import type { Battle, Unit } from "../shared/game.js";
import { boulderDamage, canFight } from "../shared/rules.js";
import { profiles } from "../shared/stats.js";
import { easy } from "./ai.js";
import { forecast } from "./forecast.js";
import type { Opponent } from "./opponent.js";

// Use the same opening and reinforcement draws as Easy. King decisions never
// consume the deployment random stream, even when several orders tie.
export const smart: Opponent = { name: "Smart", deploy: easy.deploy, order: smartOrder };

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

// Losing any channel is lethal. A healthy fighter is worth about 100 points.
function health(u: Unit) {
  return Math.min(...u.hp.map((n, i) => n / u.max[i]!));
}

function armyValue(b: Battle, side: Side) {
  const k = king(b.units, side);
  let score = b.coins[side] * 50;
  let deficit = 0;
  let nearestThreat = Infinity;
  for (const u of b.reserve) {
    // Banked troops recover but still need space to deploy. Treating them
    // as casualties rewards needless withdrawals that push enemies offscreen.
    if (u.side === side && u.role !== "king") score += canFight(u) ? 80 : 60;
  }
  for (const u of b.units) {
    if (canFight(u)) deficit += u.side === side ? -1 : 1;
    if (u.side === side) {
      if (u.role === "king") continue;
      const value = canFight(u) ? 100 : 70;
      score += value * (0.45 + 0.55 * health(u));
      if (u.armour) score += 10;
      if (u.asleep) score -= 10;
    } else if (k && !u.asleep && profiles[u.role].damage) {
      const distance = steps(k, u);
      nearestThreat = Math.min(distance, nearestThreat);
      const reach = profiles[u.role].reach ?? 1;
      if (distance <= reach) score -= 22;
      else if (distance === reach + 1) score -= 5;
    }
  }
  // A King in reserve recovers for the next battle. Include the cost of
  // giving up the round even when both armies keep all their followers.
  score += k ? 220 * health(k) : 220;
  if (k?.asleep) score -= 35;
  if (k) {
    for (const center of b.boulders) score -= boulderDamage(center, k);
    // A one-turn search otherwise runs away from danger deep into enemy
    // territory. Preserve a route home while a regroup is still possible.
    if (!b.result && !atSea(b.front, side, b.settings)) {
      const danger = Math.max(0, Math.min(1, deficit / 3), 1 - health(k) * 1.8);
      const urgency = nearestThreat <= 3 ? 1 : 0;
      const distanceHome = Math.abs(k.x - home(side, b.settings));
      score -= danger * (urgency * 420 + distanceHome * 85);
    }
  }
  if (b.result) {
    score += 50 * b.mobilization[side].levy;
    if (b.result.winner !== side) score -= 140;
  }
  return score;
}

function evaluate(b: Battle, side: Side) {
  if (b.result?.final) {
    if (!b.result.winner) return 0;
    return b.result.winner === side ? 100000 : -100000;
  }
  const enemy = other(side);
  const territory = (side === "gold" ? b.front : -b.front) * 65;
  const ours = king(b.units, side);
  const theirs = king(b.units, enemy);
  // Close the distance when it is safe to do so, especially in quiet endgames.
  const distance = ours && theirs ? steps(ours, theirs) : 0;
  return armyValue(b, side) - armyValue(b, enemy) + territory - 3 * distance;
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
