import { closeSync, mkdirSync, openSync, statSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { migrations } from "./migrations.js";

const applicationId = 0x43524654; // CRFT

// Keep the write lock short. All work inside the callback must be synchronous.
export function write<T>(db: DatabaseSync, change: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = change();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function migrate(db: DatabaseSync) {
  write(db, () => {
    const id = db.prepare("PRAGMA application_id").get()!.application_id;
    const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    if (id !== applicationId) {
      if (id || version || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
        throw new Error("Expected an empty file or a Crownfront database.");
      }
      db.exec("PRAGMA application_id = " + applicationId);
    }
    if (version < 0 || version > migrations.length) {
      throw new Error("Unsupported Crownfront schema version " + version + ". Check the application release.");
    }
    for (let i = version; i < migrations.length; i++) {
      db.exec(migrations[i]!);
      db.exec("PRAGMA user_version = " + (i + 1));
    }
  });
}

// Opening is explicit. Starting a game, LAN server or Arena needs no database.
export function openDatabase(path: string) {
  if (!path.trim()) throw new Error("Missing Crownfront database path.");
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    closeSync(openSync(path, "a", 0o600));
  }
  const db = new DatabaseSync(path, { timeout: 3000, enableForeignKeyConstraints: true });
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// The service and release checks must never bootstrap a missing database or
// migrate a live one as a side effect of starting a different release.
export function openOnlineDatabase(path: string | undefined, readOnly = false) {
  if (!path || !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Set CROWNFRONT_DB to an existing absolute database path.");
  }
  const db = new DatabaseSync(path, { readOnly, timeout: 3000, enableForeignKeyConstraints: true });
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    if (db.prepare("PRAGMA application_id").get()!.application_id !== applicationId ||
        db.prepare("PRAGMA user_version").get()!.user_version !== migrations.length) {
      throw new Error("Account database is incompatible with this release. Check the schema before switching.");
    }
    if (db.prepare("PRAGMA quick_check").get()!.quick_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get()) {
      throw new Error("Account database integrity check failed.");
    }
    if (!db.prepare("SELECT 1 FROM accounts WHERE role = 'admin' AND status = 'active'").get()) {
      throw new Error("An active administrator is required before enabling online accounts.");
    }
    // A matching version number alone cannot guarantee the result tables exist.
    db.prepare(`SELECT w.id, p.rating_after, r.rating FROM wars w
      JOIN war_players p ON p.war_id = w.id LEFT JOIN ratings r ON r.account_id = p.account_id LIMIT 0`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// Back up the schema as it is, even before an upgrade. Never run migrations
// or create a missing source when an operator requests a snapshot.
export async function backupDatabase(source: string, destination: string) {
  const db = new DatabaseSync(source, { readOnly: true, timeout: 3000 });
  try {
    if (db.prepare("PRAGMA application_id").get()!.application_id !== applicationId) {
      throw new Error("Expected a Crownfront database.");
    }
    closeSync(openSync(destination, "wx", 0o600));
    await backup(db, destination);
  } finally {
    db.close();
  }
}
