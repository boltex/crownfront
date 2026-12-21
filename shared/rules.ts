import { at, inside, steps } from "./board.js";
import type { Cell, Order, Piece, Role } from "./board.js";
import type { Pools } from "./protocol.js";
import { distanceSquared, nearest, retreat, walk } from "./tactics.js";
import type { Movement } from "./tactics.js";

// A rule reads the live field and returns its action and any change to its
// own private state. Only the resolver changes the battle and records events.
export type RoleState = Readonly<{ guardResting?: boolean }>;
type Actor = Readonly<Piece & {
  slot: number;
  hp: Readonly<Pools>;
  max: Readonly<Pools>;
  roleState?: RoleState;
}>;
type Field = {
  readonly units: readonly Actor[];
  readonly fallen: readonly Readonly<Cell>[];
  readonly pillars: readonly Readonly<Cell>[];
};
export type Decision = (Movement
  | { kind: "hit"; target: Piece; convertOnKill?: boolean }
  | { kind: "heal"; target: Piece; strength: number }
  | { kind: "cast"; target: Piece }
  | { kind: "raise" | "devour"; body: Cell }
  | { kind: "sweep"; targets: Piece[] }
) & {
  // Replace the actor's private state for its next activation, even within this turn.
  nextState?: RoleState;
  // A second step sees the result of the first action, before the next piece acts.
  nextStep?: (actor: Actor, field: Field) => Movement;
};

// Kings have already committed to a square. Its occupant may have changed.
export function followOrder(actor: Piece, order: Order, units: readonly Piece[]): Decision {
  if (order === "withdraw") return { kind: "withdraw" };
  const target = at(units, order);
  if (!target) return { kind: "move", to: order };
  if (target.side === actor.side) return { kind: "hold" };
  return { kind: "hit", target };
}

// Every autonomous role needs an explicit rule, including summons that cannot be bought.
type Rule = (actor: Actor, field: Field) => Decision;
export const rules: Record<Exclude<Role, "king">, Rule> = {
  knight(actor, field) {
    if (lowHealth(actor) && lastOfKind(actor, field)) return retreat(actor, field);
    return melee(actor, field);
  },

  mercenary(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    return melee(actor, field);
  },

  guard(actor, field) {
    // Heavy armour delays a second step, never a strike or a rear-edge exit.
    const intent = lowHealth(actor) ? retreat(actor, field) : melee(actor, field);
    const mustRest = actor.roleState?.guardResting && intent.kind === "move";
    const action: Decision = mustRest ? { kind: "hold" } : intent;
    return { ...action, nextState: { guardResting: action.kind === "move" } };
  },

  pikemen(actor, field) {
    return melee(actor, field, 2);
  },

  archer(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    return bow(actor, field);
  },

  elf(actor, field) {
    if (lowHealth(actor) && lastOfKind(actor, field)) return retreat(actor, field);
    return bow(actor, field);
  },

  wolf(actor, field) {
    const first = melee(actor, field);
    if (first.kind !== "move") return first;
    // The second step can change direction or stop at contact, never bite.
    return { ...first, nextStep(wolf, current) {
      const enemy = nearestEnemy(wolf, current.units);
      if (!enemy || steps(wolf, enemy) <= 1) return { kind: "hold" };
      return walk(wolf, enemy, current);
    } };
  },

  samurai(actor, field) {
    const enemy = nearestEnemy(actor, field.units);
    if (!enemy) return { kind: "hold" };
    if (steps(actor, enemy) > 1) return walk(actor, enemy, field);

    // One sweep, then try to advance towards the original nearest enemy.
    const targets = field.units.filter(u => u.side !== actor.side && steps(actor, u) === 1);
    return {
      kind: "sweep", targets,
      nextStep: (samurai, current) => walk(samurai, enemy, current),
    };
  },

  healer(actor, field) {
    const patient = nearest(actor, field.units.filter(u =>
      u.side === actor.side && u.role !== "healer" && wounded(u)));
    const target = patient ?? nearestEscort(actor, field.units);
    if (!target) return retreat(actor, field);
    if (steps(actor, target) > 1) return walk(actor, target, field);
    if (!patient) return { kind: "hold" };

    const helpers = field.units.filter(u =>
      u.side === actor.side && u.role === "healer" && steps(actor, u) === 1);
    return { kind: "heal", target: patient, strength: 1 + helpers.length * 0.25 };
  },

  sorcerer(actor, field) {
    const target = nearest(actor, field.units.filter(u =>
      u.side === actor.side && u.role !== "sorcerer" && u.role !== "king"));
    if (!target) return retreat(actor, field);
    if (steps(actor, target) <= 2) return { kind: "cast", target };
    return walk(actor, target, field);
  },

  zombie(actor, field) {
    const attack = melee(actor, field);
    if (attack.kind !== "hit" || immuneToConversion.has(attack.target.role)) return attack;
    return { ...attack, convertOnKill: true };
  },

  ghoul(actor, field) {
    if (actor.hp.some(hp => hp < FED_GHOUL_HP)) {
      const body = nearestBody(actor, field);
      if (body) {
        if (steps(actor, body) <= 1) return { kind: "devour", body };
        // Fight an immediate threat rather than turning away for a distant meal.
        const enemy = nearestEnemy(actor, field.units);
        if (enemy && steps(actor, enemy) === 1) return { kind: "hit", target: enemy };
        return walk(actor, body, field);
      }
    }
    return melee(actor, field);
  },

  necromancer(actor, field) {
    const body = nearestBody(actor, field);
    if (body) {
      if (steps(actor, body) <= 2) return { kind: "raise", body };
      return walk(actor, body, field);
    }
    const escort = nearestEscort(actor, field.units);
    return escort ? walk(actor, escort, field) : retreat(actor, field);
  },

  skeleton(actor, field) {
    return melee(actor, field);
  },
};

export const FED_GHOUL_HP = 108; // 120% of the starting 90 in each channel.
const immuneToConversion = new Set<Role>(["king", "skeleton", "zombie", "ghoul"]);

function nearestBody(actor: Actor, field: Field) {
  // Stable sorting favours the oldest body on a tie. Only a feeding ghoul
  // can use the body directly beneath itself.
  return field.fallen.filter(c => {
    if (!inside(c) || at(field.pillars, c)) return false;
    const occupant = at(field.units, c);
    return !occupant || (actor.role === "ghoul" && occupant.id === actor.id);
  }).sort((a, b) => distanceSquared(actor, a) - distanceSquared(actor, b))[0];
}

function lastOfKind(actor: Actor, field: Field) {
  return field.units.filter(u => u.side === actor.side && u.role === actor.role).length === 1;
}

// Healing compares against a piece's current maxima. Retreat uses fixed thresholds.
export const wounded = (actor: Actor) => actor.hp.some((hp, i) => hp < actor.max[i]!);
const courage: Pools = [55, 55, 35, 35];
const lowHealth = (actor: Actor) => actor.hp.some((hp, i) => hp < courage[i]!);

const fighters = new Set<Role>(["knight", "mercenary", "archer", "elf", "wolf", "samurai",
  "zombie", "skeleton", "ghoul", "guard", "pikemen"]);

function nearestEscort(actor: Actor, units: readonly Actor[]) {
  return nearest(actor, units.filter(u => u.side === actor.side && (fighters.has(u.role) || u.role === "king")));
}

function nearestEnemy(actor: Actor, units: readonly Actor[]) {
  return nearest(actor, units.filter(u => u.side !== actor.side));
}

function melee(actor: Actor, field: Field, reach = 1): Decision {
  const enemy = nearestEnemy(actor, field.units);
  if (!enemy) return { kind: "hold" };
  if (steps(actor, enemy) <= reach) return { kind: "hit", target: enemy };
  return walk(actor, enemy, field);
}

function bow(actor: Actor, field: Field): Decision {
  const enemy = nearestEnemy(actor, field.units);
  if (!enemy) return { kind: "hold" };
  const range = steps(actor, enemy);
  if (range === 1) return walk(actor, enemy, field, "away");
  if (range <= 3) return { kind: "hit", target: enemy };
  return walk(actor, enemy, field);
}
