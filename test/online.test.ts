import assert from "node:assert/strict";
import { on, once } from "node:events";
import { request } from "node:http";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { readReplay } from "../client/read-replay.js";
import { createApp } from "../server/http.js";
import { openDatabase } from "../server/database/database.js";
import { Accounts } from "../server/accounts/accounts.js";
import { AuthApi } from "../server/accounts/http.js";
import { Match } from "../server/match.js";
import { Bucket, Online, onlineLimits } from "../server/online.js";
import { ReplayArchive, WarRecorder } from "../server/replay.js";
import { deployKing, opening, resolve } from "../shared/game.js";
import type { RoomMessage, View } from "../shared/protocol.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";

const origin = "https://play.example.org";
const proxy = { host: "play.example.org", "x-forwarded-proto": "https", "x-real-ip": "192.0.2.1" };
const other = { "x-real-ip": "192.0.2.2" };
const create = { type: "create", player: "A", name: "Test", playerSide: "gold", settings: DEFAULT_SETTINGS };

async function start(t: TestContext, limits: Partial<typeof onlineLimits> = {}, db?: ReturnType<typeof openDatabase>) {
  const online = new Online(origin, { ...onlineLimits, ...limits });
  const app = createApp(undefined, online, db && new AuthApi(db, "invite", online));
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const addr = app.address();
  assert.ok(addr && typeof addr === "object");
  const { port } = addr;
  const sockets: WebSocket[] = [];
  t.after(() => {
    for (const socket of sockets) socket.terminate();
    app.close(() => db?.close());
  });

  // Simulate the local proxy's upstream leg, including its Host header.
  async function http(path = "/", body?: object, headers: Record<string, string | undefined> = {}) {
    const all: Record<string, string | undefined> = { ...proxy,
      ...(body && { origin, "content-type": "application/json" }), ...headers };
    for (const k in all) if (all[k] === undefined) delete all[k];
    const req = request({ host: "127.0.0.1", port, method: body ? "POST" : "GET", path, headers: all });
    const response = once(req, "response");
    req.end(body && JSON.stringify(body));
    const [res] = await response;
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    return { status: res.statusCode, headers: res.headers, data, view: () => JSON.parse(data.toString()) as View };
  }

  async function connect(headers: Record<string, string> = {}, autoPong = true) {
    const socket = new WebSocket("ws://127.0.0.1:" + port + "/api/room", {
      headers: { ...proxy, origin, ...headers }, autoPong,
    });
    sockets.push(socket);
    await once(socket, "open");
    const messages = on(socket, "message", { close: ["close"] });
    function send(value: object) { socket.send(JSON.stringify(value)); }
    async function read<K extends RoomMessage["type"]>(type: K) {
      const next = await messages.next();
      assert.ok(!next.done, "Connection closed before " + type);
      const message = JSON.parse(next.value[0].toString()) as RoomMessage;
      assert.equal(message.type, type, JSON.stringify(message));
      return message as RoomMessage & { type: K };
    }
    return { socket, send, read };
  }
  return { http, connect, online, app };
}

test("online accounts enforce the proxy, session ownership, room limits and live revocation together", async t => {
  const db = openDatabase(":memory:");
  const accounts = new Accounts(db, "open");
  const password = "temporary account credentials";
  await accounts.bootstrap("Keeper", password);
  await accounts.register("Robin", password);
  const { http, connect } = await start(t, { socketsPerIP: 1 }, db);
  const headers = { "x-crownfront": "1" };
  const login = (username: string, extra = {}) =>
    http("/api/auth/login", { username, password }, { ...headers, ...extra });
  assert.equal((await login("Keeper", { origin: "http://127.0.0.1" })).status, 403);
  assert.equal((await login("Keeper", { "x-real-ip": undefined })).status, 403);
  assert.equal((await http("/api/practice", {})).status, 401);
  assert.equal((await http("/api/replay", { key: "unavailable" })).status, 401);
  assert.equal((await http("/api/auth/admin")).status, 401);
  assert.equal((await http("/api/auth/register", { username: "Guest", password }, headers)).status, 400);
  // Lobby, spectators and both seats enter through this same upgrade.
  await assert.rejects(connect(), /401/);
  const admin = await login("Keeper");
  const cookie = admin.headers["set-cookie"]![0]!.split(";")[0]!;
  assert.match(cookie, /^__Host-crownfront=/);
  const player = (await login("Robin")).headers["set-cookie"]![0]!.split(";")[0]!;
  assert.equal((await http("/api/auth/admin", undefined, { cookie: player })).status, 403);
  assert.equal((await http("/api/auth/admin", { action: "invite", password }, { ...headers, cookie: player })).status, 403);
  assert.equal((await http("/?debug=1", undefined, { cookie })).status, 404);
  const practice = (await http("/api/practice", {}, { cookie })).view();
  assert.ok(practice.id);
  await http("/api/practice", {}, { cookie: player, "x-replace-practice": practice.id });
  assert.equal((await http("/api/practice/" + practice.id, undefined, { cookie })).status, 200);
  assert.equal((await http("/api/practice/" + practice.id, undefined, { cookie: player })).status, 404);
  await assert.rejects(connect({ cookie, origin: "https://other.example.org" }), /401/);
  const client = await connect({ cookie });
  client.send(create);
  await client.read("seat");
  assert.equal((await client.read("room")).info.seats.gold?.name, "Keeper");
  await assert.rejects(connect({ cookie: player }), /401/);
  const closed = once(client.socket, "close");
  assert.equal((await http("/api/auth/logout", {}, { ...headers, cookie })).status, 200);
  assert.equal((await closed)[0], 4401);
  assert.equal((await http("/api/auth/session", undefined, { cookie })).status, 200);
  assert.equal((await http("/api/practice", {}, { cookie })).status, 401);
  await assert.rejects(connect({ cookie }), /401/);
});

test("account requests share an address budget across usernames, independently of other visitors", async t => {
  const { http } = await start(t, {}, openDatabase(":memory:"));
  // Avoid timing-dependent password work. Malformed password fields still consume a token.
  const attempt = (i: number, extra = {}) => http("/api/auth/login", { username: "Player" + i },
    { "x-crownfront": "1", ...extra });
  for (let i = 0; i < 10; i++) assert.equal((await attempt(i)).status, 400);
  assert.equal((await attempt(10)).status, 429);
  assert.equal((await attempt(11, other)).status, 400);
});

test("online mode requires one explicit HTTPS origin and a valid spectator limit", () => {
  for (const invalid of [undefined, "", "http://play.example.org", origin + "/game", origin + "?test",
    "https://user@play.example.org", "https://*.example.org", origin + "#test"]) {
    assert.throws(() => Online.fromEnv({ CROWNFRONT_ORIGIN: invalid }), /CROWNFRONT_ORIGIN/);
  }
  assert.throws(() => Online.fromEnv({ CROWNFRONT_ORIGIN: origin, CROWNFRONT_MAX_SPECTATORS: "-1" }));
  const config = Online.fromEnv({ CROWNFRONT_ORIGIN: origin + ":8443/", CROWNFRONT_MAX_SPECTATORS: "0" });
  assert.equal(config.host, proxy.host + ":8443");
  assert.equal(config.limits.spectators, 0);
});

test("HTTP and WebSockets share a loopback proxy boundary, while POST and upgrades require Origin", async t => {
  const { http, connect } = await start(t);
  const page = await http();
  assert.equal(page.status, 200);
  assert.match(page.headers["content-security-policy"], /connect-src 'self' wss:\/\/play\.example\.org/);
  for (const headers of [
    { host: "elsewhere.example" }, { "x-forwarded-proto": "http" }, { "x-real-ip": "192.0.2.3, 192.0.2.4" },
    { origin: "http://play.example.org" }, { origin: origin + ".invalid" }, { origin: "null" },
  ] as Record<string, string>[]) {
    assert.equal((await http("/", undefined, headers)).status, 403);
    await assert.rejects(connect(headers), /401/);
  }
  assert.equal((await http("/", undefined, { "x-real-ip": undefined, "x-forwarded-for": "192.0.2.1" })).status, 403);
  assert.equal((await http("/api/practice", {}, { origin: undefined })).status, 403);
  assert.equal((await http("/?debug=1")).status, 404);
  assert.equal((await http("/api/practice?debug=1", {})).status, 404);
  assert.equal((await http("/api/practice", { name: "é".repeat(2200) })).status, 413);
  const client = await connect();
  client.send({ type: "lobby" });
  assert.deepEqual((await client.read("lobby")).rooms, []);
});

test("request budgets refill and independent clients do not share a quota", async t => {
  const budget = new Bucket(2, 1, 0);
  assert.ok(budget.take(0) && budget.take(0));
  assert.ok(!budget.take(999));
  assert.ok(budget.take(1000));
  assert.ok(!budget.take(1001));
  const { http, online } = await start(t, { addresses: 2 });
  for (let i = 0; i < 8; i++) assert.equal((await http("/api/replay", {})).status, 404);
  assert.equal((await http("/api/replay", {}, { "x-forwarded-for": "192.0.2.15" })).status, 429);
  assert.equal((await http("/api/replay", {}, other)).status, 404);
  assert.equal((await http("/", undefined, { "x-real-ip": "::1" })).status, 403);
  online.prune(performance.now() + 300_001);
  assert.equal((await http("/", undefined, { "x-real-ip": "::1" })).status, 200);
});

test("online Practice caps preserve existing wars, allow this tab's rematch and expire idle sessions", async t => {
  const { http, online } = await start(t, { sessionsPerIP: 1, sessions: 2 });
  const url = "/api/practice";
  const session = await http(url, {});
  assert.equal(session.status, 201);
  const { id, battle } = session.view();
  assert.ok(!battle.reserve[0]?.debug);
  assert.equal((await http(url, {})).status, 503);
  assert.equal((await http(url, {}, other)).status, 201);
  assert.equal((await http(url, {}, { "x-real-ip": "192.0.2.3", "x-replace-practice": id })).status, 503);
  assert.equal((await http(url + "/" + id)).status, 200);
  const next = await http(url, {}, { "x-replace-practice": id });
  assert.equal(next.status, 201);
  assert.equal((await http(url + "/" + id)).status, 404);
  online.limits.idleMs = 0;
  assert.equal((await http(url + "/" + next.view().id)).status, 404);
});

test("online Practice downloads a complete recording and rewind invalidates its key", async t => {
  const { http } = await start(t);
  const base = "/api/practice";
  const settings = { ...DEFAULT_SETTINGS, coast: 0, orderSeconds: 0, startingCoins: { gold: 0, red: 0 } };
  const { id } = (await http(base, { settings })).view();
  const path = base + "/" + id;
  const play = async (version: number, command: object) => (await http(path, { version, ...command })).view();
  const startView = await play(0, { type: "deploy" });
  const end = await play(startView.version, { type: "order", order: "withdraw", confirm: true });
  assert.ok(end.replayKey);
  const file = await http("/api/replay", { key: end.replayKey });
  assert.equal(file.status, 200);
  const replay = await readReplay(new Blob([file.data]));
  assert.equal(replay.turns.length, 1);
  assert.deepEqual(replay.turns[0]!.events, end.battle.events);
  await play(end.version, { type: "rewind" });
  assert.equal((await http("/api/replay", { key: end.replayKey })).status, 404);
});

test("connection caps apply per address and globally and release slots on close", async t => {
  const { connect } = await start(t, { sockets: 2, socketsPerIP: 1 });
  const a = await connect();
  await assert.rejects(connect(), /401/);
  const b = await connect(other);
  await assert.rejects(connect({ "x-real-ip": "192.0.2.3" }), /401/);
  a.send(create);
  await a.read("seat");
  b.send({ type: "lobby" });
  assert.equal((await b.read("lobby")).rooms[0]!.seats.gold!.online, true);
  a.socket.close();
  // The client close event can precede the server's slot release. Wait for
  // the lobby to observe the server-side departure before reconnecting.
  assert.equal((await b.read("lobby")).rooms[0]!.seats.gold!.online, false);
  const next = await connect();
  next.send({ type: "lobby" });
  await next.read("lobby");
});

test("passwords, spectator limits and hosting quotas apply independently of the player seats", async t => {
  const { connect } = await start(t, { roomsPerIP: 1, spectators: 1 });
  const a = await connect();
  a.send({ ...create, password: "test" });
  const { code } = await a.read("seat");
  const again = await connect();
  again.send(create);
  assert.match((await again.read("error")).message, /rooms/);
  const watch = { type: "watch", player: "C", password: "test", code };
  const wrong = await connect();
  wrong.send({ ...watch, password: "incorrect" });
  assert.match((await wrong.read("error")).message, /password/);
  const c = await connect();
  c.send(watch);
  assert.equal((await c.read("room")).side, "spectator");
  const d = await connect();
  d.send(watch);
  assert.match((await d.read("error")).message, /spectator/);
  const b = await connect(other);
  b.send({ ...watch, type: "join", player: "B" });
  assert.equal((await b.read("seat")).side, "red");
  a.send({ type: "leave" });
  await c.read("room");
  await c.read("closed");
  const replacement = await connect();
  replacement.send(create);
  await replacement.read("seat");
});

test("missing pongs release a seat for recovery while a quiet lobby stays connected", { timeout: 5000 }, async t => {
  const { connect } = await start(t, { heartbeatMs: 150 });
  const lobby = await connect();
  lobby.send({ type: "lobby" });
  await lobby.read("lobby");
  const host = await connect({}, false);
  const closed = once(host.socket, "close");
  host.send(create);
  const { code, token } = await host.read("seat");
  await closed;
  assert.ok((await lobby.read("lobby")).rooms[0]!.seats.gold!.online);
  assert.equal((await lobby.read("lobby")).rooms[0]!.seats.gold!.online, false);
  const restored = await connect();
  restored.send({ type: "resume", code, token });
  assert.equal((await restored.read("seat")).side, "gold");
  assert.ok((await lobby.read("lobby")).rooms[0]!.seats.gold!.online);
});

test("excess WebSocket messages close only the noisy connection", { timeout: 5000 }, async t => {
  const { connect } = await start(t);
  const busy = await connect();
  const quiet = await connect();
  const closed = once(busy.socket, "close");
  for (let i = 0; i < 60; i++) busy.send({ type: "lobby" });
  await closed;
  quiet.send({ type: "lobby" });
  await quiet.read("lobby");
});

test("online archive counts actual bytes, evicts oldest and never serves a partial war", () => {
  const match = new Match();
  match.awardForfeit("gold");
  const war = match.replay!;
  const bytes = Buffer.byteLength(JSON.stringify(war));
  const archive = new ReplayArchive({ archiveBytes: bytes, recordingBytes: bytes });
  archive.save(war);
  assert.deepEqual(archive.ids, [war.id]);
  const key = archive.key(war.id)!;
  const next = { ...war, id: "a".repeat(war.id.length) };
  archive.save(next);
  assert.deepEqual(archive.ids, [next.id]);
  assert.equal(archive.download(key), undefined);
  archive.save({ ...war, name: war.name + "!" });
  assert.deepEqual(archive.ids, [next.id]);
  archive.remove(next.id);
  archive.save(war);
  assert.deepEqual(archive.ids, [war.id]);
});

test("an oversized live recording skips publication until all omitted turns are rewound", () => {
  const limits = { archiveBytes: 100_000, recordingBytes: 1 };
  const archive = new ReplayArchive(limits);
  const recorder = new WarRecorder(DEFAULT_SETTINGS, {
    name: "Long war", mode: "practice", players: { gold: { name: "A" }, red: { name: "B" } },
  }, archive);
  const start = opening(DEFAULT_SETTINGS);
  deployKing(start, "gold");
  deployKing(start, "red");
  const after = resolve(start, { gold: { x: 0, y: 3 }, red: { x: 9, y: 3 } });
  recorder.record(start, after);
  limits.recordingBytes = 100_000;
  recorder.forfeit(after, "gold", false);
  assert.equal(recorder.replayKey, undefined);
  assert.deepEqual(archive.ids, []);
  recorder.rewind();
  recorder.record(start, after);
  recorder.forfeit(after, "red", false);
  assert.equal(recorder.replay?.turns.length, 1);
});
