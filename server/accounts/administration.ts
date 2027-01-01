import type { DatabaseSync } from "node:sqlite";
import type { AdminChange, AdminOverview, AdminResult, PlayerSummary } from "../../shared/admin.js";
import { issueInvitation, listInvitations, revokeInvitation } from "./invitations.js";
import { codeDigest, newCode } from "./codes.js";
import { expiredSessionSql } from "./sessions.js";

export class AdminError extends Error {}

export function parseAdminChange(input: Record<string, unknown>): AdminChange | undefined {
  const { action, player, sessionId, invitationId } = input;
  if (action === "invite") return { action };
  if (action === "revoke-invitation" && typeof invitationId === "number" &&
      Number.isSafeInteger(invitationId) && invitationId > 0) return { action, invitationId };
  if (typeof player !== "string" || !/^[a-zA-Z0-9_-]{3,20}$/.test(player)) return;
  if (action === "revoke-session" && typeof sessionId === "string" && sessionId.length === 36) {
    return { action, player, sessionId };
  }
  if (action === "suspend" || action === "restore" || action === "sign-out" || action === "recover") {
    return { action, player };
  }
}

// Called only after checking an active administrator. Fetch all live sessions
// in one pass and use the same idle and absolute limits as authentication.
export function listPlayers(db: DatabaseSync, now: number) {
  const players = new Map<string, PlayerSummary>();
  for (const row of db.prepare(`SELECT id, username, status, last_login_at FROM accounts
      WHERE role = 'player' ORDER BY username`).all()) {
    players.set(String(row.id), {
      username: String(row.username), status: row.status as PlayerSummary["status"],
      lastLoginAt: row.last_login_at === null ? null : Number(row.last_login_at), sessions: [],
    });
  }
  for (const row of db.prepare(`SELECT account_id, id, created_at, last_seen_at, remembered FROM sessions
      WHERE NOT ${expiredSessionSql} ORDER BY last_seen_at DESC`).all(now, now)) {
    players.get(String(row.account_id))?.sessions.push({
      id: String(row.id), lastSeenAt: Number(row.last_seen_at), createdAt: Number(row.created_at), remembered: !!row.remembered,
    });
  }
  return [...players.values()];
}

export function overview(db: DatabaseSync, now: number): AdminOverview {
  return { players: listPlayers(db, now), invitations: listInvitations(db, now) };
}

// The operator verifies the player's identity privately. Reissuing replaces
// the previous code. Only the digest persists after this response.
export function issueRecovery(db: DatabaseSync, admin: string, player: string, now: number) {
  const target = db.prepare(`SELECT id FROM accounts
    WHERE username = ? AND role = 'player' AND status = 'active'`).get(player);
  if (!target) throw new AdminError("An active player account is required.");
  const code = newCode("RESET");
  const expiresAt = now + 15 * 60_000;
  db.prepare(`INSERT INTO recovery_codes(account_id, code_hash, created_by, expires_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET code_hash = excluded.code_hash,
    created_by = excluded.created_by, expires_at = excluded.expires_at`)
    .run(target.id!, codeDigest(code), admin, expiresAt);
  return { code, expiresAt };
}

// Run inside the administrator's write transaction. Recheck target role and
// status here so an old confirmation cannot undo a more recent decision.
export function applyAdminChange(db: DatabaseSync, admin: string, now: number, change: AdminChange): AdminResult {
  switch (change.action) {
    case "invite": return issueInvitation(db, admin, now);
    case "revoke-invitation":
      if (!revokeInvitation(db, change.invitationId, now)) throw new AdminError("No pending invitation with that ID.");
      return { done: true };
    case "recover": return issueRecovery(db, admin, change.player, now);
  }

  const target = db.prepare("SELECT id, status FROM accounts WHERE username = ? AND role = 'player'").get(change.player);
  if (!target || target.status !== (change.action === "restore" ? "suspended" : "active")) {
    throw new AdminError("That player or action is unavailable. Refresh the list.");
  }
  switch (change.action) {
    case "suspend":
    case "restore":
      // The database trigger invalidates all sessions and recovery codes on suspension.
      db.prepare("UPDATE accounts SET status = ? WHERE id = ?")
        .run(change.action === "suspend" ? "suspended" : "active", target.id!);
      break;
    case "sign-out":
      db.prepare("DELETE FROM sessions WHERE account_id = ?").run(target.id!);
      break;
    case "revoke-session":
      if (!db.prepare("DELETE FROM sessions WHERE account_id = ? AND id = ?").run(target.id!, change.sessionId).changes) {
        throw new AdminError("Session unavailable. Refresh the list.");
      }
      break;
  }
  return { done: true };
}
