import { at, atSea, COAST, fallenAfter, FOLLOWER_COST, friendlyHalf, HEIGHT, home, inside, king, legal,
  other, pillarsAfter, recruitCount, RECRUITS, STARTING_COINS, steps, WIDTH } from "./board.js";
import type { Cell, Deployment, Event, Order, Piece, Result, Role, Side } from "./board.js";
import type { Pools } from "./protocol.js";
import { followOrder, isFighter, rules } from "./rules.js";
import type { Decision } from "./rules.js";
import { distanceSquared, nearest, retreat, walk } from "./tactics.js";

export { wounded } from "./rules.js";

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
  pillars: Cell[];
  first: Side;
  turn: number;
  round: number;
  front: number;
  events: Event[];
  result?: Result;
};

// Laceration, contusion, fire, electricity. Each piece owns both arrays.
const base: Record<Role, Pools> = {
  king: [80, 80, 80, 80],
  knight: [170, 130, 100, 60],
  mercenary: [120, 120, 70, 60],
  archer: [100, 80, 80, 100],
  elf: [110, 90, 90, 120],
  wolf: [40, 60, 60, 60],
  samurai: [100, 100, 70, 60],
  zombie: [100, 100, 100, 100],
  healer: [80, 50, 90, 100],
  sorcerer: [50, 70, 130, 130],
  necromancer: [50, 50, 90, 90],
  skeleton: [60, 30, 60, 20],
};
const damage: Partial<Record<Role, Pools>> = {
  king: [17, 17, 1, 1],
  knight: [25, 10, 1, 1],
  mercenary: [20, 15, 1, 1],
  archer: [10, 2, 1, 1],
  elf: [12, 2, 1, 1],
  wolf: [10, 6, 1, 1],
  samurai: [25, 1, 1, 1],
  zombie: [16, 6, 3, 6],
  skeleton: [10, 8, 1, 1],
};
const healing: Pools = [16, 15, 10, 5];
const channels = [0, 1, 2, 3] as const;

export function restore(u: Unit) {
  u.hp = [...base[u.role]];
  u.max = [...base[u.role]];
}

function heal(u: Unit, strength: number) {
  for (const i of channels) {
    if (u.hp[i] >= u.max[i]) continue;
    u.max[i] = Math.max(0, u.max[i] - 1);
    u.hp[i] = Math.min(u.max[i], u.hp[i] + Math.round(healing[i] * strength));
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
    pillars: [{ x: 2, y: 5 }, { x: 7, y: 1 }],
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
  const slot = nextSlot(b, side);
  const recruits = Array.from({ length: recruitCount(recruit) }, (_, i) =>
    createUnit(side, recruit, slot + i, b.round));
  b.coins[side] -= FOLLOWER_COST;
  b.reserve.push(...recruits);
  return recruits[0];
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
  if (!inside(to) || !friendlyHalf(to, side) || at(b.pillars, to)) return false;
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
const freeCells = (b: Battle, side: Side) =>
  cells.filter(c => friendlyHalf(c, side) && !at(b.units, c) && !at(b.pillars, c));

export function deployKing(b: Battle, side: Side) {
  if (king(b.units, side)) return;
  const k = king(b.reserve, side)!;
  // Search the rear file first, from the middle out, then the next file.
  const free = freeCells(b, side);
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
  return { units, reserve, coins: { ...previous.coins }, fallen: [...previous.fallen], pillars: [...previous.pillars],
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
    const free = freeCells(b, "red");
    const best = free.sort((a, c) => distanceSquared(a, { x, y }) - distanceSquared(c, { x, y }))[0];
    if (best) place(b, "red", u.id, best);
  }
}

const piece = ({ id, side, role, x, y }: Piece): Piece => ({ id, side, role, x, y });

// The bot commits against the starting board. Only its execution sees prior actions.
export function opponent(b: Battle): Order {
  const k = king(b.units, "red")!;
  const enemy = nearest(k, b.units.filter(u => u.side === "gold"))!;
  const escorted = b.units.some(u => u.side === "red" && isFighter(u));
  // With no fighters left the practice king flees even at the coast.
  // While escorted, it will stand and fight instead of stepping into the sea.
  if (!escorted || (k.hp[0] < 30 && !atSea(b.front, "red"))) {
    const exit = retreat(k, b);
    if (exit.kind === "withdraw") return "withdraw";
    if (exit.kind === "move") return exit.to;
  }
  if (steps(k, enemy) === 1) return { x: enemy.x, y: enemy.y };
  if (b.turn > 2 && (k.x > WIDTH / 2 + 1 || !escorted)) {
    const action = walk(k, enemy, b);
    if (action.kind === "move") return action.to;
  }
  return { x: k.x, y: k.y };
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
  b.pillars = pillarsAfter(b.pillars, event);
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
  if (start.result || !legal(start.units, "gold", orders.gold, start.pillars) ||
      !legal(start.units, "red", orders.red, start.pillars)) {
    throw new Error("Illegal order or finished battle");
  }
  const battle: Battle = { ...start, units: structuredClone(start.units), reserve: [...start.reserve],
    coins: { ...start.coins }, events: [] };
  const queue = initiative(battle);
  while (queue.length && !battle.result) {
    const unit = queue.shift()!;
    if (!battle.units.includes(unit)) continue;

    const decision = unit.role === "king"
      ? followOrder(unit, orders[unit.side], battle.units)
      : rules[unit.role](unit, battle);
    applyDecision(battle, unit, decision, queue);
    if (!battle.result && decision.nextStep) {
      const step = decision.nextStep(unit, battle);
      if (step.kind === "move") applyDecision(battle, unit, step, queue);
    }
  }
  battle.first = other(start.first);
  battle.turn++;
  return battle;
}

// Raised and converted units occupy their square immediately. A fresh identity
// prevents a new unit from inheriting its victim's pending turn.
function spawn(battle: Battle, side: Side, role: "skeleton" | "zombie", cell: Cell): Piece {
  const unit = createUnit(side, role, nextSlot(battle, side), battle.round);
  unit.id += "-" + battle.turn + "-" + battle.events.length;
  unit.source = role === "skeleton" ? "raised" : "converted";
  unit.x = cell.x;
  unit.y = cell.y;
  battle.units.push(unit);
  return piece(unit);
}

function strike(battle: Battle, actor: Unit, victim: Piece) {
  const target = battle.units.find(u => u.id === victim.id)!;
  const power = damage[actor.role];
  if (!power) throw new Error(`Missing damage values for ${actor.role}`);
  for (const i of channels) target.hp[i] -= power[i];
  const lethal = target.hp.some(value => value <= 0);
  if (lethal) {
    battle.units = battle.units.filter(u => u !== target);
    if (target.role === "king") battle.result = { winner: actor.side, reason: "regicide", final: true };
  }
  return { target: piece(target), lethal };
}

// Apply one choice immediately. Snapshot only public facts for playback before
// any later activation can move or remove the pieces involved.
function applyDecision(battle: Battle, unit: Unit, decision: Decision, queue: Unit[]) {
  const actor = piece(unit);
  const { kind } = decision;
  switch (kind) {
    case "hold":
    case "withdraw":
      record(battle, { kind, actor });
      if (kind === "withdraw") withdraw(battle, unit);
      return;

    case "move": {
      const { x, y } = decision.to;
      record(battle, { kind, actor, to: { x, y } });
      unit.x = x;
      unit.y = y;
      return;
    }

    case "raise": {
      const target = spawn(battle, unit.side, "skeleton", decision.body);
      record(battle, { kind, actor, target });
      return;
    }

    case "sweep": {
      // Resolve every target, even if one is a king, as a single atomic strike.
      const hits = decision.targets.map(target => strike(battle, unit, target));
      record(battle, { kind, actor, hits });
      return;
    }

    case "hit": {
      const hit = strike(battle, unit, decision.target);
      if (hit.lethal && decision.convertOnKill) {
        const zombie = spawn(battle, unit.side, "zombie", hit.target);
        record(battle, { kind: "convert", actor, target: hit.target, zombie });
      } else {
        record(battle, { kind, actor, ...hit });
      }
      return;
    }

    case "cast":
    case "heal": {
      const target = battle.units.find(u => u.id === decision.target.id)!;
      if (kind === "cast") {
        // The target chooses again on the updated field, ahead of the next slot.
        queue.unshift(target);
      } else {
        heal(target, decision.strength);
      }
      record(battle, { kind, actor, target: piece(target), lethal: false });
      return;
    }
  }
  throw new Error(`Unhandled decision ${kind satisfies never}`);
}
