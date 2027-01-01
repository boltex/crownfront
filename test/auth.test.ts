import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Accounts } from "../server/accounts/accounts.js";
import { AuthApi } from "../server/accounts/http.js";
import { sessionLimits, Sessions } from "../server/accounts/sessions.js";
import { openDatabase } from "../server/database/database.js";
import { migrations } from "../server/database/migrations.js";
import { createApp } from "../server/http.js";
import { Online } from "../server/online.js";

const password = "example password for tests";
const changed = "new example password for tests";
const admin = "Keeper";
const username = "Knight";

async function fixture(t: TestContext) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  let now = 1000;
  const clock = () => now;
  const accounts = new Accounts(db, "open", clock);
  const sessions = new Sessions(db, clock);
  await accounts.bootstrap(admin, password);
  const player = await accounts.register(username, password);
  return { db, accounts, sessions, player, advance(ms: number) { now += ms; } };
}

test("a stage 2 database keeps identities through migration and sessions survive a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crownfront-session-"));
  const file = join(dir, "accounts.sqlite");
  let db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA application_id = 0x43524654; PRAGMA user_version = 2");
    for (const migration of migrations.slice(0, 2)) db.exec(migration);
    const keeper = await new Accounts(db).bootstrap(admin, password);
    db.close();
    db = openDatabase(file);
    const token = await new Sessions(db).login("KEEPER", password, true);
    assert.ok(token);
    const stored = db.prepare("SELECT * FROM sessions").get()!;
    assert.equal((stored.token_hash as Uint8Array).length, 32);
    assert.ok(!Object.values(stored).includes(token));
    db.close();
    db = openDatabase(file);
    const sessions = new Sessions(db);
    assert.deepEqual(sessions.current(token)?.account, keeper);
    assert.ok(!sessions.current(String(stored.id)));
    sessions.logout(token);
    db.close();
    db = openDatabase(file);
    assert.ok(!new Sessions(db).current(token));
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("normal and remembered sessions enforce both idle and absolute expiry", async t => {
  const { sessions, advance } = await fixture(t);
  for (const remember of [false, true]) {
    const limits = remember ? sessionLimits.remembered : sessionLimits.normal;
    const idle = await sessions.login(username, password, remember);
    const busy = await sessions.login(username, password, remember);
    assert.ok(idle && busy);
    let elapsed = 0;
    while (elapsed < limits.lifetime) {
      // An open tab still checking for revocation must be allowed to expire.
      if (elapsed < limits.idle) assert.ok(sessions.current(idle, false));
      assert.ok(sessions.current(busy));
      const step = Math.min(limits.idle / 2, limits.lifetime - elapsed);
      advance(step);
      elapsed += step;
      if (elapsed === limits.idle) assert.ok(!sessions.current(idle));
    }
    assert.ok(!sessions.current(busy));
    assert.ok(!sessions.list(busy));
  }
});

test("suspension invalidates sessions and blocks a sign-in already awaiting Argon2", async t => {
  const { sessions, db } = await fixture(t);
  const token = await sessions.login(username, password);
  assert.ok(token);
  const pending = sessions.login(username, password);
  db.exec("UPDATE accounts SET status = 'suspended' WHERE role = 'player'");
  assert.ok(!await pending);
  assert.ok(!sessions.current(token));
  db.exec("UPDATE accounts SET status = 'active'");
  assert.ok(!sessions.current(token));
});

test("password change requires the old password and a still-active session", async t => {
  const { sessions, accounts } = await fixture(t);
  const a = await sessions.login(username, password);
  const b = await sessions.login(username, password, true);
  assert.ok(a && b);
  const { code } = await accounts.recoveryCode(admin, password, username);
  assert.ok(!await sessions.changePassword(a, changed, password));
  assert.ok(!await sessions.changePassword(a, password, "short"));
  const pending = sessions.changePassword(a, password, changed);
  sessions.logout(a);
  assert.ok(!await pending);
  assert.ok(await sessions.changePassword(b, password, changed));
  assert.ok(!sessions.current(b));
  assert.ok(!await sessions.resetPassword(code, password));
  assert.ok(!await sessions.login(username, password));
  assert.ok(await sessions.login(username, changed));
});

test("admin-issued recovery codes expire, replace previous codes and work only once", async t => {
  const { accounts, sessions, db, advance } = await fixture(t);
  const issue = () => accounts.recoveryCode(admin, password, username);
  await assert.rejects(accounts.recoveryCode(username, password, username), /administrator/);
  await assert.rejects(accounts.recoveryCode(admin, password, admin), /active player/);
  const first = await issue();
  const second = await issue();
  assert.ok(!await sessions.resetPassword(first.code, changed));
  const pending = sessions.resetPassword(second.code, changed);
  advance(15 * 60_000);
  assert.ok(!await pending);
  const token = await sessions.login(username, password);
  const { code } = await issue();
  assert.ok(token && sessions.current(token));
  assert.ok(!Object.values(db.prepare("SELECT * FROM recovery_codes").get()!).includes(code));
  const results = await Promise.all([sessions.resetPassword(code, changed), sessions.resetPassword(code, changed)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.ok(!sessions.current(token));
  assert.ok(!await sessions.resetPassword(code, password));
  assert.ok(await sessions.login(username, changed));
});

async function start(t: TestContext, enabled = true) {
  const db = openDatabase(":memory:");
  const accounts = new Accounts(db);
  await accounts.bootstrap(admin, password);
  const auth = new AuthApi(db, "invite");
  assert.throws(() => createApp(undefined, new Online("https://play.example.org"), auth), /localhost/);
  const app = createApp(undefined, undefined, enabled ? auth : undefined);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => app.close(() => resolve()));
    db.close();
  });
  const address = app.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  async function api(operation: string, body?: object, cookie = "", extra: Record<string, string | undefined> = {}) {
    const headers: Record<string, string | undefined> = { cookie, origin: "http://127.0.0.1:" + port, "x-crownfront": "1",
      "content-type": "application/json", ...extra };
    for (const key of Object.keys(headers)) if (headers[key] === undefined) delete headers[key];
    const req = request({ host: "127.0.0.1", port, method: body ? "POST" : "GET",
      path: "/api/auth/" + operation, headers });
    const response = once(req, "response");
    req.end(body && JSON.stringify(body));
    const [res] = await response;
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    const setCookie = res.headers["set-cookie"]?.[0] ?? "";
    assert.equal(res.headers["cache-control"], "no-store");
    assert.ok(!text.includes(password));
    return { status: res.statusCode, setCookie, cookie: setCookie.split(";")[0]!, data: JSON.parse(text) };
  }
  return { accounts, api, origin: "http://127.0.0.1:" + port };
}

test("only the account preview loads sign-in before starting the game", async t => {
  const preview = await start(t);
  const game = await start(t, false);
  for (const page of ["/", "/?debug=1"]) {
    const html = await (await fetch(preview.origin + page)).text();
    assert.match(html, /<body class="signed-out">/);
    assert.match(html, /src="\/client\/accounts.js"/);
    assert.doesNotMatch(html, /src="\/client\/main.js"/);
    const normal = await (await fetch(game.origin + page)).text();
    assert.match(normal, /src="\/client\/main.js"/);
    assert.doesNotMatch(normal, /signed-out|accounts\.(js|css)/);
  }
  for (const path of ["/accounts.css", "/client/accounts.js", "/realm.svg"]) {
    assert.equal((await fetch(preview.origin + path)).status, 200);
    assert.equal((await fetch(game.origin + path)).status, 404);
  }
});

test("an account form from a stale tab cannot sign out a replacement session", async t => {
  const { api } = await start(t);
  const first = await api("login", { username: admin, password });
  const second = await api("login", { username: admin, password }, first.cookie);
  const stale = { "x-crownfront-session": first.data.session.id };
  assert.equal((await api("logout-all", {}, second.cookie, stale)).status, 401);
  const active = await api("session", undefined, second.cookie, { "x-crownfront-passive": "1" });
  assert.equal(active.data.session.id, second.data.session.id);
  const fresh = { "x-crownfront-session": second.data.session.id };
  assert.equal((await api("logout", {}, second.cookie, fresh)).status, 200);
});

test("normal game servers expose no account API", async t => {
  const { api } = await start(t, false);
  assert.equal((await api("session")).status, 404);
  assert.equal((await api("login", { username: admin, password })).status, 404);
});

test("local account writes reject cross-origin, missing headers and non-JSON requests", async t => {
  const { api } = await start(t);
  const body = { username: admin, password };
  for (const headers of [{ origin: "https://other.example.org" }, { origin: undefined },
    { "x-crownfront": undefined }, { host: "other.example.org" }]) {
    assert.equal((await api("login", body, "", headers)).status, 403);
  }
  assert.equal((await api("login", body, "", { "content-type": "text/plain" })).status, 415);
  assert.equal((await api("bootstrap", body)).status, 404);
  assert.equal((await api("logout")).status, 404);
});

test("HTTP registration, cookie rotation, device ownership, revocation and logout", async t => {
  const { accounts, api } = await start(t);
  const { code } = await accounts.invite(admin, password);
  const body = { username, password };
  assert.equal((await api("register", body)).status, 400);
  assert.equal((await api("register", { ...body, code, role: "admin" })).status, 201);
  const a = await api("login", body);
  assert.equal(a.status, 200);
  assert.match(a.setCookie, /^__Host-crownfront=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
  assert.equal(a.data.session.account.role, "player");
  assert.ok(!JSON.stringify(a.data).includes(a.cookie.split("=")[1]!));
  const b = await api("login", { ...body, remember: true });
  assert.match(b.setCookie, /Max-Age=2592000/);
  const c = await api("login", body, a.cookie);
  assert.notEqual(a.cookie, c.cookie);
  assert.equal((await api("session", undefined, a.cookie)).data.session, null);
  assert.equal((await api("session", undefined, b.cookie + "; " + c.cookie)).data.session, null);
  const list = (await api("sessions", undefined, c.cookie)).data.sessions;
  assert.equal(list.length, 2);
  assert.ok(list.some((entry: { current: boolean }) => entry.current));
  const keeper = await api("login", { username: admin, password });
  assert.equal((await api("revoke", { id: b.data.session.id }, keeper.cookie)).status, 400);
  assert.equal((await api("sessions", undefined, b.cookie)).status, 200);
  assert.equal((await api("revoke", { id: b.data.session.id }, c.cookie)).status, 200);
  assert.equal((await api("sessions", undefined, b.cookie)).status, 401);
  assert.equal((await api("logout-all", {}, c.cookie)).status, 200);
  assert.equal((await api("sessions", undefined, c.cookie)).status, 401);
  assert.equal((await api("sessions", undefined, keeper.cookie)).status, 200);
  assert.match((await api("logout", {}, keeper.cookie)).setCookie, /Max-Age=0/);
  assert.equal((await api("sessions", undefined, keeper.cookie)).status, 401);
});

test("HTTP password change and recovery both require a fresh login", async t => {
  const { accounts, api } = await start(t);
  const invitation = await accounts.invite(admin, password);
  await accounts.register(username, password, invitation.code);
  const login = await api("login", { username, password });
  const body = { password, newPassword: changed };
  assert.equal((await api("change-password", body)).status, 401);
  assert.match((await api("change-password", body, login.cookie)).setCookie, /Max-Age=0/);
  const next = await api("login", { username, password: changed });
  assert.equal(next.status, 200);
  const { code } = await accounts.recoveryCode(admin, password, username);
  assert.equal((await api("reset-password", { code, newPassword: password })).status, 200);
  assert.equal((await api("sessions", undefined, next.cookie)).status, 401);
  assert.equal((await api("reset-password", { code, newPassword: changed })).status, 400);
});

test("sign-in errors are generic and changing case cannot evade the login budget", async t => {
  const { api } = await start(t);
  const login = (name: string) => api("login", { username: name, password: changed });
  const unknown = await login("Missing");
  assert.equal(unknown.status, 401);
  for (let i = 0; i < 5; i++) {
    const bad = await login(i % 2 ? admin : admin.toUpperCase());
    assert.equal(bad.status, 401);
    assert.deepEqual(bad.data, unknown.data);
  }
  assert.equal((await login(admin)).status, 429);
});
