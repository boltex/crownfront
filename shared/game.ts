import { at, atSea, automaticKing, bouldersAfter, cadaversAfter, deploymentSpace, FOLLOWER_COST, home, inDeploymentZone, inside, king, legal,
  other, owner, pillarsAfter, recruitCount, RECRUITS, same } from "./board.js";
import { DEFAULT_SETTINGS, fieldCells, openingPillars } from "./settings.js";
import type { WarSettings } from "./settings.js";
import type { Cadaver, Cell, Deployment, Event, Mobilization, Order, Piece, Result, Role, Side } from "./board.js";
import type { Pools } from "./protocol.js";
import { boulderDamage, FED_GHOUL_HP, followOrder, promotion, rules } from "./rules.js";
import type { Decision, RoleState } from "./rules.js";
import { distanceSquared } from "./tactics.js";
import { traits } from "./traits.js";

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
  beast: [100, 100, 100, 100],
  samurai: [100, 100, 70, 60],
  barbarian: [120, 160, 80, 80],
  berserker: [140, 180, 180, 140],
  zombie: [100, 100, 100, 100],
  healer: [80, 50, 90, 100],
  sorcerer: [50, 70, 130, 130],
  wizard: [60, 90, 170, 170],
  efreet: [120, 110, 200, 120],
  catapult: [40, 80, 40, 80],
  fairy: [210, 90, 90, 210],
  witch: [80, 100, 130, 170],
  ghost: [90, 90, 80, 320],
  necromancer: [50, 50, 90, 90],
  skeleton: [60, 30, 60, 20],
  ghoul: [90, 90, 90, 90],
  guard: [210, 210, 70, 60],
  pikemen: [80, 90, 80, 90],
  amazon: [110, 60, 80, 100],
  leprechaun: [140, 100, 130, 50],
  monk: [130, 180, 130, 90],
  automaton: [180, 90, 180, 45],
  ogre: [130, 240, 160, 160],
  priest: [70, 50, 120, 50],
  shaman: [200, 200, 200, 200],
  squire: [70, 60, 70, 50],
  flagbearer: [90, 90, 90, 90],
};
const damage: Partial<Record<Role, Pools>> = {
  king: [17, 17, 1, 1],
  knight: [25, 10, 1, 1],
  mercenary: [20, 15, 1, 1],
  archer: [10, 2, 1, 1],
  elf: [12, 2, 1, 1],
  wolf: [10, 6, 1, 1],
  beast: [22, 6, 0, 0],
  samurai: [25, 1, 1, 1],
  barbarian: [18, 14, 1, 1],
  berserker: [24, 18, 1, 1],
  zombie: [16, 6, 3, 6],
  skeleton: [10, 8, 1, 1],
  ghoul: [16, 8, 1, 1],
  guard: [20, 15, 1, 1],
  pikemen: [18, 4, 1, 1],
  amazon: [16, 4, 1, 1],
  monk: [3, 30, 0, 0],
  automaton: [12, 18, 0, 0],
  ogre: [8, 22, 0, 0],
  wizard: [0, 0, 0, 20],
  efreet: [0, 0, 20, 10],
};
const healing: Pools = [16, 15, 10, 5];
const efreetSidearm: Pools = [12, 8, 0, 0];
const channels = [0, 1, 2, 3] as const;

function resetHealth(u: Unit) {
  u.hp = [...base[u.role]];
  u.max = [...base[u.role]];
}

// Armour travels with the form, even when two pieces of the same race swap.
// Polymorph leaves wounds, maxima and coins with the original piece.
function changeForm(unit: Unit, role: Role, armour: Unit["armour"]) {
  if (armour) unit.armour = armour;
  else delete unit.armour;
  if (unit.role === role) return;
  unit.role = role;
  delete unit.roleState;
}

export function restore(u: Unit) {
  delete u.roleState;
  delete u.asleep;
  delete u.sleepResistant;
  delete u.armour;
  resetHealth(u);
}

function heal(u: Unit, amount: (channel: typeof channels[number]) => number) {
  for (const i of channels) {
    if (u.hp[i] >= u.max[i]) continue;
    u.max[i] = Math.max(0, u.max[i] - 1);
    u.hp[i] = Math.min(u.max[i], u.hp[i] + Math.round(amount(i)));
  }
}

function createUnit(side: Side, role: Role, slot: number, round: number, coin = traits.startsWithCoin(role)): Unit {
  const source = role === "king" ? "reserve" : role === "skeleton" ? "raised" : "recruit";
  return { id: side + "-" + slot + "-" + round, side, role, slot, source, x: -1, y: -1,
    hp: [...base[role]], max: [...base[role]], ...(coin && { coin: true }) };
}

export function opening(settings: WarSettings = DEFAULT_SETTINGS): Battle {
  return {
    mobilization: {
      gold: { columns: settings.width / 2, levy: 0, deepestLoss: 0 },
      red: { columns: settings.width / 2, levy: 0, deepestLoss: 0 },
    },
    units: [], reserve: [createUnit("gold", "king", 0, 1), createUnit("red", "king", 0, 1)],
    settings, coins: { ...settings.startingCoins }, fallen: [], pillars: openingPillars(settings), boulders: [],
    first: "gold", round: 1, turn: 1, front: 0, events: [],
  };
}

// A hidden Ghost still owns a slot in addition to its host's original slot.
function nextSlot(b: Battle, side: Side) {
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
    front: previous.front, first: previous.first, round: previous.round + 1, turn: 1, events: [] };
}

const piece = (u: Piece): Piece => ({
  id: u.id, side: u.side, role: u.role, x: u.x, y: u.y,
  ...(u.role === "king" && owner(u) !== u.side && { possessed: true }),
});

export function advance({ units, settings }: Battle, winner: Side): number {
  const depth = units.filter(u => u.side === winner).map(u =>
    winner === "gold" ? u.x + 1 - settings.width / 2 : settings.width / 2 - u.x);
  return (winner === "gold" ? 1 : -1) * Math.max(1, ...depth);
}

function wake(b: Battle, unit: Unit, cause?: "hit" | "polymorph") {
  delete unit.asleep;
  unit.sleepResistant = true;
  b.events.push({ kind: "wake", actor: piece(unit), ...(cause && { cause }) });
}

// Deaths and raises must be visible to the very next activation, including
// an extra action granted by a sorcerer in this same turn.
function record(b: Battle, event: Event, details?: { casualties?: readonly Unit[]; revivedBody?: Cadaver }) {
  b.events.push(event);
  b.fallen = cadaversAfter(b.fallen, event, {
    identify(p) {
      const unit = details?.casualties?.find(u => u.id === p.id);
      const side = owner(unit ?? p);
      const coin = unit?.coin && (p.role !== "king" || b.coins[side] > 0);
      return { identity: { side, role: p.role }, ...(coin && { coin: true }) };
    },
    revivedBody: details?.revivedBody,
  });
  b.pillars = pillarsAfter(b.pillars, event);
  b.boulders = bouldersAfter(b.boulders, event);
  // The attack already removed the king and left a body. Give each fallen
  // crown its own playback beat without spending another activation.
  const hits = "hits" in event ? event.hits : event.kind === "hit" ? [event] : [];
  for (const { target, lethal } of hits) {
    if (lethal && target.role === "king") b.events.push({ kind: "kingFall", actor: target });
    // Record the whole attack before any wakes, even for a chain or sweep.
    // A hit counts even if armour absorbed all the damage.
    if (!lethal) {
      const sleeper = b.units.find(u => u.id === target.id && u.asleep);
      if (sleeper) wake(b, sleeper, "hit");
    }
  }
}

// Change form in place so pending activations, initiative and worn armour survive.
function checkPromotion(battle: Battle, unit: Unit) {
  const role = promotion(unit, battle.settings);
  if (!role) return;
  record(battle, { kind: "transform", actor: piece(unit), role });
  changeForm(unit, role, unit.armour);
  resetHealth(unit);
}

// A host that dies takes its Ghost with it. Ejection restores the host's
// allegiance. Use board order to break equal distances.
function eject(b: Battle, host: Unit) {
  const { ghost } = host.possession!;
  const actor = piece(host);
  host.side = other(host.side);
  delete host.possession;
  const cell = fieldCells(b.settings).filter(c => !at(b.units, c) && !at(b.pillars, c))
    .sort((a, c) => distanceSquared(host, a) - distanceSquared(host, c))[0];
  if (cell) {
    ghost.x = cell.x;
    ghost.y = cell.y;
    b.units.push(ghost);
  } else {
    b.reserve.push(ghost);
  }
  record(b, { kind: "eject", actor, ghost: { ...piece(ghost), source: ghost.source }, banked: !cell });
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

function withdraw(b: Battle, actor: Unit) {
  // A possessed King has crossed the captor's rear edge. Capture ends
  // the war immediately, even on the coast or on the final controlled action.
  if (actor.role === "king" && actor.possession) {
    record(b, { kind: "capture", actor: piece(actor) });
    b.units = b.units.filter(u => u !== actor);
    b.result = { winner: actor.side, reason: "capture", final: true };
    return;
  }
  // Settle allegiances before the front is calculated or reserves are banked.
  if (actor.role === "king") {
    for (const host of b.units.filter(u => u.possession)) eject(b, host);
  } else if (actor.possession) {
    // A host that reaches the exit joins the Ghost's roster permanently.
    const { ghost } = actor.possession;
    actor.slot = nextSlot(b, actor.side);
    delete actor.possession;
    ghost.x = actor.x;
    ghost.y = actor.y;
    b.reserve.push(ghost);
  }
  record(b, { kind: "withdraw", actor: piece(actor) });
  b.units = b.units.filter(u => u !== actor);
  const winner = other(actor.side);
  if (actor.role === "king" && atSea(b.front, actor.side, b.settings)) {
    b.result = { winner, reason: "sea", final: true };
    return;
  }
  b.reserve.push(actor);
  if (actor.role !== "king") return;

  b.result = { winner, reason: "withdrawal", final: false };
  const { coast } = b.settings;
  const front = Math.max(-coast, Math.min(coast, b.front + advance(b, winner)));
  const gain = front - b.front;
  b.mobilization = mobilize(b, front);
  b.front = front;
  const banked: Piece[] = [];
  const lost: Unit[] = [];
  b.units = b.units.filter(u => {
    if (inside({ x: u.x - gain, y: u.y }, b.settings)) {
      u.x -= gain;
      return true;
    }
    if (u.side === winner) {
      banked.push(piece(u));
      b.reserve.push(u);
    } else {
      lost.push(u);
    }
    return false;
  });
  const shift = { kind: "shift", gain, banked, lost: lost.map(piece) } as const;
  // A dense army can advance past its king and fill the new rear column.
  // Reserve one follower on that column, preferring the king's own side.
  const pillars = pillarsAfter(b.pillars, shift);
  if (deploymentSpace({ ...b, pillars }, winner) < 0) {
    const rear = b.units.filter(u => inDeploymentZone(b, winner, u) && !at(pillars, u));
    const escort = rear.find(u => u.side === winner) ?? rear[0];
    if (escort) {
      banked.push({ ...piece(escort), x: escort.x + gain });
      b.units.splice(b.units.indexOf(escort), 1);
      b.reserve.push(escort);
    }
  }
  record(b, shift, { casualties: lost });
  for (const survivor of b.units) checkPromotion(b, survivor);
}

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
  battle.first = other(start.first);
  battle.turn++;
  return battle;
}

// A new or revived unit occupies its square immediately and enters the
// regular initiative queue on the next turn.
function spawn(battle: Battle, side: Side, role: Role, cell: Cell, source: "raised" | "converted" | "revived", coin?: true): Unit {
  const unit = createUnit(side, role, role === "king" ? 0 : nextSlot(battle, side), battle.round, !!coin);
  unit.id += "-" + battle.turn + "-" + battle.events.length;
  unit.source = source;
  unit.x = cell.x;
  unit.y = cell.y;
  battle.units.push(unit);
  return unit;
}

function strike(battle: Battle, actor: Unit, victim: Piece, power = damage[actor.role]) {
  const target = battle.units.find(u => u.id === victim.id)!;
  if (!power) throw new Error(`Missing damage values for ${actor.role}`);
  return damageUnit(battle, target, power);
}

// Boulders outlive their launchers. Check the occupants at impact and let
// each shot leave casualties before resolving another overlapping shot.
function landBoulder(battle: Battle, center: Cell) {
  const hits = battle.units.flatMap(target => {
    const amount = boulderDamage(center, target);
    return amount ? [damageUnit(battle, target, [0, amount, 0, 0])] : [];
  });
  record(battle, { kind: "impact", center, offField: !inside(center, battle.settings), hits: hits.map(publicHit) },
    { casualties: hits.map(hit => hit.target) });
}

function damageUnit(battle: Battle, target: Unit, power: Pools) {
  for (const i of channels) {
    let damageTaken = power[i];
    if (target.armour && (i === 0 || i === 1)) {
      const absorbed = Math.min(target.armour[i], damageTaken);
      target.armour[i] -= absorbed;
      damageTaken -= absorbed;
    }
    target.hp[i] -= damageTaken;
  }
  // Both physical channels protect against this hit. Breaking either one
  // discards the whole suit before the next hit, even in the same activation.
  if (target.armour?.some(points => points <= 0)) delete target.armour;
  const lethal = target.hp.some(value => value <= 0);
  if (lethal) battle.units = battle.units.filter(u => u !== target);
  return { target, lethal };
}

function publicHit({ target, lethal }: ReturnType<typeof strike>) {
  return { target: piece(target), lethal };
}

// Apply one choice immediately. Snapshot only public facts for playback before
// any later activation can move or remove the pieces involved.
function applyDecision(battle: Battle, unit: Unit, decision: Decision, activate: (target: Unit) => void) {
  const actor = piece(unit);
  const { kind, regenerate } = decision;
  if (regenerate) heal(unit, () => regenerate);
  switch (kind) {
    case "skip":
      // An inactive piece has no playback event or time cost.
      return;
    case "launch":
      record(battle, { kind, actor, center: decision.center });
      return;
    case "reload":
      record(battle, { kind, actor });
      return;
    case "withdraw":
      withdraw(battle, unit);
      return;
    case "hold":
      record(battle, { kind, actor });
      return;

    case "possess": {
      const host = battle.units.find(u => u.id === decision.target.id)!;
      record(battle, { kind, actor, target: piece(host) });
      battle.units = battle.units.filter(u => u !== unit);
      host.possession = { ghost: unit };
      host.side = unit.side;
      // Resolve the entire borrowed action, including follow-ups and spells,
      // before restoring allegiance. The host's ordinary slot stays untouched.
      activate(host);
      if (!battle.result && host.possession && battle.units.includes(host)) eject(battle, host);
      return;
    }

    case "move": {
      const { x, y } = decision.to;
      record(battle, { kind, actor, to: { x, y } });
      unit.x = x;
      unit.y = y;
      checkPromotion(battle, unit);
      return;
    }

    case "raise": {
      const target = spawn(battle, unit.side, "skeleton", decision.body, "raised");
      record(battle, { kind, actor, target: piece(target) });
      return;
    }

    case "revive": {
      const { body, role, costFraction } = decision;
      const target = spawn(battle, unit.side, role, body, "revived", body.coin);
      target.hp.fill(10);
      for (const i of channels) unit.hp[i] = Math.floor(unit.hp[i] * (1 - costFraction));
      record(battle, { kind, actor, target: piece(target) }, { revivedBody: body });
      return;
    }

    case "devour": {
      // One whole body refills the ghoul to a fixed ceiling, never compounding.
      unit.hp.fill(FED_GHOUL_HP);
      unit.max.fill(FED_GHOUL_HP);
      const { x, y } = decision.body;
      record(battle, { kind, actor, target: { x, y } });
      return;
    }

    case "loot": {
      const { x, y } = decision.body;
      if (!battle.fallen.some(body => body.coin && same(body, decision.body))) return;
      battle.coins[unit.side]++;
      record(battle, { kind, actor, body: { x, y } });
      return;
    }

    case "steal": {
      if (battle.coins[decision.king.side] <= 0) return;
      battle.coins[decision.king.side]--;
      battle.coins[unit.side]++;
      record(battle, { kind, actor, king: piece(decision.king) });
      return;
    }

    case "blast":
    case "sweep": {
      // Resolve every target, even if one is a king, as a single atomic strike.
      const hits = decision.targets.map(target => strike(battle, unit, target));
      const impacts = { actor, hits: hits.map(publicHit) };
      record(battle, decision.kind === "blast"
        ? { kind: "blast", end: decision.end, ...impacts }
        : { kind: "sweep", ...impacts }, { casualties: hits.map(hit => hit.target) });
      return;
    }

    case "lightning": {
      // The entire chain was chosen before damage. A fallen link still conducts.
      const hits = decision.arcs.map(({ from: { x, y }, target }) =>
        ({ from: { x, y }, ...strike(battle, unit, target) }));
      record(battle, { kind, actor, hits: hits.map(({ from, ...hit }) => ({ from, ...publicHit(hit) })) },
        { casualties: hits.map(hit => hit.target) });
      return;
    }

    case "hit": {
      // An Efreet's ordinary activation uses "blast". Only its Squire-prompted
      // sidearm uses a single physical hit, without piercing the next square.
      const hit = strike(battle, unit, decision.target, unit.role === "efreet" ? efreetSidearm : undefined);
      if (hit.lethal && decision.convertOnKill) {
        const zombie = spawn(battle, unit.side, "zombie", hit.target, "converted", hit.target.coin);
        record(battle, { kind: "convert", actor, target: piece(hit.target), zombie: piece(zombie) });
      } else {
        const { target, lethal } = hit;
        const back = { x: 2 * target.x - unit.x, y: 2 * target.y - unit.y };
        const pushedTo = decision.shoveOnHit && !lethal && inside(back, battle.settings) &&
          !at(battle.units, back) && !at(battle.pillars, back) ? back : undefined;
        const impact = publicHit(hit);
        if (pushedTo) Object.assign(target, pushedTo);
        record(battle, { kind, actor, ...impact, ...(pushedTo && { pushedTo }) }, { casualties: [target] });
        if (pushedTo) checkPromotion(battle, target);
      }
      return;
    }

    case "equip": {
      const ally = battle.units.find(u => u.id === decision.target.id)!;
      ally.armour ??= [decision.armour, decision.armour];
      record(battle, { kind, actor, target: piece(ally) });
      // A single strike uses normal damage and death handling. It consumes
      // neither the fighter's own activation nor its private role state.
      if (decision.strike) applyDecision(battle, ally, decision.strike, activate);
      return;
    }

    case "polymorph": {
      const ally = battle.units.find(u => u.id === decision.ally.id)!;
      const enemy = battle.units.find(u => u.id === decision.enemy.id)!;
      record(battle, { kind, actor, ally: piece(ally), enemy: piece(enemy) });
      const { role, armour } = ally;
      changeForm(ally, enemy.role, enemy.armour);
      changeForm(enemy, role, armour);
      for (const changed of [ally, enemy]) {
        if (changed.asleep && !traits.sleepable(changed.role)) wake(battle, changed, "polymorph");
        if (changed.possession && !traits.possessable(changed.role)) eject(battle, changed);
        checkPromotion(battle, changed);
      }
      return;
    }

    case "sleep": {
      const target = battle.units.find(u => u.id === decision.target.id)!;
      target.asleep = true;
      record(battle, { kind, actor, target: piece(target) });
      return;
    }

    case "cast": {
      const target = battle.units.find(u => u.id === decision.target.id)!;
      record(battle, { kind, actor, target: piece(target), lethal: false });
      // Resolve immediately. In particular, a possessed Sorcerer grants its
      // bonus while the Ghost is still inside and cannot be targeted again.
      activate(target);
      return;
    }
    case "heal": {
      const target = battle.units.find(u => u.id === decision.target.id)!;
      if (decision.cost) {
        for (const i of channels) unit.hp[i] -= decision.cost;
      }
      heal(target, i => healing[i] * decision.strength);
      record(battle, { kind, actor, target: piece(target), lethal: false });
      return;
    }
  }
  throw new Error(`Unhandled decision ${kind satisfies never}`);
}
