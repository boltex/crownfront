import { inside, legal, type Order, type Side } from "../shared/board.js";
import { buy, initiative, place, type Battle, type Unit } from "../shared/game.js";
import type { VisibleBattle, VisibleUnit } from "../shared/protocol.js";

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readOrder(value: unknown): Order | null {
  if (value === "withdraw") return value;
  if (!record(value) || typeof value.x !== "number" || typeof value.y !== "number") return null;
  return { x: value.x, y: value.y };
}

// Practice and human matches have different clocks, but accept the same edits.
// The caller supplies the seat and checks that its input window is open.
export function editDeployment(battle: Battle, side: Side, input: Record<string, unknown>) {
  if (input.type === "buy") return !!buy(battle, side, input.role);
  if (input.type !== "place" || typeof input.id !== "string") return false;
  const to = readOrder(input.to);
  if (to === "withdraw" || (!to && input.to !== null)) return false;
  return place(battle, side, input.id, to);
}

export function readKingOrder(battle: Battle, side: Side, input: Record<string, unknown>): Order | null {
  if (input.confirm !== undefined && typeof input.confirm !== "boolean") return null;
  const order = readOrder(input.order);
  return order && legal(battle, side, order) ? order : null;
}

// Without a seat this is the public board. Only Practice may request debug data.
export function visibleBattle(battle: Battle, deploying: boolean, side?: Side, debug = false): VisibleBattle {
  const { units, reserve, coins, fallen, pillars, events, ...state } = battle;
  // Fixed survivors are already public. Filter before adding debug data so
  // neither the board nor the developer panel can reveal a new placement.
  const field = deploying ? units.filter(u => u.side === side || u.source === "survivor") : units;
  const tray = deploying ? reserve.filter(u => u.side === side) : reserve;
  // Read the real queue, but count only our fielded followers. Missing
  // slots from deaths and reserves must not leave gaps in the preview.
  const ranks = new Map<Unit, number>();
  if (deploying && side) {
    for (const u of initiative({ ...battle, units: field })) {
      if (u.side === side && u.role !== "king") ranks.set(u, ranks.size + 1);
    }
  }
  const visible = (u: Unit): VisibleUnit => {
    const { id, side, role, x, y, source } = u;
    const unit: VisibleUnit = { id, side, role, x, y, source };
    const rank = ranks.get(u);
    if (rank !== undefined) unit.activation = rank;
    if (u.asleep) unit.asleep = true;
    if (u.possession) unit.possessed = true;
    if (debug) {
      unit.debug = { hp: [...u.hp], max: [...u.max] };
      if (u.armour) unit.debug.armour = [...u.armour];
    }
    return unit;
  };
  return {
    ...state,
    coins: !deploying ? { ...coins } : side ? { [side]: coins[side] } : {},
    fallen: fallen.filter(c => inside(c, state.settings)).map(({ x, y }) => ({ x, y })),
    pillars: pillars.filter(c => inside(c, state.settings)),
    events: deploying ? [] : events,
    units: field.map(visible), reserve: tray.map(visible),
  };
}
