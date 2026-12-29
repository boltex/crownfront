import { openings, withOpening } from "../../server/openings.js";
import type { Opponent } from "../../server/opponent.js";
import type { Side } from "../../shared/board.js";
import { playWar, maxSeed } from "./war.js";
import type { WarOptions, WarReport } from "./war.js";

export function runArena(options: WarOptions, wars: number) {
  if (!Number.isSafeInteger(wars) || wars < 1 || options.seed + wars - 1 > maxSeed) {
    throw new RangeError("Invalid number of wars or seed range");
  }
  const wins = { gold: 0, red: 0 };
  const firstWins = { gold: 0, red: 0 };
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
    if (war.firstWinner) firstWins[war.firstWinner]++;
    endings[war.result.reason]++;
    if (war.result.winner) {
      wins[war.result.winner]++;
      if (war.firstWinner !== war.result.winner) comebacks++;
    }
  }
  const completed = wars - unfinished.length;
  return {
    seed: options.seed, wars, completed, firstWins, wins, draws: endings.draw + endings.stalemate, endings, comebacks,
    averageRounds: completed ? rounds / completed : null,
    averageTurns: completed ? turns / completed : null,
    longest, unfinished,
  };
}

// Use the same opposing openings for every candidate in each seat. Keeping
// the Kings fixed lets us change the formation independently of King policy.
export function compareOpenings(options: Pick<WarOptions, "seed" | "maxTurns" | "settings">,
  wars: number, opponents: Record<Side, Opponent>) {
  return openings.map(({ id, name }) => {
    function playAs(side: Side) {
      const pair = { ...opponents, [side]: withOpening(opponents[side], id) };
      return runArena({ ...options, opponents: pair }, wars);
    }
    const gold = playAs("gold");
    const red = playAs("red");
    return {
      id, name, completed: gold.completed + red.completed,
      firstWins: gold.firstWins.gold + red.firstWins.red,
      wins: gold.wins.gold + red.wins.red,
      losses: gold.wins.red + red.wins.gold,
      draws: gold.draws + red.draws,
      unfinished: { gold: gold.unfinished, red: red.unfinished },
    };
  });
}
