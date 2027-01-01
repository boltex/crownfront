import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { write } from "../database/database.js";
import { availableInvitation, issueInvitation, listInvitations, revokeInvitation } from "./invitations.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { codeDigest, newCode } from "./codes.js";

export type Registration = "closed" | "invite" | "open";
export function registrationMode(value = "invite"): Registration {
  if (value === "closed" || value === "invite" || value === "open") return value;
  throw new Error("CROWNFRONT_REGISTRATION must be closed, invite or open.");
}

export class RegistrationError extends Error {}

export function checkUsername(name: string) {
  if (typeof name !== "string" || !/^[a-zA-Z0-9_-]{3,20}$/.test(name)) {
    throw new RegistrationError("Use 3 to 20 letters (A-Z), digits, underscores or hyphens for the username.");
  }
}

// Local administration and registration. No browser, game or session state
// belongs here. Never return password hashes from an account operation.
export class Accounts {
  constructor(private db: DatabaseSync, private mode: Registration = "invite", private now = Date.now) {}

  private insert(username: string, hash: string, role: "admin" | "player", now: number) {
    const id = randomUUID();
    const result = this.db.prepare(`INSERT INTO accounts
      (id, username, display_name, role, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING`)
      .run(id, username, username, role, hash, now);
    if (!result.changes) throw new RegistrationError("That username is unavailable.");
    return { id, username, displayName: username, role };
  }

  // Only the local operator can bootstrap. A suspended administrator still
  // counts, and two concurrent bootstraps cannot both succeed.
  async bootstrap(username: string, password: string) {
    checkUsername(username);
    const hash = await hashPassword(password);
    return write(this.db, () => {
      if (this.db.prepare("SELECT 1 FROM accounts LIMIT 1").get()) {
        throw new Error("Administrator bootstrap requires an empty database.");
      }
      return this.insert(username, hash, "admin", this.now());
    });
  }

  private invitation(code: string, now: number) {
    if (this.mode === "open" && !code) return;
    const id = availableInvitation(this.db, code, now);
    if (!id) throw new RegistrationError("Invitation invalid, expired or already used.");
    return id;
  }

  async register(username: string, password: string, code = "") {
    if (this.mode === "closed") throw new RegistrationError("Registration is closed.");
    checkUsername(username);
    if (!this.db.prepare("SELECT 1 FROM accounts WHERE role = 'admin'").get()) {
      throw new RegistrationError("Bootstrap the administrator before registering players.");
    }
    // Reject invalid codes cheaply. Hash outside the transaction, then check
    // again under the writer lock in case someone redeemed or revoked it.
    this.invitation(code, this.now());
    const hash = await hashPassword(password);
    return write(this.db, () => {
      const now = this.now();
      const id = this.invitation(code, now);
      const account = this.insert(username, hash, "player", now);
      if (id) {
        this.db.prepare("UPDATE invitations SET used_at = ?, used_by = ? WHERE id = ?")
          .run(now, account.id, id);
      }
      return account;
    });
  }

  private async asAdmin<T>(name: string, password: string, action: (id: string, now: number) => T) {
    const info = this.db.prepare("SELECT id, password_hash FROM accounts WHERE username = ?").get(name);
    const denied = "Active administrator credentials required.";
    if (!info || !await verifyPassword(password, String(info.password_hash))) throw new Error(denied);
    return write(this.db, () => {
      const admin = this.db.prepare(`SELECT id FROM accounts WHERE id = ? AND password_hash = ?
        AND role = 'admin' AND status = 'active'`).get(info.id!, info.password_hash!);
      if (!admin) throw new Error(denied);
      return action(String(admin.id), this.now());
    });
  }

  invite(admin: string, password: string) {
    return this.asAdmin(admin, password, (id, now) => issueInvitation(this.db, id, now));
  }

  invitations(admin: string, password: string) {
    return this.asAdmin(admin, password, (_, now) => listInvitations(this.db, now));
  }

  revoke(admin: string, password: string, invitationId: number) {
    return this.asAdmin(admin, password, (_, now) => revokeInvitation(this.db, invitationId, now));
  }

  // The operator verifies the player's identity privately before issuing a
  // code. Reissuing replaces the old code and never discloses the password.
  recoveryCode(admin: string, password: string, player: string) {
    checkUsername(player);
    return this.asAdmin(admin, password, (id, now) => {
      const target = this.db.prepare(`SELECT id FROM accounts
        WHERE username = ? AND role = 'player' AND status = 'active'`).get(player);
      if (!target) throw new Error("An active player account is required.");
      const code = newCode("RESET");
      const expiresAt = now + 15 * 60_000;
      this.db.prepare(`INSERT INTO recovery_codes(account_id, code_hash, created_by, expires_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET code_hash = excluded.code_hash,
        created_by = excluded.created_by, expires_at = excluded.expires_at`)
        .run(target.id!, codeDigest(code), id, expiresAt);
      return { code, expiresAt };
    });
  }
}
