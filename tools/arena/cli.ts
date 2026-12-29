import { parseArgs } from "node:util";
import { easy } from "../../server/ai.js";
import { smart } from "../../server/smart.js";
import { at, automaticKing, king, same, square } from "../../shared/board.js";
import type { Order, Side } from "../../shared/board.js";
import type { Battle } from "../../shared/game.js";
import { runArena } from "./tournament.js";
import { defaultMaxTurns, maxSeed } from "./war.js";
import type { WarOptions } from "./war.js";

const usage = `Crownfront Arena

npm run arena -- [options]
  --gold NAME     Gold opponent: easy or smart (default easy)
  --red NAME      Red opponent: easy or smart (default easy)
  --wars N        Run N complete wars (default 100, or 1 with --trace)
  --seed N        First war seed (default 120, range 0..${maxSeed})
  --max-turns N   Stop observing each war after N total turns (default ${defaultMaxTurns})
  --trace         Show both armies, King orders and battle results for one war
  --json          Print the summary as JSON instead of a table
  --help          Show these options`;

function numberOption(name: string, value: string | undefined, fallback: number, min = 1) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min) {
    throw new Error("--" + name + " expects an integer of at least " + min);
  }
  return Number(value);
}

// Describe intent on the board both Kings saw. An earlier step or swap can
// change what a strike actually hits.
function orderText(before: Battle, side: Side, order: Order) {
  if (order === "withdraw") return order;
  const k = king(before.units, side)!;
  if (automaticKing(k)) return "asleep";
  if (same(k, order)) return "hold";
  const target = at(before.units, order);
  const action = !target ? "move" : target.side === side ? "swap" : "strike";
  return action + " " + square(order);
}

const trace: Pick<WarOptions, "onDeployment" | "onTurn"> = {
  onDeployment(battle) {
    console.log(`\nBattle ${battle.round}  |  Front ${battle.front}  |  ${battle.first} acts first`);
    for (const side of ["gold", "red"] as const) {
      const army = battle.units.filter(u => u.side === side).sort((a, b) => a.slot - b.slot);
      const reserved = battle.reserve.filter(u => u.side === side).length;
      const pieces = army.map(u => u.role + "@" + square(u)).join(" ");
      console.log(`  ${side} (${battle.coins[side]} coins, ${reserved} reserved)  ${pieces}`);
    }
    console.log("  Turn    Gold        Red");
  },
  onTurn(before, orders, battle) {
    const turn = String(before.turn).padStart(6);
    const gold = orderText(before, "gold", orders.gold);
    const red = orderText(before, "red", orders.red);
    console.log(`${turn}    ${gold.padEnd(12)}${red}`);
    const end = battle.result;
    if (end) console.log(`  ${end.winner ?? "Draw"}  |  ${end.reason}  |  Front ${battle.front}`);
  },
};

function printSummary(r: ReturnType<typeof runArena>, limit: number, gold: string, red: string) {
  const last = r.seed + r.wars - 1;
  console.log(`\nCrownfront Arena  |  Gold ${gold} vs Red ${red}  |  Seeds ${r.seed} to ${last}`);
  console.log(`${r.completed} of ${r.wars} wars completed  |  ${r.unfinished.length} unfinished (limit ${limit} turns)\n`);
  const percent = (n: number) => r.completed ? (100 * n / r.completed).toFixed(1) + "%" : "-";
  const row = (label: string, n: number) => console.log(label.padEnd(14) + String(n).padStart(7) + percent(n).padStart(10));
  row("Gold wins", r.wins.gold);
  row("Red wins", r.wins.red);
  row("Draws", r.draws);
  if (r.longest) {
    const e = r.endings;
    console.log(`\nSea ${e.sea}  |  Regicide ${e.regicide}  |  Capture ${e.capture}  |  Both kings fell ${e.draw}  |  Stalemate ${e.stalemate}`);
    console.log(`Average war: ${r.averageRounds!.toFixed(2)} battles, ${r.averageTurns!.toFixed(2)} turns`);
    console.log(`Won the war after losing the opening battle: ${r.comebacks}`);
    console.log(`Longest completed war: ${r.longest.turns} turns in ${r.longest.rounds} battles (seed ${r.longest.seed})`);
  }
  if (r.unfinished.length) console.log("Unfinished seeds: " + r.unfinished.join(", "));
}

function opponent(name = "easy") {
  if (name === "easy") return easy;
  if (name === "smart") return smart;
  throw new Error("Choose easy or smart for each opponent");
}

function main() {
  const { values } = parseArgs({ options: {
    gold: { type: "string" }, red: { type: "string" },
    wars: { type: "string" }, seed: { type: "string" }, "max-turns": { type: "string" },
    trace: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) return console.log(usage);
  const wars = numberOption("wars", values.wars, values.trace ? 1 : 100);
  const seed = numberOption("seed", values.seed, 120, 0);
  const maxTurns = numberOption("max-turns", values["max-turns"], defaultMaxTurns);
  if (values.trace && (wars !== 1 || values.json)) throw new Error("--trace requires one war and text output");
  if (seed + wars - 1 > maxSeed) throw new Error("Last seed must be at most " + maxSeed);
  const gold = opponent(values.gold);
  const red = opponent(values.red);
  const report = runArena({ seed, maxTurns, opponents: { gold, red }, ...(values.trace ? trace : {}) }, wars);
  if (values.json) console.log(JSON.stringify({ gold: gold.name, red: red.name, maxTurns, ...report }, null, 2));
  else printSummary(report, maxTurns, gold.name, red.name);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  if (error instanceof Error && error.cause) console.error(error.cause);
  process.exitCode = 1;
}
