import type { Follower } from "../shared/board.js";
import type { Opening, Square } from "./openings.js";

// Each experiment starts from the original. Refer to a purchase by its
// first square so a pair of Wolves stays together in the activation order.
type Single = Exclude<Follower, "wolf">;
type Changes = {
  first: Square;
  swap: [Square, Square];
  replace: [Square, Single];
  extra?: [Single, Square]; // Omit to bank the last purchase instead.
};

const changes: Record<string, Changes> = {
  wall:       { first: "D3", swap: ["E4", "D4"], replace: ["D4", "wizard"], extra: ["priest", "C3"] },
  pack:       { first: "D2", swap: ["D3", "E2"], replace: ["D5", "sorcerer"], extra: ["monk", "E3"] },
  battery:    { first: "D4", swap: ["D4", "C4"], replace: ["C4", "wizard"], extra: ["ogre", "E4"] },
  arcane:     { first: "E4", swap: ["E4", "D4"], replace: ["C4", "healer"], extra: ["fairy", "D2"] },
  restless:   { first: "D3", swap: ["D4", "E3"], replace: ["D5", "sorcerer"], extra: ["witch", "C4"] },
  vanguard:   { first: "E4", swap: ["E4", "D4"], replace: ["D2", "squire"] },
  treasury:   { first: "D2", swap: ["D4", "C4"], replace: ["C3", "wizard"], extra: ["samurai", "E4"] },
  disruption: { first: "E4", swap: ["E4", "D4"], replace: ["C4", "sorcerer"] },
};

export function variations(base: Opening): Opening[] {
  const change = changes[base.id];
  if (!change) return [];
  const variant = (kind: string, plan: string): Opening => ({
    ...base, id: base.id + "-" + kind, name: base.name + " / " + kind, plan,
    purchases: structuredClone(base.purchases),
  });
  function index(square: Square) {
    const i = base.purchases.findIndex(p => p[1] === square);
    if (i < 0) throw new Error("Missing purchase at " + base.id + " " + square);
    return i;
  }
  const title = (role: Follower) => role[0]!.toUpperCase() + role.slice(1);
  const first = base.purchases[index(change.first)]!;
  const leader = first[0] === "wolf" ? "Wolves at " + first[1] + " and " + first[2]
    : title(first[0]) + " at " + change.first;
  const order = variant("order", "Let the " + leader + " act before the other followers.");
  order.purchases.unshift(order.purchases.splice(index(change.first), 1)[0]!);

  const [a, b] = change.swap;
  const position = variant("position", "Exchange the starting squares " + a + " and " + b + ".");
  position.purchases[index(a)]![1] = b;
  position.purchases[index(b)]![1] = a;

  const [cell, role] = change.replace;
  const unit = variant("unit", "Replace the " + title(base.purchases[index(cell)]![0]) + " at " + cell +
    " with a " + title(role) + ".");
  unit.purchases[index(cell)] = [role, cell];

  const budget = variant("budget", change.extra
    ? "Spend one more coin on " + (/^[aeiou]/.test(change.extra[0]) ? "an " : "a ") +
      title(change.extra[0]) + " at " + change.extra[1] + " in the final slot."
    : "Bank one coin by skipping the final purchase.");
  if (change.extra) budget.purchases.push([...change.extra]);
  else budget.purchases.pop();
  return [order, position, unit, budget];
}
