import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { Result, Side } from "../shared/board.js";
import type { RatingChanges } from "../shared/protocol.js";
import { DEFAULT_SETTINGS, isWarSettings, type WarSettings } from "../shared/settings.js";
import { write } from "./database/database.js";
import { eloChange, initialRating, provisionalWars } from "./elo.js";
import { WarStatistics } from "./war-statistics.js";

// Bump for changes to the balance rules independently of replay file versions.
export const balanceVersion = 1;
type Pair = Readonly<Record<Side, string>>;
export type Outcome = { winner: Side | null; reason: Exclude<Result["reason"], "withdrawal"> | "concession" | "disconnect" };
type Standing = { rating: number; peak: number; wins: number; losses: number; draws: number };

function revised(old: { rating: number; played: number }, delta: number) {
  return { before: old.rating, rating: old.rating + delta, provisional: old.played + 1 < provisionalWars };
}

export type Tracking = {
  store: WarResults;
  // Only a server pairing can supply this. A room with default settings is still casual.
  ranked?: Pair;
  hasPlayer?: () => boolean;
};

export type WarRecord = {
  id: string; startedAt: number; settings: WarSettings; players?: Pair; stats: WarStatistics;
};

export class WarResults {
  readonly rankedSettings: WarSettings;

  constructor(private db: DatabaseSync, settings = DEFAULT_SETTINGS) {
    if (!isWarSettings(settings) || settings.startingCoins.gold !== settings.startingCoins.red ||
        settings.income.gold !== settings.income.red || !settings.orderSeconds || !settings.deploySeconds ||
        settings.obstacles % 2) throw new Error("Ranked settings require symmetric fields, equal budgets and timers.");
    this.rankedSettings = structuredClone(settings);
  }

  begin(settings: WarSettings, players?: Pair): WarRecord {
    if (!isWarSettings(settings)) throw new Error("Invalid war settings.");
    if (players) {
      if (!isDeepStrictEqual(settings, this.rankedSettings)) throw new Error("Ranked settings mismatch.");
      const count = this.db.prepare("SELECT count(*) AS n FROM accounts WHERE id IN (?, ?) AND status = 'active'")
        .get(players.gold, players.red)!.n;
      if (count !== 2) throw new Error("Ranked wars require two distinct active accounts.");
    }
    return { id: randomUUID(), startedAt: Date.now(), settings: structuredClone(settings),
      players: players && { ...players }, stats: new WarStatistics() };
  }

  // No backfill required for existing accounts. Their first ranked result
  // creates the row. Provisional games count from the very first war.
  standing(id: string) {
    const row = this.db.prepare("SELECT rating, peak, wins, losses, draws FROM ratings WHERE account_id = ?")
      .get(id) as Standing | undefined;
    const stats = row ?? { rating: initialRating, peak: initialRating, wins: 0, losses: 0, draws: 0 };
    const played = stats.wins + stats.losses + stats.draws;
    return { ...stats, played, provisional: played < provisionalWars };
  }

  // Only these fields are public in the queue and the war room.
  rank(id: string) {
    const { rating, provisional } = this.standing(id);
    return { rating, provisional };
  }

  // Insert the war first so retrying the same decision cannot rate it twice.
  // Read both ratings inside the lock and commit both histories together.
  finish(war: WarRecord, result: Outcome, rounds: number, front: number): false | { ratings?: RatingChanges } {
    const { players, stats, id } = war;
    return write(this.db, () => {
      const added = this.db.prepare(`INSERT INTO wars
        (id, mode, balance_version, settings, started_at, finished_at, rounds, turns, front, winner, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
        .run(id, players ? "ranked" : "casual", balanceVersion, JSON.stringify(war.settings),
          war.startedAt, Math.max(war.startedAt, Date.now()), rounds, stats.turns, front, result.winner, result.reason);
      if (!added.changes) return false;

      const history = this.db.prepare(`INSERT INTO war_players
        (war_id, side, account_id, rating_before, rating_after, statistics) VALUES (?, ?, ?, ?, ?, ?)`);
      const before = players && { gold: this.standing(players.gold), red: this.standing(players.red) };
      const change = before && eloChange(before.gold.rating, before.red.rating, result.winner);
      const ratings = before && change && {
        gold: revised(before.gold, change.gold), red: revised(before.red, change.red),
      };
      for (const side of ["gold", "red"] as const) {
        const numbers = JSON.stringify(stats.sides[side]);
        if (!players || !before || !ratings) {
          history.run(id, side, null, null, null, numbers);
          continue;
        }
        const player = players[side];
        const old = before[side];
        const rating = ratings[side].rating;
        const draw = result.winner === null;
        const won = result.winner === side;
        history.run(id, side, player, old.rating, rating, numbers);
        this.db.prepare(`INSERT INTO ratings (account_id, rating, peak, wins, losses, draws)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET
          rating = excluded.rating, peak = excluded.peak, wins = excluded.wins,
          losses = excluded.losses, draws = excluded.draws`)
          .run(player, rating, Math.max(old.peak, rating), old.wins + Number(won),
            old.losses + Number(!draw && !won), old.draws + Number(draw));
      }
      return { ratings };
    });
  }
}
