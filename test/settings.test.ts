import assert from "node:assert/strict";
import { test } from "node:test";
import { placementAt } from "../client/commands.js";
import { afterEvent, eventDuration } from "../client/playback.js";
import { aiOrder, deployAI } from "../server/ai.js";
import { Practice } from "../server/practice.js";
import { at, atSea, friendlyHalf, inside, king, legal, square } from "../shared/board.js";
import { buy, deployKing, freeCells, nextBattle, opening, place, resolve } from "../shared/game.js";
import type { Command } from "../shared/protocol.js";
import { DEFAULT_SETTINGS, isWarSettings, openingPillars } from "../shared/settings.js";
import { afterProgress } from "./fixtures.js";

const custom = {
  width: 14, height: 10, coast: 2, obstacles: 0,
  startingCoins: { gold: 8, red: 0 }, income: { gold: 3, red: 2 },
  deploySeconds: 0, orderSeconds: 3, actionMs: 100,
};

function send(game: Practice, command: Command, now: number) {
  const { version } = game.view("", now);
  assert.equal(game.apply({ version, ...command }, now), 200);
  return game.view("", now);
}

test("a default war starts both armies with twelve coins before recruitment", () => {
  assert.deepEqual(opening().coins, { gold: 12, red: 12 });
});

test("stalemate allows two turns beyond the longer dimension and at least twelve turns", () => {
  for (const [width, height, limit] of [[6, 5, 12], [10, 7, 12], [24, 7, 26], [8, 16, 18]] as const) {
    let b = opening({ ...DEFAULT_SETTINGS, width, height });
    deployKing(b, "gold");
    deployKing(b, "red");
    const orders = { gold: king(b.units, "gold")!, red: king(b.units, "red")! };
    for (let i = 0; i < limit; i++) {
      assert.equal(b.result, undefined);
      b = resolve(b, orders);
    }
    assert.equal(b.result?.reason, "stalemate");
  }
});

test("settings validate both purses, dimensions and clocks before creating a war", () => {
  assert.ok(isWarSettings(DEFAULT_SETTINGS));
  assert.ok(isWarSettings(custom));
  for (const bad of [{ width: 7 }, { width: 26 }, { height: 4 }, { height: 17 }, { coast: -1 },
    { obstacles: 21 }, { startingCoins: { gold: 0, red: 101 } }, { income: { gold: 1 } },
    { income: { gold: 4.5, red: 5 } }, { actionMs: 0 }, { orderSeconds: "3" },
    { deploySeconds: -1 }, { orderSeconds: 91 }, { unknown: true }]) {
    assert.ok(!isWarSettings({ ...custom, ...bad }), JSON.stringify(bad));
  }
});

test("preview terrain is deterministic and always leaves an open path between rear squares", () => {
  assert.deepEqual(openingPillars(DEFAULT_SETTINGS).map(square), ["C6", "H2"]);
  for (let width = 6; width <= 24; width += 2) {
    for (let height = 5; height <= 16; height++) {
      const settings = { ...custom, width, height, obstacles: 20 };
      const pillars = openingPillars(settings);
      assert.equal(new Set(pillars.map(square)).size, 20);
      for (const p of pillars) {
        assert.ok(inside(p, settings));
        assert.notEqual(p.y, Math.floor((height - 1) / 2));
        assert.ok(at(pillars, { x: width - 1 - p.x, y: height - 1 - p.y }));
      }
      assert.deepEqual(openingPillars({ ...settings, obstacles: 3 }), pillars.slice(0, 3));
    }
  }
});

test("simultaneous wars keep independent clocks, placement halves, income and coast", () => {
  const classic = new Practice();
  const g = new Practice(false, 0, () => 0, { ...custom, startingCoins: { ...custom.startingCoins, red: 1 } });
  const v = send(g, { type: "buy", role: "guard" }, 120000);
  assert.equal(v.placementRemaining, null);
  assert.equal(v.deploying, true);
  assert.deepEqual(v.battle.coins, { gold: 7 });
  const id = v.battle.reserve.at(-1)!.id;
  const to = { x: 6, y: 0 }; // Meet Red's Knight at H1.
  assert.ok(placementAt(v.battle, to, id));
  assert.equal(placementAt(v.battle, { x: 7, y: 9 }, id), undefined);
  send(g, { type: "place", id, to }, 120000);
  const start = send(g, { type: "deploy" }, 120000);
  assert.equal(start.remaining, 3000);
  assert.equal(square(king(start.battle.units, "red")!), "N5");
  assert.equal(square(king(start.battle.units, "gold")!), "A5");
  assert.equal(start.battle.coins.red, 0);
  const contact = send(g, { type: "order", order: { x: 0, y: 4 }, confirm: true }, 120000);
  assert.ok(contact.battle.events.some(e => e.kind === "hit"));
  send(g, { type: "ready" }, 120000);
  const order = { type: "order", order: "withdraw" } as const;
  send(g, order, 121000);
  assert.equal(g.view("", 122999).battle.front, 0);
  const end = g.view("", 123000);
  assert.equal(end.battle.front, -1);
  assert.equal(eventDuration(end.battle.events[0]!, false, custom.actionMs), 100);
  assert.equal(eventDuration(end.battle.events[0]!, true, custom.actionMs), 200);
  assert.deepEqual(send(g, { type: "rewind" }, 124000).battle, contact.battle);
  send(g, { ...order, confirm: true }, 125000);
  const next = send(g, { type: "next" }, 126000);
  assert.deepEqual(next.battle.coins, { gold: 11 }); // Seven saved, three income, one levy.
  assert.equal(square(next.battle.units.find(u => u.id === id)!), "H1");
  const again = send(g, { type: "deploy" }, 127000);
  assert.equal(again.battle.coins.red, 1); // Red received two and bought one.
  assert.equal(again.remaining, 3000);
  send(g, { type: "order", order: { x: 0, y: 4 } }, 127100);
  assert.ok(g.view("", 130000).awaitingPlayback);
  assert.equal(send(g, { type: "ready" }, 140000).remaining, 3000);
  assert.deepEqual(classic.view("", 0).battle.settings, DEFAULT_SETTINGS);
  assert.equal(classic.view("", 0).placementRemaining, 45000);
});

test("a zero coast makes either king's first withdrawal a surrender", () => {
  for (const side of ["red", "gold"] as const) {
    const b = opening({ ...custom, coast: 0, width: 24, height: 16 });
    deployKing(b, "gold");
    deployKing(b, "red");
    const k = king(b.units, "red")!;
    assert.equal(square(k), "X8");
    assert.ok(atSea(0, side, b.settings));
    assert.ok(legal(b, "red", { x: 22, y: 8 }));
    assert.ok(!legal(b, "red", { x: 24, y: 8 }));
    const end = resolve(b, { gold: king(b.units, "gold")!, red: k, [side]: "withdraw" });
    assert.equal(end.result?.reason, "sea");
    assert.equal(end.result?.final, true);
    assert.equal(end.front, 0);
  }
});

test("AI movement and an advance across a wide field use the selected boundaries", () => {
  const b = opening({ ...custom, coast: 4, startingCoins: { gold: 1, red: 1 } });
  deployAI(b, "red", () => .99);
  deployKing(b, "gold");
  assert.ok(b.units.filter(u => u.side === "red").every(u => friendlyHalf(u, "red", custom)));
  const red = king(b.units, "red")!;
  red.x = 11;
  red.hp[0] = 20;
  assert.deepEqual(aiOrder(b, "red"), { x: 12, y: 4 });
  const scout = b.units.find(u => u.role !== "king")!;
  scout.x = 2;
  const end = resolve(afterProgress(b), { gold: "withdraw", red });
  assert.equal(end.front, -4);
  assert.equal(square(end.units[0]!), "G10");
  assert.deepEqual(end.events.reduce(afterEvent, b.units).map(square), ["G10"]);
});

test("a full deployment keeps a square for the king, including after a crowded shift", () => {
  const options = { ...custom, width: 6, height: 5, obstacles: 20, deploySeconds: 15,
    startingCoins: { gold: 100, red: 100 } };
  const g = new Practice(false, 0, () => .99, options);
  const free = freeCells(opening(options), "gold");
  for (const to of free.slice(1)) {
    const id = send(g, { type: "buy", role: "squire" }, 0).battle.reserve.at(-1)!.id;
    send(g, { type: "place", id, to }, 0);
  }
  const v = send(g, { type: "buy", role: "wolf" }, 0);
  const id = v.battle.reserve.at(-1)!.id;
  assert.equal(placementAt(v.battle, free[0]!, id), undefined);
  assert.equal(g.apply({ type: "place", id, to: free[0], version: v.version }, 0), 400);
  assert.ok(g.view("", 14999).deploying);
  assert.equal(square(king(g.view("", 15000).battle.units, "gold")!), square(free[0]!));

  const b = opening({ ...options, obstacles: 0 });
  for (const side of ["gold", "red"] as const) deployAI(b, side, () => .99);
  const end = resolve(afterProgress(b), { gold: "withdraw", red: king(b.units, "red")! });
  const next = nextBattle(end);
  for (const side of ["gold", "red"] as const) {
    deployKing(next, side);
    assert.ok(friendlyHalf(king(next.units, side)!, side, options));
  }
  assert.equal(new Set(next.units.map(square)).size, next.units.length);
});
