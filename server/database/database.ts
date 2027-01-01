import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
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
