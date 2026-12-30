import assert from "node:assert/strict";
import { on, once } from "node:events";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { createApp } from "../server/http.js";
import type { Command, PlayerMatchView, RoomMessage } from "../shared/protocol.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";

const settings = { ...DEFAULT_SETTINGS, orderSeconds: 0, deploySeconds: 0, actionMs: 100 };
const create = { type: "create", settings, playerSide: "red" };

async function host(t: TestContext) {
  const app = createApp();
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
    send(first);
    async function read<K extends RoomMessage["type"]>(type: K) {
      const next = await messages.next();
      assert.ok(!next.done, "Socket closed before " + type);
      const parsed = JSON.parse(next.value[0].toString()) as RoomMessage;
      assert.equal(parsed.type, type, JSON.stringify(parsed));
      return parsed as RoomMessage & { type: K };
    }
    function act(view: PlayerMatchView, command: Command) {
      send({ type: "command", command: { ...command, phaseId: view.phaseId, sequence: view.sequence } });
    }
    return { socket, read, send, act };
  };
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
  for (const client of [gold, red]) assert.ok((await client.read("presence")).connected);
  const initial = (await red.read("state")).view;
  const opposite = (await gold.read("state")).view;
  assert.equal(initial.phase, "deployment");
  assert.equal(initial.deadline, null);
  const duplicate = await connect({ type: "join", code: ticket.code });
  await duplicate.read("error");
  const purchase = { type: "buy", role: "wolf" } as const;
  red.act(initial, purchase);
  red.act(initial, purchase);
  const bought = (await red.read("state")).view;
  assert.equal(bought.battle.reserve.length, 3);
  const repeated = await red.read("state");
  assert.ok(repeated.error);
  assert.deepEqual(repeated.view, bought);
  red.act(bought, { type: "deploy" });
  assert.ok((await red.read("state")).view.locked);
  gold.act(opposite, { type: "buy", role: "knight" });
  const edited = (await gold.read("state")).view;
  assert.deepEqual(edited.battle.reserve.map(u => u.role), ["king", "knight"]);
  assert.deepEqual(edited.battle.coins, { gold: settings.startingCoins.gold - 1 });
  gold.act(edited, { type: "deploy" });
  const revealed = (await gold.read("state")).view;
  assert.equal(revealed.phase, "orders");
  assert.deepEqual((await red.read("state")).view.battle, revealed.battle);
  assert.equal(revealed.battle.reserve.length, 3);
  red.send({ type: "leave" });
  await gold.read("closed");
  const gone = await connect({ type: "join", code: ticket.code });
  await gone.read("error");
});

test("refresh restores only the authenticated seat and its sealed order", { timeout: 6000 }, async t => {
  const connect = await host(t);
  const red = await connect(create);
  const { code, token } = await red.read("seat");
  const gold = await connect({ type: "join", code });
  await gold.read("seat");
  for (const client of [gold, red]) {
    await client.read("presence");
    client.act((await client.read("state")).view, { type: "deploy" });
    if (client === gold) await gold.read("state");
  }
  const orders = (await red.read("state")).view;
  const peer = (await gold.read("state")).view;
  red.act(orders, { type: "order", order: { x: 8, y: 3 }, confirm: true });
  const sealed = (await red.read("state")).view;
  assert.ok(sealed.locked);
  red.socket.close();
  // No intermediate state or confirmation was sent to Gold.
  assert.equal((await gold.read("presence")).connected, false);
  for (const request of [{ type: "resume", code, token: code }, { type: "join", code }]) {
    const stranger = await connect(request);
    await stranger.read("error");
  }
  const restored = await connect({ type: "resume", code, token });
  assert.equal((await restored.read("seat")).side, "red");
  await restored.read("presence");
  assert.deepEqual((await restored.read("state")).view, sealed);
  assert.ok((await gold.read("presence")).connected);
  gold.act(peer, { type: "order", order: { x: 1, y: 3 }, confirm: true });
  const playback = (await gold.read("state")).view;
  assert.equal(playback.phase, "playback");
  assert.deepEqual((await restored.read("state")).view.battle, playback.battle);
  assert.equal((await gold.read("state")).view.phase, "orders");
});

test("the server resolves a timed turn and reopens orders without polling or playback acknowledgements",
  { timeout: 8000 }, async t => {
    const connect = await host(t);
    const red = await connect({ ...create, settings: { ...settings, orderSeconds: 2 } });
    const { code } = await red.read("seat");
    const gold = await connect({ type: "join", code });
    await gold.read("seat");
    for (const client of [gold, red]) {
      await client.read("presence");
      client.act((await client.read("state")).view, { type: "deploy" });
      if (client === gold) await client.read("state");
    }
    const first = (await gold.read("state")).view;
    assert.equal(first.deadline, (await red.read("state")).view.deadline);
    red.socket.close();
    await gold.read("presence");
    const playback = (await gold.read("state")).view;
    assert.equal(playback.phase, "playback");
    assert.equal(playback.deadline, first.deadline! + 2 * settings.actionMs);
    assert.deepEqual(playback.battle.events.map(e => e.kind), ["hold", "hold"]);
    const second = (await gold.read("state")).view;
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
