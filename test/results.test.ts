import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openDatabase } from "../server/database/database.js";
import { eloChange } from "../server/elo.js";
import { Match } from "../server/match.js";
import { ReplayArchive } from "../server/replay.js";
import { WarResults, type Outcome } from "../server/results.js";
import { leaderboard, profile } from "../server/standings.js";
import { createUnit } from "../shared/deployment.js";
import { DEFAULT_SETTINGS, stalemateLimit } from "../shared/settings.js";

const pair = { gold: "a", red: "b" };
const victory = { winner: "gold", reason: "regicide" } as const;

function fixture(t: TestContext) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const add = db.prepare("INSERT INTO accounts (id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, 'unused', 0)");
  for (const id of Object.values(pair)) add.run(id, "test" + id, "test" + id);
  const store = new WarResults(db);
  const count = () => db.prepare("SELECT count(*) AS n FROM wars").get()!.n;
  return { db, store, count };
}

test("Elo transfers equal and opposite points for wins, upsets and draws", () => {
  assert.deepEqual(eloChange(1200, 1200, "gold"), { gold: 16, red: -16 });
  assert.deepEqual(eloChange(1200, 1200, null), { gold: 0, red: 0 });
  assert.deepEqual(eloChange(1400, 1200, "gold"), { gold: 8, red: -8 });
  assert.deepEqual(eloChange(1400, 1200, "red"), { gold: -24, red: 24 });
  assert.deepEqual(eloChange(1400, 1200, null), { gold: -8, red: 8 });
  assert.deepEqual(eloChange(1600, 1200, "red"), { gold: -29, red: 29 });
});

test("standings separate provisional players and share places across pages without exposing account IDs", t => {
  const { db } = fixture(t);
  const viewer = { id: "a", displayName: "testa" };
  const add = db.prepare("INSERT INTO accounts (id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, 'unused', 0)");
  const score = db.prepare("INSERT INTO ratings VALUES (?, ?, ?, ?, 0, 0)");
  for (let i = 0; i < 22; i++) {
    const name = "Recruit" + String(i).padStart(2, "0");
    add.run(name, name, name);
    const rating = i < 2 ? 1400 : i <= 20 ? 1250 : 1100;
    score.run(name, rating, rating, 5);
  }
  score.run("a", 1500, 1500, 4);
  score.run("b", 1501, 1501, 6);
  db.exec("UPDATE accounts SET status = 'suspended' WHERE id = 'b'");
  const board = leaderboard(db, viewer, 1);
  assert.equal(board.total, 23);
  assert.equal(board.pages, 2);
  assert.equal(board.me.rank, null);
  assert.deepEqual(board.players.slice(0, 3).map(p => p.rank), [1, 1, 3]);
  assert.equal(board.players[0]!.name, "Recruit00");
  const last = leaderboard(db, viewer, 99);
  assert.equal(last.page, 2);
  assert.deepEqual(last.players.map(p => p.rank), [3, 22, null]);
  assert.equal(last.players[0]!.name, "Recruit20");
  assert.deepEqual({ ...last.players[2] }, board.me);
  assert.equal(profile(db, viewer, "testb"), undefined);
  assert.equal(profile(db, viewer, "recruit21")?.player.rank, 22);
  assert.doesNotMatch(JSON.stringify(last), /"id"|"account_id"|"username"/);
  db.exec("UPDATE ratings SET wins = 5 WHERE account_id = 'a'");
  assert.equal(leaderboard(db, viewer, 1).me.rank, 1);
  db.exec("UPDATE accounts SET status = 'active' WHERE id = 'b'");
  assert.equal(profile(db, viewer)?.player.rank, 2);
});

test("profiles aggregate the player's own side across ranked wars and keep recruit records private", t => {
  const { db, store } = fixture(t);
  const viewer = { id: "a", displayName: "testa" };
  const casual = store.begin(DEFAULT_SETTINGS);
  casual.stats.turns = 999;
  casual.stats.purchase("red", "knight");
  store.finish(casual, victory, 1, 0);
  assert.equal(leaderboard(db, viewer, 1).total, 0);
  assert.equal(profile(db, viewer)?.player.played, 0);
  assert.equal(profile(db, viewer, "testb"), undefined);
  const first = store.begin(DEFAULT_SETTINGS, pair);
  first.stats.purchase("gold", "wolf");
  first.stats.purchase("red", "knight");
  first.stats.turns = 17;
  first.stats.sides.gold.greatestAdvance = 4;
  first.stats.sides.gold.coinsStolen = 2;
  first.stats.sides.red.greatestAdvance = 5;
  store.finish(first, victory, 2, 2);
  const second = store.begin(DEFAULT_SETTINGS, { gold: "b", red: "a" });
  second.stats.purchase("red", "wolf");
  second.stats.turns = 7;
  second.stats.sides.red.possessions = 3;
  second.stats.sides.red.kingsRevived = 1;
  store.finish(second, { winner: null, reason: "stalemate" }, 1, 0);
  const mine = profile(db, viewer)!;
  assert.equal(mine.player.played, 2);
  assert.equal(mine.player.wins, 1);
  assert.equal(mine.player.draws, 1);
  assert.equal(mine.player.peak, 1216);
  assert.equal(mine.longestWar, 17);
  assert.equal(mine.greatestAdvance, 4);
  assert.deepEqual(mine.personal, { favourite: "wolf", recruited: 4, kingsRevived: 1, coinsStolen: 2, possessions: 3 });
  const theirs = profile(db, viewer, "TESTB")!;
  assert.equal(theirs.greatestAdvance, 5);
  assert.equal(theirs.player.losses, 1);
  assert.ok(!("personal" in theirs));
  assert.doesNotMatch(JSON.stringify(theirs), /"id"|knight|recruit|possession|stolen|statistics/i);
});

test("ranked admission requires distinct active accounts and the server's fixed rules", t => {
  const { db, store, count } = fixture(t);
  for (const red of ["a", "missing"]) {
    assert.throws(() => store.begin(DEFAULT_SETTINGS, { ...pair, red }), /active/);
  }
  assert.throws(() => store.begin({ ...DEFAULT_SETTINGS, width: 12 }, pair), /mismatch/);
  const alternate = new WarResults(db, { ...DEFAULT_SETTINGS, width: 12 });
  assert.ok(alternate.begin(alternate.rankedSettings, pair));
  assert.throws(() => new WarResults(db, { ...DEFAULT_SETTINGS, startingCoins: { gold: 12, red: 3 } }));
  assert.throws(() => new WarResults(db, { ...DEFAULT_SETTINGS, orderSeconds: 0 }));
  db.exec("UPDATE accounts SET status='suspended' WHERE id='b'");
  assert.throws(() => store.begin(DEFAULT_SETTINGS, pair), /active/);
  assert.equal(count(), 0);
});

test("one transaction records both players, supports safe retries and follows accounts across side swaps", t => {
  const { db, store, count } = fixture(t);
  const first = store.begin(DEFAULT_SETTINGS, pair);
  db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON war_players WHEN new.side='red'
    BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
  assert.throws(() => store.finish(first, victory, 1, 0), /simulated failure/);
  assert.equal(count(), 0);
  assert.equal(store.standing("a").played, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM war_players").get()!.n, 0);
  db.exec("DROP TRIGGER fail_second");
  assert.ok(store.finish(first, victory, 1, 0));
  assert.equal(store.finish(first, victory, 1, 0), false);
  assert.equal(count(), 1);
  assert.deepEqual(store.standing("a"), {
    played: 1, provisional: true, wins: 1, draws: 0, losses: 0, rating: 1216, peak: 1216,
  });
  assert.equal(store.standing("b").rating, 1184);
  const second = store.begin(DEFAULT_SETTINGS, { gold: "b", red: "a" });
  assert.ok(store.finish(second, { winner: "gold", reason: "capture" }, 2, -1));
  assert.equal(store.standing("a").peak, 1216);
  assert.equal(store.standing("a").losses, 1);
  const row = db.prepare("SELECT * FROM war_players WHERE war_id=? AND side='red'").get(second.id)!;
  assert.equal(row.account_id, "a");
  assert.equal(row.rating_before, 1216);
  assert.equal(row.rating_after, store.standing("a").rating);
  assert.equal(store.standing("a").rating + store.standing("b").rating, 2400);
});

test("only ranked wars advance provisional status, and a territorial stalemate scores a victory", t => {
  const { store } = fixture(t);
  assert.throws(() => store.finish(store.begin(DEFAULT_SETTINGS, pair),
    { winner: null, reason: "stalemate" }, 2, 1), /CHECK constraint/);
  const results: Outcome[] = [
    { winner: "gold", reason: "sea" }, { winner: null, reason: "draw" },
    { winner: null, reason: "stalemate" }, { winner: "red", reason: "stalemate" },
    { winner: "gold", reason: "disconnect" },
  ];
  for (const [i, result] of results.entries()) {
    const front = result.reason === "stalemate" && result.winner ? -1 : 0;
    store.finish(store.begin(DEFAULT_SETTINGS), result, 1, front);
    assert.equal(store.standing("a").played, i);
    store.finish(store.begin(DEFAULT_SETTINGS, pair), result, 1, front);
    assert.equal(store.standing("a").provisional, i < 4);
  }
  const gold = store.standing("a");
  assert.deepEqual([gold.played, gold.wins, gold.losses, gold.draws], [5, 2, 1, 2]);
  assert.equal(store.standing("b").wins, 1);
});

test("per-side balance counters survive a shift without saving the activation log", t => {
  const { db, store } = fixture(t);
  const war = store.begin(DEFAULT_SETTINGS);
  const gold = createUnit("gold", "leprechaun", 1, 1);
  const red = createUnit("red", "king", 0, 1);
  war.stats.turn([
    { kind: "steal", actor: gold, king: red },
    { kind: "loot", actor: gold, body: { x: 1, y: 2 } },
    { kind: "possess", actor: createUnit("red", "ghost", 1, 1), target: gold },
    { kind: "kingFall", actor: red },
    { kind: "revive", actor: createUnit("red", "priest", 2, 1), target: red },
  ]);
  war.stats.turn([{ kind: "shift", gain: -3, banked: [], lost: [] }]);
  store.finish(war, { winner: "red", reason: "concession" }, 2, -3);
  const stats = db.prepare("SELECT statistics FROM war_players ORDER BY side").all()
    .map(row => JSON.parse(String(row.statistics)));
  assert.equal(stats[0].coinsStolen, 1);
  assert.equal(stats[0].coinsLooted, 1);
  assert.equal(stats[1].possessions, 1);
  assert.equal(stats[1].kingsFallen, 1);
  assert.equal(stats[1].kingsRevived, 1);
  assert.equal(stats[1].greatestAdvance, 3);
  assert.equal(stats[0].greatestAdvance, 0);
  assert.doesNotMatch(JSON.stringify(stats), /actor|events|target/);
});

test("a server-paired Match scores once even when the recording is too large to keep", t => {
  const { db, store, count } = fixture(t);
  const archive = new ReplayArchive({ archiveBytes: 1, recordingBytes: 1 });
  const make = (hasPlayer = true) => new Match(DEFAULT_SETTINGS, 0, undefined, archive, undefined,
    { store, ranked: pair, hasPlayer: () => hasPlayer });
  const abandoned = make(false);
  abandoned.advanceTo(1_000_000);
  const game = make();
  assert.equal(count(), 0);
  game.advanceTo(1_000_000);
  assert.equal(game.timing.finished, true);
  assert.deepEqual(game.ratingChanges?.gold, { before: 1200, rating: 1200, provisional: true });
  assert.equal(game.replay, undefined);
  assert.equal(store.standing("a").draws, 1);
  game.awardForfeit("red");
  assert.equal(count(), 1);
  const saved = db.prepare("SELECT * FROM wars").get()!;
  assert.equal(saved.reason, "stalemate");
  assert.equal(saved.turns, stalemateLimit(DEFAULT_SETTINGS));
  assert.equal(saved.rounds, 1);
  for (const reason of ["concession", "disconnect"] as const) {
    const next = make();
    next.awardForfeit("red", reason);
    next.awardForfeit("gold");
    assert.equal(next.ratingChanges?.red.rating, store.standing("b").rating);
    assert.equal(db.prepare("SELECT winner FROM wars WHERE reason = ?").get(reason)?.winner, "red");
  }
  assert.equal(store.standing("b").wins, 2);
  assert.equal(count(), 3);
});
