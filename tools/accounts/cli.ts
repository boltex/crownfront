import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { Accounts, checkUsername, registrationMode } from "../../server/accounts/accounts.js";
import { backupDatabase, openDatabase } from "../../server/database/database.js";

const usage = `Crownfront local accounts
  npm run accounts -- init
  npm run accounts -- status
  npm run accounts -- bootstrap <admin>
  npm run accounts -- invite <admin>
  npm run accounts -- invitations <admin>
  npm run accounts -- revoke <admin> <invitation-id>
  npm run accounts -- recover <admin> <player>
  npm run accounts -- players <admin>
  npm run accounts -- suspend <admin> <player>
  npm run accounts -- restore <admin> <player>
  npm run accounts -- sign-out <admin> <player>
  npm run accounts -- register <player>
  npm run accounts -- backup <new-file.sqlite>

Passwords and invitation codes are entered at hidden prompts.
Set CROWNFRONT_DB to choose a database file (default data/crownfront.sqlite).
CROWNFRONT_REGISTRATION accepts closed, invite (default) or open.`;

// Let readline handle raw mode, paste and backspace, but discard its echo.
// Never accept secrets in arguments or through a redirected input stream.
async function secret(label: string) {
  if (!process.stdin.isTTY) throw new Error("Run this command in an interactive terminal.");
  const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const terminal = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const cancel = new AbortController();
  terminal.on("SIGINT", () => cancel.abort());
  terminal.on("close", () => cancel.abort());
  process.stderr.write(label + " (hidden): ");
  try {
    return await terminal.question("", { signal: cancel.signal });
  } finally {
    terminal.close();
    process.stderr.write("\n");
  }
}

async function newPassword() {
  const password = await secret("New password, 15 to 128 characters");
  if (password !== await secret("Repeat password")) throw new Error("Passwords do not match.");
  return password;
}

async function main(args: string[]) {
  const [command, name, id] = args;
  if (!command || command === "--help") return console.log(usage);
  const counts = new Map([["init", 1], ["status", 1], ["bootstrap", 2], ["invite", 2],
    ["invitations", 2], ["revoke", 3], ["recover", 3], ["register", 2], ["backup", 2],
    ["players", 2], ["suspend", 3], ["restore", 3], ["sign-out", 3]]);
  if (args.length !== counts.get(command)) throw new Error(usage);

  const mode = registrationMode(process.env.CROWNFRONT_REGISTRATION);
  const path = process.env.CROWNFRONT_DB ?? "data/crownfront.sqlite";
  if (!path.trim() || path === ":memory:") throw new Error("Choose a persistent SQLite file.");
  if (!existsSync(path) && command !== "init" && command !== "bootstrap") {
    throw new Error("Database missing. Check CROWNFRONT_DB or run the init command.");
  }
  if (command === "backup") {
    if (!name?.endsWith(".sqlite")) throw new Error("Choose a new file ending in .sqlite.");
    await backupDatabase(path, name);
    return console.log("Backup saved:", resolve(name));
  }
  const db = openDatabase(path);
  try {
    const accounts = new Accounts(db, mode);
    if (command === "init" || command === "status") {
      console.log("Database:", resolve(path));
      console.log("Schema:", db.prepare("PRAGMA user_version").get()!.user_version);
      console.log("Registration:", mode);
      console.log("Accounts:", db.prepare("SELECT count(*) AS n FROM accounts").get()!.n);
      return;
    }
    if (!name) throw new Error(usage);
    checkUsername(name);
    if (command === "bootstrap") {
      const admin = await accounts.bootstrap(name, await newPassword());
      return console.log("Created administrator", admin.username);
    }
    if (command === "register") {
      if (mode === "closed") throw new Error("Registration is closed.");
      const code = mode === "invite" ? await secret("Invitation code") : "";
      const player = await accounts.register(name, await newPassword(), code);
      return console.log("Registered player", player.username);
    }
    const password = await secret("Administrator password");
    if (command === "invite") {
      const invite = await accounts.invite(name, password);
      console.log("Invitation #" + invite.id, "expires", new Date(invite.expiresAt).toISOString());
      console.log("Save this code now. It is shown only once.");
      console.log(invite.code);
    } else if (command === "invitations") {
      const rows = await accounts.invitations(name, password);
      console.table(rows.map(row => ({ ...row, expiresAt: new Date(Number(row.expiresAt)).toISOString() })));
    } else if (command === "players") {
      const players = await accounts.players(name, password);
      console.table(players.map(player => ({
        username: player.username, status: player.status, sessions: player.sessions.length,
        lastLogin: player.lastLoginAt === null ? "Never" : new Date(player.lastLoginAt).toISOString(),
      })));
    } else if ((command === "suspend" || command === "restore" || command === "sign-out") && id) {
      checkUsername(id);
      await accounts.manage(name, password, { action: command, player: id });
      console.log({ suspend: "Suspended", restore: "Restored", "sign-out": "Signed out" }[command], id);
    } else if (command === "recover" && id) {
      const recovery = await accounts.recoveryCode(name, password, id);
      console.log("Single-use password reset for", id, "expires", new Date(recovery.expiresAt).toISOString());
      console.log(recovery.code);
    } else if (command === "revoke") {
      if (!id || !/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error(usage);
      await accounts.revoke(name, password, Number(id));
      console.log("Revoked invitation #" + id);
    }
  } finally {
    db.close();
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : "Account command failed.");
  process.exitCode = 1;
});
