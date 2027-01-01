import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { write } from "../database/database.js";
import { codeDigest } from "./codes.js";
import { hashPassword, validPassword, verifyPassword } from "./passwords.js";

const hour = 60 * 60_000;
export const sessionLimits = {
  normal: { lifetime: 12 * hour, idle: hour },
  remembered: { lifetime: 30 * 24 * hour, idle: 7 * 24 * hour },
};

function digest(token: string) {
  return createHash("sha256").update(token).digest();
}

// Keep expiry checks identical for lookup, listing and housekeeping. Even
// active devices must sign in again at the absolute deadline.
export const expiredSessionSql = `(expires_at <= ? OR last_seen_at +
  CASE remembered WHEN 1 THEN ${sessionLimits.remembered.idle} ELSE ${sessionLimits.normal.idle} END <= ?)`;

export class Sessions {
  constructor(private db: DatabaseSync, private now = Date.now) {}

  // Only the HTTP cookie writer should receive the unmodified token.
  async login(username: string, password: string, remember = false, replace?: string) {
    if (!validPassword(password)) return;
    const row = this.db.prepare("SELECT id, password_hash FROM accounts WHERE username = ?").get(username);
    if (!row) {
      // Unknown names still pay for one password hash.
      await hashPassword(password);
      return;
    }
    if (!await verifyPassword(password, String(row.password_hash))) return;
    return write(this.db, () => {
      const now = this.now();
      // The password or account status could have changed during Argon2.
      const updated = this.db.prepare(`UPDATE accounts SET last_login_at = ?
        WHERE id = ? AND password_hash = ? AND status = 'active'`).run(now, row.id!, row.password_hash!);
      if (!updated.changes) return;
      this.db.prepare("DELETE FROM sessions WHERE " + expiredSessionSql).run(now, now);
      if (replace) this.logout(replace);
      const token = randomBytes(32).toString("base64url");
      const limits = remember ? sessionLimits.remembered : sessionLimits.normal;
      this.db.prepare(`INSERT INTO sessions
        (id, account_id, token_hash, created_at, last_seen_at, expires_at, remembered)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), row.id!, digest(token), now, now, now + limits.lifetime, Number(remember));
      return token;
    });
  }

  current(token: string, touch = true) {
    if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return;
    const now = this.now();
    const row = this.db.prepare(`SELECT s.id, account_id, username, display_name, role, last_seen_at, expires_at
      FROM sessions s JOIN accounts a ON a.id = s.account_id
      WHERE token_hash = ? AND a.status = 'active' AND NOT ${expiredSessionSql}`).get(digest(token), now, now);
    if (!row) return;
    // Polling must not force a disk write on every request.
    if (touch && now - Number(row.last_seen_at) >= 60_000) {
      this.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(now, row.id!);
    }
    return {
      id: String(row.id), expiresAt: Number(row.expires_at),
      account: { id: String(row.account_id), username: String(row.username),
        displayName: String(row.display_name), role: String(row.role) },
    };
  }

  list(token: string) {
    const session = this.current(token);
    if (!session) return;
    const now = this.now();
    const rows = this.db.prepare(`SELECT id, created_at, last_seen_at, expires_at, remembered
      FROM sessions WHERE account_id = ? AND NOT ${expiredSessionSql} ORDER BY last_seen_at DESC`)
      .all(session.account.id, now, now);
    return rows.map(row => ({
      id: row.id, current: row.id === session.id, remembered: !!row.remembered,
      createdAt: row.created_at, lastSeenAt: row.last_seen_at, expiresAt: row.expires_at,
    }));
  }

  logout(token: string) {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(digest(token));
  }

  // Device IDs are selectors, never credentials. Limit deletion to the owner.
  revoke(token: string, id: string) {
    const session = this.current(token);
    if (!session) return false;
    return !!this.db.prepare("DELETE FROM sessions WHERE account_id = ? AND id = ?")
      .run(session.account.id, id).changes;
  }

  logoutAll(token: string) {
    const session = this.current(token);
    if (!session) return false;
    this.db.prepare("DELETE FROM sessions WHERE account_id = ?").run(session.account.id);
    return true;
  }

  async changePassword(token: string, password: string, next: string) {
    const session = this.current(token);
    if (!session || !validPassword(next) || password === next) return false;
    const id = session.account.id;
    const row = this.db.prepare("SELECT password_hash FROM accounts WHERE id = ?").get(id);
    if (!row || !await verifyPassword(password, String(row.password_hash))) return false;
    const hash = await hashPassword(next);
    return write(this.db, () => {
      if (this.current(token)?.account.id !== id) return false;
      return !!this.db.prepare("UPDATE accounts SET password_hash = ? WHERE id = ? AND password_hash = ?")
        .run(hash, id, row.password_hash!).changes;
    });
  }

  // Recheck the code after hashing. The password update trigger consumes
  // the code and signs out every device in the same transaction.
  async resetPassword(code: string, next: string) {
    if (!code || code.length > 128 || !validPassword(next)) return false;
    const key = codeDigest(code);
    const lookup = this.db.prepare(`SELECT account_id FROM recovery_codes
      WHERE code_hash = ? AND expires_at > ?`);
    if (!lookup.get(key, this.now())) return false;
    const hash = await hashPassword(next);
    return write(this.db, () => {
      const row = lookup.get(key, this.now());
      if (!row) return false;
      return !!this.db.prepare(`UPDATE accounts SET password_hash = ?
        WHERE id = ? AND status = 'active' AND role = 'player'`).run(hash, row.account_id!).changes;
    });
  }
}
