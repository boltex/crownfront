import { at, inside, steps } from "./board.js";
import type { Cell, Order, Piece, Role } from "./board.js";
import type { Pools } from "./protocol.js";
import { distanceSquared, nearest, retreat, walk } from "./tactics.js";
import type { Movement } from "./tactics.js";

// A rule reads the field as it stands at this activation, including any earlier
// deaths, moves or spells. Only the resolver changes the battle and records events.
type Actor = Readonly<Piece & { slot: number; hp: Readonly<Pools>; max: Readonly<Pools> }>;
type Field = {
  readonly units: readonly Actor[];
  readonly fallen: readonly Readonly<Cell>[];
  readonly pillars: readonly Readonly<Cell>[];
};
export type Decision = (Movement
  | { kind: "hit"; target: Piece; convertOnKill?: boolean }
  | { kind: "heal"; target: Piece; strength: number }
  | { kind: "cast"; target: Piece }
  | { kind: "raise"; body: Cell }
  | { kind: "sweep"; targets: Piece[] }
) & {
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

  necromancer(actor, field) {
    // Bodies are listed oldest first. A stable sort keeps that priority on ties.
    const body = field.fallen.filter(c => inside(c) && !at(field.units, c) && !at(field.pillars, c))
      .sort((a, b) => distanceSquared(actor, a) - distanceSquared(actor, b))[0];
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

// Ghoul is reserved for the next batch. Killing a king always ends the war.
const immuneToConversion = new Set<string>(["king", "skeleton", "zombie", "ghoul"]);

function lastOfKind(actor: Actor, field: Field) {
  return field.units.filter(u => u.side === actor.side && u.role === actor.role).length === 1;
}

// Healing compares against a piece's current maxima. Retreat uses fixed thresholds.
export const wounded = (actor: Actor) => actor.hp.some((hp, i) => hp < actor.max[i]!);
const courage: Pools = [55, 55, 35, 35];
const lowHealth = (actor: Actor) => actor.hp.some((hp, i) => hp < courage[i]!);

const fighters = new Set<Role>(["knight", "mercenary", "archer", "elf", "wolf", "samurai", "zombie", "skeleton"]);
export const isFighter = (piece: Piece) => fighters.has(piece.role);

function nearestEscort(actor: Actor, units: readonly Actor[]) {
  return nearest(actor, units.filter(u => u.side === actor.side && (isFighter(u) || u.role === "king")));
}

function nearestEnemy(actor: Actor, units: readonly Actor[]) {
  return nearest(actor, units.filter(u => u.side !== actor.side));
}

function melee(actor: Actor, field: Field): Decision {
  const enemy = nearestEnemy(actor, field.units);
  if (!enemy) return { kind: "hold" };
  if (steps(actor, enemy) <= 1) return { kind: "hit", target: enemy };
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
