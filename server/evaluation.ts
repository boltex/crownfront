import { atSea, home, king, other, steps } from "../shared/board.js";
import type { Side } from "../shared/board.js";
import type { Battle, Unit } from "../shared/game.js";
import { boulderDamage, canFight } from "../shared/rules.js";
import { profiles } from "../shared/stats.js";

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

export function evaluate(b: Battle, side: Side) {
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
