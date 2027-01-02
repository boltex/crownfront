import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { backupDatabase, openDatabase, openOnlineDatabase, write } from "../../server/database/database.js";
import { migrations } from "../../server/database/migrations.js";

export function verify(path: string | undefined) {
  openOnlineDatabase(path, true).close();
}

// Stage the migration on an exclusive new snapshot. Unlike disaster recovery,
// an upgrade must preserve working invitations, recovery codes and sessions.
export async function prepareUpgrade(source: string, destination: string) {
  if (!isAbsolute(source) || !isAbsolute(destination)) throw new Error("Use absolute database paths.");
  const original = new DatabaseSync(source, { readOnly: true });
  try {
    if (original.prepare("PRAGMA user_version").get()!.user_version !== 3) {
      throw new Error("Expected an account database at schema 3.");
    }
  } finally { original.close(); }
  await backupDatabase(source, destination);
  openDatabase(destination).close();
  verify(destination);
}

// Prepare a separate recovery candidate. Never replace a live file, and
// never resurrect a session, reset code or outstanding invitation.
export async function prepareRestore(source: string, destination: string) {
  if (!isAbsolute(destination)) throw new Error("Use an absolute recovery path.");
  verify(source);
  await backupDatabase(source, destination);
  const db = openOnlineDatabase(destination);
  try {
    write(db, () => {
      db.exec("DELETE FROM sessions; DELETE FROM recovery_codes");
      db.prepare("UPDATE invitations SET revoked_at = ? WHERE used_at IS NULL AND revoked_at IS NULL").run(Date.now());
    });
  } finally { db.close(); }
  verify(destination);
}

// Retain one verified snapshot per UTC day. Repeated pre-release checks
// replace today's file atomically and cannot age out earlier days.
export async function snapshot(source: string, directory: string, now = new Date()) {
  if (!isAbsolute(directory)) throw new Error("Use an absolute backup directory.");
  verify(source);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(directory, ".pending-"));
  const name = "accounts-" + now.toISOString().slice(0, 10) + ".sqlite";
  try {
    const file = join(temporary, "snapshot.sqlite");
    await backupDatabase(source, file);
    verify(file);
    renameSync(file, join(directory, name));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  const files = readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^accounts-\d{4}-\d{2}-\d{2}\.sqlite$/.test(entry.name))
    .map(entry => entry.name).sort().reverse();
  for (const old of files.slice(14)) unlinkSync(join(directory, old));
  return name;
}

async function main() {
  const [action, source, directory] = process.argv.slice(2);
  if (action === "empty" && source && !directory) {
    // An interrupted bootstrap may have created the tables but no accounts.
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      if (db.prepare("SELECT 1 FROM accounts LIMIT 1").get()) process.exitCode = 1;
    } finally { db.close(); }
  } else if (action === "check" && source && !directory) {
    verify(source);
    console.log("Account database verified, schema " + migrations.length);
  } else if (action === "backup" && source && directory) {
    console.log("Verified snapshot", await snapshot(source, directory));
  } else if (action === "prepare-upgrade" && source && directory) {
    await prepareUpgrade(source, directory);
    console.log("Verified upgraded copy, schema " + migrations.length + ". Source unchanged.");
  } else if (action === "prepare-restore" && source && directory) {
    await prepareRestore(source, directory);
    console.log("Recovery copy verified. Review account status before switching files.");
  } else {
    throw new Error("Expected check <database>, backup <database> <directory>, prepare-upgrade or prepare-restore <source> <new-file>.");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : "Account maintenance failed.");
    process.exitCode = 1;
  });
}
