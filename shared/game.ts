import { at, atSea, COAST, fallenAfter, FOLLOWER_COST, friendlyHalf, HEIGHT, home, inside, king, legal,
  other, RECRUITS, STARTING_COINS, steps, WIDTH } from "./board.js";
import type { Action, Cell, Deployment, Event, Order, Piece, Result, Role, Side } from "./board.js";
import type { Pools } from "./protocol.js";

export type Unit = Piece & {
  slot: number;
  source: Deployment;
  hp: Pools;
  max: Pools;
};

export type Battle = {
  units: Unit[];
  reserve: Unit[];
  coins: Record<Side, number>;
  fallen: Cell[];
  first: Side;
  turn: number;
  round: number;
  front: number;
  events: Event[];
  result?: Result;
};

// Laceration, contusion, fire, electricity. Each piece owns both arrays.
const base: Record<Role, Pools> = {
  king: [80, 80, 80, 80], knight: [170, 130, 100, 60], archer: [100, 80, 80, 100],
  healer: [80, 50, 90, 100], sorcerer: [50, 70, 130, 130],
  necromancer: [50, 50, 90, 90], skeleton: [60, 30, 60, 20],
};
const damage: Partial<Record<Role, Pools>> = {
  king: [17, 17, 1, 1], knight: [25, 10, 1, 1], archer: [10, 2, 1, 1],
  skeleton: [10, 8, 1, 1],
};
const healing: Pools = [16, 15, 10, 5];
const courage: Pools = [55, 55, 35, 35];
const channels = [0, 1, 2, 3] as const;

export function restore(u: Unit) {
  u.hp = [...base[u.role]];
  u.max = [...base[u.role]];
}

export const wounded = (u: Unit) => channels.some(i => u.hp[i] < u.max[i]);

function heal(u: Unit) {
  for (const i of channels) {
    if (u.hp[i] >= u.max[i]) continue;
    u.max[i] = Math.max(0, u.max[i] - 1);
    u.hp[i] = Math.min(u.max[i], u.hp[i] + healing[i]);
  }
}

function createUnit(side: Side, role: Role, slot: number, round: number): Unit {
  const source = role === "king" ? "reserve" : role === "skeleton" ? "raised" : "recruit";
  return { id: side + "-" + slot + "-" + round, side, role, slot, source, x: -1, y: -1,
    hp: [...base[role]], max: [...base[role]] };
}

export function opening(): Battle {
  return {
    units: [], reserve: [createUnit("gold", "king", 0, 1), createUnit("red", "king", 0, 1)],
    coins: { gold: STARTING_COINS, red: STARTING_COINS }, fallen: [],
    first: "gold", round: 1, turn: 1, front: 0, events: [],
  };
}

// A living follower keeps its initiative slot in reserve.
function nextSlot(b: Battle, side: Side) {
  const roster = [...b.units, ...b.reserve].filter(u => u.side === side);
  return 1 + Math.max(0, ...roster.map(u => u.slot));
}

export function buy(b: Battle, side: Side, role: unknown): Unit | undefined {
  const recruit = RECRUITS.find(r => r === role);
  if (b.coins[side] < FOLLOWER_COST || !recruit) return;
  const u = createUnit(side, recruit, nextSlot(b, side), b.round);
  b.coins[side] -= FOLLOWER_COST;
  b.reserve.push(u);
  return u;
}

// Both camps use the same placement rules. A null destination returns a piece
// to reserve. Exchanging two movable pieces never touches the treasury.
export function place(b: Battle, side: Side, id: string, to: Cell | null): boolean {
  const active = b.units.find(u => u.id === id);
  const u = active ?? b.reserve.find(u => u.id === id);
  if (!u || u.side !== side || u.source === "survivor") return false;
  if (to === null) {
    if (!active) return false;
    b.units.splice(b.units.indexOf(u), 1);
    u.x = u.y = -1;
    b.reserve.push(u);
    return true;
  }
  if (!inside(to) || !friendlyHalf(to, side)) return false;
  const { x, y } = to;
  const other = at(b.units, to);
  if (other && (!active || other.side !== side || other.source === "survivor")) return false;
  if (other) {
    other.x = u.x;
    other.y = u.y;
  }
  if (!active) {
    b.reserve.splice(b.reserve.indexOf(u), 1);
    b.units.push(u);
  }
  u.x = x;
  u.y = y;
  return true;
}

const cells = Array.from({ length: WIDTH * HEIGHT }, (_, i) => ({ x: i % WIDTH, y: Math.floor(i / WIDTH) }));

export function deployKing(b: Battle, side: Side) {
  if (king(b.units, side)) return;
  const k = king(b.reserve, side)!;
  // Search the rear file first, from the middle out, then the next file.
  const free = cells.filter(c => friendlyHalf(c, side) && !at(b.units, c));
  const middle = (HEIGHT - 1) / 2;
  const best = free.sort((a, c) => Math.abs(a.x - home(side)) - Math.abs(c.x - home(side)) ||
    Math.abs(a.y - middle) - Math.abs(c.y - middle))[0]!;
  place(b, side, k.id, best);
}

export function nextBattle(previous: Battle): Battle {
  if (!previous.result || previous.result.final) throw new Error("Cannot redeploy");
  const units = structuredClone(previous.units);
  for (const u of units) u.source = "survivor";
  const reserve = structuredClone(previous.reserve);
  for (const u of reserve) {
    u.source = "reserve";
    u.x = u.y = -1;
    restore(u);
  }
  return { units, reserve, coins: { ...previous.coins }, fallen: [...previous.fallen],
    front: previous.front, first: previous.first, round: previous.round + 1, turn: 1, events: [] };
}

// Red prefers its old practice formation, using veterans before spending any coins.
export function prepareOpponent(b: Battle) {
  const formation: [Role, number, number][] = [
    ["king", 8, 3], ["knight", 7, 4], ["knight", 6, 1], ["archer", 7, 5], ["healer", 8, 2],
  ];
  const remaining = b.units.filter(u => u.side === "red");
  for (const [role, x, y] of formation) {
    const index = remaining.findIndex(u => u.role === role);
    if (index >= 0) {
      remaining.splice(index, 1);
      continue;
    }
    const u = b.reserve.find(u => u.side === "red" && u.role === role) ?? buy(b, "red", role);
    if (!u) continue;
    const free = cells.filter(c => friendlyHalf(c, "red") && !at(b.units, c));
    const best = free.sort((a, c) => distance2(a, { x, y }) - distance2(c, { x, y }))[0];
    if (best) place(b, "red", u.id, best);
  }
}

const distance2 = (a: Cell, b: Cell) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const fighter = (u: Piece) => u.role === "knight" || u.role === "archer" || u.role === "skeleton";
const piece = ({ id, side, role, x, y }: Piece): Piece => ({ id, side, role, x, y });

// Like the demos, equal distances favour the earlier slot in that side's roster.
function nearest(a: Unit, candidates: Unit[]) {
  return candidates.sort((p, q) => distance2(a, p) - distance2(a, q) || p.slot - q.slot)[0];
}

const compass = [[0,-1], [1,-1], [1,0], [1,1], [0,1], [-1,1], [-1,0], [-1,-1]] as const;

function walk(actor: Unit, target: Cell, units: Unit[], away = false): Action {
  const sign = away ? -1 : 1;
  const dx = Math.sign(target.x - actor.x) * sign;
  const dy = Math.sign(target.y - actor.y) * sign;
  const heading = compass.findIndex(([x, y]) => dx === x && dy === y);
  if (heading < 0) return { kind: "hold", actor };
  // A local sidestep, even if the detour temporarily increases the distance.
  for (const offset of away ? [0,1,-1,2,-2,3,-3,4] : [0,1,-1,2,-2]) {
    const [x, y] = compass[(heading + offset + 8) % 8]!;
    const to = { x: actor.x + x, y: actor.y + y };
    if (inside(to) && !at(units, to)) return { kind: "move", actor, to };
  }
  return { kind: "hold", actor };
}

function retreat(actor: Unit, units: Unit[]): Action {
  const x = home(actor.side);
  return actor.x === x ? { kind: "withdraw", actor } : walk(actor, { x, y: actor.y }, units);
}

function automatic(actor: Unit, { units, fallen }: Battle): Action | { kind: "raise"; body: Cell } {
  const allies = units.filter(u => u.side === actor.side);
  if (actor.role === "necromancer") {
    // Stable sort gives the oldest available body priority at equal distance.
    const body = fallen.filter(c => inside(c) && !at(units, c))
      .sort((p, q) => distance2(actor, p) - distance2(actor, q))[0];
    if (body) return steps(actor, body) <= 2 ? { kind: "raise", body } : walk(actor, body, units);
    const escort = nearest(actor, allies.filter(u => fighter(u) || u.role === "king"));
    return escort ? walk(actor, escort, units) : retreat(actor, units);
  }
  if (actor.role === "sorcerer") {
    const target = nearest(actor, allies.filter(u => u.role !== "sorcerer" && u.role !== "king"));
    if (!target) return retreat(actor, units);
    return steps(actor, target) <= 2 ? { kind: "cast", actor, target } : walk(actor, target, units);
  }
  if (actor.role === "healer") {
    const patient = nearest(actor, allies.filter(u => u.role !== "healer" && wounded(u)));
    const target = patient ?? nearest(actor, allies.filter(u => fighter(u) || u.role === "king"));
    if (!target) return retreat(actor, units);
    if (steps(actor, target) > 1) return walk(actor, target, units);
    return patient ? { kind: "heal", actor, target } : { kind: "hold", actor };
  }
  const low = channels.some(i => actor.hp[i] < courage[i]);
  if (low && (actor.role === "archer" ||
      (actor.role === "knight" && allies.filter(u => u.role === "knight").length === 1))) {
    return retreat(actor, units);
  }
  const target = nearest(actor, units.filter(u => u.side !== actor.side));
  if (!target) return { kind: "hold", actor };
  const range = steps(actor, target);
  if (actor.role === "archer" && range === 1) return walk(actor, target, units, true);
  if (range <= (actor.role === "archer" ? 3 : 1)) return { kind: "hit", actor, target };
  return walk(actor, target, units);
}

// The bot commits against the starting board. Only its execution sees prior actions.
export function opponent(b: Battle): Order {
  const k = king(b.units, "red")!;
  const enemy = nearest(k, b.units.filter(u => u.side === "gold"))!;
  const escorted = b.units.some(u => u.side === "red" && fighter(u));
  // With no fighters left the practice king flees even at the coast.
  // While escorted, it will stand and fight instead of stepping into the sea.
  if (!escorted || (k.hp[0] < 30 && !atSea(b.front, "red"))) {
    const exit = retreat(k, b.units);
    if (exit.kind === "withdraw") return "withdraw";
    if (exit.kind === "move") return exit.to;
  }
  if (steps(k, enemy) === 1) return { x: enemy.x, y: enemy.y };
  if (b.turn > 2 && (k.x > WIDTH / 2 + 1 || !escorted)) {
    const action = walk(k, enemy, b.units);
    if (action.kind === "move") return action.to;
  }
  return { x: k.x, y: k.y };
}

function royal(actor: Unit, order: Order, units: Unit[]): Action {
  if (order === "withdraw") return { kind: "withdraw", actor };
  const target = at(units, order);
  if (!target) return { kind: "move", actor, to: order };
  if (target.side === actor.side) return { kind: "hold", actor };
  return { kind: "hit", actor, target };
}

export function advance(units: Piece[], winner: Side): number {
  const depth = units.filter(u => u.side === winner).map(u =>
    winner === "gold" ? u.x + 1 - WIDTH / 2 : WIDTH / 2 - u.x);
  return (winner === "gold" ? 1 : -1) * Math.max(1, ...depth);
}

// Deaths and raises must be visible to the very next activation, including
// an extra action granted by a sorcerer in this same turn.
function record(b: Battle, event: Event) {
  b.events.push(event);
  b.fallen = fallenAfter(b.fallen, event);
}

function withdraw(b: Battle, actor: Unit) {
  b.units = b.units.filter(u => u !== actor);
  const winner = other(actor.side);
  if (actor.role === "king" && atSea(b.front, actor.side)) {
    b.result = { winner, reason: "sea", final: true };
    return;
  }
  b.reserve.push(actor);
  if (actor.role !== "king") return;

  b.result = { winner, reason: "withdrawal", final: false };
  const front = Math.max(-COAST, Math.min(COAST, b.front + advance(b.units, winner)));
  const gain = front - b.front;
  b.front = front;
  const banked: Piece[] = [];
  const lost: Piece[] = [];
  b.units = b.units.filter(u => {
    if (inside({ x: u.x - gain, y: u.y })) {
      u.x -= gain;
      return true;
    }
    if (u.side === winner) {
      banked.push(piece(u));
      b.reserve.push(u);
    } else {
      lost.push(piece(u));
    }
    return false;
  });
  record(b, { kind: "shift", gain, banked, lost });
}

// Only the order is frozen. Every decision reads the live board when its slot arrives.
export function initiative(b: Battle): Unit[] {
  const roster = (side: Side) => b.units.filter(u => u.side === side)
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
  if (start.result || !legal(start.units, "gold", orders.gold) || !legal(start.units, "red", orders.red)) {
    throw new Error("Illegal order or finished battle");
  }
  const b: Battle = { ...start, units: structuredClone(start.units), reserve: [...start.reserve],
    coins: { ...start.coins }, turn: start.turn + 1, events: [] };
  const queue = initiative(b);
  b.first = other(start.first);
  while (queue.length && !b.result) {
    const u = queue.shift()!;
    if (!b.units.includes(u)) continue;
    const action = u.role === "king" ? royal(u, orders[u.side], b.units) : automatic(u, b);
    // Copy only public facts, before later slots can move or remove either piece.
    const actor = piece(u);
    if (action.kind === "hold" || action.kind === "withdraw") {
      record(b, { kind: action.kind, actor });
      if (action.kind === "withdraw") withdraw(b, u);
    } else if (action.kind === "move") {
      const to = { x: action.to.x, y: action.to.y };
      record(b, { kind: "move", actor, to });
      Object.assign(u, to);
    } else if (action.kind === "raise") {
      const skeleton = createUnit(u.side, "skeleton", nextSlot(b, u.side), b.round);
      // A dead unit's slot can be reused during this battle, but never its ID.
      skeleton.id += "-" + start.turn + "-" + b.events.length;
      skeleton.x = action.body.x;
      skeleton.y = action.body.y;
      b.units.push(skeleton);
      record(b, { kind: "raise", actor, target: piece(skeleton) });
    } else if ("target" in action) {
      const target = b.units.find(p => p.id === action.target.id)!;
      if (action.kind === "cast") {
        // Neither kings nor sorcerers are eligible. The extra slot cannot recurse.
        queue.unshift(target);
      } else if (action.kind === "heal") {
        heal(target);
      } else {
        const power = damage[u.role]!;
        for (const i of channels) target.hp[i] -= power[i];
      }
      const lethal = target.hp.some(value => value <= 0);
      record(b, { kind: action.kind, actor, target: piece(target), lethal });
      if (lethal) {
        b.units = b.units.filter(p => p !== target);
        if (target.role === "king") b.result = { winner: u.side, reason: "regicide", final: true };
      }
    }
  }
  return b;
}
