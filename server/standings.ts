import type { DatabaseSync } from "node:sqlite";
import type { Leaderboard, PlayerProfile, RankedPlayer } from "../shared/standings.js";
import { RECRUITS } from "../shared/board.js";
import { initialRating, provisionalWars } from "./elo.js";

const pageSize = 20;
type Viewer = { id: string; displayName: string };

// Rank the whole active field before filtering for a single name or page.
// Equal ratings share a place. A stable name order only breaks display ties.
const playersQuery = `WITH players AS (
    SELECT a.id, a.display_name AS name, r.rating, r.peak, r.wins, r.losses, r.draws,
      r.wins + r.losses + r.draws AS played
    FROM ratings r JOIN accounts a ON a.id = r.account_id
    WHERE a.status = 'active' AND r.wins + r.losses + r.draws > 0
  )`;
const standings = playersQuery + `, ladder AS (
    SELECT *, CASE WHEN played >= $minimum THEN
      rank() OVER (PARTITION BY played >= $minimum ORDER BY rating DESC)
    END AS rank FROM players
  )`;

function player(db: DatabaseSync, viewer: Viewer, name?: string) {
  const row = db.prepare(standings + " SELECT * FROM ladder WHERE " +
    (name ? "name = $key COLLATE NOCASE" : "id = $key"))
    .get({ $minimum: provisionalWars, $key: name ?? viewer.id }) as (RankedPlayer & { id: string }) | undefined;
  if (row || name) return row;
  // Only the viewer can see their own profile before their first ranked war.
  return { id: viewer.id, name: viewer.displayName, rank: null, rating: initialRating, peak: initialRating, wins: 0, losses: 0, draws: 0, played: 0 };
}

export function leaderboard(db: DatabaseSync, viewer: Viewer, requestedPage: number): Leaderboard {
  const params = { $minimum: provisionalWars };
  const total = Number(db.prepare(playersQuery + " SELECT count(*) AS n FROM players").get()!.n);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pages);
  const players = db.prepare(standings + ` SELECT name, rank, rating, peak, played, wins, losses, draws FROM ladder
    ORDER BY rank IS NULL, rating DESC, name COLLATE NOCASE LIMIT $limit OFFSET $offset`)
    .all({ ...params, $limit: pageSize, $offset: (page - 1) * pageSize }) as RankedPlayer[];
  const { id, ...me } = player(db, viewer)!;
  return { players, total, page, pages, qualifyingWars: provisionalWars, me };
}

export function profile(db: DatabaseSync, viewer: Viewer, name?: string): PlayerProfile | undefined {
  const row = player(db, viewer, name);
  if (!row) return;
  const { id, ...entry } = row;
  const history = `FROM war_players p JOIN wars w ON w.id = p.war_id
    WHERE p.account_id = ? AND w.mode = 'ranked'`;
  const records = db.prepare(`SELECT coalesce(max(w.turns), 0) AS longestWar,
      coalesce(max(json_extract(p.statistics, '$.greatestAdvance')), 0) AS greatestAdvance
    ` + history).get(id)!;
  const result: PlayerProfile = {
    player: entry, qualifyingWars: provisionalWars,
    longestWar: Number(records.longestWar), greatestAdvance: Number(records.greatestAdvance),
  };
  // Purchases may include a deployment that was never revealed. Only the
  // account holder sees the favourite and the extra personal counters.
  if (id === viewer.id) {
    const totals = db.prepare(`SELECT sum(json_extract(p.statistics, '$.kingsRevived')) AS revivals,
        sum(json_extract(p.statistics, '$.coinsStolen')) AS thefts,
        sum(json_extract(p.statistics, '$.possessions')) AS possessions
      ` + history).get(id)!;
    const top = db.prepare(`SELECT unit.key AS role, sum(unit.value) AS n
      FROM (SELECT p.statistics ` + history + `) AS side, json_each(side.statistics, '$.recruits') AS unit
      GROUP BY unit.key ORDER BY n DESC, unit.key LIMIT 1`).get(id);
    result.personal = {
      favourite: RECRUITS.find(role => role === top?.role) ?? null,
      recruited: Number(top?.n ?? 0), kingsRevived: Number(totals.revivals),
      coinsStolen: Number(totals.thefts), possessions: Number(totals.possessions),
    };
  }
  return result;
}
