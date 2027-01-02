// Play five scripted matches against a disposable SQLite database. Never
// accept a path, account name or outcome from the environment or command line.
import { randomUUID } from "node:crypto";
import { Accounts } from "../../server/accounts/accounts.js";
import { openDatabase } from "../../server/database/database.js";
import { Match } from "../../server/match.js";
import { WarResults } from "../../server/results.js";
import type { Side } from "../../shared/board.js";
import type { Command } from "../../shared/protocol.js";

const db = openDatabase(":memory:");
try {
  const accounts = new Accounts(db, "open");
  const a = await accounts.bootstrap("Rowan", randomUUID());
  const b = await accounts.register("Briar", randomUUID());
  const store = new WarResults(db);
  const ranked = { gold: a.id, red: b.id };
  const rows = [];
  for (const scenario of ["gold", "draw", "red", "concession", "disconnect"] as const) {
    const match = new Match(store.rankedSettings, 0, undefined, undefined, undefined, { store, ranked });
    function command(side: Side, input: Command) {
      const { phaseId, sequence } = match.view(side);
      if (match.apply(side, { ...input, phaseId, sequence }) !== 200) throw new Error("Invalid demo command.");
    }
    if (scenario === "concession" || scenario === "disconnect") {
      match.awardForfeit(scenario === "concession" ? "gold" : "red", scenario);
    } else {
      if (scenario !== "draw") {
        // Only one side recruits. The idle Kings let the Knight reach its target.
        command(scenario, { type: "buy", role: "knight" });
        const id = match.view(scenario).battle.reserve.find(u => u.role === "knight")!.id;
        command(scenario, { type: "place", id, to: { x: scenario === "gold" ? 4 : 5, y: 3 } });
      }
      match.advanceTo(1_000_000);
    }
    const result = match.view().battle.result;
    const gold = store.standing(a.id);
    const red = store.standing(b.id);
    if (!result?.final || gold.played !== rows.length + 1 || gold.played !== red.played) {
      throw new Error("Expected a completed ranked war.");
    }
    rows.push({ war: gold.played, ending: result.reason === "forfeit" ? scenario : result.reason,
      winner: result.winner === null ? "Draw" : result.winner === "gold" ? a.username : b.username,
      Rowan: gold.rating, Briar: red.rating, status: gold.provisional ? "Provisional" : "Rated" });
  }
  console.log("Crownfront Elo rehearsal · Rowan (Gold) and Briar (Red) start on 1200");
  console.table(rows);
} finally { db.close(); }
