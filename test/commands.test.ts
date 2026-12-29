import assert from "node:assert/strict";
import { test } from "node:test";
import { KingKeys, kingOrder } from "../client/commands.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import { legal } from "../shared/board.js";
import type { Order } from "../shared/board.js";

const king = { id: "gold0", role: "king", side: "gold", x: 1, y: 3 } as const;
const keys = new Set<string>();
const press = (key: string, code = key) => ({ key, code, repeat: false });

test("untimed arrows commit once at 200 ms from the first press, including two separate taps", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: Order[] = [];
  const input = new KingKeys(order => sent.push(order));
  input.keyDown(king, press("ArrowUp"), false);
  input.keyUp("ArrowUp");
  t.mock.timers.tick(150);
  input.keyDown(king, press("ArrowRight"), false);
  t.mock.timers.tick(49);
  assert.deepEqual(sent, []);
  t.mock.timers.tick(1);
  assert.deepEqual(sent, [{ x: 2, y: 2 }]);
  input.keyDown(king, { ...press("ArrowRight"), repeat: true }, false);
  t.mock.timers.tick(500);
  assert.equal(sent.length, 1);
  input.keyDown(king, press("ArrowDown"), false);
  t.mock.timers.tick(200);
  assert.deepEqual(sent[1], { x: 1, y: 4 });
});

test("only the completed untimed direction can move, strike or withdraw", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const edge = { ...king, x: 0 };
  const ally = { ...king, role: "knight", id: "ally" } as const;
  const sent: Order[] = [];
  const input = new KingKeys(order => {
    if (legal({ units: [edge, ally], pillars: [], settings: DEFAULT_SETTINGS }, "gold", order)) sent.push(order);
  });
  input.keyDown(edge, press("ArrowLeft"), false);
  input.keyDown(edge, press("ArrowUp"), false);
  t.mock.timers.tick(200);
  assert.deepEqual(sent, []); // Off-board diagonal must never surrender.
  input.keyDown(edge, press("ArrowRight"), false); // Do not swap before the diagonal is complete.
  input.keyDown(edge, press("ArrowDown"), false);
  t.mock.timers.tick(200);
  input.keyDown(edge, press("ArrowLeft"), false);
  t.mock.timers.tick(200);
  assert.deepEqual(sent, [{ x: 1, y: 4 }, "withdraw"]);
});

test("cancelling or choosing the keypad leaves no delayed arrow command", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: Order[] = [];
  const input = new KingKeys(order => sent.push(order));
  input.keyDown(king, press("ArrowDown"), false);
  input.clear();
  t.mock.timers.tick(250);
  input.keyDown(king, press("ArrowLeft"), false);
  input.keyDown(king, press("PageUp", "Numpad9"), false);
  input.keyDown(king, press("5", "Numpad5"), false);
  assert.deepEqual(sent, [{ x: 2, y: 2 }, { x: 1, y: 3 }]);
  t.mock.timers.tick(250);
  assert.equal(sent.length, 2);
});

test("timed arrows still queue immediately and combine only while held", () => {
  const sent: Order[] = [];
  const input = new KingKeys(order => sent.push(order));
  input.keyDown(king, press("ArrowRight"), true);
  input.keyDown(king, press("ArrowUp"), true);
  input.keyUp("ArrowRight");
  input.keyDown(king, press("ArrowDown"), true);
  assert.deepEqual(sent, [{ x: 2, y: 3 }, { x: 2, y: 2 }, { x: 1, y: 4 }]);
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
  const target = { ...king, id: "another", x: 2, role: "knight" } as const;
  const order = kingOrder(king, "ArrowRight", "ArrowRight", keys)!;
  assert.ok(legal({ units: [king, target], pillars: [], settings: DEFAULT_SETTINGS }, "gold", order));
  assert.ok(!legal({ units: [king, { ...target, role: "catapult" }], pillars: [], settings: DEFAULT_SETTINGS }, "gold", order));
  assert.ok(legal({ units: [king, { ...target, side: "red" }], pillars: [], settings: DEFAULT_SETTINGS }, "gold", order));
  const edge = { ...king, x: 0 };
  assert.equal(kingOrder(edge, "ArrowLeft", "ArrowLeft", keys), "withdraw");
  assert.equal(kingOrder(edge, "4", "Numpad4", keys), "withdraw");
  assert.ok(!legal({ units: [edge], pillars: [], settings: DEFAULT_SETTINGS }, "gold", kingOrder(edge, "7", "Numpad7", keys)!));
});
