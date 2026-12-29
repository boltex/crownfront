import { at, deploymentSpace, inDeploymentZone, same } from "../shared/board.js";
import type { Cell, Order } from "../shared/board.js";
import type { Command, View, VisibleUnit } from "../shared/protocol.js";

export class ReserveSelection {
  private selected = "";

  get id() { return this.selected; }

  select(id: string) {
    this.selected = id;
  }

  update(reserve: VisibleUnit[], previous?: VisibleUnit[]) {
    const gold = reserve.filter(u => u.side === "gold");
    if (!previous) {
      this.selected = gold[0]?.id ?? "";
      return;
    }
    const before = previous.filter(u => u.side === "gold").map(u => u.id);
    // Select the rightmost new purchase or the piece just picked up.
    const arrival = gold.findLast(u => !before.includes(u.id));
    if (arrival) this.selected = arrival.id;
    else if (!gold.some(u => u.id === this.selected)) {
      // Placement removes one icon. Its left neighbour stays in place, or
      // wraps to the rightmost remaining icon when the first one was placed.
      const placed = before.indexOf(this.selected);
      this.selected = gold.at(placed < 0 ? 0 : placed - 1)?.id ?? "";
    }
  }
}

export function placementAt(battle: View["battle"], cell: Cell, selected: string):
    Extract<Command, { type: "place" }> | undefined {
  if (!inDeploymentZone(battle, "gold", cell) || at(battle.pillars, cell)) return;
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

// Moving an already deployed piece costs no additional space, even if
// the only empty square is being kept for a King still in reserve.
export function dropAt(battle: View["battle"], from: VisibleUnit, to: Cell):
    Extract<Command, { type: "place" }> | undefined {
  if (from.side !== "gold" || from.source === "survivor" || same(from, to)) return;
  if (!inDeploymentZone(battle, "gold", to) || at(battle.pillars, to)) return;
  const other = at(battle.units, to);
  if (other && (other.side !== "gold" || other.source === "survivor")) return;
  return { type: "place", id: from.id, to };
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

export function sameOrder(a: Order | null, b: Order) {
  if (!a || a === "withdraw" || b === "withdraw") return a === b;
  return same(a, b);
}

// Both clocks use the same controls. Only Enter commits a keyboard choice.
export class KingKeys {
  private arrows = new Set<string>();

  constructor(private readonly select: (order: Order) => void, private readonly confirm: () => void) {}

  keyDown(king: Cell, { key, code, repeat }: Pick<KeyboardEvent, "key" | "code" | "repeat">) {
    if (key === "Enter") {
      if (!repeat) this.confirm();
      return true;
    }
    const order = kingOrder(king, key, code, this.arrows);
    if (!order) return false;
    if (repeat) return true;

    if (key.startsWith("Arrow") && !code.startsWith("Numpad")) this.arrows.add(key);
    this.select(order);
    return true;
  }

  keyUp(key: string) {
    this.arrows.delete(key);
  }

  clear() {
    this.arrows.clear();
  }
}
