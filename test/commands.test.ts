import assert from "node:assert/strict";
import { test } from "node:test";
import { KingKeys, kingOrder, sameOrder } from "../client/commands.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import { legal } from "../shared/board.js";
import type { Order } from "../shared/board.js";

const king = { id: "gold0", role: "king", side: "gold", x: 1, y: 3 } as const;
const keys = new Set<string>();
const press = (key: string, code = key) => ({ key, code, repeat: false });

test("Red uses screen directions and only withdraws straight right from its own rear column", () => {
  const settings = { ...DEFAULT_SETTINGS, width: 14 };
  const edge = { x: 13, y: 3 };
  const orders: Order[] = [];
  const input = new KingKeys(order => orders.push(order), () => assert.fail("unexpected confirmation"));
  input.keyDown(edge, press("ArrowRight"), "red", settings);
  input.keyUp("ArrowRight");
  input.keyDown(edge, press("ArrowRight", "Numpad6"), "red", settings);
  input.keyDown(edge, press("ArrowLeft"), "red", settings);
  input.keyDown(edge, press("ArrowUp"), "red", settings);
  assert.deepEqual(orders, ["withdraw", "withdraw", { x: 12, y: 3 }, { x: 12, y: 2 }]);
  assert.deepEqual(kingOrder({ x: 9, y: 3 }, "6", "Digit6", keys, "red", settings), { x: 10, y: 3 });
  assert.deepEqual(kingOrder({ x: 0, y: 3 }, "4", "Digit4", keys, "red", settings), { x: -1, y: 3 });
});

test("arrows preview immediately, combine while held and never confirm on their own", () => {
  const sent: Order[] = [];
  const input = new KingKeys(order => sent.push(order), () => assert.fail("unexpected confirmation"));
  input.keyDown(king, press("ArrowRight"));
  assert.deepEqual(sent, [{ x: 2, y: 3 }]);
  input.keyDown(king, press("ArrowUp"));
  input.keyUp("ArrowRight");
  input.keyDown(king, press("ArrowDown"));
  input.clear();
  input.keyDown(king, press("ArrowLeft"));
  assert.deepEqual(sent, [{ x: 2, y: 3 }, { x: 2, y: 2 }, { x: 1, y: 4 }, { x: 0, y: 3 }]);
});

test("Space and 5 select Hold, while Enter and keypad Enter confirm once per press", () => {
  const actions: (Order | "confirm")[] = [];
  const input = new KingKeys(order => actions.push(order), () => actions.push("confirm"));
  for (const code of ["Enter", "NumpadEnter"]) {
    assert.ok(input.keyDown(king, press("Enter", code)));
    input.clear(); // Playback clears held arrows before the next turn.
    assert.ok(input.keyDown(king, { ...press("Enter", code), repeat: true }));
    input.keyUp("Enter");
  }
  for (const key of [press(" ", "Space"), press("5", "Digit5"), press("5", "Numpad5")]) {
    input.keyDown(king, key);
    input.keyDown(king, { ...key, repeat: true });
  }
  assert.deepEqual(actions, ["confirm", "confirm", { x: 1, y: 3 }, { x: 1, y: 3 }, { x: 1, y: 3 }]);
});

test("only a second tap of the selected square or withdrawal arrow confirms", () => {
  assert.ok(!sameOrder(null, king));
  assert.ok(!sameOrder(null, "withdraw"));
  assert.ok(sameOrder(king, { x: 1, y: 3 }));
  assert.ok(!sameOrder(king, { x: 0, y: 3 }));
  assert.ok(!sameOrder("withdraw", king));
  assert.ok(!sameOrder(king, "withdraw"));
  assert.ok(sameOrder("withdraw", "withdraw"));
});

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

test("keyboard choices follow normal swap, strike, blocked square and withdrawal rules", () => {
  const field = { pillars: [], settings: DEFAULT_SETTINGS, turn: 1, inactiveTurns: 0, front: 0 };
  const target = { ...king, id: "another", x: 2, role: "knight" } as const;
  const order = kingOrder(king, "ArrowRight", "ArrowRight", keys)!;
  assert.ok(legal({ ...field, units: [king, target] }, "gold", order));
  assert.ok(!legal({ ...field, units: [king, { ...target, role: "catapult" }] }, "gold", order));
  assert.ok(legal({ ...field, units: [king, { ...target, side: "red" }] }, "gold", order));
  const edge = { ...king, x: 0 };
  assert.equal(kingOrder(edge, "ArrowLeft", "ArrowLeft", keys), "withdraw");
  assert.equal(kingOrder(edge, "4", "Numpad4", keys), "withdraw");
  const rear = { ...field, units: [edge] };
  assert.ok(!legal(rear, "gold", kingOrder(edge, "7", "Numpad7", keys)!));
  assert.ok(!legal(rear, "gold", "withdraw"));
  assert.ok(!legal({ ...rear, turn: 4, inactiveTurns: 3 }, "gold", "withdraw"));
  assert.ok(legal({ ...rear, turn: 4, inactiveTurns: 2 }, "gold", "withdraw"));
  assert.ok(legal({ ...rear, front: -DEFAULT_SETTINGS.coast }, "gold", "withdraw"));
});
