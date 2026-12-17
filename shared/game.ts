export const WIDTH = 10;
export const HEIGHT = 7;
export const GOAL = 6;
export const MAX_TURNS = 24;
export const ROLES = {
  king:   { name: "King",   hp: 4, rule: "Step or strike an adjacent enemy for 2. Losing your king ends the war." },
  knight: { name: "Knight", hp: 6, rule: "Closes on the nearest enemy. Strikes for 2 at contact." },
  archer: { name: "Archer", hp: 3, rule: "Shoots for 1 at range 2–3. Backs away at contact." },
  healer: { name: "Healer", hp: 3, rule: "Follows a wounded ally and heals 1 at contact. Otherwise escorts a fighter." },
} as const;

export type Role = keyof typeof ROLES;
export type Side = "gold" | "red";
export type Cell = { x: number; y: number };
export type Order = Cell | "withdraw";
export type Unit = Cell & { id: string; side: Side; role: Role; hp: number };
export type Result = {
  winner: Side | "draw";
  reason: "regicide" | "conquest" | "withdrawal" | "rout" | "stalemate";
  final: boolean;
};
export type Battle = {
  units: Unit[];
  turn: number;
  round: number;
  front: number;
  log: string[];
  result?: Result;
};

export const same = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;
export const inside = ({ x, y }: Cell) =>
  Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT;
export const square = ({ x, y }: Cell) => String.fromCharCode(65 + x) + (y + 1);
export const at = (units: Unit[], cell: Cell) => units.find(u => same(u, cell));
export const king = (units: Unit[], side: Side) => units.find(u => u.side === side && u.role === "king");
const fighter = (u: Unit) => u.role === "knight" || u.role === "archer";
const steps = (a: Cell, b: Cell) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const distance2 = (a: Cell, b: Cell) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const forward = (side: Side) => side === "gold" ? 1 : -1;
const home = (side: Side) => side === "gold" ? 0 : WIDTH - 1;

function formation(side: Side): Unit[] {
  const slots: [Role, number, number][] = [
    ["king", 1, 3], ["knight", 3, 2], ["knight", 3, 5], ["archer", 2, 1], ["healer", 2, 4],
  ];
  // Give the opponent a slightly deeper flank to break perfectly mirrored openings.
  if (side === "red") {
    slots[1] = ["knight", 2, 2];
    slots[4] = ["healer", 1, 4];
  }
  return slots.map(([role, x, y], i) => ({
    id: side + i, side, role, hp: ROLES[role].hp,
    x: side === "gold" ? x : WIDTH - 1 - x,
    y: side === "gold" ? y : HEIGHT - 1 - y,
  }));
}

export function opening(front = 0, round = 1): Battle {
  return { units: [...formation("gold"), ...formation("red")], front, round, turn: 1, log: [] };
}

export function validFormation(units: Unit[]): boolean {
  const own = units.filter(u => u.side === "gold");
  return own.length === 5 && own.every(u => inside(u) && u.x < WIDTH / 2) &&
    own.filter(u => u.role === "king").length === 1 &&
    own.filter(u => u.role === "healer").length <= 1 &&
    new Set(own.map(square)).size === own.length;
}

export function legal(units: Unit[], side: Side, order: Order): boolean {
  const k = king(units, side);
  if (!k) return false;
  if (order === "withdraw") return k.x === home(side);
  return inside(order) && steps(k, order) <= 1 && (same(k, order) || at(units, order)?.side !== side);
}

type Action =
  | { kind: "hold" }
  | { kind: "withdraw" }
  | { kind: "move"; to: Cell }
  | { kind: "hit" | "heal"; target: Unit; power: number };

// Rank ties in the actor's frame so rotating the board and exchanging sides preserves decisions.
function bearing(a: Unit, p: Cell, q: Cell) {
  return forward(a.side) * (q.x - p.x || p.y - q.y);
}

function nearest(a: Unit, candidates: Unit[]) {
  return candidates.sort((p, q) => steps(a, p) - steps(a, q) ||
    distance2(a, p) - distance2(a, q) || bearing(a, p, q))[0];
}

function walk(a: Unit, target: Unit, units: Unit[], away = false): Action {
  const options: Cell[] = [];
  for (let x = a.x - 1; x <= a.x + 1; x++) {
    for (let y = a.y - 1; y <= a.y + 1; y++) {
      const p = { x, y };
      if (inside(p) && !at(units, p)) options.push(p);
    }
  }
  const sign = away ? -1 : 1;
  const to = options.sort((p, q) => sign * (distance2(p, target) - distance2(q, target)) ||
    distance2(a, p) - distance2(a, q) || bearing(a, p, q))[0];
  if (!to || sign * (distance2(to, target) - distance2(a, target)) >= 0) return { kind: "hold" };
  return { kind: "move", to };
}

export function automatic(a: Unit, units: Unit[]): Action {
  if (a.role === "healer") {
    const allies = units.filter(u => u.side === a.side && u.role !== "healer");
    const patient = nearest(a, allies.filter(u => u.hp < ROLES[u.role].hp));
    const target = patient ?? nearest(a, allies.filter(fighter));
    if (!target) return { kind: "hold" };
    if (steps(a, target) > 1) return walk(a, target, units);
    return patient ? { kind: "heal", target, power: 1 } : { kind: "hold" };
  }
  const target = nearest(a, units.filter(u => u.side !== a.side));
  if (!target) return { kind: "hold" };
  const range = steps(a, target);
  if (a.role === "archer") {
    if (range === 1) return walk(a, target, units, true);
    if (range <= 3) return { kind: "hit", target, power: 1 };
  }
  if (range === 1) return { kind: "hit", target, power: 2 };
  return walk(a, target, units);
}

// The practice opponent never sees the human order.
export function opponent(battle: Battle): Order {
  const k = king(battle.units, "red")!;
  const action = automatic(k, battle.units);
  if (action.kind === "hit") return { x: action.target.x, y: action.target.y };
  const escorts = battle.units.filter(u => u.side === "red" && fighter(u));
  if (escorts.length < 2 || k.hp < ROLES.king.hp) {
    const back = { x: k.x + 1, y: k.y };
    if (legal(battle.units, "red", back)) return back;
  } else if (action.kind === "move" && battle.turn > 2 && k.x > WIDTH / 2 + 1) {
    return action.to;
  }
  return { x: k.x, y: k.y };
}

function royal(a: Unit, order: Order, units: Unit[]): Action {
  if (order === "withdraw") return { kind: "withdraw" };
  if (same(a, order)) return { kind: "hold" };
  const target = at(units, order);
  return target ? { kind: "hit", target, power: 2 } : { kind: "move", to: order };
}

export function advance(units: Unit[], winner: Side): number {
  const depth = units.filter(u => u.side === winner).map(u =>
    winner === "gold" ? u.x + 1 - WIDTH / 2 : WIDTH / 2 - u.x);
  return forward(winner) * Math.max(1, ...depth);
}

const describe = (u: Unit) => ROLES[u.role].name + " " + square(u);

export function resolve(start: Battle, orders: Record<Side, Order>): Battle {
  if (start.result || !legal(start.units, "gold", orders.gold) || !legal(start.units, "red", orders.red)) {
    throw new Error("Illegal order or finished battle");
  }

  // Only the event stream needs ordering. Choosing actions never mutates the snapshot.
  const actors = [...start.units].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const intents = actors.map(u => ({
    actor: u,
    action: u.role === "king" ? royal(u, orders[u.side], actors) : automatic(u, actors),
  }));
  const log: string[] = [];
  const deltas = new Map<string, number>();
  for (const { actor, action } of intents) {
    if (action.kind !== "hit" && action.kind !== "heal") continue;
    const { target, power } = action;
    const change = action.kind === "hit" ? -power : power;
    deltas.set(target.id, (deltas.get(target.id) ?? 0) + change);
    log.push(describe(actor) + (change > 0 ? " healed " : " hit ") + describe(target) + " for " + power + ".");
  }
  const units = actors.map(u => ({ ...u, hp: Math.min(ROLES[u.role].hp, u.hp + (deltas.get(u.id) ?? 0)) }))
    .filter(u => {
      if (u.hp > 0) return true;
      log.push(describe(u) + " fell.");
      return false;
    });
  const next: Battle = { ...start, units, log, turn: start.turn + 1 };
  const gold = king(units, "gold");
  const red = king(units, "red");
  if (!gold || !red) {
    next.result = { winner: gold ? "gold" : red ? "red" : "draw", reason: "regicide", final: true };
    return next;
  }

  const moves = new Map<string, Unit[]>();
  for (const { actor, action } of intents) {
    if (action.kind !== "move") continue;
    const survivor = units.find(u => u.id === actor.id);
    if (!survivor) continue;
    const key = square(action.to);
    const claims = moves.get(key) ?? [];
    claims.push(survivor);
    moves.set(key, claims);
  }
  for (const { actor, action } of intents) {
    if (action.kind !== "move") continue;
    const claims = moves.get(square(action.to));
    const mover = claims?.find(u => u.id === actor.id);
    if (!mover || !claims) continue;
    if (claims.length > 1) {
      log.push(describe(actor) + " was blocked at " + square(action.to) + ".");
      continue;
    }
    mover.x = action.to.x;
    mover.y = action.to.y;
    log.push(describe(actor) + " moved to " + square(mover) + ".");
  }

  const out = (s: Side) => orders[s] === "withdraw" || !units.some(u => u.side === s && fighter(u));
  const goldOut = out("gold");
  const redOut = out("red");
  if (goldOut && redOut) {
    next.result = { winner: "draw", reason: "rout", final: false };
  } else if (goldOut || redOut) {
    const winner = goldOut ? "red" : "gold";
    const gain = advance(units, winner);
    next.front += gain;
    const final = Math.abs(next.front) >= GOAL;
    const reason = orders[goldOut ? "gold" : "red"] === "withdraw" ? "withdrawal" : "rout";
    next.result = { winner, reason: final ? "conquest" : reason, final };
    const distance = Math.abs(gain);
    log.unshift((goldOut ? "Red" : "Gold") + " gained " + distance + (distance === 1 ? " square." : " squares."));
  } else if (start.turn >= MAX_TURNS) {
    next.result = { winner: "draw", reason: "stalemate", final: true };
  }
  return next;
}
