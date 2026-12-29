import assert from "node:assert/strict";
import { test } from "node:test";
import { aiOrder, deployAI } from "../server/ai.js";
import { at, friendlyHalf, home, king, legal, square } from "../shared/board.js";
import { buy, deployKing, nextBattle, opening, place, resolve } from "../shared/game.js";
import { afterProgress, recruitDraw } from "./fixtures.js";

test("either camp can spend its last coins on pairs without overlapping terrain or survivors", () => {
  for (const side of ["red", "gold"] as const) {
    const b = opening();
    const veteran = buy(b, side, "archer")!;
    const cell = { x: home(side, b.settings), y: 3 };
    assert.ok(place(b, side, veteran.id, cell));
    veteran.source = "survivor";
    b.coins[side] = 2;
    const draws = [0.99, recruitDraw("wolf"), recruitDraw("wolf")];
    deployAI(b, side, () => draws.shift() ?? 0);
    assert.equal(b.coins[side], 0);
    assert.equal(at(b.units, cell), veteran);
    assert.equal(king(b.units, side)!.x, home(side, b.settings));
    assert.equal(b.units.filter(u => u.role === "wolf").length, 4);
    assert.equal(new Set(b.units.map(square)).size, 6);
    assert.ok(b.units.every(u => friendlyHalf(u, side, b.settings) && !at(b.pillars, u)));
    assert.equal(b.reserve.length, 1);
    assert.notEqual(b.reserve[0]!.side, side);
  }
});

test("the same recruits can land on different squares and the budget can be saved or exhausted", () => {
  function army(spend: number, placement: number) {
    const b = opening();
    const draws = [spend, 0];
    deployAI(b, "red", () => draws.shift() ?? placement);
    return b;
  }
  const left = army(0, 0);
  const right = army(0, 0.99);
  assert.equal(left.coins.red, left.settings.startingCoins.red - 1);
  assert.equal(right.coins.red, right.settings.startingCoins.red - 1);
  assert.equal(square(left.units[1]!), "F1");
  assert.equal(square(right.units[1]!), "J7");
  const full = army(0.99, recruitDraw("necromancer"));
  assert.equal(full.coins.red, 0);
  assert.equal(full.units.filter(u => u.role === "necromancer").length, full.settings.startingCoins.red - 1);
});

test("the practice king dodges overlapping impacts without stepping onto a pillar or occupied square", () => {
  const b = opening();
  deployKing(b, "gold");
  deployKing(b, "red");
  b.boulders = [{ x: 9, y: 3 }, { x: 9, y: 2 }];
  b.pillars.push({ x: 9, y: 4 });
  assert.deepEqual(aiOrder(b, "red"), { x: 8, y: 4 });
  assert.ok(place(b, "red", buy(b, "red", "knight")!.id, { x: 8, y: 4 }));
  assert.deepEqual(aiOrder(b, "red"), { x: 8, y: 3 });
  b.boulders = [{ x: 8, y: 2 }];
  assert.deepEqual(aiOrder(b, "red"), { x: 9, y: 3 });
});

test("either king strikes diagonally, keeps fighting after two blows and retreats when badly hurt", () => {
  let b = opening();
  deployKing(b, "gold");
  deployKing(b, "red");
  const gold = king(b.units, "gold")!;
  gold.x = 8;
  gold.y = 4;
  for (let i = 0; i < 4; i++) {
    const orders = { gold: aiOrder(b, "gold"), red: aiOrder(b, "red") };
    assert.deepEqual(orders, { gold: { x: 9, y: 3 }, red: { x: 8, y: 4 } });
    b = resolve(b, orders);
    assert.deepEqual(b.events.map(e => e.kind), ["hit", "hit"]);
  }
  assert.equal(aiOrder(b, "red"), "withdraw");
  const end = resolve(b, { gold, red: aiOrder(b, "red") });
  assert.equal(end.result?.reason, "withdrawal");
  const next = nextBattle(end);
  deployKing(next, "red");
  assert.deepEqual(aiOrder(next, "red"), { x: 9, y: 3 });
  assert.equal(aiOrder(b, "red"), "withdraw"); // Rewind keeps the original decision.
});

test("a king with backing attacks an adjacent follower and favours a neighbouring enemy king", () => {
  const b = opening();
  deployKing(b, "red");
  deployKing(b, "gold");
  const knight = buy(b, "gold", "knight")!;
  assert.ok(place(b, "gold", knight.id, { x: 4, y: 3 }));
  knight.x = 8;
  assert.deepEqual(aiOrder(b, "red"), { x: 8, y: 3 });
  const hit = resolve(b, { gold: king(b.units, "gold")!, red: aiOrder(b, "red") }).events[1]!;
  assert.ok(hit.kind === "hit" && hit.actor.role === "king" && hit.target.id === knight.id);

  assert.ok(place(b, "red", buy(b, "red", "guard")!.id, { x: 9, y: 2 }));
  const gold = king(b.units, "gold")!;
  gold.x = 8;
  gold.y = 4;
  assert.deepEqual(aiOrder(b, "red"), { x: 8, y: 4 });
  b.units.reverse();
  assert.deepEqual(aiOrder(b, "red"), { x: 8, y: 4 });
});

test("the king weighs active fighters, ignoring support, reserves and a narrow numerical lead", () => {
  const b = opening();
  deployKing(b, "gold");
  deployKing(b, "red");
  for (let y = 0; y < 6; y++) {
    assert.ok(place(b, "gold", buy(b, "gold", "knight")!.id, { x: 4, y }));
    if (y < 4) assert.ok(place(b, "red", buy(b, "red", "guard")!.id, { x: 8, y }));
  }
  const scout = b.units.find(u => u.role === "knight")!;
  scout.x = 6;
  assert.ok(place(b, "gold", buy(b, "gold", "healer")!.id, { x: 3, y: 3 }));
  const extra = buy(b, "gold", "archer")!;
  assert.deepEqual(aiOrder(b, "red"), { x: 9, y: 3 }); // 7 against 5.
  assert.ok(place(b, "gold", extra.id, { x: 4, y: 6 }));
  assert.deepEqual(aiOrder(b, "red"), { x: 9, y: 3 }); // No progress yet.
  assert.equal(aiOrder(afterProgress(b), "red"), "withdraw"); // 8 against 5, still unhurt.
  scout.x = 5;
  assert.deepEqual(aiOrder(afterProgress(b), "red"), { x: 9, y: 3 }); // No nearby threat.
});

test("the practice king can retreat through its own ranks but detours around a Catapult", () => {
  for (const role of ["healer", "catapult"] as const) {
    const b = opening();
    deployKing(b, "gold");
    const k = king(b.reserve, "red")!;
    assert.ok(place(b, "red", k.id, { x: 8, y: 3 }));
    const ally = buy(b, "red", role)!;
    assert.ok(place(b, "red", ally.id, { x: 9, y: 3 }));
    k.hp[0] = 25;
    const order = aiOrder(b, "red");
    assert.ok(order !== "withdraw" && order.x === 9);
    const next = resolve(afterProgress(b), { gold: king(b.units, "gold")!, red: order });
    assert.equal(next.events[1]!.kind, role === "healer" ? "swap" : "move");
    // The displaced Healer acts from the old royal square and saves the King a retreat.
    assert.deepEqual(aiOrder(next, "red"), role === "healer" ? { x: 9, y: 3 } : "withdraw");
  }
});

test("a surviving king detours toward home and fights if there is no escape", () => {
  const b = opening();
  const k = king(b.reserve, "red")!;
  assert.ok(place(b, "red", k.id, { x: 8, y: 3 }));
  k.source = "survivor";
  k.hp[1] = 25;
  b.pillars.push({ x: 9, y: 3 });
  deployAI(b, "red", () => 0);
  assert.equal(square(k), "I4");
  const order = aiOrder(b, "red");
  assert.ok(legal(b, "red", order));
  assert.ok(order !== "withdraw" && order.x === 9 && order.y !== 3);
  b.pillars.push({ x: 9, y: 2 }, { x: 9, y: 4 }, { x: 8, y: 2 }, { x: 8, y: 4 });
  assert.deepEqual(aiOrder(b, "red"), { x: 8, y: 3 });
  deployKing(b, "gold");
  king(b.units, "gold")!.x = 7;
  assert.deepEqual(aiOrder(b, "red"), { x: 7, y: 3 });
});
