import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Accounts, checkUsername, registrationMode } from "../server/accounts/accounts.js";
import { hashPassword, validPassword, verifyPassword } from "../server/accounts/passwords.js";
import { backupDatabase, openDatabase } from "../server/database/database.js";
import { migrations } from "../server/database/migrations.js";

const password = "a test passphrase 🏰";
const admin = "Founder";

function temporaryFile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "crownfront-accounts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "test.sqlite");
}

function database(t: TestContext) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  return db;
}

test("a previous schema upgrades once and keeps its accounts through backup and restore", async t => {
  const file = temporaryFile(t);
  const original = new DatabaseSync(file);
  // Build an actual v1 fixture, independent of later tables and triggers.
  original.exec("PRAGMA application_id = 0x43524654; PRAGMA user_version = 1");
  original.exec(migrations[0]!);
  const first = await new Accounts(original).bootstrap(admin, password);
  original.close();
  const before = file + ".before.sqlite";
  await backupDatabase(file, before);
  const snapshot = new DatabaseSync(before, { readOnly: true });
  assert.equal(snapshot.prepare("PRAGMA user_version").get()!.user_version, 1);
  snapshot.close();

  const upgraded = openDatabase(file);
  assert.equal(upgraded.prepare("PRAGMA user_version").get()!.user_version, migrations.length);
  assert.equal(upgraded.prepare("PRAGMA foreign_keys").get()!.foreign_keys, 1);
  const invite = await new Accounts(upgraded).invite(admin, password);
  const copy = file + ".backup.sqlite";
  await backupDatabase(file, copy);
  await assert.rejects(backupDatabase(file, copy), /EEXIST/);
  upgraded.close();

  const restored = openDatabase(copy);
  try {
    assert.equal(restored.prepare("SELECT id FROM accounts").get()!.id, first.id);
    await new Accounts(restored).register("Knight", password, invite.code);
    assert.equal(restored.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
  } finally {
    restored.close();
  }
});

test("opening a foreign or newer database refuses to modify it", t => {
  const file = temporaryFile(t);
  const other = new DatabaseSync(file);
  other.exec("CREATE TABLE unrelated (value TEXT)");
  other.close();
  assert.throws(() => openDatabase(file), /Crownfront database/);
  const future = openDatabase(file + ".future");
  future.exec("PRAGMA user_version = 999");
  future.close();
  assert.throws(() => openDatabase(file + ".future"), /Unsupported/);
  const check = new DatabaseSync(file);
  assert.equal(check.prepare("PRAGMA application_id").get()!.application_id, 0);
  check.close();
});

test("Argon2id salts are unique, passwords preserve spaces and Unicode, malformed hashes fail closed", async () => {
  const hash = await hashPassword(password);
  assert.match(hash, /^\$argon2id\$/);
  assert.notEqual(hash, await hashPassword(password));
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword(password + " ", hash), false);
  assert.equal(await verifyPassword(password, hash + "x"), false);
  assert.equal(await verifyPassword(password, hash.replace("m=", "m=999")), false);
  for (const length of [14, 15, 128, 129]) {
    assert.equal(validPassword("👑".repeat(length)), length >= 15 && length <= 128);
  }
  await assert.rejects(hashPassword("short"), /15 to 128/);
  await assert.rejects(hashPassword(password + "\ud800"), /15 to 128/);
});

test("usernames are restricted to 3–20 ASCII letters, digits, underscores and hyphens", () => {
  for (const name of ["ab", "a".repeat(21), "two names", "Knight!", "Élf", "a'b", "abc\n"]) {
    assert.throws(() => checkUsername(name), /username/);
  }
  for (const name of ["Elf", "Keeper_2-a", "X".repeat(20)]) checkUsername(name);
});

test("bootstrap can only run once, even if two operators race", async t => {
  const db = database(t);
  const accounts = new Accounts(db, "closed");
  const results = await Promise.allSettled([accounts.bootstrap("Gold", password), accounts.bootstrap("Red", password)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  db.exec("UPDATE accounts SET status = 'disabled'");
  await assert.rejects(accounts.bootstrap(admin, password), /empty database/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM accounts").get()!.n, 1);
});

test("invite-only is the default, closed blocks valid codes and open creates only players", async t => {
  const db = database(t);
  assert.equal(registrationMode("invite"), "invite");
  assert.throws(() => registrationMode("typo"));
  const open = new Accounts(db, "open");
  await assert.rejects(open.register("Player", password), /Bootstrap/);
  const accounts = new Accounts(db);
  await accounts.bootstrap(admin, password);
  await assert.rejects(accounts.register("Player", password), /Invitation/);
  const invite = await accounts.invite(admin, password);
  await assert.rejects(new Accounts(db, "closed").register("Player", password, invite.code), /closed/);
  const player = await open.register("Player", password);
  assert.equal(player.role, "player");
  assert.equal(player.displayName, "Player");
  assert.deepEqual(Object.keys(player).sort(), ["displayName", "id", "role", "username"]);
  await assert.rejects(accounts.invite("Player", password), /administrator/);
  await assert.rejects(accounts.invitations("Player", password), /administrator/);
  await assert.rejects(accounts.revoke("Player", password, invite.id), /administrator/);
  await assert.rejects(accounts.invite(admin, password + "?"), /administrator/);
  db.exec("UPDATE accounts SET status = 'suspended' WHERE role = 'admin'");
  await assert.rejects(accounts.invite(admin, password), /administrator/);
});

test("failed signups preserve the code and successful redemption records only its digest and IDs", async t => {
  const db = database(t);
  const accounts = new Accounts(db);
  const founder = await accounts.bootstrap(admin, password);
  const invite = await accounts.invite(admin.toUpperCase(), password);
  assert.match(invite.code, /^CF-(?:[A-Z2-9]{4}-){5}[A-Z2-9]{4}$/);
  await assert.rejects(accounts.register("founder", password, invite.code), /unavailable/);
  await assert.rejects(accounts.register("Archer", "short", invite.code), /15 to 128/);
  await assert.rejects(accounts.register("Archer", password, "other"), /Invitation/);
  const player = await accounts.register("Archer", password, invite.code.toLowerCase().replaceAll("-", ""));
  await assert.rejects(accounts.register("Elf", password, invite.code), /Invitation/);
  const row = db.prepare("SELECT * FROM invitations").get()!;
  assert.equal(row.created_by, founder.id);
  assert.equal(row.used_by, player.id);
  assert.equal((row.code_hash as Uint8Array).length, 32);
  assert.ok(!Object.values(row).includes(invite.code));
  const [entry] = await accounts.invitations(admin, password);
  assert.equal(entry!.status, "used");
  assert.equal(entry!.usedBy, "Archer");
  assert.ok(!("code_hash" in entry!));
});

test("two connections racing for the last code create exactly one player", async t => {
  const file = temporaryFile(t);
  const a = openDatabase(file), b = openDatabase(file);
  try {
    const first = new Accounts(a);
    await first.bootstrap(admin, password);
    const { code } = await first.invite(admin, password);
    const results = await Promise.allSettled([
      first.register("Knight", password, code), new Accounts(b).register("Witch", password, code),
    ]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(a.prepare("SELECT count(*) AS n FROM accounts WHERE role='player'").get()!.n, 1);
  } finally {
    a.close();
    b.close();
  }
});

test("failure to mark a code used rolls back the account insert as well", async t => {
  const db = database(t);
  const accounts = new Accounts(db);
  await accounts.bootstrap(admin, password);
  const { code } = await accounts.invite(admin, password);
  db.exec(`CREATE TRIGGER unavailable BEFORE UPDATE ON invitations BEGIN
    SELECT RAISE(ABORT, 'simulated write failure');
  END`);
  await assert.rejects(accounts.register("Knight", password, code), /simulated write failure/);
  db.exec("DROP TRIGGER unavailable");
  assert.equal((await accounts.register("Knight", password, code)).username, "Knight");
});

test("revoked codes and codes expiring during hashing cannot create a player", async t => {
  const db = database(t);
  let now = 1000;
  const accounts = new Accounts(db, "invite", () => now);
  await accounts.bootstrap(admin, password);
  const revoked = await accounts.invite(admin, password);
  await accounts.revoke(admin, password, revoked.id);
  await assert.rejects(accounts.register("Archer", password, revoked.code), /Invitation/);
  const expires = await accounts.invite(admin, password);
  assert.equal(expires.expiresAt, now + 7 * 86400000);
  const pending = accounts.register("Archer", password, expires.code);
  now = expires.expiresAt;
  await assert.rejects(pending, /Invitation/);
  const list = await accounts.invitations(admin, password);
  assert.deepEqual(list.map(entry => entry.status), ["expired", "revoked"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM accounts").get()!.n, 1);
});
