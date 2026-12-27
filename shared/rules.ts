import { at, home, inside, king, leavesBody, other, steps } from "./board.js";
import type { Cadaver, Cell, LightningArc, Order, Piece, Role, Side } from "./board.js";
import { fieldCells, type FieldSize } from "./settings.js";
import type { Pools } from "./protocol.js";
import { distanceSquared, nearest, retreat, walk, walkToEdge } from "./tactics.js";
import type { Movement } from "./tactics.js";

// A rule reads the live field and returns its action and any change to its
// own private state. Only the resolver changes the battle and records events.
export type RoleState = Readonly<{
  guardResting?: boolean;
  automatonResting?: boolean;
  shamanRetreating?: boolean;
  witchCycle?: number;
  ghostContact?: string;
  reload?: number;
}>;
type Actor = Readonly<Piece & {
  slot: number;
  hp: Readonly<Pools>;
  max: Readonly<Pools>;
  armour?: readonly [number, number];
  roleState?: RoleState;
  possession?: { readonly remaining: number };
}>;
type Field = {
  readonly settings: FieldSize;
  readonly units: readonly Actor[];
  readonly coins: Readonly<Record<Side, number>>;
  readonly fallen: readonly Readonly<Cadaver>[];
  readonly pillars: readonly Readonly<Cell>[];
};
type Strike = { kind: "hit"; target: Piece; convertOnKill?: boolean; shoveOnHit?: boolean };
export type Decision = (Movement
  | { kind: "skip" }
  | Strike
  | { kind: "heal"; target: Piece; strength: number; cost?: number }
  | { kind: "equip"; target: Piece; armour: number; strike?: Strike }
  | { kind: "cast"; target: Piece }
  | { kind: "sleep"; target: Piece }
  | { kind: "touch"; target: Piece; to: Cell }
  | { kind: "possess"; target: Piece; duration: number }
  | { kind: "charge" | "cooldown"; to: Cell }
  | { kind: "polymorph"; ally: Piece; enemy: Piece }
  | { kind: "raise" | "devour"; body: Cell }
  | { kind: "revive"; body: Cadaver; role: Role; costFraction: number }
  | { kind: "loot"; body: Cell }
  | { kind: "steal"; king: Piece }
  | { kind: "sweep"; targets: Piece[] }
  | { kind: "blast"; end: Cell; targets: Piece[] }
  | { kind: "launch"; center: Cell }
  | { kind: "reload" }
  | { kind: "lightning"; arcs: LightningArc[] }
) & {
  // Replace the actor's private state for its next activation, even within this turn.
  nextState?: RoleState;
  regenerate?: number;
  // Follow-ups read the updated field before the next piece acts.
  nextStep?: (actor: Actor, field: Field) => Decision;
};

// Kings have already committed to a square. Its occupant may have changed.
export function followOrder(actor: Piece, order: Order, units: readonly Piece[]): Decision {
  if (order === "withdraw") return { kind: "withdraw" };
  const target = at(units, order);
  if (!target) return { kind: "move", to: order };
  if (target.side === actor.side) return { kind: "hold" };
  return { kind: "hit", target };
}

const rangedReach: Partial<Record<Role, number>> = { archer: 3, elf: 3, amazon: 2, wizard: 2, pikemen: 2 };
const WITCH_CYCLE = ["charge", "charge", "polymorph", "cooldown", "cooldown"] as const;
const priestRetreatHP: Pools = [35, 25, 60, 25]; // Half the Priest's starting pools.
const sorcererRetreatHP: Pools = [25, 35, 65, 65]; // Half the Sorcerer's starting pools.
const conductiveRoles: readonly Role[] = ["knight", "mercenary", "guard", "samurai", "pikemen", "automaton"];

// Healing, sleep and possession require a body or mind.
const isMachine = (unit: Piece) => unit.role === "automaton" || unit.role === "catapult";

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

  monk(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    const enemy = nearest(actor, field.units.filter(u => u.side !== actor.side));
    if (!enemy) return { kind: "hold" };
    return steps(actor, enemy) === 1 ? { kind: "hit", target: enemy } : walk(actor, enemy, field);
  },

  guard(actor, field) {
    // Heavy armour delays a second step, never a strike or a rear-edge exit.
    const intent = lowHealth(actor) ? retreat(actor, field) : melee(actor, field);
    const mustRest = actor.roleState?.guardResting && intent.kind === "move";
    const action: Decision = mustRest ? { kind: "hold" } : intent;
    return { ...action, nextState: { guardResting: action.kind === "move" } };
  },

  automaton(actor, field) {
    const action = melee(actor, field);
    if (action.kind === "move" && actor.roleState?.automatonResting) {
      return { kind: "hold", nextState: { automatonResting: false } };
    }
    return { ...action, nextState: { automatonResting: action.kind === "move" } };
  },

  ogre(actor, field) {
    return melee(actor, field);
  },

  pikemen(actor, field) {
    return melee(actor, field, directReach(actor));
  },

  amazon(actor, field) {
    const enemies = field.units.filter(u => u.side !== actor.side);
    const fleeing = lowHealth(actor);
    if (fleeing && enemies.some(enemy => steps(actor, enemy) <= directReach(enemy))) return retreat(actor, field);

    const reach = directReach(actor);
    const target = enemies.filter(u => steps(actor, u) <= reach).sort((a, b) =>
      weakestHealthFraction(a) - weakestHealthFraction(b) ||
      distanceSquared(actor, a) - distanceSquared(actor, b) || a.slot - b.slot)[0];
    if (target) return { kind: "hit", target };
    if (fleeing) return retreat(actor, field);

    const closest = nearest(actor, enemies);
    return closest ? walk(actor, closest, field) : { kind: "hold" };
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

  beast(actor, field) {
    if (actor.hp.some(hp => hp < 70)) return fastRetreat(actor, field);
    return pounce(actor, field, 2);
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

  barbarian(actor, field) {
    // March like a retreating unit towards the other side. Even a sidestep beats a fight.
    const step = walkToEdge(actor, other(actor.side), field);
    if (step.kind === "move") return step;

    const enemy = nearest(actor, field.units.filter(u => u.side !== actor.side && steps(actor, u) === 1));
    return enemy ? contactStrike(actor, enemy) : { kind: "hold" };
  },

  berserker(actor, field) {
    const enemy = nearestEnemy(actor, field.units);
    if (!enemy) return { kind: "hold" };
    if (steps(actor, enemy) > 1) return walk(actor, enemy, field);

    // A kill can expose a second target. Step towards the last foe struck.
    return { ...contactStrike(actor, enemy), nextStep(fighter, current) {
      const second = nearestEnemy(fighter, current.units);
      if (!second || steps(fighter, second) > 1) return walk(fighter, enemy, current);
      return {
        ...contactStrike(fighter, second),
        nextStep: (unit, updated) => walk(unit, second, updated),
      };
    } };
  },

  healer(actor, field) {
    const helpers = field.units.filter(u =>
      u.side === actor.side && u.role === "healer" && steps(actor, u) === 1);
    return tendWounds(actor, field, 1 + helpers.length * 0.25);
  },

  shaman(actor, field) {
    // A small recovery should not immediately send a fleeing shaman back.
    const threshold = actor.roleState?.shamanRetreating ? 90 : 60;
    const shamanRetreating = actor.hp.some(hp => hp < threshold);
    const action = shamanRetreating ? retreat(actor, field) : tendWounds(actor, field, 3, 30);
    return { ...action, regenerate: 4, nextState: { shamanRetreating } };
  },

  squire(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    const ally = nearest(actor, field.units.filter(u => u.side === actor.side && fighters.has(u.role)));
    if (!ally) return retreat(actor, field);
    if (steps(actor, ally) > 1) return walk(actor, ally, field);

    // One set of armour until the fighter returns to reserve. A weapon can
    // still prompt a single contact strike each time, even with worn armour.
    const enemy = nearestEnemy(ally, field.units);
    const strike = !ally.asleep && enemy && steps(ally, enemy) === 1 ? contactStrike(ally, enemy) : undefined;
    if (ally.armour && !strike) return { kind: "hold" };
    return { kind: "equip", target: ally, armour: 20, strike };
  },

  flagbearer(actor, field) {
    if (wounded(actor)) return retreat(actor, field);
    const enemy = nearest(actor, field.units.filter(u => u.side !== actor.side));
    if (!enemy || steps(actor, enemy) === 1) return { kind: "hold" };
    return walk(actor, enemy, field);
  },

  sorcerer(actor, field) {
    if (lowHealth(actor, sorcererRetreatHP)) return retreat(actor, field);
    const target = nearest(actor, field.units.filter(u =>
      u.side === actor.side && u.role !== "sorcerer" && u.role !== "king" && u.role !== "catapult"));
    if (!target) return retreat(actor, field);
    if (steps(actor, target) <= 2) return { kind: "cast", target };
    return walk(actor, target, field);
  },

  wizard(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    const reach = directReach(actor);
    const enemy = nearestEnemy(actor, field.units, reach);
    if (!enemy) return { kind: "hold" };
    if (steps(actor, enemy) > reach) return walk(actor, enemy, field);
    return { kind: "lightning", arcs: lightningArcs(actor, enemy, field.units) };
  },

  catapult(actor, field) {
    // Check at the moment of activation. Losing the crew pauses the winch
    // without erasing reload progress or affecting a shot already in flight.
    const crew = field.units.some(u => u.side === actor.side && u.role !== "catapult" && steps(actor, u) === 1);
    if (!crew) return { kind: "skip" };
    const reload = actor.roleState?.reload ?? 0;
    if (reload > 0) return { kind: "reload", nextState: { reload: reload - 1 } };
    const center = aimCatapult(actor, field);
    if (!center) return { kind: "hold" };
    return { kind: "launch", center, nextState: { reload: 2 } };
  },

  efreet(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    // This innate attack can start on an Automaton. Only the first target must be hostile.
    const enemy = nearestEnemy(actor, field.units);
    if (!enemy) return { kind: "hold" };
    if (steps(actor, enemy) > 1) return walk(actor, enemy, field);

    const behind = { x: 2 * enemy.x - actor.x, y: 2 * enemy.y - actor.y };
    const end = inside(behind, field.settings) ? behind : { x: enemy.x, y: enemy.y };
    const second = at(field.units, behind);
    return { kind: "blast", end, targets: second ? [enemy, second] : [enemy] };
  },

  witch(actor, field) {
    // Casting takes the whole activation, even when there is no eligible pair.
    const tick = actor.roleState?.witchCycle ?? 0;
    const kind = WITCH_CYCLE[tick]!;
    const nextState = { witchCycle: (tick + 1) % WITCH_CYCLE.length };
    const fleeing = lowHealth(actor);
    // Fleeing on the casting turn spends the attempt and starts cooldown.
    if (kind === "polymorph") {
      return { ...(fleeing ? retreat(actor, field) : polymorph(actor, field)), nextState };
    }

    const threat = nearest(actor, field.units.filter(u => u.side !== actor.side && steps(actor, u) <= 2));
    const step = fleeing ? retreat(actor, field) : threat && walk(actor, threat, field, "away");
    if (step?.kind === "withdraw") return { ...step, nextState };
    return { kind, to: step?.kind === "move" ? step.to : actor, nextState };
  },

  fairy(actor, field) {
    const enemy = nearest(actor, field.units.filter(u => u.side !== actor.side && u.role !== "king" && !isMachine(u)));
    if (!enemy || lowHealth(actor)) return fastRetreat(actor, field);
    if (steps(actor, enemy) === 1) return { kind: "sleep", target: enemy };
    return walk(actor, enemy, field);
  },

  ghost(actor, field) {
    // Drift through stone in either direction. Other pieces still block a step.
    const terrain = { ...field, pillars: [] };
    const hosts = field.units.filter(u =>
      u.side !== actor.side && u.role !== "king" && u.role !== "ghost" && !u.possession && !isMachine(u));
    if (!hosts.length) return { kind: "hold", nextState: {} };

    const contact = actor.roleState?.ghostContact;
    const target = hosts.find(u => u.id === contact && steps(actor, u) === 1) ?? nearest(actor, hosts)!;
    const step = steps(actor, target) > 1 ? walk(actor, target, terrain) : undefined;
    if (step && (step.kind !== "move" || steps(step.to, target) > 1)) return { ...step, nextState: {} };

    // A step into contact counts. A second touch must be with the same host.
    if (contact !== target.id) {
      return { kind: "touch", target, to: step?.to ?? actor, nextState: { ghostContact: target.id } };
    }
    const possess: Decision = { kind: "possess", target, duration: 2, nextState: {} };
    return step ? { ...step, nextStep: () => possess } : possess;
  },

  zombie(actor, field) {
    return melee(actor, field);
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

  priest(actor, field) {
    if (lowHealth(actor, priestRetreatHP)) return retreat(actor, field);
    const body = nearestBody(actor, field, c => c.identity?.side === actor.side &&
      !cannotRevive.has(c.identity.role));
    if (body?.identity) {
      if (steps(actor, body) === 1) return { kind: "revive", body, role: body.identity.role, costFraction: 0.2 };
      return walk(actor, body, field);
    }

    // Stay beside the closest ally whose race can leave a revivable body.
    const ally = nearest(actor, field.units.filter(u =>
      u.side === actor.side && leavesBody(u) && !cannotRevive.has(u.role)));
    if (!ally || steps(actor, ally) === 1) return { kind: "hold" };
    return walk(actor, ally, field);
  },

  leprechaun(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);

    const rival = other(actor.side);
    const monarch = field.coins[rival] > 0 ? king(field.units, rival) : undefined;
    const body = field.fallen.filter(c => c.coin && inside(c, field.settings))
      .sort((a, b) => distanceSquared(actor, a) - distanceSquared(actor, b))[0];
    if (body && (!monarch || distanceSquared(actor, body) <= distanceSquared(actor, monarch))) {
      return steps(actor, body) <= 1 ? { kind: "loot", body } : walk(actor, body, field);
    }
    if (monarch) return steps(actor, monarch) === 1 ? { kind: "steal", king: monarch } : walk(actor, monarch, field);
    return { kind: "hold" };
  },

  skeleton(actor, field) {
    return melee(actor, field);
  },
};

export const FED_GHOUL_HP = 108; // 120% of the starting 90 in each channel.
const immuneToConversion = new Set<Role>(["king", "skeleton", "zombie", "ghoul", "ghost", "automaton", "catapult"]);
const cannotRevive = new Set<Role>(["priest", "zombie", "skeleton"]);

/**
 * An empty square can cover more enemies than any occupied one. On equal
 * counts prefer a direct hit, then the closer square, then board order.
 * Save only the square so later movement can change who gets hit.
 */
function aimCatapult(actor: Actor, field: Field): Cell | undefined {
  const enemies = field.units.filter(u => u.side !== actor.side);
  if (!enemies.length) return;
  let best: Cell | undefined;
  let bestScore = 0;
  for (const cell of fieldCells(field.settings)) {
    // Two points per enemy in the area, one extra for a direct hit.
    let score = 0;
    for (const enemy of enemies) {
      const range = steps(cell, enemy);
      if (range <= 1) score += range === 0 ? 3 : 2;
    }
    if (!best || score > bestScore ||
        (score === bestScore && distanceSquared(actor, cell) < distanceSquared(actor, best))) {
      best = cell;
      bestScore = score;
    }
  }
  return best;
}

/** Contusion is the only damage channel affected by falling stone. */
export function boulderDamage(center: Cell, cell: Cell): number {
  const range = steps(center, cell);
  return range === 0 ? 80 : range === 1 ? 30 : 0;
}

/** Take up to two steps home. The second can carry the piece into reserve. */
function fastRetreat(actor: Actor, field: Field): Decision {
  const first = retreat(actor, field);
  return first.kind === "move" ? { ...first, nextStep: retreat } : first;
}

/**
 * Recheck the nearest enemy after each step, including the last one.
 * Contact ends the chase with a single strike, even if a step remains.
 */
function pounce(actor: Actor, field: Field, stepsLeft: number): Decision {
  const enemy = nearest(actor, field.units.filter(u => u.side !== actor.side));
  if (!enemy) return { kind: "hold" };
  if (steps(actor, enemy) === 1) return contactStrike(actor, enemy);
  if (!stepsLeft) return { kind: "hold" };
  const step = walk(actor, enemy, field);
  if (step.kind !== "move") return step;
  return { ...step, nextStep: (beast, current) => pounce(beast, current, stepsLeft - 1) };
}

/**
 * Choose both forms from the Witch's current square across the whole field.
 * Polymorph changes matter, so Automatons are eligible on either side.
 * An enemy Witch is fair game. A missing partner still spends the attempt.
 */
function polymorph(actor: Actor, field: Field): Decision {
  const candidates = field.units.filter(u => u.role !== "king" && u.role !== "catapult");
  const ally = nearest(actor, candidates.filter(u => u.side === actor.side && u.role !== "witch"));
  const enemy = candidates.filter(u => u.side !== actor.side)
    .sort((a, b) => distanceSquared(actor, b) - distanceSquared(actor, a) || a.slot - b.slot)[0];
  return ally && enemy ? { kind: "polymorph", ally, enemy } : { kind: "hold" };
}

/**
 * From a conductor, trace all eight neighbours before resolving the cast
 * regardless of side. Each arc also queues its target for the next wave.
 * Remove it on discovery so forks can meet without striking anyone twice.
 */
function lightningArcs(wizard: Piece, enemy: Piece, units: readonly Piece[]): LightningArc[] {
  const arcs = [{ from: wizard, target: enemy }];
  if (!conductiveRoles.includes(enemy.role)) return arcs;

  // Read in board order so the same formation always draws the same branches.
  const remaining = new Set(units.filter(u => u.id !== enemy.id && conductiveRoles.includes(u.role))
    .sort((a, b) => a.y - b.y || a.x - b.x));
  for (const { target: from } of arcs) {
    for (const target of remaining) {
      if (steps(from, target) !== 1) continue;
      remaining.delete(target);
      arcs.push({ from, target });
    }
  }
  return arcs;
}

/** A march or a shift of the front can bring a surviving Barbarian to the far edge. */
export function promotion(actor: Piece, settings: FieldSize) {
  if (actor.role === "barbarian" && actor.x === home(other(actor.side), settings)) return "berserker";
}

/**
 * Build one hit after the caller checks reach. A Squire uses the fighter as
 * the attacker, preserving a Zombie's conversion or an Ogre's shove.
 */
function contactStrike(actor: Actor, target: Actor): Strike {
  const convertOnKill = actor.role === "zombie" && !immuneToConversion.has(target.role);
  return { kind: "hit", target, convertOnKill, ...(actor.role === "ogre" && { shoveOnHit: true }) };
}

/**
 * Find the closest exposed body on the field, favouring the oldest on a tie.
 * A Ghoul can also eat a body under its own feet. A Necromancer needs a free
 * square for the Skeleton. Each role checks its own range after choosing.
 */
function nearestBody(actor: Actor, field: Field, eligible: (body: Cadaver) => boolean = () => true) {
  return field.fallen.filter(c => {
    if (!eligible(c) || !inside(c, field.settings) || at(field.pillars, c)) return false;
    const occupant = at(field.units, c);
    return !occupant || (actor.role === "ghoul" && occupant.id === actor.id);
  }).sort((a, b) => distanceSquared(actor, a) - distanceSquared(actor, b))[0];
}

/**
 * A Knight or Elf retreats at low health only when no other ally of the
 * same role remains on the field. Allies in reserve do not count.
 */
function lastOfKind(actor: Actor, field: Field) {
  return field.units.filter(u => u.side === actor.side && u.role === actor.role).length === 1;
}

/**
 * Any channel below its current maximum makes a piece eligible for healing
 * and prompts a Flagbearer to retreat. Healing fatigue can lower that maximum.
 */
export const wounded = (actor: Actor) => actor.hp.some((hp, i) => hp < actor.max[i]!);

/**
 * Use the same range for an attack and a wounded Amazon's safety check.
 * She avoids all adjacent enemies, even support pieces, and checks ranged
 * threats from their current squares without predicting their next action.
 */
function directReach(unit: Piece) {
  return rangedReach[unit.role] ?? 1;
}

/** One depleted pool can kill a unit, so the Huntress looks for the worst wound. */
function weakestHealthFraction(actor: Actor) {
  return actor.hp.reduce((lowest, hp, i) => Math.min(lowest, hp / actor.max[i]!), 1);
}

const courage: Pools = [55, 55, 35, 35];

/**
 * Check each channel against its fixed retreat threshold (L, C, F, E).
 * One low channel is enough, even if healing fatigue has lowered its maximum.
 */
const lowHealth = (actor: Actor, threshold: Readonly<Pools> = courage) =>
  actor.hp.some((hp, i) => hp < threshold[i]!);

// Squires can arm these roles. Other support pieces can follow any combatant.
const fighters = new Set<Role>(["knight", "mercenary", "archer", "elf", "wolf", "beast", "samurai",
  "zombie", "skeleton", "ghoul", "guard", "pikemen", "barbarian", "berserker", "amazon", "monk", "automaton", "ogre"]);

export const canFight = (unit: Piece) =>
  unit.role === "king" || unit.role === "wizard" || unit.role === "efreet" || unit.role === "catapult" || fighters.has(unit.role);

/**
 * Give an idle Healer, Shaman or Necromancer a friendly combatant to
 * follow. If no one remains to escort, the caller heads home.
 */
function nearestEscort(actor: Actor, units: readonly Actor[]) {
  return nearest(actor, units.filter(u => u.side === actor.side && canFight(u)));
}

/**
 * Healers and Shamans seek the nearest wounded ally of a different role.
 * Without a patient they escort an ally. Strength multiplies the base heal.
 * Shamans pay the cost from each health channel only when they heal at contact.
 */
function tendWounds(actor: Actor, field: Field, strength: number, cost = 0): Decision {
  const patient = nearest(actor, field.units.filter(u =>
    u.side === actor.side && u.role !== actor.role && !isMachine(u) && wounded(u)));
  const target = patient ?? nearestEscort(actor, field.units.filter(u => !isMachine(u)));
  if (!target) return retreat(actor, field);
  if (steps(actor, target) > 1) return walk(actor, target, field);
  if (!patient) return { kind: "hold" };
  return { kind: "heal", target: patient, strength, cost };
}

/**
 * Fighters prefer the nearest Flagbearer within three steps. If the closest
 * enemy is already within weapon reach, only a banner within that same reach
 * can divert them. Kings and support pieces choose their targets separately.
 */
function nearestEnemy(actor: Actor, units: readonly Actor[], reach = 1) {
  const enemies = units.filter(u => u.side !== actor.side);
  const closest = nearest(actor, enemies);
  const radius = closest && steps(actor, closest) <= reach ? reach : 3;
  return nearest(actor, enemies.filter(u => u.role === "flagbearer" && steps(actor, u) <= radius)) ?? closest;
}

/**
 * Strike if the target starts in reach, otherwise try one step toward it.
 * Pikemen can strike from two squares away. A step never includes a hit.
 */
function melee(actor: Actor, field: Field, reach = 1): Decision {
  const enemy = nearestEnemy(actor, field.units, reach);
  if (!enemy) return { kind: "hold" };
  if (steps(actor, enemy) <= reach) return contactStrike(actor, enemy);
  return walk(actor, enemy, field);
}

/**
 * Archers and Elves shoot at two or three steps and close from farther away.
 * At contact they try to back away and hold if every escape route is blocked.
 */
function bow(actor: Actor, field: Field): Decision {
  const range = directReach(actor);
  const enemy = nearestEnemy(actor, field.units, range);
  if (!enemy) return { kind: "hold" };
  const distance = steps(actor, enemy);
  if (distance === 1) return walk(actor, enemy, field, "away");
  if (distance <= range) return { kind: "hit", target: enemy };
  return walk(actor, enemy, field);
}
