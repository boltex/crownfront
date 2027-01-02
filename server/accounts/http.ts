import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { Bucket, type Online, type Visitor } from "../online.js";
import { record } from "../player.js";
import { Accounts, RegistrationError, type Registration } from "./accounts.js";
import { validPassword } from "./passwords.js";
import { Sessions, sessionLimits } from "./sessions.js";
import { AdminError, overview, parseAdminChange } from "./administration.js";
import { WarResults } from "../results.js";
import { leaderboard, profile } from "../standings.js";
import type { WarSettings } from "../../shared/settings.js";

const cookieName = "__Host-crownfront";
function readCookie(header = "") {
  const cookies = header.split(";").map(s => s.trim()).filter(s => s.startsWith(cookieName + "="));
  return cookies.length === 1 ? cookies[0]!.slice(cookieName.length + 1) : "";
}

function setCookie(res: ServerResponse, token: string, remember = false) {
  const flags = "; Path=/; Secure; HttpOnly; SameSite=Strict";
  const lifetime = remember ? "; Max-Age=" + sessionLimits.remembered.lifetime / 1000 : "";
  res.setHeader("Set-Cookie", cookieName + "=" + token + flags + (token ? lifetime : "; Max-Age=0"));
}

type Reply = (status: number, data: unknown) => void;

// Opt-in account API shared by the browser, game requests and room upgrades.
// Never trust a Host header to determine which origin is allowed to sign in.
export class AuthApi {
  readonly wars: WarResults;
  private accounts: Accounts;
  private sessions: Sessions;
  private attempts = new Map<string, Bucket>();
  private budget = new Bucket(16, 1 / 4);
  private jobs = 0;

  constructor(private db: DatabaseSync, private mode: Registration, readonly online?: Online, rankedSettings?: WarSettings) {
    this.accounts = new Accounts(db, mode);
    this.sessions = new Sessions(db);
    this.wars = new WarResults(db, rankedSettings);
  }

  allows(req: IncomingMessage, requireOrigin = false) {
    if (this.online) return !!this.online.client(req, requireOrigin);
    const host = "127.0.0.1:" + req.socket.localPort;
    const origin = req.headers.origin;
    return req.socket.remoteAddress === "127.0.0.1" && req.headers.host === host &&
      (origin === "http://" + host || (!requireOrigin && origin === undefined));
  }

  // Retain only the cookie value for long-lived socket checks. Never accept
  // an account identifier or a session ID as proof of identity.
  sessionReader(req: IncomingMessage) {
    const token = readCookie(req.headers.cookie);
    return (touch = false) => this.sessions.current(token, touch);
  }

  // One loopback client pool, plus a smaller case-insensitive login budget
  // per name. Bound the number of expensive Argon2 jobs even during a burst.
  private canHash(username?: string) {
    if (this.jobs >= 2 || !this.budget.take()) return false;
    if (username === undefined) return true;
    const key = username.toLowerCase();
    if (!this.attempts.has(key)) {
      if (this.attempts.size >= 1024) this.attempts.delete(this.attempts.keys().next().value!);
      this.attempts.set(key, new Bucket(5, 1 / 12));
    }
    return this.attempts.get(key)!.take();
  }

  async handle(req: IncomingMessage, res: ServerResponse, input: unknown, reply: Reply, visitor?: Visitor) {
    const origin = req.headers.origin;
    const denied = () => reply(401, { error: "Sign in required." });
    const bad = () => reply(400, { error: "Invalid account request." });
    const missing = () => reply(404, { error: "Unknown account operation." });
    if (!this.allows(req)) {
      return reply(403, { error: "Use the configured Crownfront address." });
    }
    const token = readCookie(req.headers.cookie);
    const path = req.url;
    const admin = path === "/api/auth/admin";
    const operator = admin ? this.sessions.current(token) : undefined;
    if (admin) {
      if (!operator) return denied();
      if (operator.account.role !== "admin") return reply(403, { error: "Administrator access required." });
      if (req.headers["x-crownfront-session"] !== operator.id) return denied();
      if (req.method === "GET") return reply(200, overview(this.db, Date.now()));
    }
    if (req.method === "GET") {
      const [operation, query] = (path ?? "").split("?", 2);
      if (operation === "/api/auth/leaderboard" || operation === "/api/auth/profile") {
        const session = this.sessions.current(token);
        if (!session || req.headers["x-crownfront-session"] !== session.id) return denied();
        const params = new URLSearchParams(query);
        const viewer = session.account;
        if (operation === "/api/auth/leaderboard") {
          const page = params.get("page") ?? "1";
          if (!/^[1-9]\d{0,6}$/.test(page)) return bad();
          return reply(200, leaderboard(this.db, viewer, Number(page)));
        }
        const name = params.get("player") ?? undefined;
        if (name !== undefined && !/^[a-zA-Z0-9_-]{3,20}$/.test(name)) return bad();
        const data = profile(this.db, viewer, name);
        return data ? reply(200, data) : reply(404, { error: "This ranked profile is unavailable." });
      }
      if (path === "/api/auth/session") {
        // An idle tab can detect revocation without prolonging the session.
        const touch = req.headers["x-crownfront-passive"] !== "1";
        return reply(200, { session: this.sessions.current(token, touch) ?? null, registration: this.mode });
      }
      if (path === "/api/auth/sessions") {
        const sessions = this.sessions.list(token);
        return sessions ? reply(200, { sessions }) : denied();
      }
      return missing();
    }
    // Strict origin + JSON + a custom header. No cross-origin preflight grants.
    if (req.method !== "POST" || !origin || req.headers["x-crownfront"] !== "1") {
      return reply(403, { error: "Same-origin account request required." });
    }
    if (!record(input)) return bad();
    // A different tab may have replaced the shared cookie since this form opened.
    const expected = req.headers["x-crownfront-session"];
    if (expected && this.sessions.current(token, false)?.id !== expected) return denied();
    const signedOut = () => {
      setCookie(res, "");
      reply(200, { session: null });
    };
    if (path === "/api/auth/logout") {
      this.sessions.logout(token);
      return signedOut();
    }
    if (path === "/api/auth/logout-all") {
      if (!this.sessions.logoutAll(token)) return denied();
      return signedOut();
    }
    if (path === "/api/auth/revoke") {
      const session = this.sessions.current(token);
      if (!session) return denied();
      if (typeof input.id !== "string" || !this.sessions.revoke(token, input.id)) return bad();
      return session.id === input.id ? signedOut() : reply(200, { revoked: true });
    }

    const { username, password, remember, code, newPassword } = input;
    const login = path === "/api/auth/login";
    const register = path === "/api/auth/register";
    const change = path === "/api/auth/change-password";
    const reset = path === "/api/auth/reset-password";
    if (!login && !register && !change && !reset && !admin) return missing();
    if ((login || register) && (typeof username !== "string" || username.length > 20)) return bad();
    if (remember !== undefined && typeof remember !== "boolean") return bad();
    if (code !== undefined && typeof code !== "string") return bad();
    if (change && !this.sessions.current(token)) return denied();
    if ((visitor && !visitor.authentication.take()) || !this.canHash(login ? String(username) : undefined)) {
      return reply(429, { error: "Too many attempts. Please wait before trying again." });
    }
    this.jobs++;
    try {
      if (operator) {
        const operation = parseAdminChange(input);
        if (!operation || typeof password !== "string") return bad();
        try {
          const result = await this.accounts.manage(operator.account.username, password, operation,
            () => this.sessions.current(token, false)?.id === operator.id);
          return reply(200, result);
        } catch (error) {
          if (!(error instanceof AdminError)) throw error;
          if (!this.sessions.current(token, false)) return denied();
          return reply(400, { error: error.message });
        }
      }
      if (login) {
        if (typeof password !== "string") return bad();
        const fresh = await this.sessions.login(String(username), password, remember, token);
        if (!fresh) return reply(401, { error: "Invalid username or password." });
        setCookie(res, fresh, remember);
        return reply(200, { session: this.sessions.current(fresh) });
      }
      if (register) {
        if (typeof password !== "string" || !validPassword(password)) return bad();
        try {
          await this.accounts.register(String(username), password, code);
        } catch (error) {
          if (error instanceof RegistrationError) return reply(400, { error: "Unable to register with those details." });
          throw error;
        }
        return reply(201, { registered: true });
      }
      if (typeof newPassword !== "string") return bad();
      if (change) {
        if (typeof password !== "string" || !await this.sessions.changePassword(token, password, newPassword)) return bad();
        return signedOut();
      }
      if (!code || !await this.sessions.resetPassword(code, newPassword)) return bad();
      return reply(200, { reset: true });
    } finally {
      this.jobs--;
    }
  }
}
