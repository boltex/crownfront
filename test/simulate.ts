// A repeatable smoke test for degenerate outcomes. Random deployments and a passive
// human king are intentionally poor players, so these frequencies don't measure fairness.
import { king, square, WIDTH, HEIGHT } from "../shared/board.js";
import { opening, opponent, resolve, restore } from "../shared/game.js";

let seed = 120;
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const totals: Record<string, number> = {};
for (let i = 0; i < 1000; i++) {
  let state = opening();
  const taken = new Set<string>();
  for (const u of state.units.filter(u => u.side === "gold")) {
    if (u.role === "knight" || u.role === "archer") u.role = random() < 0.5 ? "archer" : "knight";
    if (u.role === "sorcerer" && random() < 0.5) u.role = "knight";
    restore(u);
    do {
      u.x = Math.floor(random() * WIDTH / 2);
      u.y = Math.floor(random() * HEIGHT);
    } while (taken.has(square(u)));
    taken.add(square(u));
  }
  while (!state.result && state.turn <= 100) {
    state = resolve(state, { gold: king(state.units, "gold")!, red: opponent(state) });
  }
  const key = state.result ? state.result.reason + " · " + state.result.winner : "still playing at 100";
  totals[key] = (totals[key] ?? 0) + 1;
}
console.table(totals);
