import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/http.js";
import { Practice } from "../server/practice.js";
import { GOAL, king, opening } from "../shared/game.js";
import { WINDOW_MS } from "../shared/protocol.js";
import type { View } from "../shared/protocol.js";

function deploy(timed = false) {
  const army = opening().units.filter(u => u.side === "gold").map(({ x, y, role }) => ({ x, y, role }));
  return { version: 0, type: "deploy", timed, army };
}

test("deployment blocks stacked pieces, extra kings, unknown roles, too many healers and illegal cells", () => {
  const game = new Practice();
  for (const bad of [{ x: 7 }, { x: 1.5 }, { y: -1 }, { x: 1, y: 3 }, { role: "king" },
    { role: "healer" }, { role: "toString" }, { role: "wizard" }]) {
    const input = deploy();
    Object.assign(input.army[1]!, bad);
    assert.equal(game.apply(input, 0), 400);
    assert.deepEqual(game.view("", 0).battle, opening());
  }
  assert.equal(game.apply(deploy(), 0), 200);
  assert.equal(game.apply({ ...deploy(), version: 1 }, 0), 400);
});

test("last valid timed order wins, invalid input keeps the queue, and an order at the deadline is stale", () => {
  const g = new Practice();
  assert.equal(g.apply(deploy(true), 0), 200);
  const order = { type: "order", version: 1, order: { x: 0, y: 2 } };
  assert.equal(g.apply(order, 100), 200);
  const second = { ...order, version: 2, order: { x: 2, y: 3 } };
  assert.equal(g.apply(second, 300), 200);
  assert.equal(g.apply({ type: "order", version: 3, order: { x: 9, y: 9 } }, 400), 400);
  assert.deepEqual(g.view("", WINDOW_MS - 1).queued, second.order);
  assert.equal(g.view("", WINDOW_MS - 1).battle.turn, 1);
  assert.equal(g.apply({ ...order, version: 3 }, WINDOW_MS), 409);
  const after = g.view("", WINDOW_MS);
  assert.equal(after.queued, null);
  assert.equal(king(after.battle.units, "gold")?.x, 2);
  assert.equal(g.view("", 3 * WINDOW_MS).battle.turn, 4);
  assert.equal(king(g.view("", 3 * WINDOW_MS).battle.units, "gold")?.x, 2);
});

test("rewind restores the snapshot and allows an untimed branch, even after a sleeping tab", () => {
  const g = new Practice();
  g.apply(deploy(true), 0);
  const finished = g.view("", 120_000);
  assert.equal(finished.battle.result?.reason, "regicide");
  assert.equal(g.apply({ type: "next", version: finished.version }, 120_000), 400);
  assert.equal(g.apply({ type: "rewind", version: finished.version }, 120_000), 200);
  const previous = g.view("", 240_000);
  assert.equal(previous.remaining, null);
  assert.equal(previous.battle.turn, finished.battle.turn - 1);
  assert.equal(previous.battle.result, undefined);
  assert.equal(g.apply({ type: "order", version: previous.version, order: { x: 0, y: 3 } }, 240_000), 200);
  assert.equal(g.view("", 240_000).battle.turn, finished.battle.turn);
});

test("three victories push the same front to conquest with fresh deployments", () => {
  const g = new Practice();
  const command = (input: object) => {
    const version = g.view("", 0).version;
    assert.equal(g.apply({ ...input, version }, 0), 200);
    return g.view("", 0);
  };
  for (let i = 1; i <= 3; i++) {
    const input = deploy();
    Object.assign(input.army[2]!, { x: 4, y: 1 });
    let v = command(input);
    while (!v.battle.result) v = command({ type: "order", order: { x: 1, y: 3 } });
    assert.equal(v.battle.front, i * 2);
    if (v.battle.front < GOAL) {
      const next = command({ type: "next" });
      assert.equal(next.deploying, true);
      assert.equal(next.canRewind, false);
      assert.equal(next.battle.round, i + 1);
    } else {
      assert.deepEqual(v.battle.result, { winner: "gold", reason: "conquest", final: true });
    }
  }
});

test("HTTP serves only published assets and rejects malformed, oversized and duplicate orders", async t => {
  const server = createApp();
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const root = "http://127.0.0.1:" + address.port;
  for (const path of ["/", "/client/main.js", "/icons.svg", "/style.css", "/shared/game.js"]) {
    const res = await fetch(root + path);
    assert.equal(res.status, 200);
    assert.ok((await res.text()).length > 100);
  }
  assert.equal((await fetch(root + "/server/main.ts")).status, 404);
  const post = (url: string, body: string) => fetch(url, {
    method: "POST", headers: { "content-type": "application/json" }, body,
  });
  const base = root + "/api/practice";
  const game = await (await post(base, "{}")).json() as View;
  const url = base + "/" + game.id;
  assert.equal((await post(url, "bad")).status, 400);
  assert.equal((await post(url, "x".repeat(5000))).status, 413);
  assert.equal((await post(url, JSON.stringify(deploy()))).status, 200);
  const body = JSON.stringify({ type: "order", version: 1, order: { x: 1, y: 3 } });
  assert.equal((await post(url, body)).status, 200);
  const stale = await post(url, body);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json() as View).battle.turn, 2);
});
