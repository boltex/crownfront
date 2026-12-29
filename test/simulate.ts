// A repeatable smoke test for degenerate outcomes. Random deployments and a passive
// human king are intentionally poor players, so these frequencies don't measure fairness.
import { king, square } from "../shared/board.js";
import { buy, opening, place, resolve } from "../shared/game.js";
import { aiOrder, deployAI } from "../server/ai.js";

let seed = 120;
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const totals: Record<string, number> = {};
for (let i = 0; i < 1000; i++) {
  let state = opening();
  deployAI(state, "red", random);
  const taken = new Set(state.pillars.map(square));
  for (const role of ["king", "knight", "sorcerer", "archer", "healer"]) {
    let choice = role;
    if (role === "knight" || role === "archer") choice = random() < 0.5 ? "archer" : "knight";
    if (role === "sorcerer" && random() < 0.5) choice = "knight";
    const u = choice === "king" ? king(state.reserve, "gold")! : buy(state, "gold", choice)!;
    const to = { x: 0, y: 0 };
    do {
      to.x = Math.floor(random() * state.settings.width / 2);
      to.y = Math.floor(random() * state.settings.height);
    } while (taken.has(square(to)));
    place(state, "gold", u.id, to);
    taken.add(square(to));
  }
  while (!state.result && state.turn <= 100) {
    state = resolve(state, { gold: king(state.units, "gold")!, red: aiOrder(state, "red") });
  }
  const key = !state.result ? "still playing at 100" : state.result.winner === null ? state.result.reason
    : state.result.reason + " · " + state.result.winner;
  totals[key] = (totals[key] ?? 0) + 1;
}
console.table(totals);
