import type { DatabaseSync } from "node:sqlite";
import type { InvitationSummary } from "../../shared/admin.js";
import { codeDigest, newCode } from "./codes.js";

const lifetime = 7 * 24 * 60 * 60 * 1000;

// Call from a write transaction after verifying the administrator.
export function issueInvitation(db: DatabaseSync, adminId: string, now: number) {
  const code = newCode("CF");
  const expiresAt = now + lifetime;
  const result = db.prepare(`INSERT INTO invitations (code_hash, created_by, created_at, expires_at)
    VALUES (?, ?, ?, ?)`).run(codeDigest(code), adminId, now, expiresAt);
  return { id: Number(result.lastInsertRowid), code, expiresAt };
}

export function availableInvitation(db: DatabaseSync, code: string, now: number) {
  if (typeof code !== "string" || !code || code.length > 128) return;
  return db.prepare(`SELECT id FROM invitations WHERE code_hash = ? AND expires_at > ?
    AND used_at IS NULL AND revoked_at IS NULL`).get(codeDigest(code), now)?.id;
}

export function revokeInvitation(db: DatabaseSync, id: number, now: number) {
  const result = db.prepare(`UPDATE invitations SET revoked_at = ? WHERE id = ?
    AND expires_at > ? AND used_at IS NULL AND revoked_at IS NULL`).run(now, id, now);
  return !!result.changes;
}

export function listInvitations(db: DatabaseSync, now: number) {
  return db.prepare(`SELECT i.id, creator.username AS creator, i.expires_at AS expiresAt,
    player.username AS usedBy, CASE WHEN i.used_at IS NOT NULL THEN 'used'
    WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.expires_at <= ? THEN 'expired'
    ELSE 'pending' END AS status
    FROM invitations i JOIN accounts creator ON creator.id = i.created_by
    LEFT JOIN accounts player ON player.id = i.used_by ORDER BY i.id DESC`).all(now) as InvitationSummary[];
}
