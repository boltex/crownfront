import { at, deploymentSpace, friendlyHalf, inside } from "../shared/board.js";
import type { Cell, Order } from "../shared/board.js";
import type { Command, View, VisibleUnit } from "../shared/protocol.js";

export class ReserveSelection {
  private queue: string[] = [];

  get id() { return this.queue[0] ?? ""; }

  select(id: string) {
    if (id !== this.id) this.queue = [id];
  }

  update(reserve: VisibleUnit[], previous?: VisibleUnit[]) {
    const gold = reserve.filter(u => u.side === "gold").map(u => u.id);
    // A fresh deployment starts on the left. Only pieces arriving together
    // during deployment (one purchase) get placed from right to left.
    const arrivals = previous ? gold.filter(id => !previous.some(old => old.id === id)) : [];
    if (arrivals.length) this.queue = arrivals.reverse();
    else if (previous) this.queue = this.queue.filter(id => gold.includes(id));
    if (!previous || !this.queue.length) this.queue = gold.slice(0, 1);
  }
}

export function placementAt(battle: View["battle"], cell: Cell, selected: string):
    Extract<Command, { type: "place" }> | undefined {
  if (!inside(cell, battle.settings) || !friendlyHalf(cell, "gold", battle.settings) || at(battle.pillars, cell)) return;
  const occupant = at(battle.units, cell);
  if (occupant) {
    if (occupant.side !== "gold" || occupant.source === "survivor") return;
    return { type: "place", id: occupant.id, to: null };
  }
  const chosen = battle.reserve.find(u => u.side === "gold" && u.id === selected);
  if (chosen && (chosen.role === "king" || deploymentSpace(battle, "gold") > 0)) {
    return { type: "place", id: selected, to: cell };
  }
}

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

// Timed play can revise a queued order. Untimed play must send just one
// order, so collect both axes before checking the destination for legality.
export class KingKeys {
  private arrows = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private pending: Order | null = null;

  constructor(private readonly submit: (order: Order) => void) {}

  keyDown(king: Cell, { key, code, repeat }: Pick<KeyboardEvent, "key" | "code" | "repeat">, timed: boolean) {
    const order = kingOrder(king, key, code, this.arrows);
    if (!order) return false;
    if (repeat) return true;

    const arrow = key.startsWith("Arrow") && !code.startsWith("Numpad");
    if (arrow) this.arrows.add(key);
    if (timed || !arrow) {
      if (!timed) this.clear();
      this.submit(order);
    } else {
      this.pending = order;
      this.timer ??= setTimeout(() => {
        const choice = this.pending!;
        this.clear();
        this.submit(choice);
      }, 200);
    }
    return true;
  }

  keyUp(key: string) {
    // Two quick taps work even when the first key is already up.
    if (this.timer === undefined) this.arrows.delete(key);
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = null;
    this.arrows.clear();
  }
}
