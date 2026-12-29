import { parseArgs } from "node:util";
import { easy } from "../../server/ai.js";
import { openings, withOpening } from "../../server/openings.js";
import { withReinforcements } from "../../server/reinforcements.js";
import { smart } from "../../server/smart.js";
import { at, automaticKing, king, same, square } from "../../shared/board.js";
import type { Order, Side } from "../../shared/board.js";
import type { Battle } from "../../shared/game.js";
import { compareOpenings, runArena } from "./tournament.js";
import { compareVariations } from "./variations.js";
import { defaultMaxTurns, maxSeed } from "./war.js";
import type { WarOptions } from "./war.js";

const usage = `Crownfront Arena

npm run arena -- [options]
  --gold NAME     Gold opponent: easy or smart (default easy)
  --red NAME      Red opponent: easy or smart (default easy)
  --openings      List opening names, purchases and squares
  --gold-opening ID   Choose a formation or mix for Gold's first deployment
  --red-opening ID    Choose a formation or mix for Red's first deployment
  --gold-reinforcements NAME   Override Gold's later deployments: random or smart
  --red-reinforcements NAME    Override Red's later deployments: random or smart
  --compare-openings  Try every opening on each side against random deployment
  --variations ID     Test four changes per opening (ID or all). --wars sets validation seeds per seat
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
    console.log(`Opening battle wins in completed wars: Gold ${r.firstWins.gold}, Red ${r.firstWins.red}`);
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
    "gold-opening": { type: "string" }, "red-opening": { type: "string" },
    "gold-reinforcements": { type: "string" }, "red-reinforcements": { type: "string" },
    openings: { type: "boolean" }, "compare-openings": { type: "boolean" }, variations: { type: "string" },
    wars: { type: "string" }, seed: { type: "string" }, "max-turns": { type: "string" },
    trace: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) return console.log(usage);
  if (values.variations !== undefined && (values.openings || values["compare-openings"] ||
    values["gold-opening"] || values["red-opening"] || values.trace)) {
    throw new Error("--variations requires its own opening schedule");
  }
  if (values.openings) {
    if (values.json) return console.log(JSON.stringify(openings, null, 2));
    for (const o of openings) {
      console.log(`\n${o.name} (${o.id})  |  ${o.purchases.length} purchases\n${o.plan}`);
      console.log("king@" + o.king, o.purchases.map(([role, ...cells]) => role + "@" + cells.join("+")).join(" "));
    }
    return;
  }
  const compare = values["compare-openings"];
  const wars = numberOption("wars", values.wars, values.trace ? 1 : compare ? 10 : 100);
  const seed = numberOption("seed", values.seed, 120, 0);
  const maxTurns = numberOption("max-turns", values["max-turns"], defaultMaxTurns);
  if (values.trace && (wars !== 1 || values.json)) throw new Error("--trace requires one war and text output");
  if (seed + wars - 1 > maxSeed) throw new Error("Last seed must be at most " + maxSeed);
  function camp(side: Side) {
    const chosen = withReinforcements(opponent(values[side]), values[`${side}-reinforcements` as const]);
    return withOpening(chosen, values[`${side}-opening` as const]);
  }
  const gold = camp("gold");
  const red = camp("red");
  if (values.variations !== undefined) {
    const rows = compareVariations({ seed, maxTurns, opponents: { gold, red } }, values.variations, wars);
    if (values.json) {
      console.log(JSON.stringify({ seed, warsPerSide: wars, maxTurns, gold: gold.name, red: red.name, rows }));
    } else {
      console.log(`Crownfront Arena  |  Gold ${gold.name} vs Red ${red.name}  |  First seed ${seed}`);
      console.log("Screening against fixed openings. A win earns one point and a draw earns half.");
      console.table(rows.flatMap(row => row.screening.map(s => ({
        Opening: s.id, First: s.firstWins, Wins: s.wins, Draws: s.draws, Points: s.points, Unfinished: s.unfinished,
      }))));
      const finals = rows.flatMap(row => row.validation ?? []);
      for (const row of rows) if (!row.validation) console.log(row.id + " has no complete comparison.");
      if (!finals.length) return;
      console.log(`Validation against random armies. Wars per seat: ${wars}. Pairs compare the same seat and seed.`);
      console.table(finals.map(v => ({
        Challenger: v.result.id, Original: v.control.points, Points: v.result.points, Gain: v.gain,
        Better: v.better, Worse: v.worse, Tied: v.tied, Skipped: v.skipped, Promising: v.promising,
      })));
      for (const v of finals) console.log(v.result.id + "  " + v.result.plan);
    }
    return;
  }
  if (compare) {
    if (values.trace || values["gold-opening"] || values["red-opening"]) {
      throw new Error("--compare-openings cannot be combined with a fixed opening or --trace");
    }
    const rows = compareOpenings({ seed, maxTurns }, wars, { gold, red });
    if (values.json) {
      console.log(JSON.stringify({ seed, warsPerSide: wars, maxTurns, gold: gold.name, red: red.name, rows }, null, 2));
    } else {
      console.log(`Crownfront Arena  |  Gold ${gold.name} vs Red ${red.name}  |  Seeds ${seed} to ${seed + wars - 1}`);
      console.log(`Each opening plays ${wars} wars per side against random deployment. Only completed wars count.`);
      console.table(rows.map(r => ({
        Opening: r.name, "First wins": r.firstWins, "War wins": r.wins, Losses: r.losses,
        Draws: r.draws, Unfinished: 2 * wars - r.completed,
      })));
    }
    return;
  }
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
