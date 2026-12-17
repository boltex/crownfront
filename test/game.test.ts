import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advance, at, automatic, GOAL, HEIGHT, inside, king, legal, MAX_TURNS, opening, opponent,
  resolve, ROLES, square, WIDTH,
} from "../shared/game.js";
import type { Battle, Role, Side, Unit } from "../shared/game.js";

function unit(side: Side, role: Role, x: number, y: number, hp: number = ROLES[role].hp): Unit {
  return { side, role, x, y, hp, id: side + role + x + y };
}

function position(...units: Unit[]): Battle {
  return { ...opening(), units };
}

function hold(b: Battle) {
  return { gold: king(b.units, "gold")!, red: king(b.units, "red")! };
}

test("only adjacent empty squares, enemies and the king's own square are legal orders", () => {
  const u = opening().units;
  assert.ok(legal(u, "gold", { x: 1, y: 3 }));
  assert.ok(legal(u, "gold", { x: 2, y: 2 }));
  assert.ok(!legal(u, "gold", { x: 2, y: 4 }));
  assert.ok(!legal(u, "gold", { x: 3, y: 3 }));
  assert.ok(!legal(u, "gold", { x: 1.5, y: 3 }));
  assert.ok(!legal(u, "gold", "withdraw"));
});

test("a contested empty tile blocks both kings and leaves the input intact", () => {
  const b = position(unit("gold", "king", 3, 3), unit("red", "king", 5, 3));
  const before = structuredClone(b);
  const to = { x: 4, y: 3 };
  const n = resolve(b, { gold: to, red: to });
  assert.deepEqual(b, before);
  assert.deepEqual(n.units, b.units);
  assert.equal(n.log.filter(line => line.includes("blocked")).length, 2);
});

test("locked strikes land even if the other king steps away", () => {
  const b = position(unit("gold", "king", 4, 3), unit("red", "king", 5, 3));
  const next = resolve(b, { gold: { x: 5, y: 3 }, red: { x: 6, y: 3 } });
  assert.equal(at(next.units, { x: 6, y: 3 })?.hp, 2);
  assert.equal(king(next.units, "gold")?.x, 4);
});

test("two lethal strikes draw the war without scoring territory", () => {
  const b = position(unit("gold", "king", 4, 3, 2), unit("red", "king", 5, 3, 2));
  const n = resolve(b, { gold: b.units[1]!, red: b.units[0]! });
  assert.deepEqual(n.result, { winner: "draw", reason: "regicide", final: true });
  assert.equal(n.front, 0);
});

test("regicide overrides the loss of the victor's final knight at match point", () => {
  const b = position(unit("gold", "king", 0, 0), unit("gold", "knight", 7, 3, 2),
    unit("red", "king", 8, 3, 2), unit("red", "knight", 6, 2));
  b.front = 1 - GOAL;
  const next = resolve(b, hold(b));
  assert.deepEqual(next.result, { winner: "gold", reason: "regicide", final: true });
  assert.equal(next.units.some(u => u.side === "gold" && u.role === "knight"), false);
  assert.equal(next.front, b.front);
});

test("a healer can save a wounded king in the same exchange", () => {
  const b = position(unit("gold", "king", 3, 3, 2), unit("gold", "healer", 2, 3),
    unit("gold", "knight", 0, 6), unit("red", "knight", 4, 3), unit("red", "king", 8, 3));
  const next = resolve(b, hold(b));
  assert.equal(king(next.units, "gold")?.hp, 1);
  assert.equal(next.result, undefined);
});

test("archers can hit at diagonal range three, back off at contact and close at four", () => {
  const a = unit("gold", "archer", 3, 3);
  for (const [range, kind] of [[1, "move"], [2, "hit"], [3, "hit"], [4, "move"]] as const) {
    const enemy = unit("red", "knight", 3 + range, 3 - Math.min(3, range));
    const action = automatic(a, [a, enemy]);
    assert.equal(action.kind, kind);
    if (action.kind === "move") assert.equal(action.to.x, range === 1 ? 2 : 4);
  }
});

test("front counts only the deepest survivor of the winning side, mirrored with a floor of one", () => {
  const units = [unit("gold", "knight", 7, 0), unit("red", "king", 9, 0), unit("red", "knight", 2, 0)];
  assert.equal(advance(units, "gold"), 3);
  assert.equal(advance(units, "red"), -3);
  assert.equal(advance([unit("gold", "archer", 1, 1)], "gold"), 1);
});

test("a king can concede ground at either home edge, but cannot escape lethal damage", () => {
  for (const side of ["gold", "red"] as const) {
    const b = opening();
    king(b.units, side)!.x = side === "gold" ? 0 : WIDTH - 1;
    b.front = (side === "gold" ? -1 : 1) * (GOAL - 1);
    const next = resolve(b, { ...hold(b), [side]: "withdraw" });
    assert.equal(next.result?.reason, "conquest");
    assert.equal(Math.abs(next.front), GOAL);
  }
  const b = position(unit("gold", "king", 0, 1, 1), unit("red", "knight", 1, 1), unit("red", "king", 9, 1));
  const next = resolve(b, { ...hold(b), gold: "withdraw" });
  assert.equal(next.result?.reason, "regicide");
});

test("simultaneous withdrawals give no ground, and the turn cap draws a stalled war", () => {
  const b = opening(3);
  king(b.units, "gold")!.x = 0;
  king(b.units, "red")!.x = WIDTH - 1;
  const n = resolve(b, { gold: "withdraw", red: "withdraw" });
  assert.equal(n.front, 3);
  assert.equal(n.result?.winner, "draw");
  assert.equal(n.result?.final, false);
  b.turn = MAX_TURNS;
  assert.deepEqual(resolve(b, hold(b)).result, { winner: "draw", reason: "stalemate", final: true });
});

test("turns are reproducible regardless of array order, bounded and free from overlaps", () => {
  for (let i = 0; i < 60; i++) {
    let b = opening();
    while (!b.result) {
      const k = king(b.units, "gold")!;
      const choices = [];
      for (let x = k.x - 1; x <= k.x + 1; x++) {
        for (let y = k.y - 1; y <= k.y + 1; y++) {
          if (legal(b.units, "gold", { x, y })) choices.push({ x, y });
        }
      }
      const orders = { gold: choices[(i + b.turn) % choices.length]!, red: opponent(b) };
      const next = resolve(b, orders);
      assert.deepEqual(next, resolve({ ...b, units: [...b.units].reverse() }, orders));
      assert.ok(next.units.every(u => inside(u) && u.hp > 0 && u.hp <= ROLES[u.role].hp));
      assert.equal(next.units.length, new Set(next.units.map(square)).size);
      assert.ok(next.turn <= MAX_TURNS + 1);
      b = next;
    }
  }
});

test("a 180-degree rotation with exchanged colours preserves targeting and movement", () => {
  const b = opening();
  const rotate = (u: Unit): Unit => ({
    ...u, side: u.side === "gold" ? "red" : "gold", x: WIDTH - 1 - u.x, y: HEIGHT - 1 - u.y,
  });
  const rotated = position(...b.units.map(rotate));
  assert.deepEqual(resolve(b, hold(b)).units.map(rotate), resolve(rotated, hold(rotated)).units);
});

test("the D6 to E2 deployment experiment changes a lost king to a two-file advance", () => {
  for (const redeploy of [false, true]) {
    let b = opening();
    if (redeploy) Object.assign(at(b.units, { x: 3, y: 5 })!, { x: 4, y: 1 });
    while (!b.result) b = resolve(b, { gold: hold(b).gold, red: opponent(b) });
    assert.equal(b.turn - 1, redeploy ? 10 : 11);
    assert.equal(b.result.winner, redeploy ? "gold" : "red");
    assert.equal(b.result.reason, redeploy ? "rout" : "regicide");
    assert.equal(b.front, redeploy ? 2 : 0);
  }
});

test("the king can contest C5 to buy an extra shot for the archer", () => {
  let b = opening();
  while (!b.result) {
    const gold = b.turn === 7 ? { x: 1, y: 4 } : b.turn === 9 ? { x: 2, y: 4 } : hold(b).gold;
    b = resolve(b, { gold, red: opponent(b) });
    if (b.turn === 10) {
      assert.equal(b.log.filter(line => line.includes("blocked at C5")).length, 2);
      assert.equal(square(king(b.units, "gold")!), "B5");
    }
  }
  assert.equal(b.front, 1);
  assert.equal(b.turn, 15);
  assert.equal(king(b.units, "gold")?.hp, 1);
});
