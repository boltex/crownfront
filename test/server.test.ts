import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/http.js";
import { Practice } from "../server/practice.js";
import { COAST, king } from "../shared/board.js";
import { WINDOW_MS } from "../shared/protocol.js";
import type { View } from "../shared/protocol.js";

function deploy(timed = false, view = new Practice().view("", 0)) {
  const army = view.battle.units.filter(u => u.side === "gold").map(({ id, x, y, role }) => ({ id, x, y, role }));
  return { version: view.version, type: "deploy", timed, army };
}

test("deployment validates identity, roles, occupied squares, camps and the king", () => {
  const game = new Practice();
  const before = game.view("", 0);
  for (const bad of [{ x: 7 }, { x: 1.5 }, { y: -1 }, { x: 1, y: 3 }, { role: "king" },
    { role: "healer" }, { role: "toString" }, { role: "wizard" }, { id: "unknown" }]) {
    const input = deploy();
    Object.assign(input.army[1]!, bad);
    assert.equal(game.apply(input, 0), 400);
    assert.deepEqual(game.view("", 0), before);
  }
  assert.equal(game.apply(deploy(), 0), 200);
  assert.equal(game.apply({ ...deploy(), version: 1 }, 0), 400);
});

test("last valid order wins. Playback takes none of the next five seconds", () => {
  const g = new Practice();
  assert.equal(g.apply(deploy(true), 0), 200);
  const order = { type: "order", version: 1, order: { x: 0, y: 2 } };
  assert.equal(g.apply(order, 100), 200);
  const second = { ...order, version: 2, order: { x: 2, y: 3 } };
  assert.equal(g.apply(second, 300), 200);
  assert.equal(g.apply({ type: "order", version: 3, order: { x: 9, y: 9 } }, 400), 400);
  assert.deepEqual(g.view("", WINDOW_MS - 1).queued, second.order);
  assert.equal(g.apply({ ...order, version: 3 }, WINDOW_MS), 409);
  const after = g.view("", WINDOW_MS);
  assert.equal(after.queued, null);
  assert.equal(king(after.battle.units, "gold")?.x, 2);
  assert.ok(after.awaitingPlayback);
  assert.equal(after.remaining, null);
  assert.equal(g.apply({ ...order, version: after.version }, 6000), 400);
  assert.deepEqual(g.view("", 20000), after);
  assert.equal(g.apply({ type: "ready", version: after.version }, 20000), 200);
  assert.equal(g.view("", 20000).remaining, WINDOW_MS);
  assert.equal(g.view("", 25000).battle.turn, 3);
  assert.equal(king(g.view("", 25000).battle.units, "gold")?.x, 2);
});

test("rewind restores initiative, pools and the pre-withdrawal position for an untimed branch", () => {
  const g = new Practice(true);
  const input = deploy(true);
  input.army[0]!.x = 0;
  g.apply(input, 0);
  const before = g.view("", 0);
  assert.equal(g.apply({ type: "order", version: 1, order: "withdraw" }, 300), 200);
  const end = g.view("", WINDOW_MS);
  assert.equal(end.battle.result?.reason, "withdrawal");
  assert.equal(end.awaitingPlayback, false);
  assert.ok(end.battle.reserve.length);
  assert.equal(g.apply({ type: "rewind", version: end.version }, 9000), 200);
  const rewound = g.view("", 120000);
  assert.equal(rewound.remaining, null);
  assert.deepEqual(rewound.battle, before.battle);
  assert.equal(g.apply({ type: "order", version: rewound.version, order: { x: 1, y: 3 } }, 120000), 200);
  assert.equal(g.view("", 120000).battle.result, undefined);
});

test("normal responses contain no health or rules. Developer sessions include independent pools", () => {
  const g = new Practice();
  assert.equal(g.apply(deploy(), 0), 200);
  assert.equal(g.apply({ type: "order", version: 1, order: { x: 1, y: 3 } }, 100), 200);
  assert.doesNotMatch(JSON.stringify(g.view("", 100)), /"(hp|max|debug|damage|rule|power)":/);
  const debug = new Practice(true);
  const v = debug.view("", 0);
  assert.deepEqual(king(v.battle.units, "gold")!.debug?.max, [80,80,80,80]);
  assert.notEqual(v.battle.units[1]!.debug?.max, v.battle.units[1]!.debug?.hp);
});

test("only returning reserves and new recruits may be placed, only recruits may change roles", () => {
  const g = new Practice();
  const input = deploy();
  input.army[0]!.x = 0;
  assert.equal(g.apply(input, 0), 200);
  assert.equal(g.apply({ type: "order", version: 1, order: "withdraw" }, 1), 200);
  assert.equal(g.apply({ type: "next", version: 2 }, 2), 200);
  const draft = g.view("", 2);
  assert.equal(draft.battle.round, 2);
  assert.equal(draft.battle.front, -1);
  assert.equal(draft.canRewind, false);
  const changed = deploy(false, draft);
  const veteran = draft.battle.units.find(u => u.side === "gold" && u.source === "survivor")!;
  changed.army.find(u => u.id === veteran.id)!.x = 0;
  assert.equal(g.apply(changed, 3), 400);
  const swap = deploy(false, draft);
  swap.army.find(u => u.role === "king")!.role = "knight";
  assert.equal(g.apply(swap, 4), 400);
  assert.equal(g.apply(deploy(false, draft), 5), 200);
});

test("repeated retreats reach the coast, then lose at sea, without a deployment dead end", () => {
  const g = new Practice();
  const command = (input: object) => {
    const version = g.view("", 0).version;
    assert.equal(g.apply({ ...input, version }, 0), 200);
    return g.view("", 0);
  };
  let v = g.view("", 0);
  for (let i = 0; i <= COAST; i++) {
    const input = deploy(false, v);
    const k = input.army.find(u => u.role === "king")!;
    k.x = 0;
    k.y = [0,1,2,3,4,5,6].find(y => !v.battle.units.some(u => u.x === 0 && u.y === y && u.id !== k.id))!;
    command(input);
    v = command({ type: "order", order: "withdraw" });
    if (v.battle.result?.final) break;
    assert.equal(v.battle.result?.reason, "withdrawal");
    v = command({ type: "next" });
  }
  assert.equal(v.battle.front, -COAST);
  assert.deepEqual(v.battle.result, { winner: "red", reason: "sea", final: true });
  assert.equal(g.apply({ type: "next", version: v.version }, 0), 400);
});

test("HTTP serves only published assets and rejects malformed, oversized and duplicate orders", async t => {
  const server = createApp();
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const root = "http://127.0.0.1:" + address.port;
  for (const path of ["/", "/client/main.js", "/icons.svg", "/style.css", "/shared/board.js",
    "/client/playback.js", "/client/audio.js", "/client/commands.js", "/favicon.svg", "/?debug=1"]) {
    const res = await fetch(root + path);
    assert.equal(res.status, 200);
    const contents = await res.text();
    assert.ok(contents.length > 100);
    if (path === "/favicon.svg") {
      assert.match(res.headers.get("content-type")!, /^image\/svg\+xml/);
      assert.match(contents, /<svg /);
    }
    if (path === "/" || path === "/?debug=1") {
      assert.match(contents, /rel="icon"[^>]*href="\/favicon\.svg"/);
      assert.match(res.headers.get("content-security-policy")!, /default-src 'self'/);
    }
  }
  assert.equal((await fetch(root + "/server/main.ts")).status, 404);
  const post = (url: string, body: string) => fetch(url, {
    method: "POST", headers: { "content-type": "application/json" }, body,
  });
  const base = root + "/api/practice";
  assert.equal((await fetch(root + "/shared/game.js")).status, 404);
  const debug = await (await post(base + "?debug=1", "{}")).json() as View;
  assert.ok(debug.battle.units[0]?.debug);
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
