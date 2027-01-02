import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Accounts } from "../server/accounts/accounts.js";
import { Sessions } from "../server/accounts/sessions.js";
import { openDatabase, openOnlineDatabase } from "../server/database/database.js";
import { migrations } from "../server/database/migrations.js";
import { WarResults } from "../server/results.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import { prepareRestore, prepareUpgrade, snapshot, verify } from "../tools/accounts/maintenance.js";

test("an offline v3 upgrade preserves sessions, invitations and identities, and ranked results survive reopening", async t => {
  const root = mkdtempSync(join(tmpdir(), "crownfront-upgrade-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const original = join(root, "original.sqlite");
  const copy = join(root, "candidate.sqlite");
  const legacy = new DatabaseSync(original);
  legacy.exec("PRAGMA application_id=0x43524654; PRAGMA user_version=3");
  for (const sql of migrations.slice(0, 3)) legacy.exec(sql);
  const accounts = new Accounts(legacy);
  const password = "only for migration testing";
  const keeper = await accounts.bootstrap("Keeper", password);
  const invite = await accounts.invite("Keeper", password);
  const token = await new Sessions(legacy).login("Keeper", password, true);
  legacy.close();
  assert.throws(() => verify(original), /incompatible/);
  await assert.rejects(prepareUpgrade(original, original), /EEXIST/);
  await prepareUpgrade(original, copy);
  await assert.rejects(prepareUpgrade(original, copy), /EEXIST/);
  assert.throws(() => verify(original), /incompatible/);
  const upgraded = openOnlineDatabase(copy);
  try {
    assert.equal(new Sessions(upgraded).current(token!)?.account.id, keeper.id);
    const player = await new Accounts(upgraded).register("Player", password, invite.code);
    const store = new WarResults(upgraded);
    const war = store.begin(DEFAULT_SETTINGS, { gold: keeper.id, red: player.id });
    store.finish(war, { winner: "red", reason: "regicide" }, 1, 0);
  } finally { upgraded.close(); }
  const reopened = openOnlineDatabase(copy, true);
  try {
    assert.equal(new WarResults(reopened).standing(keeper.id).rating, 1184);
    assert.equal(reopened.prepare("SELECT count(*) AS n FROM war_players").get()!.n, 2);
  } finally { reopened.close(); }
});

test("online startup refuses a missing, empty or incompatible database without upgrading it", t => {
  const dir = mkdtempSync(join(tmpdir(), "crownfront-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "accounts.sqlite");
  for (const file of [undefined, ":memory:", "relative.sqlite", path]) assert.throws(() => openOnlineDatabase(file));
  assert.equal(existsSync(path), false);
  const db = openDatabase(path);
  try {
    assert.throws(() => verify(path), /administrator/);
    db.exec("PRAGMA user_version = 2");
    assert.throws(() => verify(path), /incompatible/);
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 2);
  } finally { db.close(); }
});

test("daily backups survive restart, restore to a new path, and retain 14 verified days", async t => {
  const root = mkdtempSync(join(tmpdir(), "crownfront-backup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "live.sqlite");
  const backups = join(root, "backups");
  const db = openDatabase(source);
  const password = "disposable administrator";
  let token: string | undefined;
  try {
    await new Accounts(db).bootstrap("Keeper", password);
    await new Accounts(db).invite("Keeper", password);
    token = await new Sessions(db).login("Keeper", password, true);
    for (let day = 1; day <= 15; day++) await snapshot(source, backups, new Date(Date.UTC(2026, 0, day)));
    writeFileSync(join(backups, "manual.sqlite"), "keep");
    await snapshot(source, backups, new Date("2026-01-15T20:00:00Z"));
    assert.equal(readdirSync(backups).length, 15);
    assert.ok(!existsSync(join(backups, "accounts-2026-01-01.sqlite")));
    assert.ok(existsSync(join(backups, "manual.sqlite")));
  } finally { db.close(); }
  const restored = join(root, "restored.sqlite");
  const latest = join(backups, "accounts-2026-01-15.sqlite");
  await assert.rejects(prepareRestore(latest, source), /EEXIST/);
  await prepareRestore(latest, restored);
  for (const file of [source, restored]) {
    const reopened = openOnlineDatabase(file);
    try {
      const sessions = new Sessions(reopened);
      assert.equal(sessions.current(token!)?.account.username, file === source ? "Keeper" : undefined);
      assert.equal((await new Accounts(reopened).invitations("Keeper", password))[0]!.status,
        file === source ? "pending" : "revoked");
      assert.ok(await sessions.login("Keeper", password));
    } finally { reopened.close(); }
  }
});
