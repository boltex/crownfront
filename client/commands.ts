import type { Cell, Order } from "../shared/board.js";

const directions = new Map([
  ["ArrowLeft", 4], ["ArrowRight", 6], ["ArrowUp", 8], ["ArrowDown", 2],
  ["Home", 7], ["PageUp", 9], ["End", 1], ["PageDown", 3], ["Clear", 5], [" ", 5],
]);

// Use the physical keypad position even when Num Lock changes the reported key.
export function kingOrder(king: Cell, key: string, code: string, held: ReadonlySet<string>): Order | null {
  const keypad = /^Numpad[1-9]$/.test(code);
  const digit = keypad ? Number(code.at(-1)) : /^[1-9]$/.test(key) ? Number(key) : directions.get(key);
  if (digit === undefined) return null;
  let dx = (digit - 1) % 3 - 1;
  let dy = 1 - Math.floor((digit - 1) / 3);
  if (!keypad && key.startsWith("Arrow")) {
    if (!dx) dx = Number(held.has("ArrowRight")) - Number(held.has("ArrowLeft"));
    else dy = Number(held.has("ArrowDown")) - Number(held.has("ArrowUp"));
  }
  if (king.x === 0 && dx === -1 && dy === 0) return "withdraw";
  return { x: king.x + dx, y: king.y + dy };
}
