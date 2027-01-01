import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Accounts } from "../server/accounts/accounts.js";
import { Sessions } from "../server/accounts/sessions.js";
import { openDatabase, openOnlineDatabase } from "../server/database/database.js";
import { prepareRestore, snapshot, verify } from "../tools/accounts/maintenance.js";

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
