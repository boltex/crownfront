import { playWar, maxSeed } from "./war.js";
import type { WarOptions, WarReport } from "./war.js";

export function runArena(options: WarOptions, wars: number) {
  if (!Number.isSafeInteger(wars) || wars < 1 || options.seed + wars - 1 > maxSeed) {
    throw new RangeError("Invalid number of wars or seed range");
  }
  const wins = { gold: 0, red: 0 };
  const endings = { regicide: 0, sea: 0, capture: 0, draw: 0, stalemate: 0, withdrawal: 0 };
  const unfinished: number[] = [];
  let longest: WarReport | null = null;
  let turns = 0, rounds = 0, comebacks = 0;
  for (let i = 0; i < wars; i++) {
    const seed = options.seed + i;
    let war: WarReport;
    try {
      war = playWar({ ...options, seed });
    } catch (cause) {
      throw new Error("Arena failed on seed " + seed, { cause });
    }
    if (!war.result) {
      unfinished.push(seed);
      continue;
    }
    if (!longest || war.turns > longest.turns) longest = war;
    turns += war.turns;
    rounds += war.rounds;
    endings[war.result.reason]++;
    if (war.result.winner) {
      wins[war.result.winner]++;
      if (war.firstWinner !== war.result.winner) comebacks++;
    }
  }
  const completed = wars - unfinished.length;
  return {
    seed: options.seed, wars, completed, wins, draws: endings.draw + endings.stalemate, endings, comebacks,
    averageRounds: completed ? rounds / completed : null,
    averageTurns: completed ? turns / completed : null,
    longest, unfinished,
  };
}
