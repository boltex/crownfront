import { automaticKing, breaksStalemate, king, legal, other, owner, same } from "./board.js";
import type { Cadaver, Cell, Deployment, Event, Mobilization, Order, Piece, Result, Side } from "./board.js";
import { applyDecision, landBoulder, wake } from "./effects.js";
import type { Pools } from "./protocol.js";
import { followOrder, rules } from "./rules.js";
import type { RoleState } from "./rules.js";
import { stalemateLimit, type WarSettings } from "./settings.js";

// Keep the existing engine API for practice games, simulations and tests.
export { advance, buy, deployKing, freeCells, nextBattle, opening, place, restore } from "./deployment.js";
export { wounded } from "./rules.js";

export type Unit = Piece & {
  slot: number;
  source: Deployment;
  roleState?: RoleState;
  sleepResistant?: true;
  coin?: true;
  possession?: { ghost: Unit };
  armour?: [number, number];
  hp: Pools;
  max: Pools;
};

export type Battle = {
  settings: WarSettings;
  mobilization: Mobilization;
  units: Unit[];
  reserve: Unit[];
  coins: Record<Side, number>;
  fallen: Cadaver[];
  pillars: Cell[];
  boulders: Cell[];
  first: Side;
  turn: number;
  inactiveTurns: number;
  round: number;
  front: number;
  events: Event[];
  result?: Result;
};

// Only the order is frozen. Every decision reads the live board when its slot arrives.
export function initiative(b: Battle): Unit[] {
  const roster = (side: Side) => b.units.filter(u => owner(u) === side)
    .sort((a, c) => Number(c.role === "king") - Number(a.role === "king") || a.slot - c.slot);
  const first = roster(b.first);
  const second = roster(other(b.first));
  const queue: Unit[] = [];
  while (first.length || second.length) {
    if (first.length) queue.push(first.shift()!);
    if (second.length) queue.push(second.shift()!);
  }
  return queue;
}

export function resolve(start: Battle, orders: Record<Side, Order>): Battle {
  // The only internal order for an incapacitated King is its own square.
  function valid(side: Side) {
    const k = king(start.units, side);
    const order = orders[side];
    return k && automaticKing(k) ? order !== "withdraw" && same(k, order) : legal(start, side, order);
  }
  if (start.result || !valid("gold") || !valid("red")) {
    throw new Error("Illegal order or finished battle");
  }
  const battle: Battle = { ...start, units: structuredClone(start.units), reserve: [...start.reserve],
    coins: { ...start.coins }, events: [] };
  const queue = initiative(battle);
  function activate(unit: Unit) {
    if (!battle.units.includes(unit)) return;
    // A bonus activation can spend sleep before the ordinary slot.
    // Skip the entire rule, including regeneration, follow-ups and private state changes.
    if (unit.asleep) {
      wake(battle, unit);
      return;
    }

    // Borrow the Mercenary's decision only. The attacker retains the King's
    // damage, health and initiative, and retreats toward the Ghost's edge.
    let decision = unit.role !== "king" ? rules[unit.role](unit, battle)
      : unit.possession ? rules.mercenary(unit, battle)
      : followOrder(unit, orders[unit.side], battle.units);
    while (true) {
      applyDecision(battle, unit, decision, activate);
      if (decision.nextState) unit.roleState = decision.nextState;
      if (battle.result || !decision.nextStep) break;
      decision = decision.nextStep(unit, battle);
      if (decision.kind === "hold") break; // A blocked follow-up adds no extra animation.
    }
  }

  // Only a regular slot that began alert can spend resistance. Sorcerers
  // and Ghosts call activate directly. A King woken by the first King's
  // strike still owes its automatic hold and hasn't had a command window.
  function takeSlot(unit: Unit) {
    const spendResistance = unit.sleepResistant &&
      (unit.role !== "king" || !king(start.units, owner(unit))?.asleep);
    activate(unit);
    if (spendResistance) delete unit.sleepResistant;
  }

  // Both kings have a slot, even if the first order kills the second king.
  // A withdrawal interrupts before impact and carries the shots into deployment.
  for (const monarch of queue.splice(0, 2)) {
    takeSlot(monarch);
    if (battle.result) break;
  }
  // Withdrawal and the sea still interrupt immediately.
  if (!battle.result) {
    for (const center of start.boulders) landBoulder(battle, center);
    for (const unit of queue) {
      takeSlot(unit);
      // A Ghost can force a royal capture after the normal King slots.
      if (battle.result) break;
    }
  }
  // A Priest may have restored either King during the remaining activations.
  if (!battle.result) {
    const gold = king(battle.units, "gold");
    const red = king(battle.units, "red");
    if (!gold && !red) battle.result = { winner: null, reason: "draw", final: true };
    else if (!gold || !red) battle.result = { winner: gold ? "gold" : "red", reason: "regicide", final: true };
  }
  // Count complete turns, never individual activations. A late hit still
  // saves the turn, and a royal outcome always takes precedence.
  battle.inactiveTurns = battle.events.some(breaksStalemate) ? 0 : start.inactiveTurns + 1;
  if (!battle.result && battle.inactiveTurns >= stalemateLimit(battle.settings)) {
    // The front measures net ground gained since the war began.
    const winner = battle.front > 0 ? "gold" : battle.front < 0 ? "red" : null;
    battle.result = { winner, reason: "stalemate", final: true };
  }
  battle.first = other(start.first);
  battle.turn++;
  return battle;
}
