import { experiments, openings, withOpening, type Opening } from "../../server/openings.js";
import type { Opponent } from "../../server/opponent.js";
import type { Side } from "../../shared/board.js";
import { maxSeed, playWar, type WarOptions } from "./war.js";

type Options = Pick<WarOptions, "seed" | "maxTurns"> & { opponents: Record<Side, Opponent> };
type Fixture = { seed: number; rival?: string };

// Replay every fixture as both Gold and Red. Keep the selected King and
// reinforcement policies in their seats, changing only the first deployment.
function measure(options: Options, candidate: Opening, schedule: Fixture[]) {
  const cases = schedule.flatMap(({ seed, rival }) => (["gold", "red"] as const).map(side => {
    const opponents = {
      gold: withOpening(options.opponents.gold, side === "gold" ? candidate.id : rival),
      red: withOpening(options.opponents.red, side === "red" ? candidate.id : rival),
    };
    const war = playWar({ ...options, seed, opponents });
    const points = !war.result ? null : !war.result.winner ? 0.5 : war.result.winner === side ? 1 : 0;
    return { seed, rival: rival ?? "random", side, first: war.firstWinner, rounds: war.rounds, points };
  }));
  const complete = cases.filter(c => c.points !== null);
  const wins = complete.filter(c => c.points === 1);
  const draws = complete.filter(c => c.points === 0.5).length;
  const later = complete.filter(c => c.rounds > 1);
  return {
    id: candidate.id, plan: candidate.plan, cases,
    firstWins: complete.filter(c => c.first === c.side).length,
    wins: wins.length, losses: complete.length - wins.length - draws, draws,
    goldWins: wins.filter(c => c.side === "gold").length,
    redWins: wins.filter(c => c.side === "red").length,
    laterWars: later.length, laterWins: later.filter(c => c.points === 1).length,
    comebacks: wins.filter(c => c.first && c.first !== c.side).length,
    unfinished: cases.length - complete.length,
    points: wins.length + draws / 2,
  };
}

// Screen against the eight known formations. A second seed varies later
// reinforcements, though the same two fixed armies repeat their first battle.
// Freeze one challenger per family before testing it on unseen random armies.
export function compareVariations(options: Options, family: string, wars: number) {
  const bases = openings.filter(o => family === "all" || family === o.id);
  if (!bases.length) throw new Error("Choose all or an original opening for --variations");
  const screen: Fixture[] = openings.flatMap(({ id }, i) =>
    [0, 1].map(n => ({ rival: id, seed: options.seed + 2 * i + n })));
  const start = options.seed + screen.length;
  if (!Number.isSafeInteger(wars) || wars < 1 || start + wars - 1 > maxSeed) {
    throw new RangeError("Invalid validation count or seed range");
  }
  const validation = Array.from({ length: wars }, (_, i) => ({ seed: start + i }));
  return bases.map(base => {
    const candidates = experiments.filter(o => o.id.startsWith(base.id + "-"));
    const original = measure(options, base, screen);
    const trials = candidates.map(o => measure(options, o, screen));
    // Require the complete schedule. Break ties by the listed experiment
    // order, never by looking ahead at the validation results.
    const best = trials.filter(t => !t.unfinished).sort((a, b) => b.points - a.points)[0];
    const screening = [original, ...trials];
    if (!best || original.unfinished) return { id: base.id, screening, validation: null };

    const challenger = candidates.find(o => o.id === best.id)!;
    const control = measure(options, base, validation);
    const result = measure(options, challenger, validation);
    let better = 0, worse = 0, tied = 0, skipped = 0;
    control.cases.forEach((c, i) => {
      const points = result.cases[i]!.points;
      if (c.points === null || points === null) skipped++;
      else if (points > c.points) better++;
      else if (points < c.points) worse++;
      else tied++;
    });
    const gain = skipped ? null : result.points - control.points;
    return { id: base.id, screening, validation: { control, result, better, worse, tied, skipped, gain,
      promising: best.points > original.points && gain !== null && gain > 0 } };
  });
}
