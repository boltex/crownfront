import { easy } from "../../server/ai.js";
import { deployOpponent } from "../../server/opponent.js";
import type { Opponent } from "../../server/opponent.js";
import type { Event, Order, Result, Side } from "../../shared/board.js";
import { nextBattle, opening, resolve } from "../../shared/game.js";
import type { Battle } from "../../shared/game.js";
import type { WarSettings } from "../../shared/settings.js";

export type WarOptions = {
  seed: number;
  settings?: WarSettings;
  opponents?: Record<Side, Opponent>;
  maxTurns?: number;
  onDeployment?: (battle: Battle) => void;
  onTurn?: (before: Battle, orders: Record<Side, Order>, after: Battle) => void;
};

export type WarReport = {
  seed: number;
  rounds: number;
  turns: number;
  firstWinner: Side | null;
  result: Result | null; // null means observation stopped before the war ended.
};

export const defaultMaxTurns = 1000;
export const maxSeed = 0x7fffffff;

// Mulberry32. Give each camp a separate stream so extra choices by one
// opponent never change the random numbers drawn by the other.
function randomSource(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), seed | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function playWar({ seed, settings, opponents = { gold: easy, red: easy },
  maxTurns = defaultMaxTurns, onDeployment, onTurn }: WarOptions): WarReport {
  if (!Number.isInteger(seed) || seed < 0 || seed > maxSeed) throw new RangeError("Invalid war seed");
  if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) throw new RangeError("Invalid turn limit");
  const gold = randomSource(2 * seed);
  const red = randomSource(2 * seed + 1);
  let battle = opening(settings);
  let firstWinner: Side | null = null;
  let turns = 0;

  while (true) {
    deployOpponent(battle, "gold", opponents.gold, gold);
    deployOpponent(battle, "red", opponents.red, red);
    onDeployment?.(battle);
    const history: Event[][] = [];
    do {
      history.push(battle.events);
      if (history.length > 100) history.shift();
      const orders = {
        gold: opponents.gold.order(battle, "gold", gold, history),
        red: opponents.red.order(battle, "red", red, history),
      };
      const before = battle;
      battle = resolve(before, orders);
      turns++;
      onTurn?.(before, orders, battle);
      if (battle.round === 1 && battle.result) firstWinner = battle.result.winner;
      if (battle.result?.final || turns === maxTurns) {
        return { seed, rounds: battle.round, turns, firstWinner, result: battle.result?.final ? battle.result : null };
      }
    } while (!battle.result);
    battle = nextBattle(battle);
  }
}
