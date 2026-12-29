import assert from "node:assert/strict";
import { test } from "node:test";
import { easy } from "../server/ai.js";
import { forecast } from "../server/forecast.js";
import { smart } from "../server/smart.js";
import { king, legal, same } from "../shared/board.js";
import type { Event, Order, Side } from "../shared/board.js";
import { deployKing, opening, resolve } from "../shared/game.js";
import { createUnit } from "../shared/deployment.js";
import { profiles } from "../shared/stats.js";
import { playWar } from "../tools/arena/war.js";
import { afterProgress } from "./fixtures.js";

function duel() {
  const b = opening();
  deployKing(b, "gold");
  deployKing(b, "red");
  return { b, gold: king(b.units, "gold")!, red: king(b.units, "red")! };
}

function noRandom(): never {
  throw new Error("King orders must leave the deployment stream untouched");
}

test("Smart inherits Easy deployments and chooses legal orders without changing the live position", () => {
  assert.equal(smart.deploy, easy.deploy);
  playWar({ seed: 120, opponents: { gold: smart, red: smart }, maxTurns: 3,
    onTurn(before, orders) {
      const snapshot = structuredClone(before);
      for (const side of ["gold", "red"] as const) {
        assert.ok(legal(before, side, orders[side]));
        smart.order(before, side, noRandom);
      }
      assert.deepEqual(before, snapshot);
    } });
});

test("a sleeping King has no choice and neither camp volunteers to retreat into the sea", () => {
  for (const side of ["red", "gold"] as const) {
    const { b } = duel();
    const k = king(b.units, side)!;
    k.asleep = true;
    assert.deepEqual(smart.order(b, side, noRandom), { x: k.x, y: k.y });
    delete k.asleep;
    k.hp.fill(1);
    b.front = (side === "gold" ? -1 : 1) * b.settings.coast;
    assert.equal(easy.order(b, side, noRandom), "withdraw");
    assert.notEqual(smart.order(b, side, noRandom), "withdraw");
  }
});

test("Smart withdraws when surrounded at home with no surviving step or strike", () => {
  const { b, gold } = duel();
  gold.hp.fill(1);
  for (const y of [2, 3, 4]) {
    b.units.push({ ...createUnit("red", "knight", y, 1), x: 1, y });
  }
  for (const opponent of [easy, smart]) {
    assert.notEqual(opponent.order(b, "gold", noRandom), "withdraw");
    assert.equal(opponent.order(afterProgress(b), "gold", noRandom), "withdraw");
  }
});

test("a King can make way through an ally to survive a direct boulder", () => {
  const { b, gold, red } = duel();
  gold.x = 2;
  gold.hp[1] = 50;
  b.boulders = [{ x: gold.x, y: gold.y }];
  const ally = { ...createUnit("gold", "guard", 1, 1), x: 1, y: 3 };
  b.units.push(ally);
  b.pillars = [];
  for (const x of [1, 2, 3]) for (const y of [2, 3, 4]) {
    if (!same(gold, { x, y }) && !same(ally, { x, y })) b.pillars.push({ x, y });
  }
  const order = smart.order(b, "gold", noRandom);
  assert.deepEqual(order, { x: ally.x, y: ally.y });
  const after = resolve(b, { gold: order, red });
  assert.ok(king(after.units, "gold"));
  assert.ok(after.events.some(e => e.kind === "swap"));
});

test("the forecast uses public damage reports and ignores hidden enemy health, gear and private state", () => {
  const { b, gold, red } = duel();
  gold.x = 4;
  red.x = 5;
  const hit: Event = { kind: "hit", actor: gold, target: red };
  const history = [[hit], [hit]];
  const before = forecast(b, "gold", history);
  assert.equal(king(before.units, "red")!.hp[0], profiles.king.hp[0] - 2 * profiles.king.damage![0]);
  const first = smart.order(b, "gold", noRandom, history);
  red.hp.fill(1);
  red.max.fill(1);
  red.armour = [20, 20];
  red.roleState = { guardResting: true };
  assert.deepEqual(forecast(b, "gold", history), before);
  assert.deepEqual(smart.order(b, "gold", noRandom, history), first);
});

test("Smart takes a winning strike when acting first, even if the other King orders a step", () => {
  const { b, gold, red } = duel();
  gold.x = 4;
  red.x = 5;
  const history: Event[][] = [[{ kind: "revive", actor: gold, target: red }]];
  red.hp.fill(1);
  const order = smart.order(b, "gold", noRandom, history);
  assert.deepEqual(order, { x: red.x, y: red.y });
  const pair: Record<Side, Order> = { gold: order, red: { x: 6, y: 3 } };
  assert.equal(resolve(b, pair).result?.winner, "gold");
});
