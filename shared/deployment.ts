import { at, deploymentSpace, FOLLOWER_COST, home, inDeploymentZone, inside, king, owner,
  pillarsAfter, recruitCount, RECRUITS } from "./board.js";
import type { Cell, Mobilization, Role, Side } from "./board.js";
import type { Battle, Unit } from "./game.js";
import { DEFAULT_SETTINGS, fieldCells, openingPillars } from "./settings.js";
import type { WarSettings } from "./settings.js";
import { profiles } from "./stats.js";
import { traits } from "./traits.js";

export function resetHealth(u: Unit) {
  u.hp = [...profiles[u.role].hp];
  u.max = [...profiles[u.role].hp];
}

export function restore(u: Unit) {
  delete u.roleState;
  delete u.asleep;
  delete u.sleepResistant;
  delete u.armour;
  resetHealth(u);
}

// Recruits and mid-turn spawns share the same initial stats and identity format.
export function createUnit(side: Side, role: Role, slot: number, round: number, coin = traits.startsWithCoin(role)): Unit {
  const source = role === "king" ? "reserve" : role === "skeleton" ? "raised" : "recruit";
  return { id: side + "-" + slot + "-" + round, side, role, slot, source, x: -1, y: -1,
    hp: [...profiles[role].hp], max: [...profiles[role].hp], ...(coin && { coin: true }) };
}

export function opening(settings: WarSettings = DEFAULT_SETTINGS): Battle {
  return {
    mobilization: {
      gold: { columns: settings.width / 2, levy: 0, deepestLoss: 0 },
      red: { columns: settings.width / 2, levy: 0, deepestLoss: 0 },
    },
    units: [], reserve: [createUnit("gold", "king", 0, 1), createUnit("red", "king", 0, 1)],
    settings, coins: { ...settings.startingCoins }, fallen: [], pillars: openingPillars(settings), boulders: [],
    first: "gold", round: 1, turn: 1, inactiveTurns: 0, front: 0, events: [],
  };
}

// A hidden Ghost still owns a slot in addition to its host's original slot.
export function nextSlot(b: Battle, side: Side) {
  const roster = [...b.units, ...b.reserve];
  const hosts = b.units.filter(u => u.possession && u.side === side);
  return 1 + Math.max(0, ...roster.filter(u => owner(u) === side).map(u => u.slot),
    ...hosts.map(u => u.possession!.ghost.slot));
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
  if (!inDeploymentZone(b, side, to) || at(b.pillars, to)) return false;
  const { x, y } = to;
  const other = at(b.units, to);
  if (other && (!active || other.side !== side || other.source === "survivor")) return false;
  if (other) {
    other.x = u.x;
    other.y = u.y;
  }
  if (!active) {
    if (!other && u.role !== "king" && deploymentSpace(b, side) <= 0) return false;
    // A placement joins the tail after survivors and earlier placements.
    // Keep an already-later slot, otherwise allocate beyond the entire roster
    // so we never reuse an ID or collide with a piece still in reserve.
    if (u.role !== "king" && b.units.some(v => v.side === side && v.slot >= u.slot)) {
      u.slot = nextSlot(b, side);
    }
    b.reserve.splice(b.reserve.indexOf(u), 1);
    b.units.push(u);
  }
  u.x = x;
  u.y = y;
  return true;
}

export const freeCells = (b: Battle, side: Side) =>
  fieldCells(b.settings).filter(c => inDeploymentZone(b, side, c) && !at(b.units, c) && !at(b.pillars, c));

export function deployKing(b: Battle, side: Side) {
  if (king(b.units, side)) return;
  const k = king(b.reserve, side)!;
  // Search the rear file first, from the middle out, then the next file.
  const free = freeCells(b, side);
  const middle = (b.settings.height - 1) / 2;
  const best = free.sort((a, c) => Math.abs(a.x - home(side, b.settings)) - Math.abs(c.x - home(side, b.settings)) ||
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
  const { settings, mobilization } = previous;
  const budget = (side: Side) => previous.coins[side] + settings.income[side] + mobilization[side].levy;
  const coins = { gold: budget("gold"), red: budget("red") };
  return { settings, mobilization, units, reserve, coins, fallen: [...previous.fallen], pillars: [...previous.pillars],
    boulders: [...previous.boulders],
    front: previous.front, first: previous.first, round: previous.round + 1, turn: 1, inactiveTurns: 0, events: [] };
}

export function advance({ units, settings }: Battle, winner: Side): number {
  const depth = units.filter(u => u.side === winner).map(u =>
    winner === "gold" ? u.x + 1 - settings.width / 2 : settings.width / 2 - u.x);
  return (winner === "gold" ? 1 : -1) * Math.max(1, ...depth);
}

// Both armies get a rear column. The defender adds the actual slide, even
// beyond midfield. Only newly lost homeland counts toward the levy.
function mobilize(b: Battle, front: number): Mobilization {
  const gain = front - b.front;
  const loser = gain > 0 ? "red" : "gold";
  function camp(side: Side) {
    const direction = side === "gold" ? -1 : 1;
    const previous = Math.max(b.mobilization[side].deepestLoss, direction * b.front);
    const deepestLoss = Math.max(previous, direction * front);
    const columns = side === loser ? 1 + Math.abs(gain) : 1;
    return { columns, levy: deepestLoss - previous, deepestLoss };
  }
  return { gold: camp("gold"), red: camp("red") };
}

// Shift the surviving army and set up the next deployment. Return displaced
// units in pre-shift coordinates for the replay and cadaver accounting.
export function shiftFront(b: Battle, winner: Side) {
  const { coast } = b.settings;
  const front = Math.max(-coast, Math.min(coast, b.front + advance(b, winner)));
  const gain = front - b.front;
  b.mobilization = mobilize(b, front);
  b.front = front;
  const banked: Unit[] = [];
  const lost: Unit[] = [];
  b.units = b.units.filter(u => {
    if (inside({ x: u.x - gain, y: u.y }, b.settings)) {
      u.x -= gain;
      return true;
    }
    if (u.side === winner) {
      banked.push(u);
      b.reserve.push(u);
    } else {
      lost.push(u);
    }
    return false;
  });
  const shift = { kind: "shift", gain, banked, lost } as const;
  // A dense army can advance past its king and fill the new rear column.
  // Reserve one follower on that column, preferring the king's own side.
  const pillars = pillarsAfter(b.pillars, shift);
  if (deploymentSpace({ ...b, pillars }, winner) < 0) {
    const rear = b.units.filter(u => inDeploymentZone(b, winner, u) && !at(pillars, u));
    const escort = rear.find(u => u.side === winner) ?? rear[0];
    if (escort) {
      banked.push({ ...escort, x: escort.x + gain });
      b.units.splice(b.units.indexOf(escort), 1);
      b.reserve.push(escort);
    }
  }
  return { gain, banked, lost };
}
