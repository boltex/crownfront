import assert from "node:assert/strict";
import { on, once } from "node:events";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { createServer } from "node:http";
import { attachRooms } from "../server/rooms.js";
import { ReplayArchive } from "../server/replay.js";
import { readReplay } from "../client/read-replay.js";
import { createApp } from "../server/http.js";
import type { Command, PlayerMatchView, RoomMessage } from "../shared/protocol.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";

const settings = { ...DEFAULT_SETTINGS, orderSeconds: 0, deploySeconds: 0, actionMs: 100 };
const create = { type: "create", player: "Rosa", name: "Blackwater", settings, playerSide: "red" };

async function host(t: TestContext, grace?: number) {
  const app = grace === undefined ? createApp() : Object.assign(createServer(), { replays: new ReplayArchive() });
  if (grace !== undefined) attachRooms(app, grace, undefined, app.replays);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const address = app.address();
  assert.ok(address && typeof address === "object");
  const host = "127.0.0.1:" + address.port;
  const clients: WebSocket[] = [];
  t.after(() => {
    for (const client of clients) client.terminate();
    app.close();
  });
  return async function connect(first: object) {
    const socket = new WebSocket("ws://" + host + "/api/room", { origin: "http://" + host });
    clients.push(socket);
    const messages = on(socket, "message", { close: ["close"] });
    const send = (message: object) => socket.send(JSON.stringify(message));
    await once(socket, "open");
    send({ player: "Aster", ...first });
    async function nextMessage() {
      const next = await messages.next();
      assert.ok(!next.done, "Socket closed before message");
      return JSON.parse(next.value[0].toString()) as RoomMessage;
    }
    async function read<K extends RoomMessage["type"]>(type: K) {
      const parsed = await nextMessage();
      assert.equal(parsed.type, type, JSON.stringify(parsed));
      return parsed as RoomMessage & { type: K };
    }
    async function player() {
      const { view } = await read("state");
      assert.ok("sequence" in view);
      return view;
    }
    function act(view: PlayerMatchView, command: Command, war = 1) {
      send({ type: "command", war, command: { ...command, phaseId: view.phaseId, sequence: view.sequence } });
    }
    const download = (key: string) => fetch("http://" + host + "/api/replay", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }),
    });
    return { socket, read, send, act, player, nextMessage, archive: app.replays, download };
  };
}

type Client = Awaited<ReturnType<Awaited<ReturnType<typeof host>>>>;

async function start(red: Client, gold: Client) {
  await red.read("room");
  for (const client of [red, gold]) assert.equal((await client.read("room")).info.status, "waiting");
  gold.send({ type: "ready", ready: true, revision: 1 });
  for (const client of [red, gold]) assert.ok((await client.read("room")).info.ready);
  red.send({ type: "start", revision: 1 });
  for (const client of [red, gold]) assert.equal((await client.read("room")).info.status, "playing");
}

test("room codes grant one seat, reject duplicates and keep concurrent edits private", { timeout: 6000 }, async t => {
  const connect = await host(t);
  const red = await connect(create);
  const ticket = await red.read("seat");
  assert.equal(ticket.side, "red");
  assert.match(ticket.code, /^[A-Z2-9]{6}$/);
  const gold = await connect({ type: "join", code: ticket.code.toLowerCase() });
  const guest = await gold.read("seat");
  assert.equal(guest.side, "gold");
  assert.notEqual(guest.token, ticket.token);
  await start(red, gold);
  const initial = await red.player();
  const opposite = await gold.player();
  assert.equal(initial.phase, "deployment");
  assert.equal(initial.deadline, null);
  const duplicate = await connect({ type: "join", code: ticket.code });
  await duplicate.read("error");
  const purchase = { type: "buy", role: "wolf" } as const;
  red.act(initial, purchase);
  red.act(initial, purchase);
  const bought = await red.player();
  assert.equal(bought.battle.reserve.length, 3);
  const repeated = await red.read("state");
  assert.ok(repeated.error);
  assert.deepEqual(repeated.view, bought);
  red.act(bought, { type: "deploy" });
  assert.ok((await red.player()).locked);
  gold.act(opposite, { type: "buy", role: "knight" });
  const edited = await gold.player();
  assert.deepEqual(edited.battle.reserve.map(u => u.role), ["king", "knight"]);
  assert.deepEqual(edited.battle.coins, { gold: settings.startingCoins.gold - 1 });
  gold.act(edited, { type: "deploy" });
  const revealed = await gold.player();
  assert.equal(revealed.phase, "orders");
  assert.deepEqual((await red.player()).battle, revealed.battle);
  assert.equal(revealed.battle.reserve.length, 3);
  red.send({ type: "leave" });
  await gold.read("room");
  assert.equal((await gold.player()).battle.result?.reason, "forfeit");
  const gone = await connect({ type: "join", code: ticket.code });
  await gone.read("error");
});

test("refresh restores only the authenticated seat and its sealed order", { timeout: 6000 }, async t => {
  const connect = await host(t);
  const red = await connect(create);
  const { code, token } = await red.read("seat");
  const gold = await connect({ type: "join", code });
  await gold.read("seat");
  await start(red, gold);
  for (const client of [gold, red]) {
    client.act((await client.player()), { type: "deploy" });
    if (client === gold) await gold.read("state");
  }
  const orders = await red.player();
  const peer = await gold.player();
  red.act(orders, { type: "order", order: { x: 8, y: 3 }, confirm: true });
  const sealed = await red.player();
  assert.ok(sealed.locked);
  red.socket.close();
  // No intermediate state or confirmation was sent to Gold.
  assert.equal((await gold.read("room")).info.seats.red!.online, false);
  for (const request of [{ type: "resume", code, token: code }, { type: "join", code }]) {
    const stranger = await connect(request);
    await stranger.read("error");
  }
  const restored = await connect({ type: "resume", code, token });
  assert.equal((await restored.read("seat")).side, "red");
  await restored.read("room");
  assert.deepEqual((await restored.player()), sealed);
  assert.ok((await gold.read("room")).info.seats.red!.online);
  gold.act(peer, { type: "order", order: { x: 1, y: 3 }, confirm: true });
  const playback = await gold.player();
  assert.equal(playback.phase, "playback");
  assert.deepEqual((await restored.player()).battle, playback.battle);
  assert.equal((await gold.player()).phase, "orders");
});

test("the server resolves a timed turn and reopens orders without polling or playback acknowledgements",
  { timeout: 8000 }, async t => {
    const connect = await host(t);
    const red = await connect({ ...create, settings: { ...settings, orderSeconds: 2 } });
    const { code } = await red.read("seat");
    const gold = await connect({ type: "join", code });
    await gold.read("seat");
    await start(red, gold);
    for (const client of [gold, red]) {
      client.act((await client.player()), { type: "deploy" });
      if (client === gold) await client.read("state");
    }
    const first = await gold.player();
    assert.equal(first.deadline, (await red.player()).deadline);
    red.socket.close();
    await gold.read("room");
    const playback = await gold.player();
    assert.equal(playback.phase, "playback");
    assert.equal(playback.deadline, first.deadline! + 2 * settings.actionMs);
    assert.deepEqual(playback.battle.events.map(e => e.kind), ["hold", "hold"]);
    const second = await gold.player();
    assert.equal(second.phase, "orders");
    assert.equal(second.deadline, playback.deadline! + 2000);
    assert.equal(second.battle.turn, 2);
  });

test("invalid settings, unknown rooms and malformed commands cannot start a match", { timeout: 5000 }, async t => {
  const connect = await host(t);
  for (const request of [
    { ...create, settings: { ...settings, width: 100 } }, { ...create, playerSide: "both" },
    { type: "join", code: "000000" }, { type: "command" },
  ]) {
    const client = await connect(request);
    await client.read("error");
  }
});

test("passwords protect both roles and exactly one simultaneous guest wins the free seat", { timeout: 8000 }, async t => {
  const connect = await host(t);
  const lobby = await connect({ type: "lobby" });
  assert.deepEqual((await lobby.read("lobby")).rooms, []);
  const password = "hidden password";
  const red = await connect({ ...create, password });
  const { code, token } = await red.read("seat");
  const listing = await lobby.read("lobby");
  assert.ok(listing.rooms[0]!.locked);
  assert.equal(listing.rooms[0]!.status, "waiting");
  assert.ok(!JSON.stringify(listing).includes(password));
  assert.ok(!JSON.stringify(listing).includes(token));
  for (const type of ["join", "watch"]) {
    const client = await connect({ type, code, password: "incorrect" });
    assert.match((await client.read("error")).message, /password/);
  }
  const spectator = await connect({ type: "watch", code, password });
  const waiting = await spectator.read("room");
  assert.equal(waiting.side, "spectator");
  assert.equal(waiting.info.spectators, 1);
  assert.equal(waiting.info.seats.gold, undefined);
  const guests = await Promise.all(["A", "B"].map(player => connect({ type: "join", code, password, player })));
  const replies = await Promise.all(guests.map(g => g.nextMessage()));
  assert.deepEqual(replies.map(r => r.type).sort(), ["error", "seat"]);
  const full = (await spectator.read("room")).info;
  assert.equal(full.spectators, 1);
  assert.ok(full.seats.gold);
  spectator.send({ type: "start", revision: 1 });
  await spectator.read("declined");
  red.send({ type: "leave" });
  await spectator.read("closed");
});

test("only the guest can ready and settings changes invalidate consent before deployment", { timeout: 5000 }, async t => {
  const connect = await host(t);
  const red = await connect(create);
  const { code } = await red.read("seat");
  await red.read("room");
  const gold = await connect({ type: "join", code });
  await gold.read("seat");
  const both = async () => {
    const info = (await gold.read("room")).info;
    assert.deepEqual((await red.read("room")).info, info);
    return info;
  };
  assert.equal((await both()).war, 0);
  red.send({ type: "start", revision: 1 });
  await red.read("declined");
  red.send({ type: "ready", ready: true, revision: 1 });
  await red.read("declined");
  gold.send({ type: "ready", ready: true, revision: 1 });
  assert.ok((await both()).ready);
  gold.send({ type: "start", revision: 1 });
  await gold.read("declined");
  const revised = { ...settings, startingCoins: { red: 4, gold: 15 } };
  red.send({ type: "settings", settings: revised, revision: 1 });
  const update = await both();
  assert.equal(update.revision, 2);
  assert.equal(update.ready, false);
  gold.send({ type: "ready", ready: true, revision: 1 });
  await gold.read("declined");
  red.send({ type: "start", revision: 2 });
  await red.read("declined");
  gold.send({ type: "ready", ready: true, revision: 2 });
  assert.ok((await both()).ready);
  red.send({ type: "start", revision: 2 });
  assert.equal((await both()).war, 1);
  assert.deepEqual((await red.player()).battle.coins, { red: 4 });
  assert.deepEqual((await gold.player()).battle.coins, { gold: 15 });
});

test("watchers see only revealed information and follow both players into a side-swapped rematch", { timeout: 8000 }, async t => {
  const connect = await host(t);
  const red = await connect({ ...create, settings: { ...settings, coast: 0 } });
  const { code } = await red.read("seat");
  const gold = await connect({ type: "join", code });
  await gold.read("seat");
  await start(red, gold);
  const initial = await red.player();
  const other = await gold.player();
  red.act(initial, { type: "buy", role: "knight" });
  const bought = await red.player();
  red.act(bought, { type: "place", id: bought.battle.reserve.at(-1)!.id, to: { x: 6, y: 3 } });
  const placed = await red.player();
  const fan = await connect({ type: "watch", code });
  const all = [gold, red, fan];
  for (const client of all) assert.equal((await client.read("room")).info.spectators, 1);
  const secret = (await fan.read("state")).view;
  assert.deepEqual(secret.battle.units, []);
  assert.deepEqual(secret.battle.reserve, []);
  assert.deepEqual(secret.battle.coins, {});
  assert.doesNotMatch(JSON.stringify(secret), /"playerSide"|"sequence"|"queued"|"token"|"debug"/);
  fan.act(placed, { type: "deploy" });
  await fan.read("declined");
  red.act(placed, { type: "deploy" });
  assert.ok((await red.player()).locked);
  gold.act(other, { type: "deploy" });
  const orders = await red.player();
  assert.deepEqual((await fan.read("state")).view.battle, orders.battle);
  const goldOrders = await gold.player();
  gold.act(goldOrders, { type: "order", order: { x: 1, y: 3 }, confirm: true });
  assert.ok((await gold.player()).locked);
  const late = await connect({ type: "watch", code });
  for (const client of [...all, late]) await client.read("room");
  const during = (await late.read("state")).view;
  assert.equal(during.phase, "orders");
  assert.ok(!("queued" in during));
  assert.ok(!during.replayKey);
  assert.deepEqual(red.archive.ids, []);
  late.send({ type: "leave" });
  for (const client of all) assert.equal((await client.read("room")).info.spectators, 1);
  red.act(orders, { type: "order", order: "withdraw", confirm: true });
  let key: string | undefined;
  for (const phase of ["playback", "result", "finished"]) {
    if (phase === "finished") {
      for (const client of all) assert.equal((await client.read("room")).info.status, "finished");
    }
    const states = await Promise.all(all.map(c => c.read("state")));
    for (const state of states) {
      assert.equal(state.view.phase, phase);
      assert.deepEqual(state.view.battle, states[0]!.view.battle);
      if (phase === "finished") {
        assert.ok(state.view.replayKey);
        key ??= state.view.replayKey;
        assert.equal(state.view.replayKey, key);
      } else assert.ok(!state.view.replayKey);
    }
  }
  const archive = red.archive;
  assert.equal(archive.ids.length, 1);
  const first = archive.get(archive.ids[0]!)!;
  assert.equal(first.name, create.name);
  assert.deepEqual(first.players, { red: { name: "Rosa" }, gold: { name: "Aster" } });
  assert.deepEqual(first.turns[0]!.start.units, orders.battle.units);
  assert.equal(first.end.result.reason, "sea");
  assert.ok(key);
  assert.equal((await fan.download(code)).status, 404);
  const file = await fan.download(key);
  assert.equal(file.status, 200);
  assert.deepEqual(await readReplay(await file.blob()), first);
  assert.doesNotMatch(JSON.stringify(first), /"(code|token|password|queued|sequence|watchers|spectators|locked|phaseId)":/);
  const vote = { type: "rematch", vote: true, war: 1 };
  fan.send(vote);
  await fan.read("declined");
  gold.send(vote);
  for (const client of all) assert.equal((await client.read("room")).info.war, 1);
  red.send(vote);
  for (const client of all) {
    const info = (await client.read("room")).info;
    assert.equal(info.war, 2);
    assert.equal(info.host, "gold");
    assert.equal(info.seats.gold?.name, create.player);
  }
  assert.equal((await gold.player()).playerSide, "red");
  assert.equal((await red.player()).playerSide, "gold");
  const newWar = (await fan.read("state")).view;
  assert.equal(newWar.phase, "deployment");
  assert.ok(!newWar.replayKey);
  red.act(initial, { type: "buy", role: "knight" });
  await red.read("declined");
  red.send({ type: "leave" });
  await gold.read("room");
  const ended = await gold.player();
  assert.equal(ended.phase, "finished");
  assert.ok(ended.replayKey && ended.replayKey !== key);
  assert.equal(archive.ids.length, 2);
  assert.deepEqual(archive.get(first.id), first);
  const second = archive.get(archive.ids[1]!)!;
  assert.deepEqual(second.players, { gold: first.players.red, red: first.players.gold });
  assert.equal(second.end.result.reason, "forfeit");
  assert.equal(second.end.duringDeployment, true);
  assert.deepEqual(second.turns, []);
  assert.deepEqual(await readReplay(await (await gold.download(ended.replayKey)).blob()), second);
});

test("a disconnect allows recovery before a forfeit claim and never reveals a private formation", { timeout: 5000 }, async t => {
  const connect = await host(t, 250);
  const red = await connect(create);
  const { code, token } = await red.read("seat");
  const gold = await connect({ type: "join", code });
  await gold.read("seat");
  await start(red, gold);
  await gold.player();
  red.act(await red.player(), { type: "buy", role: "knight" });
  await red.player();
  red.socket.close();
  assert.equal((await gold.read("room")).info.seats.red?.expired, false);
  gold.send({ type: "claim", war: 1 });
  await gold.read("declined");
  assert.equal((await gold.read("room")).info.seats.red?.expired, true);
  const late = await connect({ type: "resume", code, token });
  await late.read("error");
  gold.send({ type: "claim", war: 1 });
  assert.equal((await gold.read("room")).info.status, "finished");
  const result = await gold.player();
  assert.deepEqual(result.battle.result, { winner: "gold", reason: "forfeit", final: true });
  assert.ok(result.battle.reserve.every(u => u.side === "gold"));
  assert.equal(result.phase, "finished");
  const replay = gold.archive.get(gold.archive.ids[0]!)!;
  assert.deepEqual(replay.end.result, result.battle.result);
  assert.deepEqual(replay.end.board.coins, {});
  assert.deepEqual(replay.end.board.reserve, []);
  assert.deepEqual(replay.end.board.units, []);
  assert.ok(!JSON.stringify(replay).includes(token));
  assert.doesNotMatch(JSON.stringify(replay), /knight/);
});
