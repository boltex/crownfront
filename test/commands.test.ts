import assert from "node:assert/strict";
import { test } from "node:test";
import { kingOrder } from "../client/commands.js";
import { legal } from "../shared/board.js";

const king = { id: "gold0", role: "king", side: "gold", x: 1, y: 3 } as const;
const keys = new Set<string>();

test("all nine keypad positions work with Num Lock on or off, including hold", () => {
  const unlocked = ["End", "ArrowDown", "PageDown", "ArrowLeft", "Clear", "ArrowRight", "Home", "ArrowUp", "PageUp"];
  const squares = [[0,4], [1,4], [2,4], [0,3], [1,3], [2,3], [0,2], [1,2], [2,2]];
  for (const [i, key] of unlocked.entries()) {
    const number = String(i + 1);
    const [x, y] = squares[i]!;
    for (const [label, code] of [[key, "Numpad" + number], [number, "Numpad" + number],
      [number, "Digit" + number], [key, key]] as const) {
      assert.deepEqual(kingOrder(king, label, code, keys), { x, y });
    }
  }
});

test("arrows combine in either order and each command starts at the king", () => {
  assert.deepEqual(kingOrder(king, "ArrowUp", "ArrowUp", new Set(["ArrowRight"])), { x: 2, y: 2 });
  assert.deepEqual(kingOrder(king, "ArrowRight", "ArrowRight", new Set(["ArrowUp"])), { x: 2, y: 2 });
  assert.deepEqual(kingOrder(king, "ArrowLeft", "ArrowLeft", new Set(["ArrowDown"])), { x: 0, y: 4 });
  assert.deepEqual(kingOrder(king, " ", "Space", keys), { x: 1, y: 3 });
  assert.equal(kingOrder(king, "Tab", "Tab", keys), null);
});

test("keyboard choices follow normal strike, blocked square and withdrawal rules", () => {
  const target = { ...king, id: "another", x: 2, role: "knight" } as const;
  const order = kingOrder(king, "ArrowRight", "ArrowRight", keys)!;
  assert.ok(!legal([king, target], "gold", order));
  assert.ok(legal([king, { ...target, side: "red" }], "gold", order));
  const edge = { ...king, x: 0 };
  assert.equal(kingOrder(edge, "ArrowLeft", "ArrowLeft", keys), "withdraw");
  assert.equal(kingOrder(edge, "4", "Numpad4", keys), "withdraw");
  assert.ok(!legal([edge], "gold", kingOrder(edge, "7", "Numpad7", keys)!));
});
